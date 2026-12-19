export const layers = {
    stops: 'Платформы и остановки',
    routes: 'Маршрутная сеть',
    matrix: 'Холостые переезды',
    schedules: 'Расписания',
    depots: 'Ворота депо',
    restrictions: 'Запреты проезда',
};
export type Layer = keyof typeof layers;
export type Reference = { id: number; kind: Layer; version: string; checksum: string };
export const sourceSummary = (refs?: Reference[] | null) =>
    refs?.map((r) => layers[r.kind] + ' №' + r.id + ' · ' + r.version).join(' / ') ||
    (refs ? 'Без импортированных наборов' : 'До ввода реестра версий');

export type Manifest = {
    kind: Layer;
    format: number;
    version: string;
    source: string;
    retrieved: string;
    starts: string;
    ends: string;
    quality: 'verified' | 'estimate';
    license: string;
    routing: Record<string, unknown>;
};
export type Feature = { id: string; geometry?: unknown; [k: string]: unknown };
export type Bundle = { manifest: Manifest; checksum?: string; features: Feature[] };
export type FileKind = 'json' | 'geojson' | 'csv';

export function encodeSet({ manifest, checksum, features }: Bundle, type: FileKind) {
    if (type === 'json') return JSON.stringify({ manifest, checksum, features }, null, 2);
    if (type === 'geojson')
        return JSON.stringify({
            type: 'FeatureCollection',
            manifest,
            checksum,
            features: features.map(({ id, geometry, ...properties }) => ({
                type: 'Feature',
                id,
                properties,
                geometry: geometry ?? null,
            })),
        });
    const rows = [
        ['record', 'payload'],
        ['manifest', JSON.stringify({ manifest, checksum })],
        ...features.map((f) => ['feature', JSON.stringify(f)]),
    ];
    return rows.map((row) => row.map((v) => '"' + v.replaceAll('"', '""') + '"').join(',')).join('\r\n');
}

// Each CSV payload is one JSON record. Its embedded CR/LF characters are JSON escapes.
export function decodeSet(source: string): Bundle {
    const raw = source.replace(/^\uFEFF/, '').trim();
    let data;
    if (raw.startsWith('{')) {
        data = JSON.parse(raw);
        if (data.type === 'FeatureCollection') {
            data.features = data.features.map(
                (f: { type: string; id: string; geometry: unknown; properties: object }) => {
                    if (f.type !== 'Feature' || !f.properties || 'geometry' in f.properties || 'id' in f.properties)
                        throw new Error('Проверь свойства GeoJSON.');
                    return { ...f.properties, id: f.id, ...(f.geometry == null ? {} : { geometry: f.geometry }) };
                },
            );
        }
    } else {
        const [head, ...lines] = raw.split(/\r?\n/);
        if (head !== '"record","payload"' && head !== 'record,payload')
            throw new Error('Ожидается CSV с колонками record и payload.');
        const rows = lines.map((line, i) => {
            const match = /^"(manifest|feature)","((?:[^"]|"")*)"$/.exec(line);
            if (!match || match[1] !== (i === 0 ? 'manifest' : 'feature'))
                throw new Error('Проверь строку CSV ' + (i + 2));
            return JSON.parse(match[2].replaceAll('""', '"'));
        });
        data = { ...rows[0], features: rows.slice(1) };
    }
    const meta = data.manifest;
    if (
        !meta ||
        !Object.hasOwn(layers, meta.kind) ||
        meta.format !== 1 ||
        !Array.isArray(data.features) ||
        !data.features.length ||
        typeof meta.version !== 'string' ||
        typeof meta.source !== 'string' ||
        !data.features.every((f: Feature) => typeof f?.id === 'string')
    )
        throw new Error('Проверь манифест формата 1 и список объектов.');
    return { manifest: meta, checksum: data.checksum, features: data.features };
}

export function exportSet(bundle: Bundle, type: FileKind) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
        new Blob([encodeSet(bundle, type)], { type: type === 'csv' ? 'text/csv' : 'application/json' }),
    );
    link.download = bundle.manifest.kind + '-' + bundle.manifest.version.replace(/[^\p{L}\d_.-]/gu, '_') + '.' + type;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
