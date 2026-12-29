import { PlatformDraft, activePlatforms, usePlatformSelection } from './PlatformDraft';
import { lineColor, type Traces } from './routeTrace';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LatLngTuple } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { api, request, type Board, date } from './model';
import { coordinate, type Feature, type Bundle } from './datasetFiles';
import { distanceLabel, mogilevBatch } from './mileage';

import { MapLookup, stopCandidates, validContext, validStamp, type XY, type Backdrop, type Overlay } from './MapLookup';
type Geometry = { type: 'Point'; coordinates: XY } | { type: 'LineString'; coordinates: XY[] };

export function parseBackdrop(value: unknown): Backdrop {
    const layer = value as Backdrop & { source: string };
    if (
        !layer ||
        !validStamp(layer.timestamp) ||
        !validContext(layer) ||
        typeof layer.source !== 'string' ||
        !layer.source.trim() ||
        !Array.isArray(layer.roads) ||
        !layer.roads.length ||
        !layer.roads.every(
            (r) =>
                Array.isArray(r) &&
                r.length === 3 &&
                typeof r[0] === 'string' &&
                r[0].trim() &&
                typeof r[1] === 'string' &&
                Array.isArray(r[2]) &&
                r[2].length >= 2 &&
                r[2].every(coordinate),
        )
    )
        throw new Error('Повреждена локальная подложка.');
    return layer;
}

export function arrowSegment(coords: LatLngTuple[]) {
    const middle = (coords.length - 2) / 2;
    let best = -1;
    for (let i = 0; i < coords.length - 1; i++) {
        const [a, z] = [coords[i], coords[i + 1]];
        if (a[0] === z[0] && a[1] === z[1]) continue;
        if (best < 0 || Math.abs(i - middle) < Math.abs(best - middle)) best = i;
    }
    return best;
}

type Preview = Bundle & {
    positions?: Feature[];
    changes: { id: string; before: Feature | null; after: Feature | null }[];
};
const latLng = ([x, y]: XY): LatLngTuple => [y, x];
const geometry = (f?: Feature | null) => f?.geometry as Geometry | undefined;
const point = (f?: Feature | null) => {
    const g = geometry(f);
    return g?.type === 'Point' ? g.coordinates : undefined;
};
type MapBoard = Pick<Board, 'lines' | 'stops'> &
    Partial<
        Pick<
            Board,
            | 'network'
            | 'depot_id'
            | 'mogilev_populated'
            | 'has_local_map'
            | 'has_private_map'
            | 'date'
            | 'id'
            | 'has_osm_stops'
            | 'datasets'
        >
    >;
export type RouteLayer = {
    line: number;
    edition?: number;
    path: number[];
    platforms?: string[] | null;
    geometry?: import('./Geography').Shape | null;
};
export function hasPosition(stop: Board['stops'][number] | undefined, platform?: string) {
    return (
        (stop?.latitude != null && stop.longitude != null) ||
        (platform != null && !!stop?.platforms?.some((p) => p.key === platform))
    );
}

export function localBackdrop(b: MapBoard) {
    if (b.has_private_map && b.id) return api + '/' + b.id + '/road-map';
    if (b.has_local_map && b.depot_id) return '/local-map/depot-' + b.depot_id + '.json';
    return b.mogilev_populated || b.network?.batches.some((x) => x.version === mogilevBatch)
        ? '/local-map/mogilev.json'
        : null;
}
const title = (f: Feature, b: MapBoard) => {
    if (f.line) {
        const line = b.lines.find((x) => x.id === f.line);
        if (line) return '№' + line.code + ' · направление ' + line.variant + ' · ' + f.id;
    }
    if (f.stop) {
        const name = b.stops.find((x) => x.id === f.stop)?.name ?? f.id;
        const direction = typeof f.direction === 'string' ? f.direction : '';
        return direction && !name.endsWith(direction) ? name + ' · ' + direction : name;
    }
    if (typeof f.from === 'string' && typeof f.to === 'string') return f.from + ' → ' + f.to;
    return f.id;
};
const caption = (value: string) => {
    const text = document.createElement('span');
    text.textContent = value;
    return text;
};

