import { usePage, matches, RegistryBar } from './usePage';
import { sourceFields, sourceLabel } from './Geography';
import { distanceLabel, estimatedLines } from './mileage';
import { Imports, Editions, TripPath, stopForm } from './RouteData';
import { GeoMap, type RouteLayer } from './GeoMap';
import { type ReactNode, useState, useMemo, useEffect, useRef } from 'react';
import { X, Plus, MapPin, Printer, Upload } from 'lucide-react';
import { Timetable } from './Timetable';
import { type Board, type Open, at, bus, can, clock, date, field, num, pick, status, stop } from './model';

type NetworkBoard = Pick<Board, 'lines' | 'stops' | 'transfers' | 'role'> &
    Partial<Pick<Board, 'date' | 'network' | 'depot_id' | 'mogilev_populated'>> & {
        office: Pick<Board['office'], 'permissions'>;
    };
type ScheduleBoard = NetworkBoard & Pick<Board, 'id' | 'revision' | 'date' | 'depot' | 'trips' | 'crews' | 'timetable'>;
type Variant = Board['lines'][number];

function quantity(n: number, forms: [string, string, string]) {
    const mod = n % 100;
    return n + ' ' + forms[mod >= 11 && mod <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2];
}

function direction(b: Pick<Board, 'stops'>, l: Variant) {
    return stop(b, l.path[0]) + ' → ' + stop(b, l.path[l.path.length - 1]);
}

function variantLabel(b: Pick<Board, 'stops'>, l: Variant, fullPath = false) {
    const path = fullPath ? l.path.map((id) => stop(b, id)).join(' → ') : direction(b, l);
    return '№' + l.code + ' · вариант ' + l.variant + ' · ' + path;
}

export function orderedVariants(lines: Board['lines']) {
    return [...lines].sort(
        (a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true }) || a.variant - b.variant || a.id - b.id,
    );
}

export function scheduledTrips(trips: Board['trips'], line: number) {
    return trips
        .filter((t) => t.line_id === line)
        .sort((a, b) => a.start_min - b.start_min || a.end_min - b.end_min || a.id - b.id);
}

export function addTrip(b: Pick<Board, 'lines' | 'stops'>, open: Open, selected?: number) {
    open('Добавить рейс', { type: 'trip' }, [
        field('label', 'Обозначение'),
        pick(
            'line',
            'Маршрут и вариант',
            orderedVariants(b.lines).map((l) => [l.id, variantLabel(b, l, true)]),
            selected,
        ),
        at('start', 'Начало'),
        at('end', 'Окончание'),
        num('demand', 'Минимум мест'),
        num('fare', 'Тариф, коп.', 100),
    ]);
}

export function mappedRoute(b: NetworkBoard, line: Variant) {
    const active = b.network?.effective?.[line.id];
    const edition = b.network?.editions.find((e) => e.line_id === line.id && e.id === active?.edition);
    const path = edition
        ? [line.path[0], ...edition.points.map((p) => p.stop), line.path[line.path.length - 1]]
        : line.path;
    const route: RouteLayer = {
        line: line.id,
        edition: edition?.id,
        path,
        platforms: active?.platforms,
        geometry: edition?.geometry,
    };
    return { edition, route, version: active?.version };
}

