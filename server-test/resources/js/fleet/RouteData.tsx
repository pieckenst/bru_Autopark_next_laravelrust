import { useEffect, useRef, useState } from 'react';
import { RouteShape, sourceFields, sourceLabel, type Shape } from './Geography';
import { matchingDirections, PassengerSchedule, type PassengerData, type PassengerRoute } from './Passenger';
import {
    type Board,
    type Provenance,
    type Open,
    type Trip,
    request,
    can,
    check,
    date,
    clock,
    field,
    km,
    num,
    pick,
    stop,
    weekdaysLabel,
} from './model';
import { Grid, Search } from '../components/Controls';
import { day, optional } from './office/shared';

type Point = { stop: number; arrival: number; departure: number; meters: number };
type Edition = {
    geo_set?: number | null;
    duration_min?: number | null;
    periods?: { starts: string; ends: string }[];
    state?: string | null;
    id: number;
    line_id: number;
    starts: string;
    ends: string;
    detour: boolean;
    reason: string;
    meters: number;
    points: Point[];
    geometry?: Shape | null;
    provenance?: Provenance | null;
};
type Direction = PassengerRoute & { external_id: string };
type Pack = { schema: number; version: string; retrieved: string; routes: Direction[] };
type Batch = Omit<Pack, 'schema' | 'routes'> & {
    directions: number;
    id: number;
    published: Record<string, number>;
    fingerprint: string;
};
export type NetworkData = {
    editions: Edition[];
    batches: Batch[];
    effective?: Record<number, { edition: number; platforms: string[] | null; version: string | null }>;
};
type Stop = Board['stops'][number];
type Line = Board['lines'][number];
type Register = Pick<Board, 'stops' | 'role'> & {
    network?: NetworkData;
    depot_id?: number;
    office: Pick<Board['office'], 'permissions'>;
    date?: string;
};
type Props = { b: Register; open: Open };
const action = (action: string, data: Record<string, unknown> = {}) => ({ type: 'network', action, ...data });
export function stopForm(s: Stop, open: Open) {
    open(
        'Остановка · ' + s.name,
        action('stop', { stop: s.id }),
        [
            field('code', 'Код', s.code ?? undefined),
            optional(field('address', 'Адрес', s.address ?? undefined)),
            optional(field('zone', 'Зона', s.zone ?? undefined)),
            optional({ kind: 'decimal', name: 'latitude', label: 'Широта', value: s.latitude ?? undefined }),
            optional({ kind: 'decimal', name: 'longitude', label: 'Долгота', value: s.longitude ?? undefined }),
            ...sourceFields(false, s.provenance),
            optional(
                pick(
                    'accessible',
                    'Безбарьерная посадка',
                    [
                        ['yes', 'Есть'],
                        ['no', 'Нет'],
                    ],
                    s.accessible == null ? undefined : s.accessible ? 'yes' : 'no',
                ),
            ),
        ],
        'Укажи пару WGS84. Если источник координат неизвестен, оставь все три поля происхождения пустыми.',
    );
}

