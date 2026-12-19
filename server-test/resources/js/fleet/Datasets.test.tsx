import { describe, it, expect, vi } from 'vite-plus/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Datasets, type Dataset } from './Datasets';
import { decodeSet, encodeSet, type Bundle } from './datasetFiles';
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