function RouteMap({
    b,
    selected,
    change,
    importRoute,
}: {
    b: NetworkBoard;
    selected?: Variant;
    change: (id: number) => void;
    importRoute?: () => void;
}) {
    const mapped = useMemo(() => selected && mappedRoute(b, selected), [b, selected]);
    const edition = mapped?.edition;
    const overview = useMemo(
        () => (!selected ? b.lines.map((x) => mappedRoute(b, x).route) : undefined),
        [b, selected],
    );
    const stopIndex = new Map(b.stops.map((x) => [x.id, x]));
    const located = mapped?.route.path.filter((id, i) => {
        const s = stopIndex.get(id);
        return (
            (s?.latitude != null && s.longitude != null) ||
            s?.platforms?.some((p) => p.key === mapped.route.platforms?.[i])
        );
    }).length;
    return (
        <section className="panel route-view">
            <label>
                Направление на дату смены
                <select value={selected?.id ?? 0} onChange={(e) => change(Number(e.target.value))}>
                    <option value={0}>Вся сеть · трассы, остановки и платформы</option>
                    {orderedVariants(b.lines).map((l) => (
                        <option key={l.id} value={l.id}>
                            {variantLabel(b, l)}
                        </option>
                    ))}
                </select>
            </label>
            {selected && mapped && (
                <>
                    <h2>{variantLabel(b, selected)}</h2>
                    <p>
                        {edition
                            ? (edition.detour ? 'Временный объезд' : 'Редакция пути') +
                              ' №' +
                              edition.id +
                              ' · ' +
                              date(edition.starts) +
                              ' — ' +
                              date(edition.ends)
                            : 'Основной путь'}
                        {mapped.version && ' · ' + mapped.version}
                        {' · '}
                        {sourceLabel(edition?.provenance)}
                        {' · '}
                        {distanceLabel(
                            edition?.meters ?? selected.meters,
                            edition ? edition.provenance?.quality !== 'verified' : estimatedLines(b).has(selected.id),
                        )}
                        {' · '}
                        {edition?.duration_min != null ? edition.duration_min + ' мин' : 'Время движения не указано'}
                    </p>
                    <p role="status">
                        Координаты в реестре парка · {located} из {mapped.route.path.length}
                        {!mapped.route.geometry && ' · Геометрия трассы отсутствует в версии парка.'}
                    </p>
                    {!mapped.route.geometry && importRoute && (
                        <button onClick={importRoute}>
                            <Upload />
                            Импорт трассы
                        </button>
                    )}
                    <details key={selected.id} open={!mapped.route.geometry}>
                        <summary>Порядок остановок</summary>
                        <ol className="route-strip" tabIndex={0}>
                            {mapped.route.path.map((id, i) => (
                                <li key={i}>{stop(b, id)}</li>
                            ))}
                        </ol>
                    </details>
                </>
            )}
            {!selected && !b.stops.some((s) => s.platforms?.length || (s.latitude != null && s.longitude != null)) && (
                <p role="status">В парке пока нет координат остановок.</p>
            )}
            <GeoMap b={b} route={mapped?.route} overview={overview} />
        </section>
    );
}