export function parsePack(raw: string): Pack {
    const p = JSON.parse(raw) as Pack;
    const ids = new Set<string>();
    const valid = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
    if (
        p?.schema !== 1 ||
        !valid(p.version) ||
        typeof p.retrieved !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(p.retrieved) ||
        !Array.isArray(p.routes) ||
        !p.routes.length ||
        p.routes.length > 200
    )
        throw Error('Проверь формат, версию и дату пакета.');
    for (const [i, r] of p.routes.entries()) {
        const fail = () =>
            new Error('Направление ' + (i + 1) + ' · проверь код, остановки, дни, порядок времени и повторы.');
        if (
            !valid(r?.external_id) ||
            ids.has(r.external_id.trim()) ||
            !valid(r.code) ||
            !valid(r.source) ||
            !r.source.startsWith('https://') ||
            !Array.isArray(r.stops) ||
            r.stops.length < 2 ||
            r.stops.length > 150 ||
            !r.stops.every(valid) ||
            !Array.isArray(r.schedules)
        )
            throw fail();
        ids.add(r.external_id.trim());
        let used = 0;
        for (const t of r.schedules) {
            if (
                !Number.isInteger(t?.days) ||
                t.days < 1 ||
                t.days > 127 ||
                used & t.days ||
                !Array.isArray(t.minutes) ||
                !t.minutes.length ||
                t.minutes.length > 300 ||
                t.minutes.some((m, k) => !Number.isInteger(m) || m < 0 || m >= 2880 || m <= t.minutes[k - 1])
            )
                throw fail();
            used |= t.days;
        }
    }
    return { schema: 1, version: p.version, retrieved: p.retrieved, routes: p.routes };
}
function summary(p: Pick<Pack, 'routes'>) {
    return (
        'Маршрутов ' +
        new Set(p.routes.map((r) => r.code)).size +
        ' · направлений ' +
        p.routes.length +
        ' · с отправлениями ' +
        p.routes.filter((r) => r.schedules.length).length +
        ' · названий остановок ' +
        new Set(p.routes.flatMap((r) => r.stops)).size
    );
}
function DirectionDetails({ r, batch, open, b }: { r: Direction; batch?: Batch } & Props) {
    const [mapping, map] = useState(false);
    const [names, rename] = useState(r.stops);
    const published =
        batch && Object.hasOwn(batch.published, r.external_id) ? batch.published[r.external_id] : undefined;
    const editable = batch && can(b, 'catalog') && can(b, 'dispatcher') && !published;
    return (
        <article>
            <div className="row between">
                <b>
                    №{r.code} · {r.stops[0]} → {r.stops.at(-1)}
                </b>
                <a href={r.source} target="_blank" rel="noreferrer">
                    Источник
                </a>
            </div>
            <details>
                <summary>Остановки · {r.stops.length}</summary>
                <ol>
                    {r.stops.map((n, k) => (
                        <li key={k}>
                            {k + 1}. {n}
                        </li>
                    ))}
                </ol>
            </details>
            {r.schedules.map((s) => (
                <p key={s.days}>
                    <b>{weekdaysLabel(s.days)}</b> · {s.minutes.map(clock).join(' · ')}
                </p>
            ))}
            {!r.schedules.length && <p>В источнике нет подтверждённых отправлений с начальной остановки.</p>}
            {published && <span className="badge green">В реестре · направление {published}</span>}
            {editable && (
                <button onClick={() => map(!mapping)}>
                    {mapping ? 'Скрыть сопоставление' : 'Подготовить публикацию'}
                </button>
            )}
            {editable && mapping && (
                <>
                    <p>
                        Проверь названия. Точное совпадение свяжет остановку с реестром. Для разных посадочных площадок
                        укажи разные названия.
                    </p>
                    {names.map((n, i) => (
                        <label className="row" key={i}>
                            {i + 1}. {r.stops[i]}{' '}
                            <input
                                value={n}
                                onChange={(e) => rename(names.map((v, k) => (k === i ? e.target.value : v)))}
                            />
                            <small>
                                {b.stops.some((s) => s.name === n)
                                    ? 'Есть в реестре'
                                    : names.indexOf(n) !== i
                                      ? 'Повтор'
                                      : 'Новая'}
                            </small>
                        </label>
                    ))}
                    <button
                        className="primary"
                        disabled={names.some((n, k) => !n.trim() || n === names[k - 1])}
                        onClick={() =>
                            open(
                                'Опубликовать №' + r.code,
                                action('publish', { batch: batch.id, external_id: r.external_id, names }),
                                [
                                    num('meters', 'Протяжённость, м'),
                                    ...(r.schedules.length
                                        ? [
                                              num('duration', 'Время в пути, мин'),
                                              num('demand', 'Минимум мест'),
                                              num('fare', 'Тариф, коп.'),
                                              day('first', 'Действует с', b.date),
                                              day('last', 'По дату включительно'),
                                          ]
                                        : []),
                                ],
                                r.schedules.length
                                    ? 'Укажи эксплуатационные параметры по путевым документам. Будут созданы направление и шаблоны. Рейсы формируются отдельно по календарю.'
                                    : 'Будут созданы направление и остановки. Отправления добавь в календаре после сверки расписания.',
                            )
                        }
                    >
                        Опубликовать направление
                    </button>
                </>
            )}
        </article>
    );
}
export function Imports({ b, open, readOnly = false }: Props & { readOnly?: boolean }) {
    const batches = b.network?.batches ?? [];
    const [pack, preview] = useState<Pack>(),
        [error, warn] = useState(''),
        [q, search] = useState(''),
        [id, choose] = useState(0);
    const [passenger, display] = useState<PassengerData>();
    const [loading, wait] = useState(false);
    const selected = batches.find((i) => i.id === id) ?? batches[0];
    const pending = pack && !batches.some((i) => i.version === pack.version) ? pack : undefined;
    if (pack && !pending) preview(undefined);
    const readSeq = useRef(0);
    const batch = pending ? undefined : selected;
    const active = pending ?? batch;
    const depot = b.depot_id;
    const batchId = batch?.id;
    const [attempt, retry] = useState(0);
    const [source, show] = useState<{ depot: number; id: number; routes?: Direction[]; error?: string }>();
    useEffect(() => {
        if (!depot || !batchId) return;
        let current = true;
        const controller = new AbortController();
        request<Direction[]>('/api/v1/depots/' + depot + '/network-imports/' + batchId, undefined, controller.signal)
            .then((routes) => {
                if (current) show({ depot, id: batchId, routes });
            })
            .catch((e: Error) => {
                if (current) show({ depot, id: batchId, error: e.message });
            });
        return () => {
            current = false;
            controller.abort();
        };
    }, [depot, batchId, attempt]);
    const loaded = source && source.depot === depot && source.id === batchId ? source : undefined;
    const paths = pending?.routes ?? loaded?.routes;
    const routes = matchingDirections(paths ?? [], q);
    async function viewPassenger(depot: number, batchId: number) {
        wait(true);
        warn('');
        try {
            display(await request<PassengerData>('/api/v1/depots/' + depot + '/passenger-preview/' + batchId));
        } catch (e) {
            warn((e as Error).message);
        } finally {
            wait(false);
        }
    }
    if (passenger && b.date)
        return <PassengerSchedule data={passenger} initialQuery={q} day={b.date} back={() => display(undefined)} />;
    async function read(file: File) {
        const seq = ++readSeq.current;
        warn('');
        preview(undefined);
        try {
            if (file.size > 500000) throw Error('Файл превышает 500 КБ.');
            const raw = await file.text();
            if (seq !== readSeq.current) return;
            const data = parsePack(raw);
            if (batches.some((i) => i.version === data.version)) throw Error('Эта версия уже загружена.');
            preview(data);
            search('');
            choose(0);
        } catch (e) {
            if (seq !== readSeq.current) return;
            warn(e instanceof SyntaxError ? 'Неверный синтаксис JSON.' : (e as Error).message);
        }
    }
    return (
        <section className="panel">
            <div className="row between">
                <h2>{pending ? 'Проверка импорта' : 'Версии маршрутной сети'}</h2>
                {!readOnly && can(b, 'catalog') && (
                    <>
                        <label>
                            Импорт из JSON
                            <input
                                type="file"
                                accept=".json"
                                onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) void read(f);
                                    e.target.value = '';
                                }}
                            />
                        </label>
                    </>
                )}
            </div>
            {error && (
                <p role="alert" className="alert">
                    {error}
                </p>
            )}
            {!active ? (
                <p>Для загрузки открой импорт в разделе «Маршруты». Сначала можно проверить все направления.</p>
            ) : (
                <>
                    {paths ? (
                        <p>{summary({ routes: paths })}</p>
                    ) : loaded?.error ? (
                        <p role="alert">
                            {loaded.error}{' '}
                            <button
                                onClick={() => {
                                    show(undefined);
                                    retry(attempt + 1);
                                }}
                            >
                                Повторить
                            </button>
                        </p>
                    ) : (
                        <p role="status">Загрузка направлений…</p>
                    )}
                    <div className="row">
                        {batch && (
                            <select
                                aria-label="Версия сети"
                                disabled={loading}
                                value={batch.id}
                                onChange={(e) => {
                                    readSeq.current++;
                                    choose(Number(e.target.value));
                                }}
                            >
                                {batches.map((x) => (
                                    <option key={x.id} value={x.id}>
                                        {x.version}
                                    </option>
                                ))}
                            </select>
                        )}
                        <small>
                            Получено {date(active.retrieved)} · {pending?.version ?? batch?.fingerprint.slice(0, 12)}
                        </small>
                        <Search label="Номер или остановка" value={q} set={search} />
                        {readOnly && batch && b.depot_id && b.date && (
                            <button
                                disabled={loading}
                                onClick={() => b.depot_id && void viewPassenger(b.depot_id, batch.id)}
                            >
                                {loading ? 'Загрузка…' : 'Вид для пассажира'}
                            </button>
                        )}
                        {pending && (
                            <>
                                <button onClick={() => preview(undefined)}>Отменить</button>
                                <button
                                    className="primary"
                                    onClick={() =>
                                        open(
                                            'Загрузить в реестр источников',
                                            action('import', pending),
                                            [],
                                            summary(pending) + '. Публикация в рабочий календарь выполняется отдельно.',
                                        )
                                    }
                                >
                                    Применить пакет
                                </button>
                            </>
                        )}
                        {!readOnly && batch && can(b, 'catalog') && !Object.keys(batch.published).length && (
                            <button
                                onClick={() =>
                                    open('Отменить импорт', action('discard', { batch: batch.id }), [], batch.version)
                                }
                            >
                                Отменить импорт
                            </button>
                        )}
                    </div>
                    {paths && (
                        <p>
                            Время отправления с начальной остановки. После полуночи используется отсчёт от 24:00.
                            Найдено направлений · {routes.length}
                        </p>
                    )}
                    {routes.map((r) => (
                        <DirectionDetails
                            key={active.version + '-' + r.external_id}
                            r={r}
                            b={b}
                            open={open}
                            batch={readOnly ? undefined : batch}
                        />
                    ))}
                </>
            )}
        </section>
    );
}

