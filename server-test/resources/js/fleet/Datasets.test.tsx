import { lookup, stopCandidates, directed, type Backdrop } from './MapLookup';
import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vite-plus/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { correctedVersion, parseBackdrop, arrowSegment } from './GeoMap';
import { Datasets, UploadPanel, type Dataset } from './Datasets';
import { uploadParts, readBundle, decodeSet, encodeSet, type Bundle } from './datasetFiles';
import type { Board } from './model';
const pack: Bundle = {
    manifest: {
        kind: 'stops',
        format: 1,
        version: 'v1',
        source: 'Реестр "Платформы", строка\n2',
        starts: '2026-01-01',
        ends: '2026-12-31',
        retrieved: '2026-01-02',
        quality: 'estimate',
        license: 'internal',
        routing: {},
    },
    checksum: 'a'.repeat(64),
    features: [
        { id: 'точка-1', geometry: { type: 'Point', coordinates: [10, 20] }, direction: 'на восток', stop: 7 },
        { id: 'точка-2', direction: 'на запад', stop: 8, geometry: { type: 'Point', coordinates: [11, 20] } },
    ],
};
describe('Геоданные', () => {
    for (const format of ['json', 'geojson', 'csv'] as const)
        it('обмен с манифестом и контрольной суммой · ' + format, () => {
            expect(decodeSet('\uFEFF' + encodeSet(pack, format))).toEqual(pack);
        });
    it('проверяет коллекцию, типы и диапазон координат', () => {
        for (const features of [null, {}, 'x', [null], [1], [{ type: 'Feature', properties: 'x', geometry: null }]]) {
            expect(() =>
                decodeSet(JSON.stringify({ type: 'FeatureCollection', manifest: pack.manifest, features })),
            ).toThrow(/GeoJSON/);
        }
        for (const geometry of [
            null,
            {},
            { type: 'Point' },
            { type: 'Point', coordinates: [1, 91] },
            { type: 'Point', coordinates: ['1', 10] },
            { type: 'LineString', coordinates: [1, 1] },
        ]) {
            expect(() => decodeSet(JSON.stringify({ ...pack, features: [{ id: 'p', geometry }] }))).toThrow(/WGS84/);
        }
    });
    it('различает старую выгрузку с суммой и новую трассу без прибытия', () => {
        const previous = {
            ...pack,
            manifest: { ...pack.manifest, kind: 'routes' },
            features: [
                {
                    id: 'a',
                    line: 3,
                    path: ['a', 'b'],
                    points: [],
                    meters: 350,
                    geometry: {
                        type: 'LineString',
                        coordinates: [
                            [10, 20],
                            [11, 20],
                        ],
                    },
                },
            ],
        };
        expect(decodeSet(JSON.stringify(previous))).toEqual(previous);
        expect(() => decodeSet(JSON.stringify({ ...previous, checksum: undefined }))).toThrow(/конечную/);
    });
    it('передаёт UTF-8 по частям без разрыва символов', async () => {
        const big = { ...pack, features: [{ ...pack.features[0], note: 'Могилёв🚍'.repeat(120000) }] };
        const parts: string[] = [];
        const digest = await uploadParts(big, async (p) => {
            expect(p.signature).toBe(createHash('sha256').update(p.chunk, 'utf8').digest('hex'));
            expect(p.part).toBe(parts.push(p.chunk));
        });
        expect(parts.length).toBeGreaterThan(3);
        expect(digest).toBe(createHash('sha256').update(JSON.stringify(big), 'utf8').digest('hex'));
        expect(JSON.parse(parts.join(''))).toEqual(big);
    });
    it('принимает части вне очереди, пропускает только совпадающие суммы и сохраняет прогресс при сбое', async () => {
        const big = { ...pack, features: [{ id: 'a', note: '🚍'.repeat(375000) }] };
        const parts: Record<string, string> = {};
        const digest = await uploadParts(big, async (p) => {
            parts[p.part] = p.signature;
        });
        const progress = vi.fn();
        const inspect = vi.fn(async () => ({ dataset: null, total: 4, parts: { 2: parts[2], 4: parts[4] } }));
        const sent: number[] = [];
        await expect(
            uploadParts(
                big,
                async (p) => {
                    sent.push(p.part);
                    if (p.part === 3) throw new Error('Обрыв');
                },
                undefined,
                { inspect, progress },
            ),
        ).rejects.toThrow('Обрыв');
        expect(inspect).toHaveBeenCalledWith(digest);
        expect(sent).toEqual([1, 3]);
        expect(progress.mock.calls).toEqual([
            [digest, 4, 2],
            [digest, 4, 3],
        ]);
        const send = vi.fn(async () => {});
        await uploadParts(big, send, undefined, {
            inspect: async () => ({ dataset: null, total: 4, parts }),
            progress,
        });
        await uploadParts(big, send, undefined, {
            inspect: async () => ({ dataset: 8, total: 4, parts: {} }),
            progress,
        });
        expect(send).not.toHaveBeenCalled();
        for (const status of [
            { total: 4, parts: { 1: 'wrong' } },
            { total: 3, parts },
        ]) {
            await expect(
                uploadParts(big, send, undefined, { inspect: async () => ({ ...status, dataset: null }), progress }),
            ).rejects.toThrow();
        }
        expect(send).not.toHaveBeenCalled();
        await uploadParts(big, send, undefined, {
            inspect: async () => ({ dataset: null, total: null, parts: {} }),
            progress,
        });
        expect(send).toHaveBeenCalledTimes(4);
    });

    it('создаёт отдельную оценочную версию при уточнении одной платформы', () => {
        const original: Bundle = { ...pack, manifest: { ...pack.manifest, quality: 'verified' } };
        const before = structuredClone(original);
        const draft = correctedVersion(original, 'точка-1', [30, 54], 'v2', 'Сверка', '2026-03-16');
        expect(original).toStrictEqual(before);
        expect(draft.features).toStrictEqual([
            { ...before.features[0], geometry: { type: 'Point', coordinates: [30, 54] } },
            before.features[1],
        ]);
        expect(draft.manifest.parent).toEqual({ version: 'v1', checksum: before.checksum });
        expect(draft.checksum).toBeUndefined();
        expect(draft.manifest.quality).toBe('estimate');
        expect(draft.manifest.parent?.checksum).toBe(pack.checksum);
        expect(draft.features[1]).toEqual(pack.features[1]);
        expect(pack.features[0].geometry).toEqual({ type: 'Point', coordinates: [10, 20] });
        expect(() => correctedVersion(pack, 'точка-1', [50, 91], 'v3', 'Сверка', '2026-03-16')).toThrow();
    });
    it('сохраняет отсутствие геометрии, явный null, расширения и сумму', () => {
        const data = {
            ...pack,
            manifest: { ...pack.manifest, kind: 'depots' as const, other: 7 },
            features: [
                { id: 'a', extra: 'a' },
                { id: 'b', geometry: null },
            ],
        };
        for (const format of ['geojson', 'json', 'csv'] as const)
            expect(decodeSet(encodeSet(data, format))).toStrictEqual(data);
        for (const kind of [['stops'], {}, 42, null])
            expect(() => decodeSet(JSON.stringify({ ...pack, manifest: { ...pack.manifest, kind } }))).toThrow();
        expect(() => decodeSet(JSON.stringify({ ...pack, extra: true }))).toThrow();
    });
    it('останавливает ожидающее чтение и отправку после смены контекста', async () => {
        const context = new AbortController();
        let finish!: (s: string) => void;
        const reading = readBundle(
            {
                size: 1,
                text: () =>
                    new Promise<string>((resolve) => {
                        finish = resolve;
                    }),
            },
            context.signal,
        );
        context.abort();
        finish(JSON.stringify(pack));
        await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
        for (const size of [1, 600000]) {
            const scope = new AbortController();
            const send = vi.fn(async () => scope.abort());
            await expect(
                uploadParts({ ...pack, features: [{ id: 'a'.repeat(size) }] }, send, scope.signal),
            ).rejects.toMatchObject({ name: 'AbortError' });
            expect(send).toHaveBeenCalledTimes(1);
        }
    });
    it('скрывает подсказку о повторном выборе файла во время передачи', () => {
        const panel = (busy: boolean, received = 1) =>
            renderToStaticMarkup(
                <UploadPanel
                    upload={{ bundle: 'abc', received, total: 2 }}
                    busy={busy}
                    open={vi.fn()}
                    assemble={vi.fn()}
                />,
            );
        expect(panel(true)).toContain('принято 1 из 2');
        expect(panel(true)).not.toContain('Выбери исходный файл');
        expect(panel(false)).toContain('Выбери исходный файл');
        expect(panel(false, 2)).not.toContain('Выбери исходный файл');
    });
    it('предлагает сборку только полного пакета', () => {
        const view = (received: number) =>
            renderToStaticMarkup(
                <Datasets b={{ uploads: [{ bundle: 'abc', received, total: 2 }] } as Board} open={vi.fn()} />,
            );
        expect(view(1)).toContain('Отказаться от пакета');
        expect(view(1)).not.toContain('Собрать версию');
        expect(view(2)).toContain('Собрать версию');
    });
    it('проверяет все дороги до отрисовки и пропускает повторы на линии', () => {
        const road = [
            'primary',
            '',
            [
                [1, 1],
                [2, 2],
            ],
        ];
        const layer = { timestamp: '2026-03-16T00:00:00Z', source: 'OSM', roads: [road] };
        expect(parseBackdrop(layer)).toEqual(layer);
        for (const bad of [
            null,
            ['a', 1, []],
            [
                'a',
                'b',
                [
                    [0, 0],
                    [1, 91],
                ],
            ],
        ])
            expect(() => parseBackdrop({ ...layer, roads: [road, bad] })).toThrow();
        expect(
            arrowSegment([
                [0, 1],
                [0, 1],
                [0, 1],
                [0, 0],
            ]),
        ).toBe(2);
        expect(
            arrowSegment([
                [0, 0],
                [0, 1],
                [0, 1],
                [0, 1],
            ]),
        ).toBe(0);
        expect(
            arrowSegment([
                [1, 1],
                [1, 1],
            ]),
        ).toBe(-1);
    });
    it('отклоняет файл без манифеста', () => {
        expect(() => decodeSet('{"type":"FeatureCollection","features":[]}')).toThrow();
        expect(() => decodeSet('record,payload\n"feature","{}"')).toThrow();
    });
    it('разделяет проверку и ввод в действие по ролям', () => {
        const item: Dataset = {
            id: 1,
            state: 'checked',
            manifest: pack.manifest,
            checksum: 'abc',
            count: 2,
            history: [],
        };
        const render = (role: string) =>
            renderToStaticMarkup(<Datasets b={{ role, datasets: [item] } as Board} open={vi.fn()} />);
        expect(render('admin')).toContain('Утвердить и активировать');
        expect(render('catalog')).not.toContain('Утвердить и активировать');
        expect(render('catalog')).toContain('Проверить');
    });
});

