import { decodeSet, encodeSet } from './datasetFiles';
import { PlatformDraft, platformDraft, mergePlatforms, activePlatforms } from './PlatformDraft';
import { pathIssue } from './MapLookup';
import { lineColor, nameKey, validGraph, trace, type BusGraph } from './routeTrace';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vite-plus/test';
import { GeoMap, hasPosition, localBackdrop } from './GeoMap';
import { routeAccessKey, mappedRoute, addTrip, orderedVariants, Routes, Schedules, scheduledTrips } from './Network';
import { readGeography, RouteShape } from './Geography';
import type { Board, Trip } from './model';

const lines = [
    { id: 8, code: '12', variant: 2, meters: 12000, path: [3, 2, 1] },
    { id: 9, code: '2', variant: 1, meters: 6000, path: [1, 2] },
    { id: 7, code: '12', variant: 1, meters: 12300, path: [1, 2, 3] },
];
const trip = (id: number, label: string, start_min: number, departed: number | null): Trip => ({
    id,
    line_id: 7,
    label,
    start_min,
    end_min: start_min + 35,
    departed,
    arrived: null,
    code: '12',
    variant: 1,
    origin: 1,
    destination: 3,
    meters: 12300,
    required: 50,
    fare: 100,
    crew_id: null,
    pinned: false,
    conflict: null,
    cancelled: null,
    cancel_reason: null,
    deadhead: 0,
    sold: 0,
    refunds: 0,
    revenue: 0,
});
const b = {
    id: 1,
    revision: 1,
    timetable: [],
    role: 'viewer',
    office: { permissions: [] },
    stops: [
        { id: 1, name: 'Парк' },
        { id: 2, name: 'Центр' },
        { id: 3, name: 'Восточная' },
    ].map((s) => ({ ...s, code: null, address: null, zone: null })),
    lines,
    transfers: [],
    date: '2026-12-17',
    depot: 'Автопарк №1',
    crews: [],
    trips: [trip(1, 'Ночной', 1500, null), trip(2, 'Дневной', 420, 1600)],
} satisfies Pick<
    Board,
    'id' | 'revision' | 'timetable' | 'role' | 'stops' | 'lines' | 'transfers' | 'date' | 'depot' | 'crews' | 'trips'
> & {
    office: Pick<Board['office'], 'permissions'>;
};