export function correctedVersion(
    data: Bundle,
    id: string,
    xy: XY,
    version: string,
    source: string,
    retrieved: string,
): Bundle {
    if (
        data.manifest.kind !== 'stops' ||
        !data.features.some((f) => f.id === id) ||
        !version.trim() ||
        version.trim() === data.manifest.version ||
        !source.trim() ||
        !retrieved ||
        !xy.every(Number.isFinite) ||
        Math.abs(xy[0]) > 180 ||
        Math.abs(xy[1]) > 90
    )
        throw new Error('Проверь код версии, источник, дату и координаты WGS84.');
    const routing = { ...data.manifest.routing };
    delete routing.platform_merge;
    return {
        manifest: {
            ...data.manifest,
            routing,
            version: version.trim(),
            retrieved,
            source: source.trim(),
            quality: 'estimate',
            parent: { version: data.manifest.version, checksum: data.checksum },
        },
        features: data.features.map((f) => (f.id === id ? { ...f, geometry: { type: 'Point', coordinates: xy } } : f)),
    };
}

function Correction({
    data,
    feature,
    position,
    update,
    submit,
    close,
}: {
    data: Bundle;
    feature: Feature;
    position: XY;
    update: (p: XY) => void;
    submit: (v: Bundle) => void;
    close: () => void;
}) {
    const [error, warn] = useState('');
    return (
        <form
            className="map-form"
            onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                const input = (key: string) => {
                    const value = fields.get(key);
                    return typeof value === 'string' ? value : '';
                };
                try {
                    const next = correctedVersion(
                        data,
                        feature.id,
                        position,
                        input('version'),
                        input('source'),
                        input('retrieved'),
                    );
                    submit(next);
                } catch (e) {
                    warn((e as Error).message);
                }
            }}
        >
            <p>
                Выбери позицию на карте или введи координаты. Новая версия наследует срок и лицензию, получает качество
                «Оценка» и требует отдельной проверки.
            </p>
            <div className="row">
                {['Долгота', 'Широта'].map((name, i) => (
                    <label key={name}>
                        {name}
                        <input
                            type="number"
                            step="any"
                            min={i ? -90 : -180}
                            max={i ? 90 : 180}
                            required
                            value={Number.isFinite(position[i]) ? position[i] : ''}
                            onChange={(e) =>
                                update(
                                    i ? [position[0], e.target.valueAsNumber] : [e.target.valueAsNumber, position[1]],
                                )
                            }
                        />
                    </label>
                ))}
                <label>
                    Новая версия
                    <input required name="version" />
                </label>
                <label>
                    Источник уточнения
                    <input required name="source" />
                </label>
                <label>
                    Дата получения
                    <input required name="retrieved" type="date" />
                </label>
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="row">
                <button className="primary">Создать версию</button>
                <button type="button" onClick={close}>
                    Отмена
                </button>
            </div>
        </form>
    );
}

