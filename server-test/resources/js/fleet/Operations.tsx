import { useState } from 'react';
import { Vehicle, FleetFilter, filterBuses, states } from './Vehicle';
import {
    Consumption,
    Substitute,
    Changes,
    Preventive,
    Technician,
    Supplies,
    Settlements,
    payments,
    tariffLabel,
} from './Registers';
import { usePage } from './usePage';
import { optional, Search } from './office/shared';
import { Plus, ShieldAlert } from 'lucide-react';
import {
    type Tools,
    type Option,
    can,
    pick,
    field,
    at,
    num,
    check,
    clock,
    date,
    bus,
    money,
    stop,
    stamp,
    line,
    channels,
} from './model';

export function Catalog({ b, open }: Tools) {
    const [selected, select] = useState<number>();
    const [query, search] = useState(''),
        [scope, filter] = useState('current'),
        [order, sort] = useState('number');
    const buses = filterBuses(b, query, scope, order);
    const fleet = usePage(buses, JSON.stringify([query, scope, order]));
    const chosen = b.buses.find((x) => x.id === selected);
    const records = ['catalog', 'mechanic', 'dispatcher', 'finance'].some((r) => can(b, r));
    if (chosen && records) return <Vehicle b={b} open={open} bus={chosen} close={() => select(undefined)} />;
    const admin = can(b, 'catalog'),
        dispatch = can(b, 'dispatcher'),
        mechanic = can(b, 'mechanic');
    const stops: Option[] = b.stops.map((s) => [s.id, s.name]);
    const addCrew = () =>
        open('Новый экипаж', { type: 'crew' }, [
            pick(
                'bus',
                'Автобус',
                b.buses
                    .filter((x) => !['idle', 'archived'].includes(x.state) && !b.crews.some((c) => c.bus_id === x.id))
                    .map((x) => [x.id, '№' + x.number + ' · ' + x.model]),
            ),
            {
                ...pick('driver', 'Водитель', []),
                optionsFor: ({ available = '06:35', until = '15:00' }) => {
                    const minutes = (value: string) => {
                        const [h, m] = value.split(':').map(Number);
                        return h * 60 + m;
                    };
                    const start = minutes(available),
                        end = minutes(until);
                    return b.drivers
                        .filter(
                            (d) =>
                                start < end &&
                                !b.crews.some((c) => c.driver_id === d.id) &&
                                d.windows.some(
                                    (w) =>
                                        w.first <= Math.floor(start / 1440) && w.last >= Math.floor((end - 1) / 1440),
                                ),
                        )
                        .map((d) => [d.id, d.name]);
                },
            },
            pick(
                'location',
                b.yard == null ? 'Начальная остановка' : 'Начальная остановка при отключении депо',
                stops,
                b.yard ?? undefined,
            ),
            at('available', 'Готов с', 395),
            at('until', 'Окончание смены', 900),
            check('reserve', 'Резерв'),
        ]);
    return (
        <>
            <div className="row between heading">
                <h1>Автопарк</h1>
                <div className="row">
                    {admin && (
                        <>
                            <button
                                onClick={() =>
                                    open('Новый автобус', { type: 'bus' }, [
                                        field('number', 'Бортовой номер'),
                                        field('model', 'Модель'),
                                        num('capacity', 'Вместимость'),
                                        num('odometer', 'Пробег, км', 0),
                                        num('norm', 'Норма, мл/км', 320),
                                    ])
                                }
                            >
                                <Plus />
                                Автобус
                            </button>
                        </>
                    )}
                    {dispatch && (
                        <button className="primary" onClick={addCrew}>
                            <Plus />
                            Экипаж
                        </button>
                    )}
                </div>
            </div>
            <section className="panel">
                <h2>Подвижной состав и экипажи</h2>
                <FleetFilter {...{ b, buses, query, search, scope, filter, order, sort }} />
                {fleet.navigation}
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Автобус</th>
                                <th>Характеристики</th>
                                <th>Водитель</th>
                                <th>Окно работы</th>
                                <th>Выпуск</th>
                                <th>Операции</th>
                            </tr>
                        </thead>
                        <tbody>
                            {fleet.rows.map((x) => {
                                const c = b.crews.find((c) => c.bus_id === x.id),
                                    ban = b.incidents.some((i) => i.bus_id === x.id && !i.closed_at);
                                return (
                                    <tr key={x.id}>
                                        <td data-label="Автобус">
                                            {records ? (
                                                <button onClick={() => select(x.id)}>№{x.number} · Карточка</button>
                                            ) : (
                                                <b>№{x.number}</b>
                                            )}
                                            <small>
                                                {x.plate} · {states[x.state]}
                                            </small>
                                            <small>{x.model}</small>
                                        </td>
                                        <td data-label="Характеристики">
                                            {x.capacity} мест · {x.odometer} км<small>{x.norm_ml_km} мл/км</small>
                                        </td>
                                        <td data-label="Водитель">
                                            {c?.driver ?? '—'}
                                            {c && (
                                                <small>
                                                    {b.yard != null && 'Депо · '}
                                                    {stop(b, b.yard ?? c.location)} {c.reserve ? '· резерв' : ''}
                                                </small>
                                            )}
                                        </td>
                                        <td data-label="Окно работы">
                                            {c && (
                                                <>
                                                    {clock(c.available)} – {clock(c.until_min)}
                                                    {c.break_start != null && (
                                                        <small>
                                                            Перерыв {clock(c.break_start)} – {clock(c.break_end)}
                                                        </small>
                                                    )}
                                                </>
                                            )}
                                        </td>
                                        <td data-label="Выпуск">
                                            {ban ? (
                                                <span className="badge warn">Запрет</span>
                                            ) : !c ? (
                                                'Нет экипажа'
                                            ) : c.service_issue ? (
                                                <span className="danger">{c.service_issue}</span>
                                            ) : !c.licensed ? (
                                                (c.personnel_issue ?? 'Нет допуска')
                                            ) : c.absent ? (
                                                'Отсутствие'
                                            ) : (
                                                <span className="badge green">Разрешён</span>
                                            )}
                                        </td>
                                        <td data-label="Операции">
                                            <div className="row">
                                                {dispatch && c && (
                                                    <>
                                                        <button
                                                            onClick={() =>
                                                                open(
                                                                    'Готовность №' + x.number,
                                                                    { type: 'availability', crew: c.id },
                                                                    [
                                                                        at('available', 'Готов с', c.available),
                                                                        check(
                                                                            'absent',
                                                                            'Водитель отсутствует',
                                                                            c.absent,
                                                                        ),
                                                                        at(
                                                                            'break_start',
                                                                            'Начало перерыва',
                                                                            c.break_start,
                                                                            true,
                                                                        ),
                                                                        at(
                                                                            'break_end',
                                                                            'Конец перерыва',
                                                                            c.break_end,
                                                                            true,
                                                                        ),
                                                                    ],
                                                                )
                                                            }
                                                        >
                                                            Готовность
                                                        </button>
                                                        <Substitute b={b} open={open} crew={c} />
                                                        <button
                                                            disabled={b.office.consumption.some(
                                                                (x) => x.crew_id === c.id,
                                                            )}
                                                            onClick={() =>
                                                                open(
                                                                    'Топливо · №' + x.number,
                                                                    { type: 'fuel', crew: c.id },
                                                                    [
                                                                        num('odometer', 'Одометр, км', x.odometer),
                                                                        num('ml', 'Заправлено, мл'),
                                                                        num('cost', 'Стоимость, коп.'),
                                                                    ],
                                                                )
                                                            }
                                                        >
                                                            Заправка
                                                        </button>
                                                    </>
                                                )}
                                                {mechanic && !ban && (
                                                    <button
                                                        className="danger"
                                                        onClick={() =>
                                                            open(
                                                                'Снять №' + x.number + ' с линии',
                                                                { type: 'defect', bus: x.id },
                                                                [field('note', 'Неисправность')],
                                                                'Создаст запрет выпуска до ремонта и повторного контроля.',
                                                            )
                                                        }
                                                    >
                                                        <ShieldAlert />
                                                        Снять
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </section>
            <Changes b={b} />
            <Consumption b={b} open={open} />
            <section className="panel">
                <h2>Водители</h2>
                {b.drivers.map((d) => (
                    <article key={d.id} className="row between">
                        <b>{d.name}</b>
                        <span className={d.license_until && d.license_until < b.date ? 'danger' : ''}>
                            {d.issue ?? (d.license_until ? 'до ' + date(d.license_until) : 'Допущен')}
                        </span>
                    </article>
                ))}
            </section>
        </>
    );
}

export function Workshop({ b, open }: Tools) {
    const edit = can(b, 'mechanic');
    const [query, search] = useState('');
    const [onlyOpen, toggle] = useState(false);
    const matches = b.incidents.filter(
        (i) =>
            (!onlyOpen || !i.closed_at) &&
            (b.buses.find((x) => x.id === i.bus_id)?.number + ' ' + i.defect)
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
    );
    const incidents = usePage(matches, query + String(onlyOpen), 10);
    return (
        <>
            <div className="row between heading">
                <h1>Ремонт и допуск</h1>
                <div className="row">
                    {edit && (
                        <>
                            <button
                                onClick={() => open('Ремонтный пост', { type: 'bay' }, [field('name', 'Название')])}
                            >
                                <Plus />
                                Пост
                            </button>
                            <button
                                className="primary"
                                onClick={() =>
                                    open('Запрет выпуска', { type: 'defect' }, [
                                        pick(
                                            'bus',
                                            'Автобус',
                                            b.buses
                                                .filter(
                                                    (x) => !b.incidents.some((i) => i.bus_id === x.id && !i.closed_at),
                                                )
                                                .map((x) => [x.id, '№' + x.number]),
                                        ),
                                        field('note', 'Неисправность'),
                                    ])
                                }
                            >
                                <ShieldAlert />
                                Снять с линии
                            </button>
                        </>
                    )}
                </div>
            </div>
            <Preventive b={b} open={open} />
            <p>Посты · {b.bays.map((x) => x.name).join(', ') || 'ещё не добавлены'}</p>
            {!b.incidents.length && <section className="panel">Нет зарегистрированных неисправностей.</section>}
            {b.incidents.length > 0 && (
                <div className="row between">
                    <h2>Неисправности · {matches.length}</h2>
                    <Search label="Борт или неисправность" value={query} set={search} />
                    <label className="toggle">
                        <input type="checkbox" checked={onlyOpen} onChange={(e) => toggle(e.target.checked)} /> Только
                        открытые
                    </label>
                    {incidents.navigation}
                </div>
            )}
            {incidents.rows.map((i) => {
                const o = b.orders.find((o) => o.incident_id === i.id);
                const details = b.balances.filter((x) => x.order_id === o?.id);
                const number = b.buses.find((x) => x.id === i.bus_id)?.number;
                return (
                    <section className="panel" key={i.id}>
                        <div className="row between">
                            <h2>
                                №{number} · {i.defect}
                            </h2>
                            <span className={'badge ' + (i.closed_at ? 'green' : 'warn')}>
                                {i.closed_at
                                    ? 'Допущен'
                                    : o?.finished_at
                                      ? 'Ожидает контроля'
                                      : o
                                        ? 'Наряд открыт'
                                        : 'Выпуск запрещён'}
                            </span>
                        </div>
                        <p>
                            Инцидент №{i.id} · {stamp(i.created_at)} · затронутые рейсы{' '}
                            {i.affected.map((id) => b.trips.find((t) => t.id === id)?.label ?? '#' + id).join(', ') ||
                                '—'}
                        </p>
                        {o && (
                            <article>
                                <b>
                                    Наряд №{o.id} · {b.bays.find((x) => x.id === o.bay_id)?.name}
                                </b>
                                <p>
                                    {stamp(o.starts)} — {stamp(o.ends)}
                                </p>
                                <Technician b={b} open={open} order={o} />
                                {details.map((r) => (
                                    <p key={r.part_id}>
                                        {b.parts.find((p) => p.id === r.part_id)?.name} · заявка {r.requested} · резерв{' '}
                                        {r.reserved} · списано {r.used}
                                    </p>
                                ))}
                                <p>
                                    Запчасти {money(details.reduce((s, v) => s + v.cost, 0))} BYN · работы{' '}
                                    {money(o.labor_cost ?? 0)} BYN
                                </p>
                                {o.work && <p>{o.work}</p>}
                            </article>
                        )}
                        {i.closed_at ? (
                            <p>
                                Контроль пройден · {stamp(i.closed_at)} · {i.inspection}
                            </p>
                        ) : (
                            edit &&
                            (!o ? (
                                <button
                                    onClick={() =>
                                        open(
                                            'Открыть наряд · №' + number,
                                            { type: 'order', incident: i.id },
                                            [
                                                pick(
                                                    'bay',
                                                    'Пост',
                                                    b.bays.map((x) => [x.id, x.name]),
                                                ),
                                                at('start', 'Начало'),
                                                at('end', 'Конец'),
                                            ],
                                            'Дата начала окна — ' + date(b.date),
                                        )
                                    }
                                >
                                    Открыть наряд
                                </button>
                            ) : !o.finished_at ? (
                                <button
                                    disabled={!b.office.mechanics.some((m) => m.id === o.id && !m.issue)}
                                    title="Для завершения назначь допущенного механика"
                                    onClick={() =>
                                        open(
                                            'Завершить наряд',
                                            { type: 'finish', order: o.id },
                                            [
                                                field('work', 'Проведённые работы'),
                                                num('labor', 'Стоимость работы, коп.'),
                                            ],
                                            'Перед завершением закрой заявки и резервы на складе.',
                                        )
                                    }
                                >
                                    Завершить работы
                                </button>
                            ) : (
                                <button
                                    className="primary"
                                    onClick={() =>
                                        open('Повторный допуск', { type: 'inspect', incident: i.id }, [
                                            field('note', 'Заключение механика'),
                                        ])
                                    }
                                >
                                    Подтвердить допуск
                                </button>
                            ))
                        )}
                    </section>
                );
            })}
        </>
    );
}
const movements: Option[] = [
    ['reserve', 'Зарезервировать'],
    ['release', 'Снять резерв'],
    ['consume', 'Списать из резерва'],
    ['return', 'Вернуть со списания'],
    ['request', 'Заявка на поставку'],
    ['withdraw', 'Отозвать заявку'],
    ['fulfill', 'Принять по заявке'],
];
export function Stock({ b, open }: Tools) {
    const edit = can(b, 'stock');
    const orders: Option[] = b.orders
        .filter((o) => !o.finished_at)
        .map((o) => [o.id, 'Наряд №' + o.id + ' · ' + b.incidents.find((i) => i.id === o.incident_id)?.defect]);
    return (
        <>
            <div className="row between heading">
                <h1>Склад запчастей</h1>
                {edit && (
                    <button
                        className="primary"
                        onClick={() =>
                            open('Новая позиция', { type: 'part' }, [
                                field('sku', 'Артикул'),
                                field('name', 'Название'),
                                num('price', 'Цена за штуку, коп.'),
                            ])
                        }
                    >
                        <Plus />
                        Запчасть
                    </button>
                )}
            </div>
            <section className="panel">
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Позиция</th>
                                <th>Цена, BYN</th>
                                <th>На складе</th>
                                <th>Резерв</th>
                                <th>Свободно</th>
                                <th>Заказано</th>
                                <th>Движение</th>
                            </tr>
                        </thead>
                        <tbody>
                            {b.parts.map((p) => (
                                <tr key={p.id}>
                                    <td data-label="Позиция">
                                        <b>{p.name}</b>
                                        <small>
                                            {p.sku} · {p.unit} · мин. {p.minimum}
                                        </small>
                                    </td>
                                    <td data-label="Цена, BYN">{money(p.price)}</td>
                                    <td data-label="На складе">{p.on_hand}</td>
                                    <td data-label="Резерв">{p.reserved}</td>
                                    <td data-label="Свободно" className={!p.free || p.free < p.minimum ? 'danger' : ''}>
                                        {p.free}
                                    </td>
                                    <td data-label="Заказано">{p.requested}</td>
                                    <td data-label="Движение">
                                        {edit && (
                                            <div className="row">
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Приход · ' + p.name,
                                                            { type: 'movement', kind: 'receive', part: p.id },
                                                            [num('qty', 'Количество', 1)],
                                                        )
                                                    }
                                                >
                                                    Приход
                                                </button>
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Пополнение · ' + p.name,
                                                            { type: 'reorder', part: p.id },
                                                            [
                                                                field('unit', 'Единица измерения', p.unit),
                                                                num('minimum', 'Минимальный остаток', p.minimum),
                                                                optional(
                                                                    field('supplier', 'Поставщик', p.supplier ?? ''),
                                                                ),
                                                            ],
                                                        )
                                                    }
                                                >
                                                    Нормы
                                                </button>
                                                <button
                                                    disabled={!orders.length}
                                                    onClick={() =>
                                                        open(p.name, { type: 'movement', part: p.id }, [
                                                            pick('order', 'Открытый наряд', orders),
                                                            pick('kind', 'Операция', movements),
                                                            num('qty', 'Количество', 1),
                                                        ])
                                                    }
                                                >
                                                    По наряду
                                                </button>
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
            <section className="panel">
                <h2>Запчасти по нарядам</h2>
                {!b.balances.length && (
                    <p>Для резервирования или заявки на поставку открой наряд в разделе «Ремонт».</p>
                )}
                {b.balances.map((x) => (
                    <article key={x.order_id + '-' + x.part_id}>
                        <b>
                            Наряд №{x.order_id} · {b.parts.find((p) => p.id === x.part_id)?.name}
                        </b>
                        <p>
                            Заявка {x.requested} · резерв {x.reserved} · списано {x.used} · стоимость {money(x.cost)}{' '}
                            BYN
                        </p>
                    </article>
                ))}
            </section>
            <Supplies b={b} />
        </>
    );
}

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
