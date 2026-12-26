import type { Office } from './office/types';
export type Shift = { id: number; date: string; depot: string; depot_id: number; role: string };
export type Bus = {
    id: number;
    number: string;
    model: string;
    capacity: number;
    odometer: number;
    norm_ml_km: number;
    plate: string | null;
    state: string;
    seated: number | null;
};
export type Crew = Omit<Bus, 'id' | 'state' | 'plate' | 'seated'> & {
    id: number;
    bus_id: number;
    driver_id: number;
    driver: string;
    licensed: boolean;
    personnel_issue: string | null;
    service_issue: string | null;
    employee_id: number;
    location: number;
    available: number;
    until_min: number;
    break_start: number | null;
    break_end: number | null;
    absent: boolean;
    reserve: boolean;
    ban: number | null;
};
export type Provenance = { source: string; retrieved: string; quality: 'estimate' | 'verified' };
export type Transfer = {
    dataset?: number;
    feature?: string;
    time_basis?: 'model' | 'gps';
    origin: number;
    destination: number;
    minutes: number;
    meters: number;
    starts?: string | null;
    version?: number | null;
    provenance?: Provenance | null;
};
type Movements = { inbound?: Transfer | null; homebound?: Transfer | null };
export type Trip = Movements & {
    conflict: string | null;
    edition_id?: number | null;
    line_id: number;
    id: number;
    label: string;
    code: string;
    variant: number;
    origin: number;
    destination: number;
    start_min: number;
    end_min: number;
    meters: number;
    required: number;
    fare: number;
    crew_id: number | null;
    pinned: boolean;
    departed: number | null;
    arrived: number | null;
    cancelled: number | null;
    cancel_reason: string | null;
    deadhead: number;
    sold: number;
    refunds: number;
    revenue: number;
};
export type Assignment = Movements & { trip_id: number; crew_id: number | null; deadhead: number; reason?: string };
type Proposal = {
    rows: Assignment[];
    score: { missed: number; meters: number; minutes?: number; changes: number; reserves: number };
};
type Alternatives = Pick<Board, 'yard' | 'verified_only'> & {
    active_trips: number;
    requested: { trip: number; crew: number } | null;
    allow_reserve: boolean;
    greedy: Proposal | null;
    baseline: Proposal | null;
    best: Proposal | null;
    visited: number;
    limited: boolean;
    termination?: 'complete' | 'node_limit' | 'time_limit';
    algorithm?: string;
};
type Item = { id: number; name: string };
export type TimetableTemplate = {
    geo_set?: number | null;
    periods?: { starts: string; ends: string }[];
    id: number;
    line_id: number;
    label: string;
    start_min: number;
    end_min: number;
    demand: number;
    fare: number;
    first_date: string;
    last_date: string | null;
    weekdays: number;
    active: boolean;
    exceptions: { date: string; included: boolean }[];
};
export const weekdayNames = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export function weekdaysLabel(mask: number) {
    return weekdayNames.filter((_, i) => mask & (1 << i)).join(', ');
}
export type Board = Shift & {
    uploads?: { bundle: string; total: number; received: number }[] | null;
    has_local_map?: boolean;
    has_private_map?: boolean;
    has_osm_stops?: boolean;
    datasets?: import('./Datasets').Dataset[];
    sources?: import('./datasetFiles').Reference[];
    plan_sources?: Record<number, import('./datasetFiles').Reference[]> | null;
    yard_exit?: number | null;
    yard_entry?: number | null;
    yard?: number | null;
    verified_only?: boolean;
    demo: boolean;
    mogilev_populated: boolean;
    office: Office;
    revision: number;
    security_revision: number;
    prep: number;
    crews: Crew[];
    trips: Trip[];
    timetable: TimetableTemplate[];
    buses: Bus[];
    cards: import('./Vehicle').Card[];
    ledger: import('./Ledger').LedgerData;
    network: import('./RouteData').NetworkData;
    drivers: (Item & {
        windows: { first: number; last: number }[];
        replacement_for: number[];
        license_until: string | null;
        issue: string | null;
    })[];
    stops: (Item & {
        platforms?: {
            key: string;
            direction: string;
            coordinates: [number, number];
            dataset: number;
            quality: string;
        }[];
        code: string | null;
        address: string | null;
        zone: string | null;
        accessible?: boolean | null;
        latitude?: number | null;
        longitude?: number | null;
        provenance?: Provenance | null;
    })[];
    lines: { id: number; code: string; variant: number; meters: number; path: number[] }[];
    transfers: Transfer[];
    cancelled_by_calculation?: Record<number, number[]> | null;
    calculation: {
        id: number;
        alternatives: Alternatives;
        revision: number;
        legacy_matrix?: boolean;
        sources?: import('./datasetFiles').Reference[] | null;
    } | null;
    plans: {
        version: number;
        calculation_id: number | null;
        method: string;
        reason: string;
        created_at: string;
        rows: Assignment[];
    }[];
    incidents: {
        id: number;
        bus_id: number;
        defect: string;
        created_at: string;
        closed_at: string | null;
        inspection: string | null;
        affected: number[];
    }[];
    orders: {
        id: number;
        bay_id: number;
        incident_id: number;
        starts: string;
        ends: string;
        finished_at: string | null;
        work: string | null;
        labor_cost: number | null;
    }[];
    bays: Item[];
    parts: (Item & {
        sku: string;
        unit: string;
        minimum: number;
        supplier: string | null;
        price: number;
        on_hand: number;
        reserved: number;
        free: number;
        requested: number;
    })[];
    balances: {
        order_id: number;
        part_id: number;
        reserved: number;
        requested: number;
        used: number;
        cost: number;
    }[];
    fuel: { id: number; crew_id: number; odometer: number; km: number; ml: number; cost: number }[];
    tickets: {
        id: number;
        channel: string;
        seat: number | null;
        payment_method: string;
        tariff_id: number | null;
        trip_id: number;
        fare: number;
        refunded_at: string | null;
        sold_at: string;
    }[];
    history: {
        id: number;
        name: string;
        action: string;
        created_at: string;
        payload: Record<string, unknown> | null;
        result: Record<string, unknown> | null;
    }[];
};
export type Command = { type: string; [key: string]: unknown };
export type Option = [string | number, string];
export type Field = {
    name: string;
    label: string;
    kind?:
        | 'number'
        | 'date'
        | 'clock'
        | 'check'
        | 'path'
        | 'string'
        | 'password'
        | 'email'
        | 'weekdays'
        | 'decimal'
        | 'geometry';
    value?: string | number | boolean;
    options?: Option[];
    optionsFor?: (values: Record<string, string>) => Option[];
    optional?: boolean;
};
export type Open = (title: string, command: Command, fields?: Field[], description?: string) => void;
export type Tools = { b: Board; open: Open; importSignal?: AbortSignal };
export const field = (name: string, label: string, value?: string): Field => ({ name, label, value });
export const num = (name: string, label: string, value?: number): Field => ({ name, label, kind: 'number', value });
export const check = (name: string, label: string, value = false): Field => ({ name, label, kind: 'check', value });
export const pick = (name: string, label: string, options: Option[], value?: number | string): Field => ({
    name,
    label,
    options,
    value,
});
export const clock = (minute: number | null | undefined) =>
    minute == null
        ? '—'
        : String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
