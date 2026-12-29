import { nameKey, validGraph, type BusGraph } from './routeTrace';
import { useMemo, useState } from 'react';
import { coordinate } from './datasetFiles';
import { RegistrySearch, usePage } from '../components/Registry';

export type XY = [number, number];
type Place = {
    id: string;
    kind: 'stop' | 'building' | 'street';
    received?: string;
    name: string;
    date: string;
    points: XY[];
};
type External = { id: number; name: string; date: string; ref: string; segments: XY[][]; gaps: number };
type Link = {
    start: number;
    end: number;
    purpose: string;
    reason?: string;
    points?: XY[];
    meters?: number;
    seconds?: number;
};
type Routing = {
    nodes: Record<string, XY>;
    labels: Record<string, string>;
    objects: Record<string, string>;
    graph: string;
    profile: { speed_kmh: number };
    links: Link[];
};
export type Backdrop = {
    timestamp: string;
    additional_dates?: string[];
    roads: [string, string, XY[]][];
    places?: Place[];
    routes?: External[];
    routing?: Routing;
    passenger?: BusGraph;
};
export type Overlay = { label: string; segments: XY[][]; path?: boolean };
const nonblank = (s: unknown) => typeof s === 'string' && !!s.trim();
export function validStamp(s: string) {
    return (
        typeof s === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s) &&
        Number.isFinite(Date.parse(s)) &&
        new Date(s).toISOString().replace('.000Z', 'Z') === s
    );
}
const path = (a: XY[]) => Array.isArray(a) && a.length >= 2 && a.every(coordinate);
const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const same = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1];
export function validContext({ places, routes, routing: r, additional_dates: dates, passenger }: Backdrop) {
    if (
        passenger !== undefined &&
        (!validGraph(passenger) ||
            !Array.isArray(passenger.dates) ||
            !passenger.dates.length ||
            !passenger.dates.every(validStamp))
    )
        return false;
    if (dates !== undefined && (!Array.isArray(dates) || !dates.every(validStamp))) return false;
    if (
        places !== undefined &&
        (!Array.isArray(places) ||
            !places.every(
                (p) =>
                    p &&
                    nonblank(p.id) &&
                    nonblank(p.name) &&
                    validStamp(p.date) &&
                    ['building', 'stop'].includes(p.kind) &&
                    Array.isArray(p.points) &&
                    p.points.length > 0 &&
                    p.points.every(coordinate),
            ))
    )
        return false;
    if (
        routes !== undefined &&
        (!Array.isArray(routes) ||
            !routes.every(
                (x) =>
                    x &&
                    positive(x.id) &&
                    nonblank(x.ref) &&
                    nonblank(x.name) &&
                    validStamp(x.date) &&
                    Number.isSafeInteger(x.gaps) &&
                    x.gaps >= 0 &&
                    Array.isArray(x.segments) &&
                    x.segments.length > x.gaps &&
                    x.segments.every(path),
            ))
    )
        return false;
    if (r === undefined) return true;
    if (
        !r ||
        !validStamp(r.graph) ||
        !r.nodes ||
        !r.labels ||
        !r.objects ||
        typeof r.objects !== 'object' ||
        typeof r.labels !== 'object' ||
        typeof r.nodes !== 'object' ||
        Array.isArray(r.nodes) ||
        Array.isArray(r.labels) ||
        Array.isArray(r.objects) ||
        !Object.entries(r.objects).every(
            ([id, obj]) => r.nodes[id] && r.labels[id] && typeof obj === 'string' && /^(way|node)\/\d+$/.test(obj),
        ) ||
        !Number.isFinite(r.profile?.speed_kmh) ||
        r.profile.speed_kmh <= 0 ||
        !Array.isArray(r.links) ||
        !Object.values(r.labels).every(nonblank) ||
        !Object.entries(r.nodes).every(([id, p]) => positive(+id) && String(+id) === id && coordinate(p))
    )
        return false;
    const seen = new Set<string>();
    return r.links.every((x) => {
        if (
            !x ||
            !positive(x.start) ||
            !positive(x.end) ||
            x.start === x.end ||
            !r.nodes[x.start] ||
            !r.nodes[x.end] ||
            !['dispatch', 'return', 'transfer'].includes(x.purpose)
        )
            return false;
        const key = x.start + '-' + x.end;
        if (seen.has(key)) return false;
        seen.add(key);
        return x.reason !== undefined
            ? nonblank(x.reason) && x.points === undefined && x.meters === undefined && x.seconds === undefined
            : !!x.points &&
                  path(x.points) &&
                  positive(x.meters) &&
                  positive(x.seconds) &&
                  same(x.points[0], r.nodes[x.start]) &&
                  same(x.points[x.points.length - 1], r.nodes[x.end]);
    });
}
export function stopCandidates(layer: Backdrop, names: string[]) {
    const byName = new Map<string, Place[]>();
    for (const p of layer.places ?? []) {
        if (p.kind !== 'stop' || p.points.length !== 1) continue;
        for (const alias of new Set(p.name.split(' · ').map(nameKey).filter(Boolean))) {
            const values = byName.get(alias) ?? [];
            values.push(p);
            byName.set(alias, values);
        }
    }
    return names.map((n) => byName.get(nameKey(n)) ?? []);
}