export function TripPath({ b, t }: { b: Register; t: Trip }) {
    const edition = b.network?.editions.find((e) => e.id === t.edition_id);
    if (!edition) return null;
    return (
        <details>
            <summary>
                {edition.detour ? 'Объезд' : 'Версия'} №{edition.id} · {km(t.meters)}
            </summary>
            <p>{edition.reason}</p>
            <p>
                До конечной по расчёту ·{' '}
                {edition.duration_min == null
                    ? 'Нет данных'
                    : edition.duration_min + ' мин · ' + clock(t.start_min + edition.duration_min)}
            </p>
            <p>
                По расписанию · {t.end_min - t.start_min} мин · Фактически ·{' '}
                {t.arrived != null && t.departed != null ? t.arrived - t.departed + ' мин' : 'Нет данных'}
            </p>
            <small>{sourceLabel(edition.provenance)}</small>
            {edition.geometry && <RouteShape shape={edition.geometry} />}
            <p>
                {stop(b, t.origin)} · {clock(t.start_min)}
            </p>
            {edition.points.map((p, i) => (
                <p key={i}>
                    {stop(b, p.stop)} · {clock(t.start_min + p.arrival)} – {clock(t.start_min + p.departure)} ·{' '}
                    {km(p.meters)}
                </p>
            ))}
            <p>
                {stop(b, t.destination)} · {clock(t.end_min)}
            </p>
        </details>
    );
}
type Draft = { stop: number; arrival: string; departure: string; meters: string };
const blank = (id: number): Draft => ({ stop: id, arrival: '', departure: '', meters: '' });
export function Editions({ b, open, line }: { line: Line } & Props) {
    const [rows, edit] = useState<Draft[]>(() => line.path.slice(1, -1).map(blank));
    const editions = b.network?.editions.filter((e) => e.line_id === line.id) ?? [];
    const points = rows.map((p) => ({
        stop: p.stop,
        arrival: Number(p.arrival),
        departure: Number(p.departure),
        meters: Number(p.meters),
    }));
    const invalid =
        points.some(
            (p, i) =>
                !rows[i].departure ||
                p.arrival <= (points[i - 1]?.departure ?? 0) ||
                p.departure < p.arrival ||
                p.meters <= (points[i - 1]?.meters ?? 0) ||
                p.departure >= 2880 ||
                p.stop === (points[i - 1]?.stop ?? line.path[0]) ||
                ![p.arrival, p.departure, p.meters].every(Number.isInteger),
        ) || points.at(-1)?.stop === line.path.at(-1);
    return (
        <section className="panel route-editions">
            <h2>
                №{line.code} · вариант {line.variant} · версии пути
            </h2>
            <Grid
                head={['Номер', 'Срок', 'Вид', 'Путь', 'Длина', 'Основание']}
                rows={editions.map((e) => [
                    e.id,
                    e.periods?.length
                        ? e.periods.map((p) => date(p.starts) + ' — ' + date(p.ends)).join(', ')
                        : date(e.starts) + ' — ' + date(e.ends),
                    e.geo_set
                        ? 'Набор №' + e.geo_set + ' · ' + (e.state === 'active' ? 'Опубликован' : 'Архив')
                        : e.detour
                          ? 'Объезд'
                          : 'Обычный',
                    [
                        stop(b, line.path[0]),
                        ...e.points.map((p) => stop(b, p.stop) + ' (+' + p.arrival + ' / +' + p.departure + ')'),
                        stop(b, line.path.at(-1)!),
                    ].join(' → '),
                    (e.provenance?.quality === 'estimate' ? '≈ ' : '') + km(e.meters),
                    <div>
                        {e.reason}
                        <small>До конечной · {e.duration_min == null ? 'Нет данных' : e.duration_min + ' мин'}</small>
                        <small>{sourceLabel(e.provenance)}</small>
                        {e.geometry && <RouteShape shape={e.geometry} />}
                    </div>,
                ])}
            />
            {can(b, 'catalog') && (
                <>
                    <h3>
                        Новая версия · {stop(b, line.path[0])} → {stop(b, line.path.at(-1)!)}
                    </h3>
                    <p>
                        Промежуточные остановки по порядку. Время в минутах и расстояние в метрах от начала рейса.
                        Конечные сохраняются.
                    </p>
                    {rows.map((r, i) => {
                        function change(p: Partial<Draft>) {
                            edit(rows.map((x, k) => (k === i ? { ...x, ...p } : x)));
                        }
                        return (
                            <div key={i} className="route-entry">
                                <label>
                                    Остановка {i + 1}
                                    <select value={r.stop} onChange={(e) => change({ stop: Number(e.target.value) })}>
                                        {b.stops.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                {(['arrival', 'departure', 'meters'] as const).map((key, j) => (
                                    <label key={key}>
                                        {['Прибытие', 'Отправление', 'Расстояние'][j]}
                                        <input
                                            type="number"
                                            min={1}
                                            value={r[key]}
                                            onChange={(e) => change({ [key]: e.target.value })}
                                        />
                                    </label>
                                ))}
                                <div className="row">
                                    <button
                                        onClick={() =>
                                            edit([...rows.slice(0, i), blank(b.stops[0].id), ...rows.slice(i)])
                                        }
                                    >
                                        Вставить
                                    </button>
                                    <button onClick={() => edit(rows.filter((_, k) => k !== i))}>Убрать</button>
                                </div>
                            </div>
                        );
                    })}
                    <div className="row">
                        <button onClick={() => edit([...rows, blank(b.stops[0].id)])}>Добавить остановку</button>
                        <button
                            className="primary"
                            disabled={invalid}
                            onClick={() =>
                                open(
                                    'Новая версия пути',
                                    action('edition', { line: line.id, points }),
                                    [
                                        day('starts', 'С даты', b.date),
                                        day('ends', 'По дату включительно', b.date),
                                        check('detour', 'Временный объезд'),
                                        num('meters', 'Протяжённость, м', line.meters),
                                        { ...num('duration_min', 'Расчётное время до конечной, мин'), optional: true },
                                        field('reason', 'Основание'),
                                        {
                                            name: 'geometry',
                                            label: 'Трасса GeoJSON LineString · долгота, широта',
                                            kind: 'geometry',
                                            optional: true,
                                        },
                                        ...sourceFields(false),
                                    ],
                                    'Версия действует для новых рейсов. Объезд имеет приоритет. Для трассы нужны источник, дата получения и качество. Длина задаётся в метрах отдельно.',
                                )
                            }
                        >
                            Задать срок действия
                        </button>
                    </div>
                    {invalid && <small>Проверь порядок остановок, время и нарастающее расстояние.</small>}
                </>
            )}
        </section>
    );
}
