import { type Assignment, type Board, type Trip, km } from './model';

type Input = Pick<Trip, 'meters' | 'cancelled'>;
type Distance = {
    service: number | null;
    deadhead: number | null;
    homebound: number | null;
    minutes: number | null;
    total: number | null;
    estimated: boolean;
    uncertain: boolean;
    inboundUncertain: boolean;
    returnUncertain: boolean;
    modeled: boolean;
    unspecifiedTime: boolean;
};
const add = (a: number | null, b: number | null) =>
    a !== null && b !== null && Number.isSafeInteger(a + b) ? a + b : null;

export const mogilevBatch = 'mogilev-btrans-20261217';
export const timeSource = (x?: import('./model').Transfer | null) =>
    x?.time_basis === 'model' ? 'Расчётное время' : x?.time_basis === 'gps' ? 'GPS' : 'Источник времени не указан';
export const durationLabel = (d: Distance) =>
    d.minutes == null
        ? 'Нет данных'
        : (d.modeled ? '≈ ' : '') + d.minutes + ' мин' + (d.unspecifiedTime ? ' · источник времени не указан' : '');
export function estimatedLines(b: Partial<Pick<Board, 'network' | 'mogilev_populated'>>) {
    const batch = b.mogilev_populated && b.network?.batches.find((x) => x.version === mogilevBatch);
    return new Set(batch ? Object.values(batch.published) : []);
}
export function estimatedService(b: Partial<Pick<Board, 'network' | 'mogilev_populated'>>) {
    const lines = estimatedLines(b);
    const editions = new Set(b.network?.editions.filter((e) => e.provenance?.quality === 'estimate').map((e) => e.id));
    return (t: Trip) => (t.edition_id == null ? lines.has(t.line_id) : editions.has(t.edition_id));
}

// The edition is frozen on the trip. The crew and its inbound leg belong to the selected plan.
export function mileage(
    trip: Input | undefined,
    row: Pick<Assignment, 'crew_id' | 'deadhead' | 'inbound' | 'homebound'>,
    estimated = false,
    cancelled = trip?.cancelled != null,
) {
    const state = cancelled ? 'cancelled' : row.crew_id == null ? 'missing' : 'assigned';
    const service = trip && Number.isSafeInteger(trip.meters) && trip.meters > 0 ? trip.meters : null;
    const deadhead = Number.isSafeInteger(row.deadhead) && row.deadhead >= 0 ? row.deadhead : null;
    const homebound = row.homebound?.meters ?? 0;
    const minutes = add(
        row.inbound?.minutes ?? (deadhead === 0 ? 0 : null),
        row.homebound?.minutes ?? (homebound === 0 ? 0 : null),
    );
    const inboundUncertain = deadhead !== 0 && row.inbound?.provenance?.quality !== 'verified';
    const returnUncertain = homebound > 0 && row.homebound?.provenance?.quality !== 'verified';
    const modeled =
        (!!deadhead && row.inbound?.time_basis === 'model') || (homebound > 0 && row.homebound?.time_basis === 'model');
    const unspecifiedTime = (!!deadhead && !row.inbound?.time_basis) || (homebound > 0 && !row.homebound?.time_basis);
    const uncertain = inboundUncertain || returnUncertain;
    const distance: Distance | null =
        state === 'assigned'
            ? {
                  service,
                  deadhead,
                  homebound,
                  minutes,
                  total: add(add(service, deadhead), homebound),
                  estimated,
                  uncertain,
                  inboundUncertain,
                  returnUncertain,
                  modeled,
                  unspecifiedTime,
              }
            : null;
    return { state, distance };
}

export function sumMileage(rows: { distance: Distance | null }[]): Distance & { assigned: number } {
    let service: number | null = 0,
        homebound: number | null = 0,
        minutes: number | null = 0,
        deadhead: number | null = 0;
    let inboundUncertain = false,
        returnUncertain = false,
        modeled = false,
        unspecifiedTime = false;
    let assigned = 0,
        uncertain = false,
        estimated = false;
    for (const { distance } of rows) {
        if (!distance) continue;
        assigned++;
        inboundUncertain ||= distance.inboundUncertain;
        returnUncertain ||= distance.returnUncertain;
        modeled ||= distance.modeled;
        unspecifiedTime ||= distance.unspecifiedTime;
        estimated ||= distance.estimated;
        uncertain ||= distance.uncertain;
        homebound = add(homebound, distance.homebound);
        minutes = add(minutes, distance.minutes);
        service = add(service, distance.service);
        deadhead = add(deadhead, distance.deadhead);
    }
    return {
        assigned,
        inboundUncertain,
        returnUncertain,
        modeled,
        unspecifiedTime,
        service,
        deadhead,
        homebound,
        minutes,
        total: add(add(service, deadhead), homebound),
        estimated,
        uncertain,
    };
}

export function coverageNote(rows: { distance: Distance | null }[]) {
    let count = 0,
        measured = 0,
        timed = 0;
    for (const { distance } of rows) {
        if (!distance) continue;
        count++;
        if (distance.total !== null) measured++;
        if (distance.minutes !== null) timed++;
    }
    return [
        measured < count ? 'Пробег известен для ' + measured + ' из ' + count + ' назначенных рейсов.' : '',
        timed < count ? 'Время без пассажиров известно для ' + timed + ' из ' + count + ' назначенных рейсов.' : '',
    ]
        .filter(Boolean)
        .join(' ');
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
    const estimated = estimatedService(b);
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
                origin: row.inbound && stops.get(row.inbound.origin),
                yard: row.homebound && stops.get(row.homebound.destination),
                ...mileage(trip, row, trip && estimated(trip), isCancelled),
            };
        });
    };
}

export type PlanRow = ReturnType<ReturnType<typeof planIndex>>[number];
