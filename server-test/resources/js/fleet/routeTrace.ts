import type { XY } from './MapLookup';
import { coordinate } from './datasetFiles';
export type Anchor = [number, XY, string];
export type BusGraph = {
    matches: Record<string, Anchor[]>;
    edges: [XY, number, number[]][];
    dates: string[];
    excluded: number;
};
export type TraceLeg = { index: number; points: XY[]; meters: number; start: string; end: string };
export type TraceRequest = { graph: BusGraph; lines: { id: number; names: string[] }[] };
export type Traces = Record<number, TraceLeg[]>;

export function validGraph(g: BusGraph) {
    if (
        !g ||
        !Array.isArray(g.edges) ||
        !g.edges.length ||
        g.edges.length > 250000 ||
        !g.matches ||
        typeof g.matches !== 'object' ||
        Array.isArray(g.matches) ||
        !Number.isSafeInteger(g.excluded) ||
        g.excluded < 0
    )
        return false;
    const valid = (n: number) => Number.isInteger(n) && n >= 0 && n < g.edges.length;
    return (
        g.edges.every(
            (row) =>
                Array.isArray(row) &&
                row.length === 3 &&
                coordinate(row[0]) &&
                (row[1] === -1 || valid(row[1])) &&
                Array.isArray(row[2]) &&
                row[2].every(valid),
        ) &&
        Object.values(g.matches).every(
            (items) =>
                Array.isArray(items) &&
                items.every(
                    (a) =>
                        Array.isArray(a) &&
                        valid(a[0]) &&
                        g.edges[a[0]][1] === a[0] &&
                        coordinate(a[1]) &&
                        typeof a[2] === 'string',
                ),
        )
    );
}

export function nameKey(name: string) {
    return name
        .toLowerCase()
        .replaceAll('ё', 'е')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => !['ул', 'улица', 'вуліца', 'остановка', 'ост'].includes(w))
        .join(' ')
        .replace(/(^| )(средняя школа|школа)(?= |$)/gu, ' сш')
        .trim();
}