it('сохраняет обе стороны улицы, не назначает платформу по дому и не смешивает номера зданий', () => {
    const date = '2026-01-01T00:00:00Z';
    const layer: Backdrop = {
        timestamp: date,
        roads: [
            [
                'primary',
                'улица Северная',
                [
                    [1, 1],
                    [2, 2],
                ],
            ],
        ],
        places: [
            { id: 'node/1', kind: 'stop', name: 'Улица Северная', date, points: [[1, 1]] },
            { id: 'node/2', kind: 'stop', name: 'Северная улица', date, points: [[2, 2]] },
            {
                id: 'way/3',
                kind: 'building',
                name: 'Северная 3',
                date,
                points: [
                    [2, 3],
                    [3, 4],
                ],
            },
            {
                id: 'way/4',
                kind: 'building',
                name: 'Северная 33',
                date,
                points: [
                    [2, 3],
                    [3, 4],
                ],
            },
        ],
    };
    expect(lookup(layer, 'ул. Северная 3').map((x) => x.id)).toEqual(['way/3']);
    expect(stopCandidates(layer, ['Северная', 'Северная 3', 'ул.']).map((x) => x.length)).toEqual([2, 0, 0]);
    expect(lookup(layer, 'северная').filter((x) => x.kind === 'street')).toHaveLength(1);
});

it('не достраивает обратное направление и отклоняет несовместимую геометрию графа', () => {
    const stamp = '2026-01-01T00:00:00Z';
    const layer: Backdrop = {
        timestamp: stamp,
        roads: [
            [
                'primary',
                '',
                [
                    [1, 1],
                    [2, 2],
                ],
            ],
        ],
        routing: {
            nodes: { 1: [1, 1], 2: [2, 2] },
            labels: {},
            objects: {},
            graph: stamp,
            profile: { speed_kmh: 20 },
            links: [
                {
                    start: 1,
                    end: 2,
                    purpose: 'transfer',
                    points: [
                        [1, 1],
                        [2, 2],
                    ],
                    meters: 100,
                    seconds: 20,
                },
            ],
        },
    };
    const r = parseBackdrop({ ...layer, source: 'OSM' }).routing!;
    expect(directed(r, '1', '2')?.meters).toBe(100);
    expect(directed(r, '2', '1')).toBeUndefined();
    r.links[0].points?.reverse();
    expect(() => parseBackdrop({ ...layer, source: 'OSM' })).toThrow();
});
