import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vite-plus/test';
import { Dispatch } from './Dispatch';
import { Planning, serviceChanges } from './Planning';
import { report } from './Reports';
import { PlanMileage, mileageRows } from './PlanMileage';
import type { Board, Trip } from './model';
import { coverageNote, distanceLabel, mileage, planIndex, sumMileage } from './mileage';

const proposal = { rows: [], score: { missed: 0, meters: 0, changes: 0, reserves: 0 } };
const calculation = {
    id: 3,
    revision: 8,
    alternatives: {
        active_trips: 3,
        allow_reserve: false,
        requested: null,
        baseline: proposal,
        greedy: proposal,
        best: proposal,
        visited: 1,
        limited: false,
    },
} satisfies NonNullable<Board['calculation']>;
const plan = {
    version: 3,
    calculation_id: calculation.id,
    method: 'best',
    reason: 'Согласованное назначение',
    created_at: '2026-12-17T12:27:00Z',
    rows: [],
} satisfies Board['plans'][number];

function render(
    revision: number,
    plans: Board['plans'] = [],
    calc: Board['calculation'] = calculation,
    permissions: string[] = ['dispatcher'],
) {
    const b = {
        id: 1,
        network: { editions: [], batches: [] },
        mogilev_populated: false,
        stops: [],
        role: 'viewer',
        office: { permissions },
        revision,
        plans,
        calculation: calc,
        crews: [],
        trips: [],
    };
    return renderToStaticMarkup(<Planning b={b} open={() => undefined} />);
}

function approvalButtons(html: string) {
    return [...html.matchAll(/<button([^>]*)>Утвердить<\/button>/g)].map((match) => match[1]);
}

describe('Planning calculation status', () => {
    it('различает причины остановки и сохраняет неизвестную причину в старых расчётах', () => {
        for (const [termination, label] of [
            ['time_limit', 'лимит времени'],
            ['node_limit', 'лимит узлов'],
            [undefined, 'лимит поиска'],
        ] as const) {
            const html = render(8, [], {
                ...calculation,
                alternatives: {
                    ...calculation.alternatives,
                    limited: true,
                    termination,
                    algorithm: termination ? 'duty-chain/1' : undefined,
                },
            });
            expect(html).toContain(label + ', оптимальность не доказана');
            expect(html.includes('duty-chain/1')).toBe(!!termination);
        }
    });
    it('allows approval of a fresh proposal', () => {
        const html = render(calculation.revision);
        expect(html).not.toContain('Данные парка изменились после расчёта');
        const buttons = approvalButtons(html);
        expect(buttons).toHaveLength(2);
        expect(buttons.every((attributes) => !attributes.includes('disabled'))).toBe(true);
    });

    it('identifies the comparison-only baseline during a replacement check', () => {
        const requested = {
            ...calculation,
            alternatives: { ...calculation.alternatives, requested: { trip: 1, crew: 2 } },
        };
        expect(render(calculation.revision, [], requested)).toContain(
            'исходный вариант сравнения без обязательной замены',
        );
    });

    it('does not expose approval controls without the dispatcher permission', () => {
        expect(approvalButtons(render(calculation.revision, [], calculation, []))).toHaveLength(0);
    });

    it('shows the confirmed active version after approval advances the revision', () => {
        for (const revision of [9, 12]) {
            const html = render(revision, [plan]);
            expect(html).toContain('Расчёт утверждён · версия 3');
            expect(html).toContain('Действующая версия плана');
            expect(html).toContain('Выбран при утверждении');
            expect(html).toContain('Проверка прежнего плана');
            expect(html).not.toContain('Данные парка изменились после расчёта');
            expect(approvalButtons(html)).toHaveLength(0);
        }
    });

    it('identifies an approved historical calculation when a newer plan is active', () => {
        const html = render(10, [{ ...plan, version: 4, calculation_id: 4 }, plan]);
        expect(html).toContain('Расчёт утверждён · версия 3');
        expect(html).toContain('Сейчас действует версия 4');
        expect(html).not.toContain('Данные парка изменились после расчёта');
        expect(approvalButtons(html)).toHaveLength(0);
    });

    it('keeps approval disabled for a stale unapproved calculation even with identical assignments', () => {
        const html = render(9, [{ ...plan, calculation_id: 4 }]);
        expect(html).not.toContain('Расчёт утверждён · версия');
        expect(html).toContain('Данные парка изменились после расчёта');
        const buttons = approvalButtons(html);
        expect(buttons).toHaveLength(2);
        expect(buttons.every((attributes) => attributes.includes('disabled'))).toBe(true);
    });

    it('does not show a stale warning when no calculation exists', () => {
        const html = render(8, [], null);
        expect(html).not.toContain('Данные парка изменились после расчёта');
        expect(approvalButtons(html)).toHaveLength(0);
    });
    it('keeps pre-migration results readable but requires a fresh calculation for approval', () => {
        const html = render(8, [], { ...calculation, legacy_matrix: true });
        expect(html).toContain('до обновления матрицы');
        const buttons = approvalButtons(html);
        expect(buttons).toHaveLength(2);
        expect(buttons.every((attributes) => attributes.includes('disabled'))).toBe(true);
        expect(render(8, [plan], { ...calculation, legacy_matrix: true })).toContain('Расчёт утверждён · версия 3');
    });
});

