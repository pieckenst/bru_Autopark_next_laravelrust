import { Settlements, payments, tariffLabel } from '../Registers';
import { optional } from '../office/shared';
import { Plus } from 'lucide-react';
import { type Tools, type Option, can, pick, line, clock, bus, money, channels, stamp, field } from '../model';

export function Sales({ b, open }: Tools) {
    const edit = can(b, 'cashier');
    const trips: Option[] = b.trips
        .filter(
            (t) =>
                t.cancelled == null &&
                t.arrived == null &&
                t.crew_id != null &&
                b.crews.some(
                    (c) =>
                        c.id === t.crew_id &&
                        !c.ban &&
                        !c.absent &&
                        c.licensed &&
                        !c.service_issue &&
                        t.sold - t.refunds < c.capacity,
                ),
        )
        .map((t) => [
            t.id,
            line(t) + ' · ' + clock(t.start_min) + ' · ' + bus(b, t.crew_id) + ' · ' + money(t.fare) + ' BYN',
        ]);
    return (
        <>
            <div className="row between heading">
                <h1>Билеты</h1>
                {edit && (
                    <button
                        className="primary"
                        disabled={!trips.length}
                        onClick={() =>
                            open(
                                'Продажа билета',
                                { type: 'sell' },
                                [
                                    pick('trip', 'Рейс', trips),
                                    pick('channel', 'Канал продажи', Object.entries(channels)),
                                    {
                                        ...optional(pick('seat', 'Место с фиксацией автобуса', [])),
                                        optionsFor: ({ trip }) => {
                                            const id = Number(trip ?? trips[0]?.[0]);
                                            const routeTrip = b.trips.find((t) => t.id === id);
                                            if (!routeTrip) return [];
                                            const crew = routeTrip.crew_id;
                                            const vehicle = b.buses.find(
                                                (v) => v.id === b.crews.find((c) => c.id === crew)?.bus_id,
                                            );
                                            if (
                                                !vehicle ||
                                                (routeTrip.departed == null &&
                                                    (routeTrip.conflict || vehicle.capacity < routeTrip.required))
                                            )
                                                return [];
                                            const sold = new Set(
                                                b.tickets
                                                    .filter((t) => t.trip_id === id && !t.refunded_at)
                                                    .map((t) => t.seat),
                                            );
                                            return Array.from({ length: vehicle.seated ?? 0 }, (_, i) => i + 1)
                                                .filter((n) => !sold.has(n))
                                                .map((n) => [n, '№' + n]);
                                        },
                                    },
                                    pick('method', 'Способ оплаты', Object.entries(payments)),
                                    {
                                        ...optional(pick('tariff', 'Тариф вместо базового', [])),
                                        optionsFor: ({ trip }) => {
                                            const route = b.trips.find(
                                                (t) => t.id === Number(trip ?? trips[0]?.[0]),
                                            )?.line_id;
                                            return b.office.tariffs
                                                .filter(
                                                    (t) =>
                                                        t.active &&
                                                        t.starts <= b.date &&
                                                        t.ends >= b.date &&
                                                        (t.line_id == null || t.line_id === route),
                                                )
                                                .map((t) => [t.id, tariffLabel(b, t)]);
                                        },
                                    },
                                ],
                                'Фиксация продажи без внешнего списания денег.',
                            )
                        }
                    >
                        <Plus />
                        Продать билет
                    </button>
                )}
            </div>
            <p>
                Продано {b.tickets.length} · возвращено {b.tickets.filter((t) => t.refunded_at).length} · выручка{' '}
                {money(b.trips.reduce((s, t) => s + t.revenue, 0))} BYN
            </p>
            <section className="panel">
                <h2>Журнал продаж</h2>
                {!b.tickets.length && <p>За эту смену продаж пока нет.</p>}
                {b.tickets.map((k) => {
                    const t = b.trips.find((t) => t.id === k.trip_id);
                    return (
                        <article className="row between" key={k.id}>
                            <div>
                                <b>
                                    Билет №{k.id}
                                    {k.seat && ' · место ' + k.seat} · рейс {t?.label} · {money(k.fare)} BYN
                                </b>
                                <small>
                                    {stamp(k.sold_at)} · {channels[k.channel]} ·{' '}
                                    {payments[k.payment_method] ?? 'Метод не указан'} · {bus(b, t?.crew_id ?? null)}
                                </small>
                            </div>
                            {k.refunded_at ? (
                                <span>Возврат · {stamp(k.refunded_at)}</span>
                            ) : (
                                <div className="row">
                                    {t?.cancelled != null && <span className="danger">Рейс отменён</span>}
                                    {edit && (
                                        <button
                                            onClick={() =>
                                                open('Возврат билета №' + k.id, { type: 'refund', ticket: k.id }, [
                                                    field('note', 'Основание'),
                                                ])
                                            }
                                        >
                                            Вернуть
                                        </button>
                                    )}
                                </div>
                            )}
                        </article>
                    );
                })}
            </section>
            <Settlements b={b} open={open} />
        </>
    );
}
