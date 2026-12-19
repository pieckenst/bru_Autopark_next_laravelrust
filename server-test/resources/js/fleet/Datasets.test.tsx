import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vite-plus/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { correctedVersion } from './GeoMap';
import { Datasets, type Dataset } from './Datasets';
import { uploadParts, decodeSet, encodeSet, type Bundle } from './datasetFiles';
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
    it('создаёт отдельную оценочную версию при уточнении одной платформы', () => {
        const draft = correctedVersion(
            { ...pack, manifest: { ...pack.manifest, quality: 'verified' } },
            'точка-1',
            [30, 54],
            'v2',
            'Сверка',
            '2026-03-16',
        );
        expect(draft.checksum).toBeUndefined();
        expect(draft.manifest.quality).toBe('estimate');
        expect(draft.manifest.parent?.checksum).toBe(pack.checksum);
        expect(draft.features[1]).toEqual(pack.features[1]);
        expect(pack.features[0].geometry).toEqual({ type: 'Point', coordinates: [10, 20] });
        expect(() => correctedVersion(pack, 'точка-1', [50, 91], 'v3', 'Сверка', '2026-03-16')).toThrow();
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