describe('Route register and timetables', () => {
    it('separates sourced roads from estimates and unknown legacy transfers', () => {
        const road = { origin: 1, destination: 2, meters: 1300, minutes: 5 };
        const provenance = {
            source: 'Контрольный сценарий расчёта',
            retrieved: '2025-01-01',
            quality: 'verified',
        } as const;
        const transfers = [
            road,
            { ...road, origin: 2, destination: 1, provenance },
            { ...road, origin: 3, provenance: { ...provenance, quality: 'estimate' as const } },
        ];
        const html = renderToStaticMarkup(<Routes b={{ ...b, transfers }} open={vi.fn()} />);
        expect(html).toContain('Проверено 1 из 3');
        expect(html).toContain('Оценка · Контрольный сценарий расчёта');
        expect(html).toContain('Источник не указан');
        expect(html).toContain('Нет координат');
    });
    it('keeps WGS84 longitude first and rejects incomplete provenance or invalid GeoJSON', () => {
        const shape = {
            type: 'LineString' as const,
            coordinates: [
                [2, 1],
                [3, 4],
            ] as [number, number][],
        };
        const cmd = {
            type: 'network',
            geometry: JSON.stringify(shape),
            geo_source: 'Модель',
            geo_date: '2025-01-01',
            geo_quality: 'estimate',
        };
        expect(() => readGeography({ ...cmd, geo_source: '' })).toThrow('источником');
        expect(() => readGeography({ ...cmd, geometry: '[]' })).toThrow('LineString');
        readGeography(cmd);
        expect(cmd).toEqual({
            type: 'network',
            geometry: shape,
            provenance: { source: 'Модель', retrieved: '2025-01-01', quality: 'estimate' },
        });
        expect(renderToStaticMarkup(<RouteShape shape={shape} />)).toContain('<polyline');
    });
    it('lists every route variant and preserves stop order, including routes with no trips', () => {
        expect(orderedVariants(lines).map((l) => l.id)).toEqual([9, 7, 8]);
        const html = renderToStaticMarkup(<Routes b={b} open={vi.fn()} />);
        expect(html).toContain('№2');
        expect(html).toContain('Восточная → Парк');
        expect(html).toContain('Парк → Восточная');
        expect(html).toContain('<li>Восточная</li><li>Центр</li><li>Парк</li>');
    });
    it('sorts by planned departure, not actual departure, and handles next-day minutes', () => {
        expect(scheduledTrips(b.trips, 7).map((t) => t.id)).toEqual([2, 1]);
        const html = renderToStaticMarkup(<Schedules b={b} open={vi.fn()} />);
        expect(html.indexOf('Дневной')).toBeLessThan(html.indexOf('Ночной'));
        expect(html).toContain('25:00');
        expect(html).toContain('На выбранную дату рейсы не запланированы.');
        expect(html).toContain('17.12.2026');
    });
    it('uses the selected route variant in the shared trip form', () => {
        const open = vi.fn();
        addTrip(b, open, 8);
        expect(open).toHaveBeenCalledWith(
            'Добавить рейс',
            { type: 'trip' },
            expect.arrayContaining([
                expect.objectContaining({
                    name: 'line',
                    value: 8,
                    options: expect.arrayContaining([
                        [7, '№12 · вариант 1 · Парк → Центр → Восточная'],
                        [8, '№12 · вариант 2 · Восточная → Центр → Парк'],
                    ]),
                }),
            ]),
        );
    });
    it('shows mutation controls only to permitted operators', () => {
        const editor = { ...b, office: { permissions: ['catalog', 'dispatcher'] } };
        expect(renderToStaticMarkup(<Routes b={editor} open={vi.fn()} />)).toContain('Остановка</button>');
        expect(renderToStaticMarkup(<Routes b={b} open={vi.fn()} />)).not.toContain('Остановка</button>');
        expect(renderToStaticMarkup(<Schedules b={editor} open={vi.fn()} />)).toContain('Рейс</button>');
        expect(renderToStaticMarkup(<Schedules b={b} open={vi.fn()} />)).not.toContain('Рейс</button>');
    });
});

it('показывает путь действующего объезда и не берёт геометрию архивной версии', () => {
    const line = lines[0];
    const edition = {
        line_id: line.id,
        starts: '2026-12-01',
        ends: '2026-12-31',
        detour: true,
        reason: 'Объезд',
        meters: 9000,
        points: [],
    };
    const network = {
        batches: [],
        editions: [
            { ...edition, id: 51, geometry: { type: 'LineString' as const, coordinates: [] } },
            { ...edition, id: 52 },
        ],
        effective: { [line.id]: { edition: 52, platforms: ['c', 'a'], version: 'r2' } },
    };
    const view = mappedRoute({ ...b, network }, line);
    expect(view.route.path).toEqual([3, 1]);
    expect(view.route.platforms).toEqual(['c', 'a']);
    expect(view.route.geometry).toBeUndefined();
    expect(mappedRoute({ ...b, network: { ...network, effective: {} } }, line).route.path).toEqual([3, 2, 1]);
    expect(localBackdrop({ ...b, depot_id: 27, network })).toBeNull();
    expect(localBackdrop({ ...b, depot_id: 27, network, has_local_map: true })).toBe('/local-map/depot-27.json');
    expect(localBackdrop({ ...b, mogilev_populated: true })).toBe('/local-map/mogilev.json');
});
it('ограничивает импорт и не навязывает источники города', () => {
    const view = renderToStaticMarkup(<Routes b={b} open={vi.fn()} datasets={vi.fn()} />);
    expect(view).toContain('Карта');
    expect(view).not.toContain('Могил');
    expect(view).not.toContain('Импорт геоданных');
    expect(view).not.toContain('Геоданные</button>');
    const catalog = renderToStaticMarkup(<Routes b={{ ...b, role: 'admin' }} open={vi.fn()} datasets={vi.fn()} />);
    expect(catalog).toContain('Импорт геоданных');
    expect(catalog).toContain('Геоданные</button>');
    expect(catalog).toContain('Источники и импорт');
    expect(renderToStaticMarkup(<Schedules b={b} open={vi.fn()} />)).not.toContain('Отправления из источников');
});