// Only contiguous road geometry and the two partial endpoint edges contribute to length.
function length(a: XY, b: XY) {
    const rad = Math.PI / 180;
    const h =
        Math.sin(((a[1] - b[1]) * rad) / 2) ** 2 +
        Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(((a[0] - b[0]) * rad) / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
type Step = { edge: number; meters: number; prev?: Step; source?: Anchor };
function push(q: Step[], v: Step) {
    let i = q.length;
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (q[p].meters <= v.meters) break;
        q[i] = q[p];
        i = p;
    }
    q[i] = v;
}
function take(q: Step[]) {
    const v = q[0],
        last = q.pop()!;
    if (q.length) {
        let i = 0;
        while (i * 2 + 1 < q.length) {
            let c = i * 2 + 1;
            if (c + 1 < q.length && q[c + 1].meters < q[c].meters) c++;
            if (q[c].meters >= last.meters) break;
            q[i] = q[c];
            i = c;
        }
        q[i] = last;
    }
    return v;
}

function advance(g: BusGraph, starts: Anchor[], ends: Anchor[], limit: number) {
    const goals = new Map<number, Anchor[]>();
    for (const a of ends) {
        const list = goals.get(a[0]) ?? [];
        list.push(a);
        goals.set(a[0], list);
    }
    const best = new Map<number, number>();
    const q: Step[] = [];
    let hit: { meters: number; prev: Step; anchor: Anchor } | undefined;
    let direct: { anchor: Anchor; start: string; end: string; meters: number; points: XY[] } | undefined;
    for (const [edge, xy, id] of starts) {
        const meters = length(xy, g.edges[edge][0]);
        // Stops can share a directed edge. Only advance towards its downstream end.
        for (const end of goals.get(g.edges[edge][1]) ?? []) {
            if (meters <= length(end[1], g.edges[edge][0])) continue;
            const m = length(xy, end[1]);
            if (m >= 1 && m <= limit && (!direct || m < direct.meters)) {
                direct = {
                    anchor: [edge, end[1], end[2]],
                    start: id,
                    end: end[2],
                    meters: Math.round(m),
                    points: [xy, end[1]],
                };
            }
        }
        if (meters >= (best.get(edge) ?? Infinity)) continue;
        best.set(edge, meters);
        push(q, { edge, meters, source: [edge, xy, id] });
    }
    while (q.length) {
        const prev = take(q);
        if (prev.meters > limit || prev.meters >= (hit?.meters ?? Infinity)) break;
        if (prev.meters !== best.get(prev.edge)) continue;
        const [xy, , next] = g.edges[prev.edge];
        for (const edge of next) {
            const [p, base] = g.edges[edge];
            for (const end of goals.get(base) ?? []) {
                const meters = prev.meters + length(xy, end[1]);
                if (meters >= 1 && meters <= limit && (!hit || meters < hit.meters))
                    hit = { prev, meters, anchor: [edge, end[1], end[2]] };
            }
            const meters = prev.meters + length(xy, p);
            if (meters <= limit && meters < (best.get(edge) ?? Infinity)) {
                best.set(edge, meters);
                push(q, { edge, meters, prev });
            }
        }
    }
    if (!hit || (direct && direct.meters <= hit.meters)) return direct;
    const points = [hit.anchor[1]];
    let step = hit.prev;
    while (true) {
        points.push(g.edges[step.edge][0]);
        if (!step.prev) break;
        step = step.prev;
    }
    const source = step.source!;
    points.push(source[1]);
    points.reverse();
    return {
        anchor: hit.anchor,
        points: points.filter((p, i) => !i || length(p, points[i - 1]) > 0),
        meters: Math.round(hit.meters),
        start: source[2],
        end: hit.anchor[2],
    };
}

// Revisit only the last leg. Keep its exact incoming state, including turn history.
// Bound work on ambiguous names rather than treating an unconstrained restart as a path.
function alternative(g: BusGraph, starts: Anchor[], via: Anchor[], ends: Anchor[], limit: number) {
    type Path = NonNullable<ReturnType<typeof advance>>;
    let best: { first: Path; second: Path } | undefined;
    for (const candidate of via.slice(0, 16)) {
        const first = advance(g, starts, [candidate], limit);
        if (!first) continue;
        const second = advance(g, [first.anchor], ends, limit);
        if (second && (!best || first.meters + second.meters < best.first.meters + best.second.meters))
            best = { first, second };
    }
    return best;
}

// A failed leg starts a new fragment. A successful leg preserves incoming turn history.
export function trace(g: BusGraph, names: string[], limit = 2500) {
    const legs: TraceLeg[] = [];
    let previous: Anchor[] = [];
    let incoming: Anchor[] = [];
    let via: Anchor[] = [];
    for (let i = 0; i < names.length; i++) {
        const key = nameKey(names[i]);
        const candidates = Object.hasOwn(g.matches, key) ? g.matches[key] : [];
        let match = previous.length && candidates.length ? advance(g, previous, candidates, limit) : undefined;
        if (!match && candidates.length && via.length > 1 && legs.at(-1)?.index === i - 2) {
            const replacement = alternative(g, incoming, via, candidates, limit);
            if (replacement) {
                const { anchor, ...leg } = replacement.first;
                legs[legs.length - 1] = { index: i - 2, ...leg };
                previous = [anchor];
                match = replacement.second;
            }
        }
        incoming = previous;
        via = candidates;
        if (match) {
            const { anchor, ...leg } = match;
            legs.push({ index: i - 1, ...leg });
            previous = [anchor];
        } else previous = candidates;
    }
    return legs;
}
export function lineColor(code: string) {
    const n =
        /^\d+$/.test(code) && Number.isSafeInteger(+code)
            ? Number(code)
            : Array.from(code).reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 3601, 0);
    return 'hsl(' + ((80 + n * 137.508) % 360).toFixed(2) + ', 78%, 36%)';
}
