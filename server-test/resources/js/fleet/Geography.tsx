import { date, field, pick, type Command, type Field, type Provenance } from './model';

export function sourceLabel(p?: Provenance | null) {
    return p
        ? [p.quality === 'verified' ? 'Проверено' : 'Оценка', p.source, date(p.retrieved)].join(' · ')
        : 'Источник не указан';
}

export function sourceFields(required: boolean, value?: Provenance | null): Field[] {
    return [
        { ...field('geo_source', 'Источник данных', value?.source), optional: !required },
        { name: 'geo_date', label: 'Дата получения', kind: 'date', value: value?.retrieved, optional: !required },
        {
            ...pick(
                'geo_quality',
                'Качество',
                [
                    ['estimate', 'Оценка'],
                    ['verified', 'Проверено по источнику'],
                ],
                value?.quality ?? (required ? 'estimate' : undefined),
            ),
            optional: !required,
        },
    ];
}

export function readGeography(cmd: Command) {
    const { geo_source: source, geo_date: retrieved, geo_quality: quality } = cmd;
    if (source || retrieved || quality) {
        if (!source || !retrieved || !quality)
            throw new Error('Вместе с источником укажи дату получения и качество данных.');
        cmd.provenance = { source, retrieved, quality };
    }
    delete cmd.geo_source;
    delete cmd.geo_date;
    delete cmd.geo_quality;
    if (typeof cmd.geometry === 'string') {
        try {
            const data: unknown = JSON.parse(cmd.geometry);
            if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'LineString') throw new Error();
            cmd.geometry = data;
        } catch {
            throw new Error('Вставь объект GeoJSON LineString с координатами в порядке долгота, широта.');
        }
    }
}

export type Shape = { type: 'LineString'; coordinates: [number, number][] };

// Draw only the supplied path, without guessing roads between stops or fetching map tiles.
export function RouteShape({ shape }: { shape: Shape }) {
    const xs = shape.coordinates.map(([x]) => x),
        ys = shape.coordinates.map(([, y]) => y);
    const midX = (Math.max(...xs) + Math.min(...xs)) / 2,
        midY = (Math.max(...ys) + Math.min(...ys)) / 2;
    const ratio = Math.cos((midY * Math.PI) / 180);
    const scale = Math.min(
        208 / Math.max((Math.max(...xs) - Math.min(...xs)) * ratio, 1e-9),
        88 / Math.max(Math.max(...ys) - Math.min(...ys), 1e-9),
    );
    const path = shape.coordinates.map(([x, y]) => [112 + (x - midX) * ratio * scale, 52 - (y - midY) * scale]);
    return (
        <details>
            <summary>Схема трассы · {path.length} точек</summary>
            <svg
                viewBox="0 0 224 104"
                width="224"
                className="max-w-full"
                role="img"
                aria-label="Схема трассы по координатам версии"
            >
                <polyline
                    points={path.map((p) => p.join(',')).join(' ')}
                    stroke="currentColor"
                    strokeWidth="2"
                    fill="none"
                    strokeLinejoin="round"
                />
                <circle cx={path[0][0]} cy={path[0][1]} r="4" fill="var(--accent)" />
                <rect
                    x={path[path.length - 1][0] - 3}
                    y={path[path.length - 1][1] - 3}
                    width="6"
                    height="6"
                    fill="currentColor"
                />
            </svg>
            <small>Круг — начало, квадрат — конец. Без масштаба.</small>
        </details>
    );
}