export function lookup(layer: Backdrop, q: string) {
    const key = nameKey(q);
    if (!key) return [];
    const words = key.split(' ');
    const matches = (s: string) => {
        const normalized = nameKey(s);
        return words.every((w) => (/^\d+$/.test(w) ? normalized.split(' ').includes(w) : normalized.includes(w)));
    };
    const places = (layer.places ?? []).filter((p) => matches(p.name));
    const streets = new Map<string, XY[][]>();
    for (const [, name, points] of layer.roads)
        if (name && matches(name)) {
            const parts = streets.get(name) ?? [];
            parts.push(points);
            streets.set(name, parts);
        }
    return [
        ...places.map((p) => ({ id: p.id, name: p.name, segments: [p.points], date: p.date, kind: p.kind })),
        ...Array.from(streets, ([name, segments]) => ({
            id: 'street/' + name,
            name,
            segments,
            date: layer.timestamp,
            kind: 'street' as const,
        })),
    ];
}
export function directed(r: Routing, a: string, b: string) {
    return r.links.find((x) => String(x.start) === a && String(x.end) === b);
}
const coordLabel = ([x, y]: XY) => x + ', ' + y;
const kindName = { stop: 'Остановка', building: 'Здание', street: 'Улица' };
export function pathIssue(reason?: string) {
    switch (reason) {
        case 'barrier_cut':
            return 'Проезд ограничен барьером. Проверь ворота и разрешение на въезд.';
        case 'directed_cut':
            return 'Связь есть только без учёта направления. Проверь односторонние дороги.';
        case 'check_turns_and_approaches':
            return 'Проверь ограничения поворотов и сторону подхода к платформе.';
        case 'disconnected_filtered_graph':
            return 'Нет связности в доступном графе. Проверь границы выгрузки и ограничения автобуса.';
        default:
            return 'Допустимый путь не найден.';
    }
}