describe('Assignment distance', () => {
    const row = { trip_id: 2, crew_id: 7, deadhead: 2354 };
    const trip = {
        id: 2,
        code: '1',
        variant: 2,
        line_id: 5,
        label: 'МГ-1-2-298',
        meters: 12567,
        deadhead: 9000,
        start_min: 298,
        end_min: 330,
        origin: 1,
        destination: 3,
        crew_id: null,
        cancelled: null,
        conflict: null,
        required: 40,
        fare: 105,
        pinned: false,
        departed: null,
        arrived: null,
        cancel_reason: null,
        sold: 0,
        refunds: 0,
        revenue: 0,
    } satisfies Trip;
    const board = {
        id: 10,
        revision: 1,
        trips: [trip],
        crews: [],
        stops: [],
        role: 'viewer',
        office: { permissions: [] },
        calculation: null,
        mogilev_populated: true,
        network: {
            editions: [],
            batches: [
                {
                    id: 3,
                    version: 'mogilev-btrans-20261217',
                    directions: 1,
                    retrieved: '2026-12-17',
                    fingerprint: 'sample',
                    published: { '1-2': 5 },
                },
            ],
        },
    };
    it('sums integer metres from each assignment, including short transfers, without counting cancelled or missed trips', () => {
        const sum = sumMileage([
            mileage(trip, row),
            mileage(trip, { ...row, deadhead: 1 }),
            mileage({ ...trip, cancelled: 0 }, row),
            mileage(trip, { ...row, crew_id: null }),
        ]);
        expect(sum).toEqual({
            assigned: 2,
            service: 25134,
            deadhead: 2355,
            homebound: 0,
            minutes: null,
            total: 27489,
            estimated: false,
            uncertain: true,
            inboundUncertain: true,
            returnUncertain: false,
            modeled: false,
            unspecifiedTime: true,
        });
        expect(distanceLabel(sum.total)).toBe('27,489 км');
    });
    it('keeps missing lengths unknown and distinguishes a zero transfer', () => {
        const atStart = mileage(trip, { ...row, deadhead: 0 });
        expect(atStart.distance?.total).toBe(12567);
        for (const t of [undefined, { ...trip, meters: 0 }, { ...trip, meters: NaN }]) {
            const sum = sumMileage([atStart, mileage(t, row)]);
            expect(coverageNote([atStart, mileage(t, row)])).toContain('Пробег известен для 1 из 2');
            expect(coverageNote([atStart, mileage(t, row)])).toContain('Время без пассажиров известно для 1 из 2');
            expect(sum.total).toBeNull();
            expect(sum.deadhead).toBe(2354);
            expect(distanceLabel(sum.service)).toBe('Нет данных');
        }
    });
    it('uses the saved inbound leg, frozen edition and cancellations as of each version', () => {
        const measure = planIndex({
            ...board,
            trips: [{ ...trip, cancelled: 310, edition_id: 4, meters: 16201 }],
            cancelled_by_calculation: { 8: [], 9: [2] },
        });
        expect(sumMileage(measure([row], 8))).toEqual({
            assigned: 1,
            service: 16201,
            deadhead: 2354,
            homebound: 0,
            minutes: null,
            uncertain: true,
            inboundUncertain: true,
            returnUncertain: false,
            modeled: false,
            unspecifiedTime: true,
            total: 18555,
            estimated: false,
        });
        expect(sumMileage(measure([row], null)).total).toBe(18555);
        expect(sumMileage(measure([row], 9)).assigned).toBe(0);
        expect(sumMileage(measure([row])).assigned).toBe(0);
    });
    it('counts saved travel once and exports both sources without using the current road matrix', () => {
        const inbound = {
            origin: 2,
            destination: 1,
            meters: 2354,
            minutes: 6,
            provenance: { quality: 'verified', source: 'Замер', retrieved: '2025-01-02' },
        } as const;
        const homebound = {
            origin: 3,
            destination: 2,
            meters: 3170,
            minutes: 9,
            provenance: { quality: 'estimate', source: 'Модель', retrieved: '2025-01-03' },
        } as const;
        const missingReturnTime = mileage(trip, {
            ...row,
            inbound,
            homebound: { ...homebound, minutes: undefined } as unknown as typeof homebound,
        });
        expect(missingReturnTime.distance?.minutes).toBeNull();
        expect(missingReturnTime.distance?.homebound).toBe(3170);
        const rows = [{ ...row, inbound, homebound }];
        const b = {
            ...board,
            plans: [{ ...plan, rows }],
            yard: 2,
            verified_only: true,
            office: { permissions: ['dispatcher'] },
            stops: [{ id: 2, name: 'Депо', address: null, code: null, zone: null }],
        };
        const measured = planIndex(b)(rows, 3);
        expect(sumMileage(measured)).toMatchObject({ homebound: 3170, total: 18091, minutes: 15, uncertain: true });
        const stats = renderToStaticMarkup(<PlanMileage rows={measured} name="Расчёт" />);
        expect(stats).toContain('≈ 3,17 км');
        const partial = renderToStaticMarkup(<PlanMileage rows={planIndex(b)([row])} name="Расчёт" />);
        expect(partial).toContain('Без пассажиров · Нет данных');
        const table = report({ ...b, trips: [{ ...trip, ...rows[0] }] } as unknown as Board, 'trips', 0);
        expect(table.rows[0][table.headers.indexOf('Возврат, м')]).toBe('≈ 3170');
        expect(table.rows[0][table.headers.indexOf('По маршруту, м')]).toBe('≈ 12567');
        expect(table.rows[0].join(' ')).toContain('Модель');
        const [header, data] = mileageRows(measured);
        expect(data[header.indexOf('Всего, м')]).toBe(18091);
        expect(data[header.indexOf('Источник времени подачи')]).toBe('Источник времени не указан');
        expect(data[header.indexOf('Источник времени возврата')]).toBe('Источник времени не указан');
        expect(sumMileage(measured)).toMatchObject({ modeled: false, unspecifiedTime: true });
        expect(mileage(trip, { ...row, inbound: { ...inbound, time_basis: 'model' } }).distance).toMatchObject({
            modeled: true,
            unspecifiedTime: false,
        });
        expect(mileage(trip, { ...row, inbound: { ...inbound, time_basis: 'gps' } }).distance).toMatchObject({
            modeled: false,
            unspecifiedTime: false,
        });
        expect(data[header.indexOf('Депо возврата')]).toBe('Депо');
        expect(data[header.indexOf('Источник подачи')]).toBe('Проверено · Замер · 02.01.2025');
        expect(data[header.indexOf('Источник возврата')]).toBe('Оценка · Модель · 03.01.2025');
        const html = renderToStaticMarkup(<Planning b={b} open={() => undefined} />);
        expect(html).toContain('Выезд и возврат · Депо');
        expect(html).toContain('≈ 18,091 км');
        expect(html).toContain('15 мин');
        expect(html).toContain('Настроить выход');
        const roads = renderToStaticMarkup(
            <Planning b={{ ...b, transfers: [inbound, homebound] }} open={() => undefined} />,
        );
        expect(roads).toContain('Недостающие прямые переезды · 1');
        expect(roads).toContain('нет проверки');
        expect(roads).toContain('Возможные связи');
        const chain = [
            { ...trip, crew_id: 7 },
            { ...trip, id: 4, crew_id: 7, start_min: 343, origin: 3, destination: 2 },
        ];
        const renderChain = (trips: Trip[]) =>
            renderToStaticMarkup(<Planning b={{ ...b, trips, transfers: [inbound] }} open={() => undefined} />);
        expect(renderChain([...chain].reverse())).not.toContain('Недостающие прямые');
        expect(renderChain([chain[0], { ...chain[1], cancelled: 310 }])).toContain('Обязательные связи');
        expect(renderChain([chain[0], { ...chain[1], origin: 1 }])).toContain('Обязательные связи');
        expect(
            renderToStaticMarkup(<Planning b={{ ...b, trips: [{ ...trip, departed: 298 }] }} open={() => undefined} />),
        ).not.toContain('Настроить выход');
    });
    it('renders only the first page in time order but counts the full release', () => {
        const trips = Array.from({ length: 120 }, (_, i) => ({
            ...trip,
            id: i + 1,
            label: 'Рейс-' + (i + 1) + '!',
            start_min: 420 + i,
            meters: 17500,
        }));
        const rows = trips.map((t) => ({ ...row, trip_id: t.id, deadhead: 0 })).reverse();
        const b = { ...board, trips, plans: [{ ...plan, rows }] };
        const html = renderToStaticMarkup(<Planning b={b} open={() => undefined} />);
        expect(html).toContain('≈ 2100 км');
        expect(html).toContain('≈ 17,5 км');
        expect(html).toContain('Без подачи');
        expect(html).toContain('1–12 из 120');
        expect(html).toContain('Рейс-1!');
        expect(html).not.toContain('Рейс-13!');
        expect(html.match(/<tr>/g)).toHaveLength(13);
    });
});