function DetailsList({
    title,
    subtitle,
    label,
    action,
    items,
    ordered = false,
}: {
    title: string;
    subtitle: string;
    label: string;
    action: string;
    items: string[];
    ordered?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const List = ordered ? 'ol' : 'ul';
    return (
        <>
            <button
                type="button"
                className={ordered ? 'sequence-open' : 'station-links'}
                aria-haspopup="dialog"
                aria-label={action + ' · ' + title}
                onClick={() => {
                    ref.current?.showModal();
                    ref.current?.querySelector('ol,ul')?.scrollTo(0, 0);
                }}
            >
                {action}
            </button>
            <dialog className="sequence" ref={ref} aria-label={title}>
                <div className="row between">
                    <h2>{title}</h2>
                    <button type="button" className="icon" aria-label="Закрыть" onClick={() => ref.current?.close()}>
                        <X />
                    </button>
                </div>
                <p>{subtitle}</p>
                <List tabIndex={0} aria-label={label}>
                    {items.map((item, i) => (
                        <li key={i}>{item}</li>
                    ))}
                </List>
            </dialog>
        </>
    );
}

function StopSequence({ line, b }: { line: Variant; b: NetworkBoard }) {
    const count = quantity(line.path.length, ['остановка', 'остановки', 'остановок']);
    return (
        <DetailsList
            ordered
            title={'№' + line.code + ' · вариант ' + line.variant}
            subtitle={direction(b, line) + ' · ' + count}
            action={count}
            label="Последовательность остановок"
            items={line.path.map((id) => stop(b, id))}
        />
    );
}

function StationLines({ station, lines, b }: { station: Board['stops'][number]; lines: Variant[]; b: NetworkBoard }) {
    const codes = [...new Set(lines.map((l) => '№' + l.code))];
    const summary = codes.join(', ');
    if (codes.length <= 5 && summary.length <= 32) return summary || '—';
    return (
        <>
            <span className="station-print">{summary}</span>
            <DetailsList
                title={station.name}
                subtitle={quantity(lines.length, ['направление', 'направления', 'направлений'])}
                action={quantity(codes.length, ['маршрут', 'маршрута', 'маршрутов'])}
                label="Направления через остановку"
                items={lines.map((l) => variantLabel(b, l))}
            />
        </>
    );
}

function activeRegistry(b: NetworkBoard) {
    const serving = new Map<number, Variant[]>();
    const lines = orderedVariants(b.lines).map((base) => {
        const { edition, route } = mappedRoute(b, base);
        const line = { ...base, path: route.path, meters: edition?.meters ?? base.meters, edition };
        for (const id of new Set(line.path)) {
            const at = serving.get(id) ?? [];
            at.push(line);
            serving.set(id, at);
        }
        return line;
    });
    return { lines, serving };
}

export function Routes({
    b,
    open,
    datasets,
}: {
    b: NetworkBoard;
    open: Open;
    datasets?: (map: ReactNode, layer?: 'stops' | 'routes' | 'matrix') => ReactNode;
}) {
    const [query, setQuery] = useState('');
    const [view, setView] = useState<'registry' | 'map' | 'source' | 'datasets'>(
        !b.lines.length && b.network?.batches.length ? 'source' : 'registry',
    );
    const [hint, hintLayer] = useState<{ board: NetworkBoard; layer?: 'stops' | 'routes' | 'matrix' }>();
    function manageLayer(layer?: 'stops' | 'routes' | 'matrix') {
        hintLayer({ board: b, layer });
        setView('datasets');
        window.scrollTo({ top: 0 });
    }
    const [mapId, locate] = useState(0);
    const focusTarget = useRef<HTMLDivElement>(null);
    const [current, select] = useState<number>();
    const focused = b.lines.find((l) => l.id === current);
    const [stopQuery, setStopQuery] = useState('');
    const estimates = estimatedLines(b);
    const edit = can(b, 'catalog');
    const stops = b.stops.map((s): [number, string] => [s.id, s.name]);
    const { lines, serving } = useMemo(() => activeRegistry(b), [b]);
    const index = new Map(b.stops.map((s) => [s.id, s.name]));
    const filtered = lines.filter((l) => matches(query, '№' + l.code, ...l.path.map((id) => index.get(id))));
    const filteredStops = [...b.stops]
        .sort((a, c) => a.name.localeCompare(c.name, 'ru'))
        .filter((s) => matches(stopQuery, s.name, s.code, s.address));
    useEffect(() => {
        if (view === 'map' || current != null) focusTarget.current?.focus();
    }, [view, current]);
    const directions = usePage(filtered, query, 12);
    const stationPage = usePage(filteredStops, stopQuery, 12);
    const [roadQuery, findRoad] = useState('');
    const roads = b.transfers.filter((x) =>
        matches(roadQuery, index.get(x.origin), index.get(x.destination), sourceLabel(x.provenance)),
    );
    const transfers = usePage(roads, roadQuery, 12);
    return (
        <>
            <div className="row between heading">
                <h1>Маршруты</h1>
            </div>
            <div className="subtabs no-print">
                <button aria-pressed={view === 'registry'} onClick={() => setView('registry')}>
                    Реестр
                </button>
                <button aria-pressed={view === 'map'} onClick={() => setView('map')}>
                    <MapPin />
                    Карта
                </button>
                {(edit || !!b.network?.batches.length) && (
                    <button aria-pressed={view === 'source'} onClick={() => setView('source')}>
                        {edit ? 'Источники и импорт' : 'Источники'}
                    </button>
                )}
                {edit && datasets && (
                    <button aria-pressed={view === 'datasets'} onClick={() => manageLayer()}>
                        Геоданные
                    </button>
                )}
            </div>
            {view === 'datasets' && edit && datasets ? (
                datasets(
                    <RouteMap b={b} selected={b.lines.find((x) => x.id === mapId)} change={locate} />,
                    hint?.board === b ? hint.layer : undefined,
                )
            ) : view === 'source' ? (
                <Imports key={b.date} b={b} open={open} />
            ) : view === 'map' ? (
                <div ref={focusTarget} tabIndex={-1}>
                    <RouteMap
                        b={b}
                        importRoute={edit && datasets ? () => manageLayer('routes') : undefined}
                        selected={b.lines.find((x) => x.id === mapId)}
                        change={locate}
                    />
                </div>
            ) : (
                <>
                    {focused && (
                        <div ref={focusTarget} tabIndex={-1}>
                            <button onClick={() => select(undefined)}>Закрыть версии</button>
                            <Editions key={focused.id} b={b} open={open} line={focused} />
                        </div>
                    )}
                    <section className="panel network-panel">
                        <div className="registry-title">
                            <h2>Маршруты и направления</h2>
                            <small>
                                {quantity(new Set(lines.map((l) => l.code)).size, ['маршрут', 'маршрута', 'маршрутов'])}{' '}
                                · {quantity(lines.length, ['направление', 'направления', 'направлений'])} ·{' '}
                                {quantity(b.stops.length, ['остановка', 'остановки', 'остановок'])}
                            </small>
                        </div>
                        <RegistryBar
                            label="Поиск маршрута"
                            query={query}
                            search={setQuery}
                            pager={directions.navigation}
                        >
                            {edit && (
                                <button onClick={() => setView('source')}>
                                    <Upload /> Импорт маршрутов
                                </button>
                            )}
                            {edit && (
                                <button
                                    className="primary"
                                    onClick={() =>
                                        open(
                                            'Направление',
                                            { type: 'line' },
                                            [
                                                field('code', 'Номер маршрута'),
                                                {
                                                    kind: 'path',
                                                    name: 'path',
                                                    label: 'Остановки по порядку',
                                                    options: stops,
                                                },
                                                num('meters', 'Протяжённость, м'),
                                            ],
                                            'Повторный номер создаст следующий вариант маршрута.',
                                        )
                                    }
                                    disabled={stops.length < 2}
                                >
                                    <Plus /> Направление
                                </button>
                            )}
                        </RegistryBar>
                        <div className="scroll">
                            <table className="directions">
                                <thead>
                                    <tr>
                                        <th>Маршрут</th>
                                        <th>Вариант</th>
                                        <th>Расстояние</th>
                                        <th>Направление и остановки</th>
                                        <th className="action-heading no-print">Действия</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {directions.rows.map((l) => (
                                        <tr key={l.id}>
                                            <td data-label="Маршрут">
                                                <b>№{l.code}</b>
                                            </td>
                                            <td data-label="Вариант">{l.variant}</td>
                                            <td data-label="Расстояние">
                                                {distanceLabel(
                                                    l.meters,
                                                    l.edition
                                                        ? l.edition.provenance?.quality !== 'verified'
                                                        : estimates.has(l.id),
                                                )}
                                                {l.edition?.detour && <small>Объезд</small>}
                                            </td>
                                            <td data-label="Направление">
                                                <div className="route-description">
                                                    <b>{direction(b, l)}</b>
                                                    <StopSequence line={l} b={b} />
                                                </div>
                                            </td>
                                            <td data-label="Операции" className="no-print">
                                                <div className="button-group">
                                                    <button
                                                        onClick={() => {
                                                            locate(l.id);
                                                            setView('map');
                                                        }}
                                                        aria-label={'Карта · ' + variantLabel(b, l)}
                                                    >
                                                        <MapPin />
                                                        Карта
                                                    </button>
                                                    <button onClick={() => select(current === l.id ? undefined : l.id)}>
                                                        {current === l.id ? 'Закрыть' : 'Версии и объезды'}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!filtered.length && (
                            <p>
                                {lines.length ? 'По запросу маршруты не найдены.' : 'Маршруты ещё не внесены в реестр.'}
                            </p>
                        )}
                    </section>
                    <section className="panel network-panel">
                        <div className="registry-title">
                            <h2>Справочник остановок</h2>
                            <small>
                                {quantity(filteredStops.length, ['остановка', 'остановки', 'остановок'])} · с
                                координатами{' '}
                                {
                                    filteredStops.filter(
                                        (x) => x.platforms?.length || (x.latitude != null && x.longitude != null),
                                    ).length
                                }
                            </small>
                        </div>
                        <RegistryBar
                            label="Поиск остановки"
                            query={stopQuery}
                            search={setStopQuery}
                            pager={stationPage.navigation}
                        >
                            {edit && datasets && (
                                <button onClick={() => manageLayer('stops')}>
                                    <Upload /> Импорт геоданных
                                </button>
                            )}
                            {edit && (
                                <button
                                    className="primary"
                                    onClick={() =>
                                        open('Новая остановка', { type: 'stop' }, [field('name', 'Название')])
                                    }
                                >
                                    <Plus /> Остановка
                                </button>
                            )}
                        </RegistryBar>
                        <div className="scroll">
                            <table className="stations">
                                <thead>
                                    <tr>
                                        <th>Остановка</th>
                                        <th>Маршруты</th>
                                        {edit && <th className="action-heading no-print">Действия</th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {stationPage.rows.map((s) => (
                                        <tr key={s.id}>
                                            <td data-label="Остановка">
                                                <b>{s.name}</b>
                                                <small>
                                                    {[
                                                        s.code,
                                                        s.address,
                                                        s.zone,
                                                        s.accessible == null
                                                            ? null
                                                            : s.accessible
                                                              ? 'Доступна'
                                                              : 'Нет безбарьерной посадки',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </small>
                                                {s.latitude != null && s.longitude != null && (
                                                    <a
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        href={
                                                            'https://www.openstreetmap.org/?mlat=' +
                                                            s.latitude +
                                                            '&mlon=' +
                                                            s.longitude +
                                                            '#map=17/' +
                                                            s.latitude +
                                                            '/' +
                                                            s.longitude
                                                        }
                                                    >
                                                        {s.latitude}, {s.longitude}
                                                    </a>
                                                )}
                                                <small>
                                                    {s.latitude == null
                                                        ? s.platforms?.length
                                                            ? 'Координаты платформ'
                                                            : 'Нет координат'
                                                        : sourceLabel(s.provenance)}
                                                </small>
                                                {s.platforms?.map((p) => (
                                                    <small key={p.key}>
                                                        {p.key} · {p.direction} · {p.coordinates[1]}, {p.coordinates[0]}{' '}
                                                        · набор №{p.dataset} ·{' '}
                                                        {p.quality === 'verified' ? 'Проверено' : 'Оценка'}
                                                    </small>
                                                ))}
                                            </td>
                                            <td className="served-lines" data-label="Маршруты">
                                                <StationLines station={s} lines={serving.get(s.id) ?? []} b={b} />
                                            </td>
                                            {edit && (
                                                <td data-label="Операции" className="no-print">
                                                    <div className="button-group">
                                                        <button onClick={() => stopForm(s, open)}>Реквизиты</button>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!filteredStops.length && (
                            <p>
                                {b.stops.length
                                    ? 'По запросу остановки не найдены.'
                                    : 'Остановки ещё не внесены в справочник.'}
                            </p>
                        )}
                    </section>
                    <section className="panel network-panel road-register">
                        <div className="registry-title">
                            <h2>Переезды между остановками</h2>
                            <small>
                                Проверено {roads.filter((x) => x.provenance?.quality === 'verified').length} из{' '}
                                {roads.length}
                                {b.date && ' · на ' + date(b.date)}
                            </small>
                        </div>
                        <RegistryBar
                            label="Поиск переезда"
                            query={roadQuery}
                            search={findRoad}
                            pager={transfers.navigation}
                        >
                            {edit && datasets && (
                                <button onClick={() => manageLayer('matrix')}>
                                    <Upload /> Импорт геоданных
                                </button>
                            )}
                            {edit && (
                                <button
                                    className="primary"
                                    onClick={() =>
                                        open(
                                            'Дорожный переезд',
                                            { type: 'transfer' },
                                            [
                                                pick('origin', 'Откуда', stops),
                                                pick('destination', 'Куда', stops, stops[1]?.[0]),
                                                num('minutes', 'Время, мин'),
                                                num('meters', 'Расстояние, м'),
                                                ...sourceFields(true),
                                            ],
                                            'Новая версия действует с даты выбранной смены до следующей версии. Обратный путь задаётся отдельно. Проверяй проезд автобуса по направлению.',
                                        )
                                    }
                                    disabled={stops.length < 2}
                                >
                                    <Plus /> Переезд
                                </button>
                            )}
                        </RegistryBar>
                        <small>Для подачи и возврата нужны отдельные направления.</small>
                        <div className="scroll">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Откуда</th>
                                        <th>Куда</th>
                                        <th>Время</th>
                                        <th>Расстояние</th>
                                        <th>Источник и качество</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {transfers.rows.map((x) => (
                                        <tr key={x.origin + '-' + x.destination}>
                                            <td data-label="Откуда">{stop(b, x.origin)}</td>
                                            <td data-label="Куда">{stop(b, x.destination)}</td>
                                            <td data-label="Время">{x.minutes} мин</td>
                                            <td data-label="Расстояние">
                                                {distanceLabel(x.meters, x.provenance?.quality !== 'verified')}
                                            </td>
                                            <td data-label="Источник и качество">
                                                {sourceLabel(x.provenance)}
                                                <small>
                                                    {x.dataset
                                                        ? 'Набор №' +
                                                          x.dataset +
                                                          ' · ' +
                                                          x.feature +
                                                          ' · ' +
                                                          (x.time_basis === 'gps'
                                                              ? 'измерение GPS'
                                                              : 'расчётное время') +
                                                          (x.starts ? ' · С ' + date(x.starts) : '')
                                                        : x.starts
                                                          ? 'С ' + date(x.starts) + ' · версия ' + x.version
                                                          : 'Исходные данные'}
                                                    {!x.provenance && ' · не проверено'}
                                                </small>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!b.transfers.length && <p>Перегоны между остановками не заданы.</p>}
                        {!!b.transfers.length && !roads.length && <p>Переезды не найдены.</p>}
                    </section>
                </>
            )}
        </>
    );
}

export function Schedules({ b, open }: { b: ScheduleBoard; open: Open }) {
    const [mode, setMode] = useState<'daily' | 'calendar' | 'source'>(
        !b.trips.length && !b.lines.length && b.network?.batches.length ? 'source' : 'daily',
    );
    const [code, setCode] = useState('');
    const [variant, setVariant] = useState('');
    const lines = orderedVariants(b.lines);
    const estimates = estimatedLines(b);
    const codes = [...new Set(lines.map((l) => l.code))];
    const currentCode = codes.includes(code) ? code : '';
    const variants = lines.filter((l) => !currentCode || l.code === currentCode);
    const currentVariant = variants.some((l) => String(l.id) === variant) ? variant : '';
    const selected = variants.filter((l) => !currentVariant || String(l.id) === currentVariant);
    const count = selected.reduce((total, l) => total + scheduledTrips(b.trips, l.id).length, 0);
    return (
        <>
            <div className="row between heading">
                <h1>Расписания маршрутов</h1>
                <div className="row">
                    <button onClick={() => window.print()}>
                        <Printer /> Печать
                    </button>
                    {mode === 'daily' && can(b, 'dispatcher') && (
                        <button
                            className="primary"
                            disabled={!selected.length}
                            onClick={() =>
                                addTrip(
                                    { lines: selected, stops: b.stops },
                                    open,
                                    selected.length === 1 ? selected[0].id : undefined,
                                )
                            }
                        >
                            <Plus /> Рейс
                        </button>
                    )}
                </div>
            </div>
            <div className="subtabs no-print">
                <button aria-pressed={mode === 'daily'} onClick={() => setMode('daily')}>
                    По дате
                </button>
                <button aria-pressed={mode === 'calendar'} onClick={() => setMode('calendar')}>
                    Календарные шаблоны
                </button>
                {!!b.network?.batches.length && (
                    <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
                        Отправления из источников
                    </button>
                )}
            </div>
            {mode === 'source' ? (
                <Imports b={b} open={open} readOnly />
            ) : mode === 'calendar' ? (
                <Timetable b={b} open={open} options={lines.map((l) => [l.id, variantLabel(b, l, true)])} />
            ) : (
                <>
                    <section className="panel">
                        <div className="row between">
                            <h2>
                                {date(b.date)} · {b.depot}
                            </h2>
                            <div className="schedule-filters no-print">
                                <select
                                    aria-label="Маршрут"
                                    value={currentCode}
                                    onChange={(e) => {
                                        setCode(e.target.value);
                                        setVariant('');
                                    }}
                                >
                                    <option value="">Все маршруты</option>
                                    {codes.map((c) => (
                                        <option key={c} value={c}>
                                            №{c}
                                        </option>
                                    ))}
                                </select>
                                <select
                                    aria-label="Направление"
                                    value={currentVariant}
                                    onChange={(e) => setVariant(e.target.value)}
                                >
                                    <option value="">Все направления</option>
                                    {variants.map((l) => (
                                        <option key={l.id} value={l.id}>
                                            {variantLabel(b, l)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        <p>
                            {quantity(selected.length, ['направление', 'направления', 'направлений'])} ·{' '}
                            {quantity(count, ['рейс', 'рейса', 'рейсов'])}. Время после полуночи относится к следующим
                            календарным суткам (24:00 и далее).
                        </p>
                    </section>
                    {selected.map((l) => {
                        const trips = scheduledTrips(b.trips, l.id);
                        return (
                            <section className="panel" key={l.id}>
                                <div className="row between">
                                    <h2>{variantLabel(b, l)}</h2>
                                    <span>
                                        {quantity(trips.length, ['рейс', 'рейса', 'рейсов'])} ·{' '}
                                        {trips.some((t) => t.edition_id) ? 'Базовый путь ' : ''}
                                        {distanceLabel(l.meters, estimates.has(l.id))}
                                    </span>
                                </div>
                                <p>{l.path.map((id) => stop(b, id)).join(' → ')}</p>
                                {trips.length ? (
                                    <div className="scroll">
                                        <table>
                                            <thead>
                                                <tr>
                                                    <th>Рейс</th>
                                                    <th>Отправление по плану</th>
                                                    <th>Прибытие по плану</th>
                                                    <th>Время в пути</th>
                                                    <th>Автобус</th>
                                                    <th>Состояние</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {trips.map((t) => (
                                                    <tr key={t.id}>
                                                        <td data-label="Рейс">
                                                            <b>{t.label}</b>
                                                            <TripPath b={b} t={t} />
                                                        </td>
                                                        <td data-label="Отправление">{clock(t.start_min)}</td>
                                                        <td data-label="Прибытие">{clock(t.end_min)}</td>
                                                        <td data-label="Время в пути">{t.end_min - t.start_min} мин</td>
                                                        <td data-label="Автобус">{bus(b, t.crew_id)}</td>
                                                        <td data-label="Состояние">{status(b, t)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                ) : (
                                    <p>На выбранную дату рейсы не запланированы.</p>
                                )}
                            </section>
                        );
                    })}
                    {!selected.length && (
                        <section className="panel">
                            <p>Для составления расписания добавь маршрут в реестр.</p>
                        </section>
                    )}
                </>
            )}
        </>
    );
}
