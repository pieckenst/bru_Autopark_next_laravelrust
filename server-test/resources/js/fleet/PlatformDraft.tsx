import { api, request } from './model';
import type { Dataset } from './Datasets';
import { useState, useEffect } from 'react';
import { type Bundle, coordinate } from './datasetFiles';
import { type Backdrop, type XY, validStamp } from './MapLookup';

type Position = NonNullable<Backdrop['places']>[number];
type Choice = { stop: number; place: Position };
type Context = { edition?: number; date: string; line: number; direction: string };

export function platformDraft(context: Context, version: string, choices: Choice[]): Bundle {
    const nodes = new Set<string>();
    const stops = new Set<number>();
    if (!choices.length || !version.trim()) throw new Error('Укажи название версии и выбери платформу.');
    const features = choices.map(({ stop, place }) => {
        if (
            !Number.isSafeInteger(stop) ||
            stop <= 0 ||
            place.kind !== 'stop' ||
            !/^node\/[1-9]\d*$/.test(place.id) ||
            !validStamp(place.date) ||
            place.points.length !== 1 ||
            !coordinate(place.points[0])
        )
            throw new Error('Проверь исходный узел остановки.');
        if (!place.received || !validStamp(place.received + 'T00:00:00Z'))
            throw new Error('В реестре нет даты получения узла OSM.');
        if (nodes.has(place.id) || stops.has(stop))
            throw new Error('Одна позиция может соответствовать только одной остановке направления.');
        nodes.add(place.id);
        stops.add(stop);
        return {
            id: 'platform-' + context.line + '-' + stop,
            stop,
            direction: context.direction,
            geometry: { type: 'Point', coordinates: place.points[0] },
            observation: { id: place.id, at: place.date, received: place.received, name: place.name },
        };
    });
    const retrieved = features
        .map((x) => x.observation.received)
        .sort()
        .at(-1)!;
    return {
        manifest: {
            kind: 'stops',
            format: 1,
            version: version.trim(),
            source: '© OpenStreetMap contributors',
            license: 'ODbL 1.0',
            starts: context.date,
            ends: context.date,
            retrieved,
            quality: 'estimate',
            routing: { line: context.line },
        },
        features,
    };
}

type Binding = Choice & Context & { ordinal: number };
const slot = (x: Binding) => [x.line, x.edition ?? 0, x.ordinal].join('-');

export function mergePlatforms(depot: number, day: string, version: string, picks: Binding[], base?: Bundle): Bundle {
    if (!Number.isSafeInteger(depot) || depot <= 0 || !picks.length) throw Error('Выбери позиции парка.');
    if (
        base &&
        (!base.checksum ||
            base.manifest.kind !== 'stops' ||
            base.manifest.starts > day ||
            base.manifest.ends < day ||
            base.manifest.version === version.trim())
    )
        throw Error('Проверь исходную версию, период и название нового набора.');
    const original = base?.features ?? [];
    const keys = new Set(original.map((x) => x.id));
    const slots = new Set(original.map((x) => [x.line, x.edition ?? 0, x.ordinal].join('-')));
    const nodes = new Set<string>();
    const additions = picks.map((x) => {
        if (x.date !== day || !Number.isSafeInteger(x.ordinal) || x.ordinal < 1)
            throw Error('Проверь смену и порядок остановок.');
        const position = platformDraft(x, version, [x]).features[0];
        const id = position.id + '-' + (x.edition ?? 0) + '-' + x.ordinal;
        if (slots.has(slot(x)) || keys.has(id) || keys.has(position.id))
            throw Error('Позиция уже занята. Проверь ' + x.direction + ' · ' + x.ordinal + '.');
        if (nodes.has(x.place.id)) throw Error('Узел ' + x.place.id + ' выбран повторно. Проверь сторону посадки.');
        keys.add(id);
        slots.add(slot(x));
        nodes.add(x.place.id);
        return { ...position, id, line: x.line, ordinal: x.ordinal, ...(x.edition ? { edition: x.edition } : {}) };
    });
    const { manifest } = platformDraft(picks[0], version, [picks[0]]);
    const parent = base?.manifest;
    const dates = picks.map((x) => x.place.received!);
    if (parent) dates.push(parent.retrieved);
    return {
        manifest: {
            ...manifest,
            retrieved: dates.sort().at(-1)!,
            source: [...new Set([parent?.source, manifest.source].filter(Boolean))].join(' · '),
            license: [...new Set([parent?.license, manifest.license].filter(Boolean))].join(' · '),
            ...(base ? { parent: { version: base.manifest.version, checksum: base.checksum } } : {}),
            routing: { platform_merge: 1, depot },
        },
        features: [...original, ...additions],
    };
}

export function usePlatformSelection() {
    const [picks, set] = useState<Binding[]>([]);
    const [version, rename] = useState('');
    return { picks, set, version, rename };
}

export function activePlatforms(sets: Dataset[], day: string) {
    return sets.find(
        (s) =>
            s.manifest.kind === 'stops' &&
            s.state === 'active' &&
            s.periods?.some((p) => p.starts <= day && day <= p.ends),
    );
}