export function MapLookup({
    layer,
    stops,
    display,
}: {
    layer: Backdrop;
    stops: string[];
    display: (v?: Overlay) => void;
}) {
    const [mode, show] = useState(''),
        [q, search] = useState(''),
        [external, select] = useState(''),
        [start, from] = useState(''),
        [end, to] = useState('');
    const hits = useMemo(() => lookup(layer, q), [layer, q]);
    const pages = usePage(hits, q, 4);
    const [selectedHit, pick] = useState('');
    const ref = layer.routes?.find((x) => String(x.id) === external);
    const r = layer.routing;
    const nodeLabel = (id: string) => {
        const name = layer.places?.find((p) => p.id === 'node/' + id)?.name.split(' · ')[0];
        const gate = r?.labels[id];
        const out = r?.links.some((x) => x.start === +id && x.purpose === 'dispatch');
        const inbound = r?.links.some((x) => x.end === +id && x.purpose === 'return');
        return [gate, name, gate && out ? 'выезд' : undefined, gate && inbound ? 'въезд' : undefined, 'узел ' + id]
            .filter(Boolean)
            .join(' · ');
    };
    const link = r && directed(r, start, end);
    function trip(a: string, b: string) {
        from(a);
        to(b);
        const route = r && directed(r, a, b);
        const points = r ? [a, b].filter((id) => id && r.nodes[id]).map((id) => [r.nodes[id]]) : [];
        display(
            route?.points
                ? { label: 'Расчётный переезд', segments: [route.points], path: true }
                : points.length
                  ? { label: 'Позиция в графе', segments: points }
                  : undefined,
        );
    }
    function change(next: string) {
        show(next === mode ? '' : next);
        display();
        pick('');
        select('');
        from('');
        to('');
        search('');
    }
    const nodes =
        r &&
        Object.keys(r.nodes).map((id) => (
            <option key={id} value={id}>
                {nodeLabel(id)}
            </option>
        ));
    return (
        <div className="map-lookup">
            <div className="row">
                <button aria-pressed={mode === 'find'} onClick={() => change('find')}>
                    Поиск на карте
                </button>
                {!!layer.routes?.length && (
                    <button aria-pressed={mode === 'bus'} onClick={() => change('bus')}>
                        Линии OSM
                    </button>
                )}
                {r && (
                    <button aria-pressed={mode === 'trip'} onClick={() => change('trip')}>
                        Расстояние по дорогам
                    </button>
                )}
            </div>
            {mode === 'find' && (
                <>
                    <div className="row">
                        {!!stops.length && (
                            <select
                                aria-label="Найти остановку направления"
                                value={stops.includes(q) ? q : ''}
                                onChange={(e) => {
                                    display();
                                    pick('');
                                    search(e.target.value);
                                }}
                            >
                                <option value="">Остановка направления</option>
                                {stops.map((n, i) => (
                                    <option key={i} value={n}>
                                        {i + 1}. {n}
                                    </option>
                                ))}
                            </select>
                        )}
                        <RegistrySearch
                            label="Остановка, улица или здание"
                            value={q}
                            set={(s) => {
                                display();
                                pick('');
                                search(s);
                            }}
                        />
                    </div>
                    <small role="status">
                        {q
                            ? 'Найдено в локальной выборке OSM · ' + hits.length
                            : 'Введи название или выбери остановку направления.'}{' '}
                        Совпадение названия требует сверки стороны дороги и направления.
                    </small>
                    <div className="map-hits">
                        {pages.rows.map((p) => {
                            const xy = p.segments[0];
                            const node = p.id.split('/')[1];
                            const access = p.id.startsWith('node/') && r?.nodes[node] && same(r.nodes[node], xy[0]);
                            const gates =
                                p.kind === 'building' && r
                                    ? Object.entries(r.objects).filter(([, obj]) => p.id === obj)
                                    : [];
                            return (
                                <div key={p.id}>
                                    <button
                                        aria-pressed={selectedHit === p.id}
                                        onClick={() => {
                                            pick(p.id);
                                            display({ label: p.name, segments: p.segments });
                                        }}
                                    >
                                        {p.name}
                                        <small>
                                            {kindName[p.kind]} · {p.date.slice(0, 10)}
                                            {p.kind !== 'street' && ' · ' + p.id} ·{' '}
                                            {xy.length === 1
                                                ? 'WGS84 ' + coordLabel(xy[0])
                                                : 'Контур без точки посадки'}
                                        </small>
                                    </button>
                                    {gates.map(([id]) => (
                                        <button
                                            key={id}
                                            onClick={() => {
                                                show('trip');
                                                trip(id, '');
                                            }}
                                        >
                                            {nodeLabel(id)}
                                        </button>
                                    ))}
                                    {access && (
                                        <button
                                            onClick={() => {
                                                show('trip');
                                                trip(node, '');
                                            }}
                                        >
                                            Отсюда
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {pages.navigation}
                </>
            )}
            {mode === 'bus' && (
                <>
                    <select
                        aria-label="Автобусная линия OSM для сверки"
                        value={external}
                        onChange={(e) => {
                            const x = layer.routes?.find((o) => String(o.id) === e.target.value);
                            select(e.target.value);
                            display(x ? { label: x.name, segments: x.segments } : undefined);
                        }}
                    >
                        <option value="">Выбери внешнюю линию для сверки</option>
                        {layer.routes?.map((x) => (
                            <option key={x.id} value={x.id}>
                                {x.name}
                            </option>
                        ))}
                    </select>
                    <p role="status">
                        Оранжевым показаны участки OSM для сверки. Конечные и порядок остановок могут отличаться от
                        рейса парка.{' '}
                        {ref && (
                            <>
                                Отношение {ref.id} · {ref.date.slice(0, 10)} · разрывов {ref.gaps}.
                            </>
                        )}
                    </p>
                </>
            )}
            {mode === 'trip' && r && (
                <>
                    <div className="row">
                        <label>
                            Откуда
                            <select aria-label="Откуда" value={start} onChange={(e) => trip(e.target.value, end)}>
                                <option value="">Узел отправления</option>
                                {nodes}
                            </select>
                        </label>
                        <button onClick={() => trip(end, start)}>Обратно</button>
                        <label>
                            Куда
                            <select aria-label="Куда" value={end} onChange={(e) => trip(start, e.target.value)}>
                                <option value="">Узел прибытия</option>
                                {nodes}
                            </select>
                        </label>
                    </div>
                    <p role="status">
                        {!start || !end ? (
                            'Выбери две привязанные к дороге позиции.'
                        ) : start === end ? (
                            'Нужны разные позиции.'
                        ) : !link ? (
                            'Эта направленная пара не рассчитана.'
                        ) : link.points ? (
                            <strong>
                                ≈ {link.meters} м · {link.seconds} с по модели ·{' '}
                                {link.purpose === 'dispatch'
                                    ? 'подача'
                                    : link.purpose === 'return'
                                      ? 'возврат'
                                      : 'холостой переезд'}
                            </strong>
                        ) : (
                            pathIssue(link.reason)
                        )}
                    </p>
                    <small>
                        {start && 'Откуда · ' + coordLabel(r.nodes[start]) + ' '}
                        {end && 'Куда · ' + coordLabel(r.nodes[end])}
                    </small>
                    <small>
                        Граф OSM · {r.graph.slice(0, 10)} · автобус · {r.profile.speed_kmh} км/ч по модели. Точки
                        доступа, ворота и проезд требуют проверки. В назначения результат не записывается.
                    </small>
                </>
            )}
        </div>
    );
}
