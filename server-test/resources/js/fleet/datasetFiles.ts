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
    parent?: { version: string; checksum?: string };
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
                ...(geometry === null ? { geometryExplicit: true } : {}),
            })),
        });
    const rows = [
        ['record', 'payload'],
        ['manifest', JSON.stringify({ manifest, checksum })],
        ...features.map((f) => ['feature', JSON.stringify(f)]),
    ];
    return rows.map((row) => row.map((v) => '"' + v.replaceAll('"', '""') + '"').join(',')).join('\r\n');
}

export function coordinate(p: unknown) {
    return (
        Array.isArray(p) &&
        p.length === 2 &&
        Number.isFinite(p[0]) &&
        Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90
    );
}
function validateFeature(kind: Layer, f: Feature, checksum?: string) {
    const g = f.geometry as { type?: string; coordinates?: unknown } | null;
    const points = g?.coordinates;
    if (kind === 'stops') {
        if (g?.type !== 'Point' || !coordinate(points)) throw new Error('Нужна точка WGS84 в порядке долгота, широта.');
    } else if (kind === 'matrix' || kind === 'routes') {
        if (
            g?.type !== 'LineString' ||
            !Array.isArray(points) ||
            points.length < 2 ||
            points.length > 2000 ||
            !points.every(coordinate) ||
            !points.some((p) => p[0] !== points[0][0] || p[1] !== points[0][1])
        )
            throw new Error('Проверь точки линии WGS84 в порядке долгота, широта.');
        if (
            kind === 'routes' &&
            (!Array.isArray(f.path) ||
                f.path.length < 2 ||
                f.path.length > 150 ||
                !f.path.every((p) => typeof p === 'string' && p.trim()) ||
                !Array.isArray(f.points) ||
                f.points.length !== f.path.length - 2 ||
                (!(f.duration_min === undefined && typeof checksum === 'string' && /^[a-f0-9]{64}$/.test(checksum)) &&
                    (typeof f.duration_min !== 'number' ||
                        !Number.isInteger(f.duration_min) ||
                        f.duration_min < 1 ||
                        f.duration_min > 2880 ||
                        f.duration_min <= (f.points.at(-1)?.departure ?? 0))))
        )
            throw new Error('Проверь платформы и время прибытия на конечную.');
    } else if (g != null) throw new Error('В этом слое геометрия должна отсутствовать.');
}

// Each CSV payload is one JSON record. Its embedded CR/LF characters are JSON escapes.
export function decodeSet(source: string): Bundle {
    const raw = source.replace(/^\uFEFF/, '').trim();
    let data;
    if (raw.startsWith('{')) {
        data = JSON.parse(raw);
        if (data.type === 'FeatureCollection') {
            if (!Array.isArray(data.features)) throw new Error('В GeoJSON нужен массив объектов features.');
            data.features = data.features.map(
                (f: {
                    type: string;
                    id: string;
                    geometry: unknown;
                    geometryExplicit?: boolean;
                    properties: object;
                }) => {
                    if (
                        !f ||
                        typeof f !== 'object' ||
                        Array.isArray(f) ||
                        f.type !== 'Feature' ||
                        !Object.hasOwn(f, 'geometry') ||
                        (Object.hasOwn(f, 'geometryExplicit') &&
                            (f.geometryExplicit !== true || f.geometry !== null)) ||
                        !f.properties ||
                        typeof f.properties !== 'object' ||
                        Array.isArray(f.properties) ||
                        'geometry' in f.properties ||
                        'id' in f.properties
                    )
                        throw new Error('Проверь свойства GeoJSON.');
                    return {
                        ...f.properties,
                        id: f.id,
                        ...(f.geometry == null && !f.geometryExplicit ? {} : { geometry: f.geometry }),
                    };
                },
            );
            delete data.type;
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
        if (rows[0] && Object.hasOwn(rows[0], 'features')) throw new Error('В заголовке CSV не должно быть features.');
        data = { ...rows[0], features: rows.slice(1) };
    }
    const meta = data.manifest;
    if (
        Object.keys(data).some((k) => !['manifest', 'checksum', 'features'].includes(k)) ||
        !meta ||
        typeof meta.kind !== 'string' ||
        !Object.hasOwn(layers, meta.kind) ||
        meta.format !== 1 ||
        !Array.isArray(data.features) ||
        !data.features.length ||
        data.features.length > 25000 ||
        typeof meta.version !== 'string' ||
        typeof meta.source !== 'string' ||
        !data.features.every((f: Feature) => typeof f?.id === 'string')
    )
        throw new Error('Проверь манифест формата 1 и список объектов.');
    for (const f of data.features) validateFeature(meta.kind, f, data.checksum);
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

const encoder = new TextEncoder();
async function checksumOf(text: string) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text));
    return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}

export async function readBundle(file: Pick<File, 'size' | 'text'>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (file.size > 24000000) throw new Error('Размер файла превышает 24 МБ.');
    const text = await file.text();
    signal.throwIfAborted();
    return decodeSet(text);
}

export type UploadStatus = { total: number | null; dataset: number | null; parts: Record<string, string> };
type Resume = {
    inspect: (bundle: string) => Promise<UploadStatus>;
    progress: (bundle: string, total: number, received: number) => void;
};

export async function uploadParts(
    pack: Bundle,
    send: (part: { bundle: string; part: number; total: number; chunk: string; signature: string }) => Promise<void>,
    signal?: AbortSignal,
    resume?: Resume,
) {
    if (!globalThis.crypto?.subtle)
        throw new Error('Для проверки контрольной суммы открой систему по HTTPS или на локальном компьютере.');
    const text = JSON.stringify(pack);
    const bytes = encoder.encode(text);
    const size = 500000;
    const total = Math.ceil(bytes.length / size);
    if (total > 48) throw new Error('Пакет превышает 24 МБ после преобразования в JSON.');
    const bundle = await checksumOf(text);
    signal?.throwIfAborted();
    const status = await resume?.inspect(bundle);
    signal?.throwIfAborted();
    if (status?.dataset != null) return bundle;
    if (status?.total != null && status.total !== total)
        throw new Error('Число частей отличается. Откажись от прежней загрузки перед изменением разбивки.');
    const saved = status?.parts ?? {};
    let received = Object.keys(saved).length;
    resume?.progress(bundle, total, received);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let i = 0; i < total; i++) {
        const chunk = decoder.decode(bytes.subarray(i * size, (i + 1) * size), { stream: i < total - 1 });
        const signature = await checksumOf(chunk);
        signal?.throwIfAborted();
        const part = i + 1;
        if (Object.hasOwn(saved, part)) {
            if (saved[part] !== signature)
                throw new Error('Контрольная сумма принятой части ' + part + ' отличается. Проверь файл и разбивку.');
            continue;
        }
        await send({ bundle, part, total, chunk, signature });
        signal?.throwIfAborted();
        received++;
        resume?.progress(bundle, total, received);
    }
    return bundle;
}
