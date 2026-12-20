import { useEffect, useRef, useState } from 'react';
import type { LatLngTuple } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { type Board, date } from './model';
import { coordinate, type Feature, type Bundle } from './datasetFiles';
import { distanceLabel, mogilevBatch } from './mileage';

type XY = [number, number];
type Geometry = { type: 'Point'; coordinates: XY } | { type: 'LineString'; coordinates: XY[] };
type Backdrop = { timestamp: string; roads: [string, string, XY[]][] };
export function parseBackdrop(value: unknown): Backdrop {
    const layer = value as Backdrop & { source: string };
    if (
        !layer ||
        typeof layer.timestamp !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(layer.timestamp) ||
        !Number.isFinite(Date.parse(layer.timestamp)) ||
        new Date(layer.timestamp).toISOString().replace('.000Z', 'Z') !== layer.timestamp ||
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
    Partial<Pick<Board, 'network' | 'depot_id' | 'mogilev_populated' | 'has_local_map'>>;
export type RouteLayer = {
    line: number;
    path: number[];
    platforms?: string[] | null;
    geometry?: import('./Geography').Shape | null;
};
export function localBackdrop(b: MapBoard) {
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
    return {
        manifest: {
            ...data.manifest,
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
}: {
    b: MapBoard;
    route?: RouteLayer;
    data?: Preview;
    submit?: (pack: Bundle) => void;
}) {
    const canvas = useRef<HTMLDivElement>(null);
    const [selection, choose] = useState('');
    const [old, compare] = useState(true);
    const [online, connect] = useState(false);
    const [position, setPosition] = useState<XY>();
    const [info, notify] = useState('Подготовка карты…');
    const [fit, reset] = useState(0);
    const stopNames = new Map((b.stops ?? []).map((x) => [x.id, x.name]));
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
    useEffect(() => {
        const host = canvas.current;
        if (!host) return;
        let live = true;
        const controller = new AbortController();
        let cleanup: () => void = () => {};
        notify('Подготовка карты…');
        void import('leaflet')
            .then(async (L) => {
                if (!live) return;
                const map = L.map(host, {
                    preferCanvas: true,
                    scrollWheelZoom: false,
                    zoomAnimation: false,
                    fadeAnimation: false,
                }).setView([0, 0], 1);
                const observer = new ResizeObserver(() => map.invalidateSize());
                observer.observe(host);
                cleanup = () => {
                    observer.disconnect();
                    map.remove();
                    draftMarker.current = null;
                };
                L.control.scale({ imperial: false }).addTo(map);
                const credits = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
                map.attributionControl.addAttribution(credits);
                const base = map.createPane('streets');
                base.style.zIndex = '250';
                if (online) {
                    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 })
                        .on('tileerror', () => notify('Не удалось получить тайлы. Можно вернуться к локальной карте.'))
                        .addTo(map);
                    notify('Подложка OpenStreetMap · онлайн');
                }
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
                        .addTo(map)
                        .bindTooltip(caption(label), { permanent: pinned, direction: 'top', offset: [0, -6] });
                };
                const draw = (feature: Feature, past = false) => {
                    const g = geometry(feature);
                    const line = route && b.lines.find((l) => l.id === route.line);
                    const label = line
                        ? '№' + line.code + ' · вариант ' + line.variant
                        : (past ? 'Прежняя версия · ' : '') + title(feature, b);
                    const color = past ? '#ea580c' : kind === 'routes' || route ? '#1453bd' : '#00796a';
                    if (g?.type === 'Point') {
                        dot(g.coordinates, label, color, !showAll).on('click', () => {
                            if (!past && !editing && !route) choose(feature.id);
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
                            .addTo(map)
                            .bindTooltip(caption(label))
                            .on('click', () => {
                                if (!past && !editing && !route) choose(feature.id);
                            });
                        if (!past && (!showAll || route)) {
                            dot(g.coordinates[0], 'Начало', color, true);
                            dot(g.coordinates[g.coordinates.length - 1], 'Конец', '#932c60', true);
                            const i = arrowSegment(coords);
                            if (i < 0) return;
                            const [a, z] = [coords[i], coords[i + 1]];
                            const angle =
                                (Math.atan2(-(z[0] - a[0]), (z[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180)) * 180) /
                                Math.PI;
                            L.marker([(a[0] + z[0]) / 2, (a[1] + z[1]) / 2], {
                                interactive: false,
                                icon: L.divIcon({
                                    className: 'map-arrow',
                                    iconSize: [24, 24],
                                    html: '<span style="transform:rotate(' + angle + 'deg)">➤</span>',
                                }),
                            }).addTo(map);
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
                                !(Array.isArray(selected.path) ? selected.path : [selected.from, selected.to]).includes(
                                    f.id,
                                )
                            )
                                continue;
                            const xy = point(f);
                            if (xy) dot(xy, title(f, b), '#1453bd');
                        }
                    }
                } else {
                    if (route?.geometry)
                        draw({ id: 'route-' + route.line, line: route.line, geometry: route.geometry });
                    const stops = new Map(b.stops.map((x) => [x.id, x]));
                    const ids = route?.path ?? [...stops.keys()];
                    ids.forEach((id, index) => {
                        const stop = stops.get(id);
                        if (!stop) return;
                        const label = (route ? index + 1 + '. ' : '') + stop.name;
                        const key = route?.platforms?.[index];
                        const platforms = (stop.platforms ?? []).filter((p) => !route || p.key === key);
                        const color = index === ids.length - 1 && route ? '#932c60' : '#1453bd';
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
                                );
                        } else if (stop.latitude != null && stop.longitude != null) {
                            dot(
                                [stop.longitude, stop.latitude],
                                label + ' · остановка без привязки к платформе',
                                color,
                            );
                        }
                    });
                }
                if (editing) {
                    if (latest.current) draftMarker.current = dot(latest.current, 'Уточнение', '#b12a33', true);
                    map.on('click', (e) => setPosition([+e.latlng.lng.toFixed(7), +e.latlng.lat.toFixed(7)]));
                }
                if (bounds.isValid()) map.fitBounds(bounds, { animate: false, padding: [38, 38], maxZoom: 17 });
                if (!online) {
                    try {
                        const source = localBackdrop(b);
                        if (!source) {
                            notify('Для парка не установлена подложка. Можно подключить OpenStreetMap.');
                            return;
                        }
                        const response = await fetch(source, { signal: controller.signal });
                        if (!response.ok) throw new Error();
                        const layer = parseBackdrop(await response.json());
                        if (!live) return;
                        const renderer = L.canvas({ pane: 'streets' });
                        for (const [type, name, points] of layer.roads) {
                            const major = ['trunk', 'primary', 'secondary'].includes(type);
                            const line = L.polyline(points.map(latLng), {
                                renderer,
                                pane: 'streets',
                                weight: major ? 4 : 2,
                                color: major ? '#c5a674' : '#a4b4ba',
                                interactive: !!name,
                            }).addTo(map);
                            if (name) line.bindTooltip(caption(name), { sticky: true });
                        }
                        if (!bounds.isValid() && layer.roads.length) {
                            const localBounds = L.latLngBounds(
                                layer.roads.flatMap(([, , points]) => points.map(latLng)),
                            );
                            map.fitBounds(localBounds, { animate: false, maxZoom: 15 });
                        }
                        notify('Локальные улицы · ' + layer.timestamp.slice(0, 10) + ' · покрытие ограничено');
                    } catch {
                        if (live) notify('Локальная подложка недоступна. Можно подключить OpenStreetMap.');
                    }
                }
            })
            .catch(() => {
                if (live) notify('Не удалось загрузить карту.');
            });
        return () => {
            live = false;
            controller.abort();
            cleanup();
        };
    }, [b, data, selection, old, online, editing, fit, kind, selected, showAll, route]);
    return (
        <section className="geo-map">
            <div className="row between">
                <h3>Карта сети</h3>
                <button type="button" aria-pressed={online} onClick={() => connect(!online)}>
                    {online ? 'Локальная карта' : 'Подключить OpenStreetMap'}
                </button>
            </div>
            <div className="row">
                {data && (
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
                )}
                <button type="button" onClick={() => reset((x) => x + 1)}>
                    В границы
                </button>
                {data?.changes.some((d) => d.before) && (
                    <label>
                        <input type="checkbox" checked={old} onChange={(e) => compare(e.target.checked)} /> Прежняя
                        геометрия · оранжевый
                    </label>
                )}
            </div>
            <div ref={canvas} className="map-canvas" aria-label="Интерактивная карта сети" />
            <small>{info}</small>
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