export const at = (name: string, label: string, n?: number | null, optional = false): Field => ({
    name,
    label,
    kind: 'clock',
    value: n == null ? '' : clock(n),
    optional,
});
export const money = (n: number) => (n / 100).toFixed(2).replace('.', ',');
export const km = (n: number) => String(n / 1000).replace('.', ',') + ' км';
export const date = (iso: string) => iso.slice(0, 10).split('-').reverse().join('.');
export const stamp = (iso: string) => new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
export const can = (b: { role: string; office: Pick<Office, 'permissions'> }, role: string) =>
    b.role === 'admin' || b.office.permissions.includes(role);
export const stop = (b: Pick<Board, 'stops'>, id: number) => b.stops.find((s) => s.id === id)?.name ?? '—';
export const bus = (b: Pick<Board, 'crews'>, id: number | null) =>
    id == null ? '—' : '№' + (b.crews.find((c) => c.id === id)?.number ?? '—');
export const line = (t: Trip) => t.code + ' · ' + t.label;
export const channels: Record<string, string> = {
    cashdesk: 'Касса',
    conductor: 'Кондуктор',
    validator: 'Валидатор',
    qr: 'QR',
    online: 'Онлайн',
};
export const roles: Record<string, string> = {
    admin: 'Администратор',
    dispatcher: 'Диспетчер',
    mechanic: 'Механик',
    stock: 'Кладовщик',
    cashier: 'Кассир',
    viewer: 'Наблюдатель',
    hr: 'Кадровик',
    finance: 'Экономист',
    supervisor: 'Руководитель',
    employee: 'Работник',
};
export const methods: Record<string, string> = {
    initial: 'Исходный план',
    baseline: 'Действующий план',
    greedy: 'Первый подходящий',
    best: 'Поиск по цепочкам',
};
export function status(b: Pick<Board, 'crews'>, t: Trip) {
    const crew = b.crews.find((c) => c.id === t.crew_id);
    if (t.cancelled != null) return 'Отменён';
    if (t.arrived != null) return 'Завершён';
    if (t.departed != null) return 'На линии';
    if (!crew) return 'Без экипажа';
    if (t.conflict) return 'Нужна замена';
    return 'В плане';
}
export const trouble = (s: string) => s === 'Нужна замена' || s === 'Без экипажа';
export const api = '/api/v1/shifts';
export class UncertainSave extends Error {
    constructor(readonly retryable: boolean) {
        super(
            'Нет подтверждения от сервера. Изменения могли сохраниться. ' +
                (retryable
                    ? 'Можно повторить тот же запрос.'
                    : 'Закрой окно и проверь результат перед новым действием.'),
        );
    }
}
class RequestError extends Error {}
export async function request<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
    const token =
        document.cookie
            .split('; ')
            .find((x) => x.startsWith('XSRF-TOKEN='))
            ?.slice(11) ?? '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
        const res = await fetch(url, {
            signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-XSRF-TOKEN': decodeURIComponent(token),
            },
            method: body ? 'POST' : 'GET',
            body: body ? JSON.stringify(body) : undefined,
            cache: 'no-store',
        });
        if (res.status === 401 || res.status === 419) {
            window.location.reload();
            throw new RequestError('Войди повторно');
        }
        if (body && res.status >= 500) {
            // A proxy can also return 503 after forwarding a write. Only the application's explicit
            // pre-write calculation rejection establishes that the command was never saved.
            if (res.status === 503 && url.endsWith('/operations')) {
                const err = (await res.json().catch(() => ({}))) as { message?: string };
                if (err.message === 'Расчёт не сохранён. Повтори попытку позже.') {
                    throw new RequestError(err.message);
                }
            }
            throw new UncertainSave(url.endsWith('/operations'));
        }
        if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { message?: string };
            throw new RequestError(
                res.status >= 500
                    ? 'Ошибка сервера. Обнови данные и проверь журнал.'
                    : res.status === 409
                      ? 'Данные изменились. Закрой окно и обнови смену.'
                      : err.message || 'Проверь данные операции',
            );
        }
        return (await res.json()) as T;
    } catch (error) {
        if (error instanceof RequestError && !controller.signal.aborted) throw error;
        if (body) throw new UncertainSave(url.endsWith('/operations'));
        throw new Error(
            controller.signal.aborted
                ? 'Сервер не ответил вовремя. Обнови данные.'
                : 'Не удалось получить данные с сервера.',
        );
    } finally {
        clearTimeout(timeout);
    }
}
