import { useCallback, useState, useEffect, useRef, useLayoutEffect } from 'react';
import { Upload, Download } from 'lucide-react';
import { api, date, request, type Board, type Tools } from './model';
import {
    uploadParts,
    layers,
    readBundle,
    exportSet,
    type UploadStatus,
    type Bundle,
    type Feature,
    type Layer,
    type Manifest,
} from './datasetFiles';
import { RouteShape, type Shape } from './Geography';
import { usePage } from '../components/Registry';

const states = {
    loaded: 'Загружен',
    checked: 'Проверен',
    approved: 'Утверждён',
    active: 'Опубликован',
    archived: 'Архивный',
    rejected: 'Отклонён',
};
type Status = keyof typeof states;
export type Dataset = {
    id: number;
    manifest: Manifest;
    state: Status;
    periods?: { starts: string; ends: string }[];
    count: number;
    checksum: string;
    validation?: { at: string; issues: { id: string; problem: string }[] } | null;
    history: { state: Status; coverage?: string | null; actor: number; at: string }[];
};
export type MapInspection = { data: Preview | null; submit: (pack: Bundle) => void };
type MapLink = { onPreview?: (inspection?: MapInspection) => void };
type Diff = { id: string; before: Feature | null; after: Feature | null };
type Preview = Bundle & { against: number | null; changes: Diff[] };
const kindOf = (row: Diff) => (!row.before ? 'Добавлены' : !row.after ? 'Удалены' : 'Изменены');

function featureSummary(f: Feature | null) {
    if (!f) return '—';
    const { geometry, ...other } = f;
    const shape = geometry as Shape | undefined;
    return (
        <>
            <span>
                {[
                    other.direction,
                    other.reason,
                    other.label,
                    typeof other.meters === 'number' ? other.meters + ' м' : '',
                    typeof other.seconds === 'number' ? other.seconds + ' с' : '',
                    typeof other.line === 'number' ? 'Направление №' + other.line : '',
                ]
                    .filter((x) => typeof x === 'string' && x.length > 0)
                    .join(' · ') || f.id}
            </span>
            {shape?.type === 'LineString' &&
                Array.isArray(shape.coordinates) &&
                shape.coordinates.length >= 2 &&
                shape.coordinates.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) && (
                    <RouteShape shape={shape} />
                )}
            <details>
                <summary>Реквизиты</summary>
                <pre>{JSON.stringify(f, null, 2)}</pre>
            </details>
        </>
    );
}