it('держит поиск и команды в панелях, а кнопки строки за пределами номера варианта', () => {
    const html = renderToStaticMarkup(<Routes b={{ ...b, role: 'admin' }} open={vi.fn()} datasets={vi.fn()} />);
    expect(html.match(/class="registry-bar no-print"/g)).toHaveLength(3);
    expect(html).toContain('<td data-label="Вариант">1</td>');
    expect(html).toContain('data-label="Операции" class="no-print"><div class="button-group"><button');
    expect(html).toContain('Поиск остановки и управление');
    expect(html).toContain('Импорт маршрутов');
    expect(html).toContain('aria-label="Последовательность остановок"');
    expect(html).toContain('class="stations"');
});

it('учитывает пропуск остановки на объезде в обеих таблицах реестра', () => {
    const line = lines[0];
    const network = {
        batches: [],
        editions: [
            {
                id: 52,
                line_id: line.id,
                starts: '2026-12-01',
                ends: '2026-12-31',
                detour: true,
                reason: 'Объезд',
                meters: 9000,
                points: [],
            },
        ],
        effective: { [line.id]: { edition: 52, platforms: ['c', 'a'], version: 'r2' } },
    };
    const html = renderToStaticMarkup(<Routes b={{ ...b, network, lines: [line] }} open={vi.fn()} />);
    expect(html).toContain('≈ 9 км');
    expect(html).toContain('<small>Объезд</small>');
    expect(html).toContain('2 остановки');
    expect(html.split('<b>Центр</b>')[1].split('</tr>')[0]).toContain('data-label="Маршруты">—');
});

it('различает число маршрутов и направлений на пересадочной остановке', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ ...lines[0], id: i + 21, code: String(i + 1) }));
    const html = renderToStaticMarkup(
        <Routes b={{ ...b, lines: [...rows, { ...rows[0], id: 30, variant: 1 }] }} open={vi.fn()} />,
    );
    expect(html).toContain('6 маршрутов · Центр');
    expect(html).toContain('7 направлений');
    expect(html).toContain('Направления через остановку');
    expect(html).toContain('№1, №2, №3, №4, №5, №6');
});

it('сохраняет дорожные изгибы, разрывы и историю поворота при прохождении остановки', () => {
    const graph: BusGraph = {
        dates: ['2026-01-01T00:00:00Z'],
        excluded: 0,
        edges: [
            [[0, 0], 0, [1]],
            [[0, 0.001], 1, [2]],
            [[0.001, 0.001], 3, []],
            [[0.001, 0.001], 3, [4]],
            [[0.002, 0.001], 4, []],
        ],
        matches: { а: [[0, [0, 0], 'a']], б: [[3, [0.001, 0.001], 'b']], в: [[4, [0.002, 0.001], 'c']] },
    };
    expect(validGraph(graph)).toBe(true);
    const legs = trace(graph, ['А', 'Б', 'В']);
    expect(legs).toHaveLength(1);
    expect(legs[0].meters).toBe(222);
    expect(legs[0].points).toEqual([
        [0, 0],
        [0, 0.001],
        [0.001, 0.001],
    ]);
    expect(trace(graph, ['А', 'Пропуск', 'Б', 'В']).map((l) => l.index)).toEqual([2]);
    expect(trace(graph, ['Б', 'А'])).toEqual([]);
    expect(trace(graph, ['А', 'Б'], 200)).toEqual([]);
    graph.matches.д = [[4, [0.0012, 0.001], 'd']];
    graph.matches.е = [[4, [0.0016, 0.001], 'e']];
    expect(trace(graph, ['Д', 'Е'])[0].meters).toBe(44);
    expect(trace(graph, ['Е', 'Д'])).toEqual([]);
    graph.matches.д.unshift([4, [0.0011, 0.001], 'far']);
    graph.matches.е.push([4, [0.0018, 0.001], 'farther']);
    expect(trace(graph, ['Д', 'Е'])[0]).toMatchObject({ meters: 44, start: 'd', end: 'e' });
    graph.matches.б.push([3, [0.0015, 0.001], 'b2']);
    expect(trace(graph, ['А', 'Б'])[0].end).toBe('b');
    graph.edges[1][2] = [55];
    expect(validGraph(graph)).toBe(false);
});
it('сопоставляет форматы названий, но оставляет разные номера и цвета маршрутов', () => {
    expect(nameKey('ул. Королёва')).toBe(nameKey('Королева улица'));
    expect(nameKey('Средняя Школа №13')).toBe(nameKey('СШ 13'));
    expect(new Set(Array.from({ length: 44 }, (_, n) => lineColor(String(n + 1)))).size).toBe(44);
});