it('различает обмен рейсов при неизменном покрытии и игнорирует отменённые', () => {
    const measure = planIndex({
        trips: [],
        crews: [],
        stops: [],
        network: { editions: [], batches: [] },
        mogilev_populated: false,
        cancelled_by_calculation: { 2: [4] },
    });
    const rows = [1, 2, 3, 4].map((trip_id) => ({ trip_id, crew_id: trip_id === 2 ? null : trip_id, deadhead: 0 }));
    const first = measure(rows, 2);
    const next = measure(rows.map((r, i) => ({ ...r, crew_id: [null, 1, 7, null][i] })).reverse(), 2);
    expect(serviceChanges(first, next)?.map((x) => [x.id, x.status])).toEqual([
        [3, 'changed'],
        [2, 'added'],
        [1, 'lost'],
    ]);
    expect(serviceChanges(first, next.slice(1))).toBeNull();
    expect(serviceChanges(first, first)).toEqual([]);
});

it('показывает одно пояснение для пустой смены без сообщения о поиске', () => {
    const b = {
        role: 'viewer',
        office: { permissions: [], service: [] },
        incidents: [],
        trips: [],
        crews: [],
        plans: [],
    } as unknown as Board;
    const html = renderToStaticMarkup(<Dispatch b={b} open={() => undefined} />);
    expect(html.match(/На смену рейсы не назначены/g)).toHaveLength(1);
    expect(html).not.toContain('Рейсы по запросу не найдены');
});