export function GeoMap({
    b,
    data,
    submit,
    route,
    overview,
    onLine,
    onStop,
    savePlatforms,
}: {
    savePlatforms?: (pack: Bundle) => void;
    onLine?: (id: number) => void;
    onStop?: (id: number) => void;
    overview?: RouteLayer[];
    b: MapBoard;
    route?: RouteLayer;
    // null suspends a comparison while its replacement is loading. undefined is the route map.
    data?: Preview | null;
    submit?: (pack: Bundle) => void;
}) {
    const selectionDraft = usePlatformSelection();
    const canvas = useRef<HTMLDivElement>(null);
    const [selection, choose] = useState('');
    const [old, compare] = useState(true);
    const [online, connect] = useState(false);
    const [position, setPosition] = useState<XY>();
    const [preview, setPreview] = useState(data);
    if (preview !== data) {
        setPreview(data);
        choose('');
        setPosition(undefined);
        compare(true);
    }
    const [info, notify] = useState('Подготовка карты…');
    const source = localBackdrop(b);
    const endpoint = b.has_osm_stops && b.id ? api + '/' + b.id + '/osm-stops' : undefined;
    const sourceKey = JSON.stringify([source, endpoint]);
    const [street, setStreet] = useState<{ key: string; layer?: Backdrop; cached: number }>();
    const layer = street?.key === sourceKey ? street.layer : undefined;
    const pending = !!(source || endpoint) && street?.key !== sourceKey;
    const [overlay, setOverlay] = useState<{ layer: Backdrop; route?: RouteLayer; object?: Overlay }>();
    const object =
        data === undefined && overlay?.layer === layer && overlay?.route === route ? overlay?.object : undefined;

    const recenter = useRef<(part?: XY[]) => void>(() => {});
    const [ready, setReady] = useState(false);
    useEffect(() => {
        if (!source && !endpoint) return;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const signal = controller.signal;
        let active = true;
        const local = source
            ? fetch(source, { signal, cache: 'no-cache' })
                  .then(async (response) => {
                      if (!response.ok) throw Error();
                      return parseBackdrop(await response.json());
                  })
                  .catch(() => undefined)
            : undefined;
        const catalog = endpoint
            ? request<NonNullable<Backdrop['places']>>(endpoint, undefined, signal).catch(() => undefined)
            : undefined;
        void Promise.all([local, catalog])
            .then(([backdrop, places]) => {
                if (!active) return;
                let resolved = backdrop;
                let cached = 0;
                if (places?.length && validContext({ timestamp: places[0].date, roads: [], places })) {
                    const grouped = new Map(backdrop?.places?.map((p) => [p.id, p]));
                    for (const p of places) {
                        const item = grouped.get(p.id);
                        if (!item || item.date <= p.date) {
                            grouped.set(p.id, p);
                            cached++;
                        }
                    }
                    resolved = {
                        ...(backdrop ?? { timestamp: places[0].date, roads: [] }),
                        places: [...grouped.values()],
                    };
                }
                setStreet({ key: sourceKey, layer: resolved, cached });
            })
            .finally(() => clearTimeout(timer));
        return () => {
            active = false;
            clearTimeout(timer);
            controller.abort();
        };
    }, [source, endpoint, sourceKey]);
    const stopNames = useMemo(() => new Map((b.stops ?? []).map((x) => [x.id, x.name])), [b]);
    const [toggle, toggleCandidates] = useState<boolean>();
    const candidates = useMemo(() => {
        if (!route || !layer) return [];
        const byId = new Map(b.stops.map((s) => [s.id, s]));
        return stopCandidates(
            layer,
            route.path.map((id, i) => {
                const s = byId.get(id);
                return s && !hasPosition(s, route.platforms?.[i]) ? s.name : '';
            }),
        );
    }, [b, route, layer]);
    const work = useMemo(() => {
        if (!layer?.passenger) return;
        const stops = new Map(b.stops.map((s) => [s.id, s.name]));
        const lines = (route ? [route] : (overview ?? []))
            .filter((l) => !l.geometry && !l.edition)
            .map((l) => ({ id: l.line, names: l.path.map((id) => stops.get(id) ?? '') }));
        return lines.length ? { graph: layer.passenger, lines } : undefined;
    }, [b, route, overview, layer]);
    const [result, setResult] = useState<{ work: typeof work; traces?: Traces }>();
    const calculating = data === undefined && !!work && result?.work !== work;
    const traces = data === undefined && work && result?.work === work ? result.traces : undefined;
    useEffect(() => {
        if (!work) return;
        let active = true;
        let worker: Worker | undefined;
        const finish = (traces?: Traces) => {
            if (active) setResult({ work, traces });
            worker?.terminate();
        };
        try {
            worker = new Worker(new URL('./routeTrace.worker.ts', import.meta.url), { type: 'module' });
            worker.onmessage = (e: MessageEvent<Traces>) => finish(e.data);
            worker.onerror = () => finish();
            worker.postMessage(work);
        } catch {
            finish();
        }
        return () => {
            active = false;
            worker?.terminate();
        };
    }, [work]);
    const currentLine = route && b.lines.find((l) => l.id === route.line);
    const legs = traces && route ? traces[route.line] : undefined;
    const showCandidates = data === undefined && (toggle ?? !legs?.length);
    const matched = candidates.filter((list) => list.length > 0).length;
    const names = new Map(
        data?.positions?.map((x) => [x.id, typeof x.stop === 'number' ? stopNames.get(x.stop) : undefined]),
    );
    const objectName = (f: Feature) =>
        typeof f.from === 'string' && typeof f.to === 'string'
            ? (names.get(f.from) ?? f.from) + ' → ' + (names.get(f.to) ?? f.to)
            : title(f, b);
    const selected = data?.features.find((f) => f.id === selection);
    const kind = data?.manifest.kind;
    const editing = !!position;
    const validXY = position?.every(Number.isFinite) ? position : undefined;
    const center = point(selected);
    const showAll = !selected;
    const draftMarker = useRef<import('leaflet').CircleMarker | null>(null);
    const latest = useRef<XY | undefined>(undefined);
    useEffect(() => {
        latest.current = validXY;
        if (validXY) draftMarker.current?.setLatLng(latLng(validXY));
    }, [validXY]);
    const [surface, setSurface] = useState<{
        L: typeof import('leaflet');
        map: import('leaflet').Map;
        base: HTMLElement;
        key: string;
    }>();
    const frame = useRef<{ key: string; preview?: Preview } | null>(null);
    const routeView = useRef<{ key: string; center: LatLngTuple; zoom: number } | null>(null);
    const interactive = ready && surface?.key === sourceKey && !pending && !calculating && data !== null;
    useEffect(() => {
        const host = canvas.current;
        if (!host) return;
        let live = true;
        let dispose = () => {};
        setReady(false);
        frame.current = null;
        routeView.current = null;
        void import('leaflet')
            .then((L) => {
                if (!live) return;
                const map = L.map(host, {
                    preferCanvas: true,
                    renderer: L.canvas({ tolerance: 5 }),
                    scrollWheelZoom: false,
                    zoomAnimation: false,
                    fadeAnimation: false,
                });
                const base = map.createPane('streets');
                base.style.zIndex = '250';
                L.control.scale({ imperial: false }).addTo(map);
                map.attributionControl.addAttribution(
                    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
                );
                const observer = new ResizeObserver(() => {
                    if (host.clientWidth && host.clientHeight)
                        map.invalidateSize({ animate: false, debounceMoveend: true });
                });
                observer.observe(host);
                dispose = () => {
                    observer.disconnect();
                    map.remove();
                };
                setSurface({ L, map, base, key: sourceKey });
            })
            .catch(() => {
                if (live) notify('Не удалось загрузить карту.');
            });
        return () => {
            live = false;
            dispose();
        };
    }, [sourceKey]);

    // Keep street paths and online tiles independent of changing operational overlays.
    useEffect(() => {
        if (!surface || surface.key !== sourceKey || !layer) return;
        const { map, L } = surface;
        const roads = L.layerGroup().addTo(map);
        const renderer = L.canvas({ pane: 'streets' });
        for (const [type, name, points] of layer.roads) {
            const major = ['trunk', 'primary', 'secondary'].includes(type);
            const line = L.polyline(points.map(latLng), {
                renderer,
                pane: 'streets',
                weight: major ? 4 : 2,
                color: major ? '#c5a674' : '#a4b4ba',
                interactive: !!name,
            }).addTo(roads);
            if (name) line.bindTooltip(caption(name), { sticky: true });
        }

        return () => {
            roads.remove();
            renderer.remove();
        };
    }, [surface, sourceKey, layer]);
    useEffect(() => {
        if (!surface || surface.key !== sourceKey || !ready) return;
        const { map, L, base } = surface;
        base.style.display = online ? 'none' : '';
        if (!online) {
            notify(
                layer?.roads.length
                    ? 'Локальные улицы · ' +
                          [
                              ...new Set(
                                  [layer.timestamp, ...(layer.additional_dates ?? [])].map((d) => d.slice(0, 10)),
                              ),
                          ].join(' / ') +
                          ' · покрытие ограничено'
                    : 'Подложка предприятия недоступна. Можно подключить OpenStreetMap.',
            );
            return;
        }
        notify('Подложка OpenStreetMap · онлайн');
        const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, noWrap: true })
            .on('tileerror', () => notify('Не удалось получить тайлы. Можно вернуться к локальной карте.'))
            .addTo(map);
        return () => {
            tiles.off('tileerror');
            tiles.remove();
        };
    }, [surface, sourceKey, layer, online, ready]);

    useEffect(() => {
        const host = canvas.current;
        if (!host || !surface || surface.key !== sourceKey || pending || calculating || data === null) return;
        const { map, L } = surface;
        const features = L.layerGroup().addTo(map);
        const adjust = (e: import('leaflet').LeafletMouseEvent) =>
            setPosition([+e.latlng.lng.toFixed(7), +e.latlng.lat.toFixed(7)]);
        const clear = () => {
            map.off('click', adjust);
            features.remove();
            recenter.current = () => {};
            draftMarker.current = null;
        };
        const bounds = L.latLngBounds([]);
        const dot = (xy: XY, label: string, color: string, pinned = false) => {
            const coord = latLng(xy);
            bounds.extend(coord);
            return L.circleMarker(coord, {
                radius: pinned ? 7 : 5,
                color: '#fff',
                weight: 2,
                fillColor: color,
                fillOpacity: 1,
            })
                .addTo(features)
                .bindTooltip(caption(label), { permanent: pinned, direction: 'top', offset: [0, -6] });
        };
        const arrow = (coords: LatLngTuple[]) => {
            const i = arrowSegment(coords);
            if (i < 0) return;
            const [a, z] = [coords[i], coords[i + 1]];
            const angle =
                (Math.atan2(-(z[0] - a[0]), (z[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180)) * 180) / Math.PI;
            return L.marker([(a[0] + z[0]) / 2, (a[1] + z[1]) / 2], {
                interactive: false,
                icon: L.divIcon({
                    className: 'map-arrow',
                    iconSize: [24, 24],
                    html: '<span style="transform:rotate(' + angle + 'deg)">➤</span>',
                }),
            }).addTo(features);
        };
        const draw = (feature: Feature, past = false) => {
            const g = geometry(feature);
            const line = b.lines.find((l) => l.id === feature.line);
            const label = line
                ? '№' + line.code + ' · вариант ' + line.variant
                : (past ? 'Прежняя версия · ' : '') + title(feature, b);
            const color = past
                ? '#ea580c'
                : line
                  ? lineColor(line.code)
                  : kind === 'routes'
                    ? lineColor(feature.id)
                    : '#00796a';
            if (g?.type === 'Point') {
                dot(g.coordinates, label, color, !showAll).on('click', () => {
                    if (!past && !editing && data) choose(feature.id);
                });
            } else if (g?.type === 'LineString') {
                const coords = g.coordinates.map(latLng);
                coords.forEach((c) => bounds.extend(c));
                L.polyline(coords, {
                    color,
                    weight: past ? 7 : 4,
                    opacity: past ? 0.68 : 0.9,
                    dashArray: past ? '8 7' : undefined,
                })
                    .addTo(features)
                    .bindTooltip(caption(label))
                    .on('click', () => {
                        if (!past && !editing && data) choose(feature.id);
                        else if (!past && line) onLine?.(line.id);
                    });
                if (!past && (!showAll || route)) {
                    dot(g.coordinates[0], 'Начало', color, true);
                    dot(g.coordinates[g.coordinates.length - 1], 'Конец', '#932c60', true);
                    arrow(coords);
                }
            }
        };
        if (data) {
            if (old)
                for (const change of data.changes) {
                    if (
                        change.before &&
                        (!selection || change.id === selection) &&
                        JSON.stringify(change.before.geometry) !== JSON.stringify(change.after?.geometry)
                    )
                        draw(change.before, true);
                }
            (selected ? [selected] : data.features).forEach((f) => draw(f));
            const positions = new Map(data.positions?.map((x) => [x.id, x]));
            if (kind === 'depots' || kind === 'restrictions') {
                for (const f of selected ? [selected] : data.features) {
                    for (const [role, id] of [
                        [kind === 'depots' ? 'Выезд' : 'Запрет от', String(f.from)],
                        [kind === 'depots' ? 'Въезд' : 'Запрет до', String(f.to)],
                    ]) {
                        const xy = point(positions.get(id));
                        if (xy) dot(xy, role + ' · ' + id, '#8e3f78', true);
                    }
                }
            } else if (kind !== 'stops') {
                for (const f of positions.values()) {
                    if (
                        selected &&
                        !(Array.isArray(selected.path) ? selected.path : [selected.from, selected.to]).includes(f.id)
                    )
                        continue;
                    const xy = point(f);
                    if (xy) dot(xy, title(f, b), '#1453bd');
                }
            }
        } else {
            if (traces && !object) {
                for (const line of b.lines) {
                    const pieces = traces[line.id];
                    if (!pieces?.length) continue;
                    const color = lineColor(line.code);
                    const label = '№' + line.code + ' · вариант ' + line.variant + ' · расчёт по OSM';
                    const segments = pieces.map((p) => p.points.map(latLng));
                    for (const segment of segments) for (const c of segment) bounds.extend(c);
                    if (route)
                        L.polyline(segments, {
                            color: '#fff',
                            weight: 9,
                            opacity: 0.87,
                            interactive: false,
                            smoothFactor: 0,
                        }).addTo(features);
                    L.polyline(segments, {
                        color,
                        weight: route ? 6 : 3,
                        opacity: route ? 0.97 : 0.76,
                        smoothFactor: 0,
                    })
                        .addTo(features)
                        .bindTooltip(caption(label), { sticky: true })
                        .on('click', () => onLine?.(line.id));
                    if (route)
                        for (const part of pieces) {
                            const i = part.index;
                            const text = (idx: number) => stopNames.get(route.path[idx]) ?? '';
                            dot(
                                part.points[0],
                                i + 1 + '. ' + text(i) + ' → ' + text(i + 1) + ' · ≈ ' + part.meters + ' м',
                                color,
                            ).on('click', () => onStop?.(route.path[i]));
                            dot(part.points[part.points.length - 1], i + 2 + '. ' + text(i + 1), color).on(
                                'click',
                                () => onStop?.(route.path[i + 1]),
                            );
                        }
                }
            }
            if (!route)
                for (const item of overview ?? [])
                    if (item.geometry) draw({ id: 'route-' + item.line, line: item.line, geometry: item.geometry });
            if (route?.geometry) draw({ id: 'route-' + route.line, line: route.line, geometry: route.geometry });
            const stops = new Map(b.stops.map((x) => [x.id, x]));
            const ids = route?.path ?? [...stops.keys()];
            ids.forEach((id, index) => {
                const stop = stops.get(id);
                if (!stop) return;
                const label = (route ? index + 1 + '. ' : '') + stop.name;
                const key = route?.platforms?.[index];
                const platforms = (stop.platforms ?? []).filter((p) => !route || p.key === key);
                const color =
                    index === ids.length - 1 && route
                        ? '#932c60'
                        : currentLine
                          ? lineColor(currentLine.code)
                          : '#1453bd';
                if (platforms.length) {
                    for (const platform of platforms)
                        dot(
                            platform.coordinates,
                            label +
                                ' · ' +
                                platform.direction +
                                ' · ' +
                                (platform.quality === 'verified' ? 'Проверено' : 'Оценка'),
                            color,
                        ).on('click', () => onStop?.(id));
                } else if (stop.latitude != null && stop.longitude != null) {
                    dot([stop.longitude, stop.latitude], label + ' · остановка без привязки к платформе', color).on(
                        'click',
                        () => onStop?.(id),
                    );
                }
            });
        }
        if (showCandidates && !object) {
            const snapped = new Set(route ? traces?.[route.line]?.flatMap((x) => [x.start, x.end]) : []);
            const shown = new Set<string>();
            candidates.forEach((list, i) =>
                list.forEach((p) => {
                    if (shown.has(p.id) || snapped.has(p.id)) return;
                    shown.add(p.id);
                    dot(
                        p.points[0],
                        i +
                            1 +
                            '. ' +
                            p.name +
                            ' · совпадение названия OSM · ' +
                            p.date.slice(0, 10) +
                            ' · ' +
                            p.points[0].join(', '),
                        '#b45309',
                    ).on('click', () => {
                        if (route) onStop?.(route.path[i]);
                    });
                }),
            );
        }
        if (editing) {
            if (latest.current) draftMarker.current = dot(latest.current, 'Уточнение', '#b12a33', true);
            map.on('click', adjust);
        }
        const focus = L.latLngBounds([]);
        if (object) {
            for (const points of object.segments) {
                const coords = points.map(latLng);
                coords.forEach((c) => focus.extend(c));
                if (coords.length === 1) dot(points[0], object.label, '#b54708', true);
                else
                    L.polyline(coords, { color: '#c24c08', weight: 5, opacity: 0.92 })
                        .addTo(features)
                        .bindTooltip(caption(object.label));
                if (object.path) {
                    dot(points[0], 'Откуда', '#00695c', true);
                    dot(points[points.length - 1], 'Куда', '#932c60', true);
                }
            }
        }
        if (!bounds.isValid() && !focus.isValid() && !data) {
            for (const s of b.stops) {
                if (s.latitude != null && s.longitude != null) bounds.extend([s.latitude, s.longitude]);
                for (const p of s.platforms ?? []) bounds.extend(latLng(p.coordinates));
            }
        }
        const target = focus.isValid() ? focus : bounds;
        const streetsOnly = !target.isValid();
        if (streetsOnly && layer)
            for (const [, , points] of layer.roads) for (const p of points) target.extend(latLng(p));
        if (!target.isValid() && layer)
            for (const p of layer.places ?? [])
                if (p.kind === 'stop') for (const xy of p.points) target.extend(latLng(xy));
        if (!target.isValid()) {
            setReady(false);
            notify('Нет координат для показа. Добавь подложку предприятия, платформы или геометрию маршрута.');
            return clear;
        }
        let pointer: import('leaflet').Layer | undefined;
        recenter.current = (part) => {
            pointer?.remove();
            const coords = part?.map(latLng);
            map.fitBounds(coords ? L.latLngBounds(coords) : target, {
                animate: false,
                padding: [32, 32],
                maxZoom: streetsOnly ? 15 : 17,
            });
            if (coords) {
                pointer =
                    coords.length === 1
                        ? L.circleMarker(coords[0], {
                              color: '#b45309',
                              radius: 10,
                              weight: 4,
                              fillColor: '#fff',
                              fillOpacity: 0.65,
                          }).addTo(features)
                        : arrow(coords);
                host.scrollIntoView({ block: 'center' });
            }
        };

        const nextFrame = JSON.stringify([
            route?.line,
            route?.edition,
            selection,
            object?.label,
            object?.segments[0]?.[0],
        ]);
        if (frame.current?.key !== nextFrame || frame.current.preview !== data) {
            if (data && frame.current && !frame.current.preview) {
                const { lat, lng } = map.getCenter();
                routeView.current = { key: frame.current.key, center: [lat, lng], zoom: map.getZoom() };
            }
            const restore = !data && routeView.current;
            if (restore && restore.key === nextFrame) map.setView(restore.center, restore.zoom, { animate: false });
            else recenter.current();
            if (!data) routeView.current = null;
            frame.current = { key: nextFrame, preview: data };
        }
        setReady(true);
        return clear;
    }, [
        surface,
        sourceKey,
        onLine,
        onStop,
        b,
        data,
        selection,
        old,
        editing,
        kind,
        selected,
        showAll,
        route,
        overview,
        layer,
        pending,
        object,
        candidates,
        showCandidates,
        calculating,
        traces,
        stopNames,
        currentLine,
    ]);
    return (
        <section className="geo-map">
            <div className="row between">
                <h3>Карта сети</h3>
                <div className="button-group">
                    <button type="button" disabled={!interactive} onClick={() => recenter.current()}>
                        В границы
                    </button>
                    <button
                        type="button"
                        disabled={!interactive}
                        aria-pressed={online}
                        onClick={() => {
                            connect(!online);
                        }}
                    >
                        {online ? (
                            'Локальная карта'
                        ) : (
                            <>
                                <span className="source-prefix">Подключить </span>OpenStreetMap
                            </>
                        )}
                    </button>
                </div>
            </div>
            <div className={ready ? '' : 'map-wait'}>
                <div ref={canvas} className="map-canvas" aria-label="Интерактивная карта сети" />
            </div>
            <small>
                {pending ? 'Подготовка карты…' : calculating ? 'Поиск пути по дорожному графу…' : info}
                {endpoint &&
                    street?.key === sourceKey &&
                    (street.cached
                        ? ' · узлов OSM из реестра парка ' + street.cached
                        : ' · каталог точек парка недоступен')}
            </small>
            {data === undefined && work && !calculating && !traces && (
                <p role="alert">Расчёт недоступен. Проверь дорожный граф.</p>
            )}
            {legs && currentLine && route && !object && (
                <>
                    <p className="trace-summary" role="status">
                        <span style={{ background: lineColor(currentLine.code) }} />№{currentLine.code} · расчётные
                        участки OSM · {legs.length} из {route.path.length - 1}
                        {legs.length > 0 &&
                            ' · ≈ ' +
                                (legs.reduce((s, l) => s + l.meters, 0) / 1000).toLocaleString('ru-RU') +
                                ' км по найденным участкам'}
                    </p>
                    <details>
                        <summary>Проверка участков и пропусков</summary>
                        {work && (
                            <small>
                                Срезы OSM · {[...new Set(work.graph.dates.map((d) => d.slice(0, 10)))].join(' / ')} ·
                                исключений по ограничениям {work.graph.excluded}.
                            </small>
                        )}
                        <small>
                            Подбор по названию и стороне дороги до 25 м. Поиск до 2,5 км между соседними остановками.
                            Трасса требует проверки. В назначения не передаётся.
                        </small>
                        <ol className="trace-legs">
                            {route.path.slice(1).map((id, i) => {
                                const leg = legs.find((l) => l.index === i);
                                const caption = stopNames.get(route.path[i]) + ' → ' + stopNames.get(id);
                                return (
                                    <li key={i}>
                                        {leg ? (
                                            <button
                                                disabled={!interactive}
                                                onClick={() => recenter.current(leg.points)}
                                            >
                                                {caption} · ≈ {leg.meters} м
                                            </button>
                                        ) : (
                                            caption + ' · нет надёжной привязки или пути'
                                        )}
                                    </li>
                                );
                            })}
                        </ol>
                    </details>
                </>
            )}
            {traces && !route && !object && (
                <small role="status">
                    Направления с расчётными участками OSM · {Object.values(traces).filter((x) => x.length).length} из{' '}
                    {Object.values(traces).length}. Цвет соответствует номеру маршрута. Трассы требуют сверки.
                </small>
            )}
            {data === undefined && matched > 0 && !object && (
                <label className="candidate-check">
                    <input
                        type="checkbox"
                        checked={showCandidates}
                        onChange={(e) => toggleCandidates(e.target.checked)}
                    />
                    Показать кандидатов OSM · совпадений по названию {matched} из {candidates.length}
                </label>
            )}
            {data && (
                <div className="row">
                    <select
                        aria-label="Объект карты"
                        value={selection}
                        disabled={editing}
                        onChange={(e) => choose(e.target.value)}
                    >
                        <option value="">Все объекты · {data.features.length}</option>
                        {data.features.map((f) => (
                            <option key={f.id} value={f.id}>
                                {objectName(f)}
                            </option>
                        ))}
                    </select>
                    {data.changes.some((d) => d.before) && (
                        <label>
                            <input type="checkbox" checked={old} onChange={(e) => compare(e.target.checked)} /> Прежняя
                            геометрия · оранжевый
                        </label>
                    )}
                </div>
            )}
            {savePlatforms && route && currentLine && b.date && (matched > 0 || selectionDraft.picks.length > 0) && (
                <div hidden={data !== undefined}>
                    <PlatformDraft
                        selection={selectionDraft}
                        shift={b.id}
                        depot={b.depot_id}
                        base={activePlatforms(b.datasets ?? [], b.date)}
                        context={{
                            line: route.line,
                            edition: route.edition,
                            direction:
                                '№' +
                                currentLine.code +
                                ' · вариант ' +
                                currentLine.variant +
                                ' · ' +
                                stopNames.get(route.path[0]) +
                                ' → ' +
                                stopNames.get(route.path[route.path.length - 1]),
                            date: b.date,
                        }}
                        path={route.path}
                        names={stopNames}
                        candidates={candidates}
                        disabled={!interactive}
                        zoom={(point) => recenter.current([point])}
                        save={savePlatforms}
                    />
                </div>
            )}
            {data === undefined && layer && (
                <MapLookup
                    key={(source ?? '') + '-' + (route?.line ?? '') + '-' + b.date}
                    layer={layer}
                    stops={route?.path.map((id) => stopNames.get(id) ?? '') ?? []}
                    display={(obj) => setOverlay({ layer, route, object: obj })}
                />
            )}
            {selected && data && (
                <p>
                    <strong>{objectName(selected)}</strong> · {data.manifest.source} · {date(data.manifest.starts)} —{' '}
                    {date(data.manifest.ends)}
                    {data.manifest.quality === 'verified' ? ' · Проверено' : ' · Оценка'}
                    {kind === 'routes' &&
                        ' · До конечной по расчёту · ' +
                            (typeof selected.duration_min === 'number' ? selected.duration_min + ' мин' : 'Нет данных')}
                    {typeof selected.meters === 'number' &&
                        ' · ' + distanceLabel(selected.meters, data.manifest.quality !== 'verified')}
                    {typeof selected.seconds === 'number' &&
                        ' · ' +
                            (selected.time_basis === 'gps'
                                ? 'GPS'
                                : selected.time_basis === 'model'
                                  ? 'расчёт'
                                  : 'источник времени не указан') +
                            ' ' +
                            selected.seconds +
                            ' с'}
                    {center && ' · WGS84 ' + center.join(', ')}
                </p>
            )}
            {kind === 'stops' &&
                center &&
                selected &&
                data &&
                submit &&
                (position ? (
                    <Correction
                        data={data}
                        position={position}
                        feature={selected}
                        update={setPosition}
                        close={() => setPosition(undefined)}
                        submit={submit}
                    />
                ) : (
                    <button type="button" onClick={() => setPosition(center)}>
                        Уточнить координаты
                    </button>
                ))}
            {data && kind === 'matrix' && !selection && (
                <small>
                    Выбери направленный переезд для просмотра длины и времени. Пропущенные связи не достраиваются.
                </small>
            )}
        </section>
    );
}