it('различает причины разрыва и выбирает защищённый слой только в контексте смены', () => {
    expect(pathIssue('directed_cut')).toContain('односторонние');
    expect(pathIssue('barrier_cut')).toContain('ворота');
    expect(pathIssue('check_turns_and_approaches')).toContain('поворотов');
    expect(localBackdrop({ ...b, id: 42, has_private_map: true, has_local_map: true })).toBe(
        '/api/v1/shifts/42/road-map',
    );
});

it('создаёт оценочный черновик только по выбранным позициям и отличает встречные направления', () => {
    const ctx = { date: '2026-12-21', line: 9, direction: 'Парк → Центр' };
    const choice = {
        stop: 1,
        place: {
            id: 'node/4',
            received: '2026-12-22',
            kind: 'stop' as const,
            date: '2026-12-20T14:00:00Z',
            name: 'Парк',
            points: [[27, 53] as [number, number]],
        },
    };
    const pack = platformDraft(ctx, ' v1 ', [choice]);
    expect(pack.manifest).toMatchObject({
        starts: ctx.date,
        ends: ctx.date,
        retrieved: '2026-12-22',
        quality: 'estimate',
        version: 'v1',
    });
    expect(pack.features[0]).toMatchObject({
        stop: 1,
        geometry: { coordinates: [27, 53] },
        observation: { id: 'node/4', at: '2026-12-20T14:00:00Z', received: '2026-12-22' },
    });
    expect(platformDraft({ ...ctx, line: 8 }, 'v2', [choice]).features[0].id).not.toEqual(pack.features[0].id);
    expect(() => platformDraft(ctx, 'v2', [choice, { ...choice, stop: 3 }])).toThrow();
    expect(() => platformDraft(ctx, 'v2', [])).toThrow();
    expect(() =>
        platformDraft(ctx, 'unknown', [{ ...choice, place: { ...choice.place, received: undefined } }]),
    ).toThrow();
});
it('сохраняет карту при перестановке прав и очищает при отзыве', () => {
    const k = (permissions: string[]) => routeAccessKey({ ...b, id: 4, depot_id: 1, office: { permissions } });
    expect(k(['catalog', 'dispatcher'])).toEqual(k(['dispatcher', 'catalog', 'catalog']));
    expect(k(['catalog', 'dispatcher'])).not.toEqual(k(['dispatcher']));
});

it('считает привязки по конкретной платформе и не отбрасывает нулевые координаты', () => {
    const platform = {
        key: 'in',
        coordinates: [30, 53] as [number, number],
        dataset: 1,
        direction: 'К вокзалу',
        quality: 'verified',
    };
    const stop = { ...b.stops[0], platforms: [platform] };
    expect(hasPosition(stop, 'in')).toBe(true);
    expect(hasPosition(stop, 'out')).toBe(false);
    expect(hasPosition(stop)).toBe(false);
    expect(hasPosition({ ...stop, latitude: 0 })).toBe(false);
    expect(hasPosition({ ...stop, latitude: 0, longitude: 0 })).toBe(true);
    expect(hasPosition(undefined, 'in')).toBe(false);
});