export function PlatformDraft({
    context,
    path,
    names,
    candidates,
    zoom,
    disabled,
    save,
    selection,
    base,
    shift,
    depot,
}: {
    context: Context;
    path: number[];
    names: Map<number, string>;
    candidates: Position[][];
    zoom: (point: XY) => void;
    disabled: boolean;
    save: (pack: Bundle) => void;
    selection?: ReturnType<typeof usePlatformSelection>;
    base?: Dataset;
    shift?: number;
    depot?: number;
}) {
    const local = usePlatformSelection();
    const { picks, set, version, rename } = selection ?? local;
    const [attempt, retry] = useState(0);
    const [loaded, show] = useState<{ url: string; pack?: Bundle; error?: string }>();
    const url = base && picks.length ? api + '/' + shift + '/datasets/' + base.id : undefined;
    useEffect(() => {
        if (!url) return;
        const c = new AbortController();
        request<Bundle>(url, undefined, c.signal)
            .then((pack) => {
                if (!c.signal.aborted) show({ url, pack });
            })
            .catch((e) => {
                if (!c.signal.aborted) show({ url, error: e.message });
            });
        return () => c.abort();
    }, [url, attempt]);
    const options = path.flatMap((stop, i) => {
        const positions = (candidates[i] ?? []).filter((p) => /^node\/[1-9]\d*$/.test(p.id));
        if (!positions.length) return [];
        const selected = picks.find(
            (x) => x.line === context.line && x.edition === context.edition && x.ordinal === i + 1,
        );
        return [{ stop, i, positions, selected }];
    });
    if (!options.length && !picks.length) return null;
    const source = loaded?.url === url ? loaded : undefined;
    let pack: Bundle | undefined;
    let conflict = '';
    if (picks.length && (!base || source?.pack)) {
        try {
            if (base && (source?.pack?.checksum !== base.checksum || source?.pack?.features.length !== base.count))
                throw Error('Изменилась базовая версия. Обнови смену.');
            pack = mergePlatforms(depot ?? 0, context.date, version.trim() || '…', picks, source?.pack);
        } catch (e) {
            conflict = (e as Error).message;
        }
    }
    function remove(x: Binding) {
        set((prev) => prev.filter((item) => item !== x));
    }
    return (
        <details className="platform-draft">
            <summary>Сверить платформы · выбрано {picks.length}</summary>
            <p>
                Проверь сторону посадки. Для встречной платформы выбери другое направление на карте. Выбор сохраняется
                на эту смену.
            </p>
            <div className="position-options">
                {options.map(({ stop, i, positions, selected }) => (
                    <label key={i}>
                        {i + 1}. {names.get(stop)}
                        <select
                            disabled={disabled}
                            value={selected?.place.id ?? ''}
                            onChange={(e) => {
                                const place = positions.find((p) => p.id === e.target.value);
                                if (selected) remove(selected);
                                if (place) {
                                    set((prev) => [...prev, { ...context, ordinal: i + 1, stop, place }]);
                                    zoom(place.points[0]);
                                }
                            }}
                        >
                            <option value="">Не связывать</option>
                            {positions.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.id} · {p.points[0].join(', ')} · снимок {p.date.slice(0, 10)} · получено{' '}
                                    {p.received ?? 'не указано'}
                                </option>
                            ))}
                        </select>
                    </label>
                ))}
            </div>
            {!!picks.length && (
                <>
                    <p>
                        {base
                            ? 'Основа · ' + base.manifest.version + ' · ' + base.manifest.source
                            : 'На дату смены нет опубликованной основы'}{' '}
                        · {context.date}
                    </p>
                    {base?.manifest.quality === 'verified' && (
                        <p>Оценочный набор нельзя активировать поверх проверенной версии.</p>
                    )}
                    <div className="platform-changes">
                        {picks.map((x) => (
                            <div key={slot(x)}>
                                <span>
                                    {x.direction} · {x.ordinal}. {names.get(x.stop)}
                                    <small>
                                        {x.place.id} · {x.place.points[0].join(', ')} · снимок{' '}
                                        {x.place.date.slice(0, 10)} · принято {x.place.received ?? 'неизвестно'}
                                    </small>
                                </span>
                                <button type="button" onClick={() => remove(x)}>
                                    Убрать
                                </button>
                            </div>
                        ))}
                    </div>
                    <label>
                        Название версии платформ
                        <input value={version} maxLength={70} onChange={(e) => rename(e.target.value)} />
                    </label>
                    {url && !source && <p role="status">Загрузка действующей сети…</p>}
                    {source?.error && (
                        <p role="alert">
                            {source.error}{' '}
                            <button
                                type="button"
                                onClick={() => {
                                    show(undefined);
                                    retry((n) => n + 1);
                                }}
                            >
                                Повторить загрузку основы
                            </button>
                        </p>
                    )}
                    {conflict && <p role="alert">{conflict}</p>}
                    {pack && (
                        <p role="status">
                            Сохранено без изменений · {base?.count ?? 0}. Добавится · {picks.length}. Удалений нет.
                            Качество оценочное.
                        </p>
                    )}
                    <button
                        type="button"
                        disabled={disabled || !pack || !version.trim()}
                        onClick={() => {
                            if (pack) save(pack);
                        }}
                    >
                        Подготовить черновик
                    </button>
                </>
            )}
        </details>
    );
}