function Changes({ rows }: { rows: Diff[] }) {
    const [scope, setScope] = useState('');
    const [q, setQ] = useState('');
    const page = usePage(
        rows.filter((x) => (!scope || kindOf(x) === scope) && x.id.toLowerCase().includes(q.toLowerCase())),
        scope + '|' + q,
        10,
    );
    return (
        <div className="geo-changes">
            <div className="row">
                <select aria-label="Вид изменений" value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">Все изменения · {rows.length}</option>
                    {['Добавлены', 'Изменены', 'Удалены'].map((k) => (
                        <option key={k} value={k}>
                            {k} · {rows.filter((x) => kindOf(x) === k).length}
                        </option>
                    ))}
                </select>
                <input
                    aria-label="Код объекта"
                    placeholder="Код объекта"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                />
            </div>
            {!!page.rows.length && (
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Объект</th>
                                <th>Было</th>
                                <th>Стало</th>
                            </tr>
                        </thead>
                        <tbody>
                            {page.rows.map((x) => (
                                <tr key={x.id}>
                                    <td>
                                        {x.id}
                                        <small>{kindOf(x)}</small>
                                    </td>
                                    <td>{featureSummary(x.before)}</td>
                                    <td>{featureSummary(x.after)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {page.navigation}
        </div>
    );
}

function Inspection({
    b,
    open,
    item,
    draft,
    onPreview,
}: Tools & MapLink & { item: Dataset; draft: (pack: Bundle) => void }) {
    const [against, setAgainst] = useState('');
    const [attempt, retry] = useState(0);
    const [state, show] = useState<{ requestKey?: string; data?: Preview; error?: string }>({});
    const m = item.manifest;
    const peers = (b.datasets ?? []).filter((x) => x.manifest.kind === m.kind && x.id !== item.id);
    const reference =
        (peers.some((p) => String(p.id) === against) && against) ||
        String(
            peers.find((x) => x.periods?.some((p) => p.starts <= m.starts && m.starts <= p.ends))?.id ??
                peers.find((x) => x.state === 'archived')?.id ??
                peers[0]?.id ??
                '',
        );
    const requestKey = api + '/' + b.id + '/datasets/' + item.id + (reference ? '?against=' + reference : '');
    useEffect(() => {
        let live = true;
        const controller = new AbortController();
        show({ requestKey });
        request<Preview>(requestKey, undefined, controller.signal)
            .then((data) => {
                if (live) show({ data, requestKey });
            })
            .catch((e) => {
                if (live) show({ error: e.message, requestKey });
            });
        return () => {
            live = false;
            controller.abort();
        };
    }, [requestKey, attempt]);
    const data = state.requestKey === requestKey ? state.data : undefined;
    const problem = state.requestKey === requestKey ? state.error : undefined;
    useLayoutEffect(() => {
        if (m.kind === 'schedules' || !onPreview || problem) return;
        onPreview({ data: data ?? null, submit: draft });
        return () => onPreview(undefined);
    }, [data, draft, m.kind, onPreview, problem]);
    const perform = (action: string, title: string) => (
        <button
            type="button"
            className={action === 'activate' ? 'primary' : ''}
            onClick={() =>
                open(
                    title,
                    { type: 'dataset', change: { action, id: item.id } },
                    [],
                    layers[m.kind] +
                        ' · ' +
                        m.version +
                        (action === 'activate' || action === 'restore'
                            ? ' — заменит данные слоя только в период с ' +
                              date(m.starts) +
                              ' по ' +
                              date(m.ends) +
                              '. Утверждённые планы сохранятся.'
                            : ''),
                )
            }
        >
            {title}
        </button>
    );
    const admin = b.role === 'admin';
    const issues = item.validation?.issues ?? [];
    return (
        <section tabIndex={-1} className="panel geo-inspection">
            <div className="row between">
                <h2>
                    {m.version} · {states[item.state]}
                </h2>
                <small>Объектов · {item.count}</small>
            </div>
            <p>
                {m.source} · получено {date(m.retrieved)} ·{' '}
                {m.quality === 'verified' ? 'Проверено по источнику' : 'Оценка'}
            </p>
            <p>
                {date(m.starts)} — {date(m.ends)} · {m.license}
            </p>
            {item.periods?.map((p) => (
                <p key={p.starts}>
                    Действует с {date(p.starts)} по {date(p.ends)}{' '}
                    {p.starts <= b.date && b.date <= p.ends ? '· на дату смены' : ''}
                </p>
            ))}
            <details>
                <summary>Манифест и история</summary>
                <p>SHA-256 · {item.checksum}</p>
                <pre>{JSON.stringify(m, null, 2)}</pre>
                {item.history.map((h, i) => (
                    <p key={i}>
                        {new Date(h.at).toLocaleString('ru')} · {states[h.state]} · сотрудник №{h.actor}{' '}
                        {h.coverage && <small>{h.coverage}</small>}
                    </p>
                ))}
            </details>
            {item.validation && (
                <p role="status">
                    {issues.length ? 'Замечаний при проверке — ' + issues.length : 'Проверка пройдена'} ·{' '}
                    {new Date(item.validation.at).toLocaleString('ru')}
                </p>
            )}
            {issues.slice(0, 20).map((i) => (
                <p className="error" key={i.id}>
                    {i.id} · {i.problem}
                </p>
            ))}
            <div className="row">
                {['loaded', 'checked'].includes(item.state) && perform('check', 'Проверить')}
                {admin && item.state === 'checked' && !issues.length && perform('approve', 'Утвердить')}
                {admin &&
                    ['checked', 'approved'].includes(item.state) &&
                    !issues.length &&
                    perform('activate', item.state === 'checked' ? 'Утвердить и активировать' : 'Активировать')}
                {admin && item.state === 'archived' && perform('restore', 'Восстановить версию')}
                {admin && item.state === 'active' && perform('archive', 'Архивировать набор')}
                {admin && ['loaded', 'checked', 'approved'].includes(item.state) && perform('reject', 'Отклонить')}
            </div>
            <div className="row between">
                <h3>Сравнение версий</h3>
                <select aria-label="Сравнить с версией" value={reference} onChange={(e) => setAgainst(e.target.value)}>
                    {!peers.length && <option value="">Первая версия</option>}
                    {peers.map((p) => (
                        <option key={p.id} value={p.id}>
                            {p.manifest.version} · {states[p.state]}
                        </option>
                    ))}
                </select>
            </div>
            {problem && (
                <div role="alert">
                    <p>{problem}</p>
                    <button
                        type="button"
                        onClick={(e) => {
                            e.currentTarget.closest<HTMLElement>('.geo-inspection')?.focus({ preventScroll: true });
                            retry((n) => n + 1);
                        }}
                    >
                        Повторить загрузку объектов
                    </button>
                </div>
            )}
            {!data && !problem && <p role="status">Загрузка объектов…</p>}
            {data && (
                <>
                    <Changes
                        key={reference}
                        rows={
                            data.against === item.id
                                ? data.features.map((after) => ({ id: after.id, before: null, after }))
                                : data.changes
                        }
                    />
                    <div className="row">
                        <strong>Выгрузить версию</strong>
                        {(['json', 'geojson', 'csv'] as const).map((f) => (
                            <button key={f} onClick={() => exportSet(data, f)}>
                                <Download />
                                {f === 'geojson' ? 'GeoJSON' : f.toUpperCase()}
                            </button>
                        ))}
                    </div>
                </>
            )}
        </section>
    );
}

export function UploadPanel({
    upload: { bundle, total, received },
    busy,
    assemble,
    open,
}: {
    upload: NonNullable<Board['uploads']>[number];
    busy: boolean;
    assemble: (bundle: string, label: string) => void;
    open: Tools['open'];
}) {
    return (
        <section className="panel">
            <h2>
                Пакет {bundle.slice(0, 12)} · принято {received} из {total}
            </h2>
            {!busy && received < total && <p>Выбери исходный файл повторно для передачи недостающих частей.</p>}
            <div className="row">
                {received === total && (
                    <button disabled={busy} onClick={() => assemble(bundle, bundle.slice(0, 12))}>
                        Собрать версию
                    </button>
                )}
                <button
                    disabled={busy}
                    onClick={() =>
                        open(
                            'Отказаться от пакета',
                            { type: 'dataset', change: { action: 'discard', bundle } },
                            [],
                            'Удалить несобранные части пакета ' + bundle.slice(0, 12) + '?',
                        )
                    }
                >
                    Отказаться от пакета
                </button>
            </div>
        </section>
    );
}

export function Datasets({
    b,
    open,
    importSignal,
    initialLayer,
    onPreview,
}: Tools & MapLink & { initialLayer?: Layer }) {
    const active = useRef<AbortController | null>(null);
    const [uploads, setUploads] = useState(b.uploads ?? []);
    useLayoutEffect(() => () => active.current?.abort(), [importSignal]);
    function begin() {
        active.current?.abort();
        active.current = new AbortController();
        return importSignal ? AbortSignal.any([active.current.signal, importSignal]) : active.current.signal;
    }
    function assemble(bundle: string, label: string) {
        if (importSignal?.aborted) return;
        open(
            'Собрать версию',
            { type: 'dataset', change: { action: 'complete', bundle } },
            [],
            label + ' · При сборке проверяются все части и общая контрольная сумма. Публикация выполняется отдельно.',
        );
    }
    const [filter, choose] = useState<Layer | ''>(initialLayer ?? '');
    const [id, select] = useState<number>();
    const [error, warn] = useState('');
    const [pending, prepare] = useState<Bundle>();
    const draft = useCallback(
        (pack: Bundle) => {
            if (new TextEncoder().encode(JSON.stringify(pack)).length > 1400000) {
                prepare(pack);
                return;
            }
            open(
                'Загрузить уточнённую версию',
                { type: 'dataset', change: { action: 'import', ...pack } },
                [],
                pack.manifest.version + ' · Сохранится отдельная версия без активации.',
            );
        },
        [open],
    );
    const [progress, track] = useState('');
    async function upload(pack: Bundle) {
        const signal = begin();
        if (signal.aborted) return;
        warn('');
        track('Проверка контрольной суммы…');
        try {
            const bundle = await uploadParts(
                pack,
                async (part) => {
                    track('Загрузка части ' + part.part + ' из ' + part.total);
                    await request(
                        api + '/' + b.id + '/operations',
                        {
                            key: crypto.randomUUID(),
                            revision: b.revision,
                            command: { type: 'dataset', change: { action: 'upload', ...part } },
                        },
                        signal,
                    );
                },
                signal,
                {
                    inspect: (key) => request<UploadStatus>(api + '/' + b.id + '/uploads/' + key, undefined, signal),
                    progress: (key, total, received) =>
                        setUploads((rows) => {
                            const other = rows.filter((x) => x.bundle !== key);
                            return received ? [...other, { bundle: key, received, total }] : other;
                        }),
                },
            );
            if (signal.aborted) return;
            prepare(undefined);
            assemble(bundle, pack.manifest.version);
        } catch (e) {
            if (!signal.aborted) warn((e as Error).message);
        } finally {
            if (!signal.aborted) track('');
        }
    }
    const entries = (b.datasets ?? []).filter((x) => !filter || x.manifest.kind === filter);
    const current = entries.find((x) => x.id === id) ?? entries[0];
    async function read(file: File) {
        const signal = begin();
        if (signal.aborted) return;
        warn('');
        try {
            prepare(undefined);
            const pack = await readBundle(file, signal);
            if (signal.aborted) return;
            const m = pack.manifest;
            choose(m.kind);
            select(undefined);
            if (new TextEncoder().encode(JSON.stringify(pack)).length > 1400000) {
                prepare(pack);
                return;
            }
            open(
                'Загрузить версию',
                { type: 'dataset', change: { action: 'import', ...pack } },
                [],
                layers[m.kind] +
                    ' · ' +
                    m.version +
                    ' · ' +
                    m.source +
                    ' · объектов ' +
                    pack.features.length +
                    '. До активации данные не участвуют в расчёте.',
            );
        } catch (e) {
            if (!signal.aborted) warn(e instanceof SyntaxError ? 'Проверь структуру файла.' : (e as Error).message);
        }
    }
    return (
        <>
            <div className="dataset-toolbar">
                <div>
                    <h2>Версии геоданных</h2>
                    <small>JSON, GeoJSON или CSV с манифестом · до 24 МБ частями</small>
                </div>
                <label className="dataset-file">
                    <Upload />
                    Загрузить версию
                    <input
                        disabled={!!progress}
                        aria-label="Файл набора"
                        type="file"
                        accept=".json,.geojson,.csv"
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) void read(file);
                        }}
                    />
                </label>
            </div>

            {uploads.map((row) => (
                <UploadPanel key={row.bundle} upload={row} busy={!!progress} assemble={assemble} open={open} />
            ))}
            {pending && (
                <div className="panel">
                    <h2>
                        {pending.manifest.version} · {pending.features.length} объектов
                    </h2>
                    <p>{pending.manifest.source} · Части без сборки удаляются при следующей загрузке через сутки.</p>
                    <button disabled={!!progress} onClick={() => void upload(pending)}>
                        {progress || 'Передать пакет частями'}
                    </button>
                </div>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="geo-registry">
                <section className="panel version-index">
                    <h2>Версии наборов</h2>
                    <small>Утверждение и восстановление доступны администратору.</small>
                    <select
                        aria-label="Тип набора"
                        value={filter}
                        onChange={(e) => {
                            choose(e.target.value as Layer | '');
                            select(undefined);
                        }}
                    >
                        <option value="">Все слои</option>
                        {Object.entries(layers).map(([k, v]) => (
                            <option value={k} key={k}>
                                {v}
                            </option>
                        ))}
                    </select>
                    {!entries.length && <p>Нет загруженных версий.</p>}
                    {entries.map((x) => (
                        <button
                            className="geo-version"
                            key={x.id}
                            aria-pressed={x.id === current?.id}
                            onClick={() => {
                                select(x.id);
                            }}
                        >
                            <strong>{x.manifest.version}</strong>
                            <span>{layers[x.manifest.kind]}</span>
                            <small>
                                №{x.id} ·{' '}
                                {x.periods?.some((p) => p.starts <= b.date && b.date <= p.ends)
                                    ? 'Действует на дату смены'
                                    : states[x.state]}{' '}
                                · {date(x.manifest.starts)}
                            </small>
                        </button>
                    ))}
                </section>
                {current ? (
                    <Inspection
                        key={current.id + current.state}
                        b={b}
                        open={open}
                        item={current}
                        onPreview={onPreview}
                        draft={draft}
                    />
                ) : (
                    <div className="panel">
                        <h3>Первая версия слоя</h3>
                        <p>Выбери слой или загрузи файл для проверки.</p>
                        <details className="setup-guide" open>
                            <summary>Порядок ввода в действие</summary>
                            <p>
                                Сначала загрузи платформы с кодами, направлениями и координатами. Проверь замечания и
                                утверди версию.
                            </p>
                            <p>
                                Переезды, ворота и трассы ссылаются на коды платформ. При активации программа повторно
                                проверит связи и даты.
                            </p>
                            <p>
                                Трасса рейса проходит через обязательные остановки. Для холостого хода используются
                                отдельные направленные пути.
                            </p>
                        </details>
                    </div>
                )}
            </div>
        </>
    );
}
