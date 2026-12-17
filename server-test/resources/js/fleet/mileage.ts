import { type Assignment, type Board, type Trip, km } from './model';

type Input = Pick<Trip, 'meters' | 'cancelled'>;
type Distance = { service: number | null; deadhead: number | null; total: number | null; estimated: boolean };
const add = (a: number | null, b: number | null) =>
    a !== null && b !== null && Number.isSafeInteger(a + b) ? a + b : null;

export function estimatedLines(b: Partial<Pick<Board, 'network' | 'mogilev_populated'>>) {
    const batch = b.mogilev_populated && b.network?.batches.find((x) => x.version === 'mogilev-btrans-20261217');
    return new Set(batch ? Object.values(batch.published) : []);
}

// The edition is frozen on the trip. The crew and its inbound leg belong to the selected plan.
export function mileage(
    trip: Input | undefined,
    row: Pick<Assignment, 'crew_id' | 'deadhead'>,
    estimated = false,
    cancelled = trip?.cancelled != null,
) {
    const state = cancelled ? 'cancelled' : row.crew_id == null ? 'missing' : 'assigned';
    const service = trip && Number.isSafeInteger(trip.meters) && trip.meters > 0 ? trip.meters : null;
    const deadhead = Number.isSafeInteger(row.deadhead) && row.deadhead >= 0 ? row.deadhead : null;
    const distance: Distance | null =
        state === 'assigned' ? { service, deadhead, total: add(service, deadhead), estimated } : null;
    return { state, distance };
}

export function sumMileage(rows: { distance: Distance | null }[]): Distance & { assigned: number } {
    let service: number | null = 0,
        deadhead: number | null = 0;
    let assigned = 0,
        estimated = false;
    for (const { distance } of rows) {
        if (!distance) continue;
        assigned++;
        estimated ||= distance.estimated;
        service = add(service, distance.service);
        deadhead = add(deadhead, distance.deadhead);
    }
    return { assigned, service, deadhead, total: add(service, deadhead), estimated };
}

export const distanceLabel = (meters: number | null, estimated = false) =>
    meters === null ? 'Нет данных' : (estimated ? '≈ ' : '') + km(meters);

export type PlanBoard = Pick<
    Board,
    'trips' | 'crews' | 'stops' | 'network' | 'mogilev_populated' | 'cancelled_by_calculation'
>;

export function planIndex(b: PlanBoard) {
    const trips = new Map(b.trips.map((t) => [t.id, t]));
    const crews = new Map(b.crews.map((c) => [c.id, c]));
    const stops = new Map(b.stops.map((s) => [s.id, s.name]));
    const estimates = estimatedLines(b);
    // undefined = live shift, null = original release, number = archived calculation.
    return (assignments: Assignment[], calculation?: number | null) => {
        const cancelled = new Set(calculation == null ? [] : b.cancelled_by_calculation?.[calculation]);
        return assignments.map((row) => {
            const trip = trips.get(row.trip_id);
            const crew = row.crew_id == null ? undefined : crews.get(row.crew_id);
            const from = trip && stops.get(trip.origin);
            const to = trip && stops.get(trip.destination);
            const isCancelled = calculation === undefined ? trip?.cancelled != null : cancelled.has(row.trip_id);
            return {
                row,
                trip,
                crew,
                from,
                to,
                ...mileage(trip, row, trip && trip.edition_id == null && estimates.has(trip.line_id), isCancelled),
            };
        });
    };
}

export type PlanRow = ReturnType<ReturnType<typeof planIndex>>[number];