it('разделяет пропуски повторной остановки и не предлагает привязанное первое вхождение', () => {
    const place = {
        id: 'node/17',
        kind: 'stop' as const,
        date: '2026-12-20T14:00:00Z',
        name: 'Парк',
        points: [[27, 53] as [number, number]],
    };
    const html = renderToStaticMarkup(
        <PlatformDraft
            context={{ line: 7, direction: 'В парк', date: b.date }}
            path={[1, 2, 1, 1]}
            names={new Map([[1, 'Парк']])}
            candidates={[[], [], [place], [place]]}
            disabled={true}
            zoom={vi.fn()}
            save={vi.fn()}
        />,
    );
    expect(html).toContain('3. Парк');
    expect(html).toContain('4. Парк');
    expect(html).not.toContain('1. Парк');
    expect(html.match(/<select/g)).toHaveLength(2);
    expect(html).toContain('<select disabled');
});

it('пока карта не готова, сохраняет заголовок и блокирует команды карты', () => {
    const html = renderToStaticMarkup(<GeoMap b={b} data={null} />);
    expect(html).toContain('<h3>Карта сети</h3>');
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html).not.toContain('Объект карты');
});

it('сразу открывает одну карту рядом с реестром и не монтирует инспектор без запроса', () => {
    const datasets = vi.fn();
    const html = renderToStaticMarkup(<Routes b={{ ...b, role: 'admin' }} open={vi.fn()} datasets={datasets} />);
    expect(html.match(/class="map-canvas"/g)).toHaveLength(1);
    expect(html).toContain('class="route-workspace"');
    expect(html).toContain('class="network-registers"');
    expect(html).not.toContain('Вернуться к карте');
    expect(datasets).not.toHaveBeenCalled();
});

it('объединяет встречные платформы, сохраняя исходные объекты и даты', () => {
    const ctx = { date: '2026-12-20', line: 9, direction: 'В парк' };
    const place = {
        id: 'node/11',
        date: '2026-12-18T12:00:00Z',
        received: '2026-12-19',
        kind: 'stop' as const,
        name: 'Центр',
        points: [[30, 53] as [number, number]],
    };
    const a = { ...ctx, stop: 3, ordinal: 1, place };
    const z = {
        ...a,
        line: 8,
        direction: 'Из парка',
        place: { ...place, id: 'node/12', points: [[30.1, 53] as [number, number]] },
    };
    const base = { ...platformDraft(ctx, 'a', [{ stop: 4, place: { ...place, id: 'node/10' } }]), checksum: 'abc' };
    const snapshot = structuredClone(base);
    const pack = mergePlatforms(1, ctx.date, 'b', [a, z], base);
    expect(pack.features).toHaveLength(3);
    expect(pack.features[0]).toEqual(snapshot.features[0]);
    expect(pack.features[1]).toMatchObject({ line: 9, ordinal: 1, stop: 3, observation: { id: 'node/11' } });
    expect(pack.features[2]).toMatchObject({ line: 8, ordinal: 1, stop: 3, observation: { id: 'node/12' } });
    expect(pack.manifest.parent).toEqual({ version: 'a', checksum: 'abc' });
    expect(base).toEqual(snapshot);
    for (const format of ['json', 'geojson', 'csv'] as const) expect(decodeSet(encodeSet(pack, format))).toEqual(pack);
    const dataset = {
        ...base,
        state: 'active' as const,
        id: 5,
        count: 1,
        history: [],
        periods: [
            { starts: '2026-12-19', ends: '2026-12-19' },
            { starts: '2026-12-21', ends: '2026-12-22' },
        ],
    };
    expect(activePlatforms([dataset], ctx.date)).toBeUndefined();
    expect(activePlatforms([dataset], '2026-12-21')).toEqual(dataset);
    expect(() => mergePlatforms(1, ctx.date, 'b', [a, { ...z, place }], base)).toThrow();
    expect(() => mergePlatforms(1, ctx.date, 'b', [a, { ...z, line: a.line }], base)).toThrow();
    expect(() => mergePlatforms(1, ctx.date, 'b', [{ ...a, date: '2026-12-21' }], base)).toThrow();
    expect(() => mergePlatforms(1, ctx.date, 'b', [a], pack)).toThrow();
});
