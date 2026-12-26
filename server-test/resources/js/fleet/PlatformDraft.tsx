import { useState } from 'react';
import { type Bundle, coordinate } from './datasetFiles';
import { type Backdrop, type XY, validStamp } from './MapLookup';

type Position = NonNullable<Backdrop['places']>[number];
type Choice = { stop: number; place: Position };
type Context = { date: string; line: number; direction: string };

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

export function PlatformDraft({
    context,
    path,
    names,
    candidates,
    zoom,
    disabled,
    save,
}: {
    context: Context;
    path: number[];
    names: Map<number, string>;
    candidates: Position[][];
    zoom: (point: XY) => void;
    disabled: boolean;
    save: (pack: Bundle) => void;
}) {
    const [chosen, setChosen] = useState<Record<number, string>>({});
    const [version, setVersion] = useState('');
    const [error, warn] = useState('');
    const offered = new Set<number>();
    const options = path.flatMap((stop, i) => {
        const positions = (candidates[i] ?? []).filter((p) => /^node\/[1-9]\d*$/.test(p.id));
        if (!positions.length || offered.has(stop)) return [];
        offered.add(stop);
        return [{ stop, i, positions }];
    });
    const choices = options.flatMap(({ stop, positions }) => {
        const place = positions.find((p) => p.id === chosen[stop]);
        return place ? [{ stop, place }] : [];
    });
    if (!options.length) return null;
    return (
        <details className="platform-draft">
            <summary>
                Сверить платформы · выбрано {choices.length} из {options.length}
            </summary>
            <p>
                Проверь сторону посадки и направление на карте. Черновик содержит только выбранные позиции на дату
                смены. Он не объединяется с опубликованной версией автоматически. Сохрани черновик до смены направления.
            </p>
            <div className="position-options">
                {options.map(({ stop, i, positions }) => (
                    <label key={stop}>
                        {i + 1}. {names.get(stop)}
                        <select
                            disabled={disabled}
                            value={chosen[stop] ?? ''}
                            onChange={(e) => {
                                const id = e.target.value;
                                setChosen({ ...chosen, [stop]: id });
                                warn('');
                                const p = positions.find((p) => p.id === id);
                                if (p) zoom(p.points[0]);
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
            <label>
                Название версии платформ
                <input
                    value={version}
                    maxLength={70}
                    onChange={(e) => {
                        setVersion(e.target.value);
                        warn('');
                    }}
                />
            </label>
            {error && <p role="alert">{error}</p>}
            <button
                type="button"
                disabled={!choices.length || !version.trim()}
                onClick={() => {
                    try {
                        save(platformDraft(context, version, choices));
                    } catch (e) {
                        warn((e as Error).message);
                    }
                }}
            >
                Подготовить черновик
            </button>
        </details>
    );
}
