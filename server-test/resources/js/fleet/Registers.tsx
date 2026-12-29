import { useState } from 'react';
import { Plus } from 'lucide-react';
import { type Tools, type Board, type Crew, type Option, date, stamp, field, money, num, pick, can } from './model';
import { usePage } from '../components/Registry';
import { Grid, Search, Status } from '../components/Controls';
import { Register } from '../components/RegistryReport';
import { day, optional } from './office/shared';

export function Substitute({ b, open, crew }: Tools & { crew: Crew }) {
    const drivers: Option[] = b.drivers
        .filter((d) => d.replacement_for.includes(crew.id) && !b.crews.some((c) => c.driver_id === d.id))
        .map((d) => [d.id, d.name]);
    const fixed = b.trips.some(
        (t) => t.crew_id === crew.id && (t.departed != null || (t.pinned && t.cancelled == null)),
    );
    return (
        <button
            disabled={fixed || !drivers.length}
            title={
                fixed
                    ? 'Уже есть выезд или зафиксированные рейсы'
                    : drivers.length
                      ? 'Заменить водителя'
                      : 'Нет свободных водителей'
            }
            onClick={() =>
                open(
                    'Замена водителя · №' + crew.number,
                    { type: 'substitute', crew: crew.id },
                    [pick('driver', 'Свободный водитель', drivers), field('reason', 'Основание')],
                    'Выполнявший смену водитель · ' + crew.driver + '. Машина, рейсы и окно работы сохранятся.',
                )
            }
        >
            Замена
        </button>
    );
}
export function Changes({ b }: { b: Board }) {
    return b.office.driver_changes.length ? (
        <section className="panel">
            <h2>История замены водителей</h2>
            <Grid
                head={['Когда', 'Борт', 'Был', 'Назначен', 'Причина', 'Диспетчер']}
                rows={b.office.driver_changes.map((x) => [
                    stamp(x.changed_at),
                    b.crews.find((c) => c.id === x.crew_id)?.number,
                    x.old_name,
                    x.new_name,
                    x.reason,
                    x.author,
                ])}
            />
        </section>
    ) : null;
}
export function Preventive({ b, open }: Tools) {
    const [query, search] = useState('');
    const maintenance = usePage(
        b.office.service.filter((x) => b.buses.find((y) => y.id === x.bus_id)?.number.includes(query.trim())),
        query,
        8,
    );
    const edit = can(b, 'mechanic');
    return (
        <section className="panel">
            <div className="row between">
                <h2>Плановое обслуживание</h2>
                {b.office.service.length > 8 && <Search label="Номер борта" value={query} set={search} />}
                {maintenance.navigation}
                {edit && (
                    <button
                        onClick={() =>
                            open(
                                'Регламент обслуживания',
                                { type: 'service_plan' },
                                [
                                    pick(
                                        'bus',
                                        'Борт',
                                        b.buses.map((x) => [x.id, '№' + x.number + ' · ' + x.odometer + ' км']),
                                    ),
                                    field('title', 'Вид обслуживания'),
                                    num('every_km', 'Интервал, км'),
                                    num('every_days', 'Интервал, дней'),
                                    day('due_date', 'Ближайшая дата'),
                                    num('due_km', 'Показание одометра для ТО, км'),
                                ],
                                'При достижении любого порога выпуск запрещается. После ремонта и осмотра начнётся новый цикл.',
                            )
                        }
                    >
                        <Plus />
                        Регламент
                    </button>
                )}
            </div>
            <Grid
                head={['Борт', 'Обслуживание', 'Срок', 'Одометр', 'Осталось', 'Состояние', 'Действия']}
                rows={maintenance.rows.map((x) => {
                    const incident = b.incidents.find((i) => !i.closed_at && i.bus_id === x.bus_id);
                    return [
                        '№' + b.buses.find((y) => y.id === x.bus_id)?.number,
                        x.title,
                        date(x.due_date),
                        x.due_km + ' км',
                        x.days + ' дн. · ' + x.remaining + ' км',
                        <Status
                            issue={incident ? 'Запрет' : x.days <= 0 || x.remaining <= 0 ? 'Требуется ТО' : null}
                            ok="В пределах нормы"
                        />,
                        edit && (
                            <button
                                disabled={!!incident}
                                onClick={() =>
                                    open(
                                        'Начать ТО',
                                        { type: 'service_start', plan: x.id },
                                        [],
                                        'Автобус будет снят с линии. Затем оформи наряд на обслуживание.',
                                    )
                                }
                            >
                                Начать ТО
                            </button>
                        ),
                    ];
                })}
                empty={
                    query.trim()
                        ? 'Борт не найден'
                        : 'Регламентов нет. Для каждого борта можно задать срок и пробег до обслуживания.'
                }
            />
        </section>
    );
}
export function Technician({ b, open, order }: Tools & { order: Board['orders'][number] }) {
    const employee = b.office.mechanics.find((x) => x.id === order.id);
    const options: Option[] = b.office.technicians
        .filter((e) => e.order_id === order.id)
        .map((e) => [e.employee_id, e.name]);
    return (
        <div className="row">
            <small>Исполнитель · {employee?.name ?? 'не назначен'}</small>
            {employee?.issue && !order.finished_at && <span className="badge warn">{employee.issue}</span>}
            {can(b, 'mechanic') && !order.finished_at && (
                <button
                    onClick={() =>
                        open(
                            'Исполнитель наряда №' + order.id,
                            { type: 'technician', order: order.id },
                            [pick('employee', 'Механик', options)],
                            options.length
                                ? 'Проверяются назначение, пересечение с другими нарядами, график и допуски.'
                                : 'В разделе «Сотрудники» оформи механика на дату работы.',
                        )
                    }
                >
                    {employee ? 'Заменить механика' : 'Назначить механика'}
                </button>
            )}
        </div>
    );
}
const moves: Record<string, string> = {
    request: 'Заявка',
    receive: 'Приход',
    withdraw: 'Отзыв заявки',
    fulfill: 'Поставка',
    consume: 'Списание',
    reserve: 'Резерв',
    release: 'Снятие резерва',
    return: 'Возврат',
};
export function Supplies({ b }: { b: Board }) {
    const items = b.parts.filter((p) => p.free < p.minimum);
    return (
        <>
            <section className="panel">
                <h2>Потребность в пополнении</h2>
                <Grid
                    head={[
                        'Запчасть',
                        'Поставщик',
                        'Минимум',
                        'Доступно',
                        'Заказано',
                        'Дозаказать',
                        'По учётной цене, BYN',
                    ]}
                    rows={items.map((p) => {
                        const qty = Math.max(0, p.minimum - p.free - p.requested);
                        return [
                            p.name,
                            p.supplier ?? '—',
                            p.minimum,
                            p.free,
                            p.requested,
                            qty + ' ' + p.unit,
                            money(qty * p.price),
                        ];
                    })}
                    empty="Остатки не ниже заданных минимумов."
                />
            </section>
            <Register
                b={b}
                title="Движение запчастей"
                head={['Время', 'Позиция', 'Движение', 'Наряд', 'Кол-во', 'Цена, BYN', 'Оператор']}
                rows={b.office.movements.map((x) => [
                    stamp(x.created_at),
                    b.parts.find((p) => p.id === x.part_id)?.name ?? '—',
                    moves[x.kind],
                    x.order_id ?? '—',
                    x.qty,
                    money(x.price),
                    x.author,
                ])}
                note="Последние 300 операций по всему парку."
            />
        </>
    );
}
export const payments: Record<string, string> = {
    cash: 'Наличные',
    card: 'Карта',
    bank: 'Перевод',
    mobile: 'Мобильная оплата',
    pass: 'Проездной',
};
export const tariffLabel = (b: Board, t: Board['office']['tariffs'][number]) => {
    const line = b.lines.find((l) => l.id === t.line_id);
    return t.title + ' · ' + money(t.price) + ' BYN' + (line ? ' · №' + line.code + ' / ' + line.variant : '');
};
export function Settlements({ b, open }: Tools) {
    const [summary, toggle] = useState(true);
    const o = b.office;
    const finance = can(b, 'finance');
    const name = (key: string) => payments[key] ?? 'Не указан';
    const methods = Array.from(new Set(o.payments.map((x) => x.method)));
    const sum = (m: string, refund: boolean) =>
        o.payments.filter((x) => x.method === m && (x.kind === 'refund') === refund).reduce((a, x) => a + x.amount, 0);
    return (
        <>
            <section className="panel">
                <div className="row between">
                    <h2>Тарифы</h2>
                    {finance && (
                        <button
                            onClick={() =>
                                open(
                                    'Новый тариф',
                                    { type: 'tariff' },
                                    [
                                        field('title', 'Название'),
                                        optional(
                                            pick(
                                                'line',
                                                'Вариант маршрута',
                                                b.lines.map((x) => [x.id, '№' + x.code + ' · вариант ' + x.variant]),
                                            ),
                                        ),
                                        day('start', 'Действует с', b.date),
                                        day('end', 'По включительно'),
                                        num('price', 'Стоимость, коп.'),
                                    ],
                                    'Без варианта маршрута тариф действует на всех направлениях.',
                                )
                            }
                        >
                            <Plus />
                            Тариф
                        </button>
                    )}
                </div>
                <Grid
                    head={['Тариф', 'Начало', 'Окончание', 'Статус', 'Действия']}
                    rows={o.tariffs.map((t) => [
                        tariffLabel(b, t),
                        date(t.starts),
                        date(t.ends),
                        !t.active
                            ? 'Отключён'
                            : b.date < t.starts
                              ? 'Ожидается'
                              : b.date > t.ends
                                ? 'Истёк'
                                : 'Действует',
                        finance && (
                            <button
                                onClick={() =>
                                    open(
                                        t.active ? 'Отключить тариф' : 'Включить тариф',
                                        { type: 'tariff_active', tariff: t.id, active: !t.active },
                                        [],
                                        t.title + '. Ранее оформленные билеты сохранят цену.',
                                    )
                                }
                            >
                                {t.active ? 'Отключить' : 'Включить'}
                            </button>
                        ),
                    ])}
                    empty="Применяется базовая цена каждого рейса."
                />
            </section>
            <div className="row no-print">
                <button onClick={() => toggle(!summary)}>{summary ? 'Показать проводки' : 'Сводка по оплатам'}</button>
            </div>
            {summary ? (
                <Register
                    b={b}
                    title="Сверка оплат по рейсам смены"
                    head={['Метод', 'Продажи, BYN', 'Возвраты, BYN', 'Итого, BYN']}
                    rows={methods.map((m) => [
                        name(m),
                        money(sum(m, false)),
                        money(-sum(m, true)),
                        money(sum(m, false) + sum(m, true)),
                    ])}
                    note="Учёт проведённых операций в приложении. Внешнее списание средств не выполняется."
                />
            ) : (
                <Register
                    b={b}
                    title="Реестр платежей"
                    head={['Момент', 'Билет', 'Вид', 'Метод', 'BYN', 'Оператор']}
                    rows={o.payments.map((x) => [
                        stamp(x.recorded_at),
                        x.ticket_id,
                        x.kind === 'sale' ? 'Продажа' : 'Возврат',
                        name(x.method),
                        money(x.amount),
                        x.author,
                    ])}
                />
            )}
        </>
    );
}

export function Consumption({ b, open }: Tools) {
    const edit = can(b, 'dispatcher');
    if (!edit && !can(b, 'finance')) return null;
    const volume = (ml: number) => String(ml / 1000).replace('.', ',');
    return (
        <section className="panel">
            <div className="row between">
                <h2>Остатки и расход топлива</h2>
                <small>За смену · {date(b.date)}</small>
            </div>
            <Grid
                head={[
                    'Борт',
                    'Пробег, км',
                    'Залито, л',
                    'Остаток, л',
                    'Норма, л',
                    'Расход, л',
                    'Отклонение, л',
                    'Ведомость',
                ]}
                rows={b.crews.map((c) => {
                    const x = b.office.consumption.find((v) => v.crew_id === c.id);
                    const purchases = b.fuel.filter((f) => f.crew_id === c.id);
                    const first = purchases.at(-1);
                    const start = first ? first.odometer - first.km : c.odometer;
                    const bought = purchases.reduce((n, f) => n + f.ml, 0);
                    return [
                        '№' + c.number,
                        x?.distance ?? '—',
                        volume(bought),
                        x ? volume(x.before_ml) + ' → ' + volume(x.after_ml) : '—',
                        x ? volume(x.expected_ml) : '—',
                        x ? volume(x.used_ml) : '—',
                        x ? <span className={x.variance > 0 ? 'danger' : ''}>{volume(x.variance)}</span> : '—',
                        edit ? (
                            x ? (
                                <button
                                    onClick={() =>
                                        open(
                                            'Открыть ведомость повторно',
                                            { type: 'reopen_fuel', crew: c.id },
                                            [field('reason', 'Основание')],
                                            'Предыдущая запись сохранится для аудита. Одометр вернётся к подтверждённому показанию. До закрытия этой ведомости другие смены не смогут вносить топливо по этому автобусу.',
                                        )
                                    }
                                >
                                    Уточнить
                                </button>
                            ) : (
                                <button
                                    onClick={() =>
                                        open(
                                            'Закрыть ведомость · №' + c.number,
                                            { type: 'meter', crew: c.id },
                                            [
                                                num('initial', 'Одометр в начале, км', start),
                                                num('final_km', 'Одометр в конце, км', c.odometer),
                                                num('before', 'Остаток при выезде, мл'),
                                                num('after', 'Остаток при возврате, мл'),
                                            ],
                                            'Проверь показания. В смене заправлено ' +
                                                volume(bought) +
                                                ' л. После закрытия заправки блокируются до уточнения.',
                                        )
                                    }
                                >
                                    Внести замеры
                                </button>
                            )
                        ) : x ? (
                            'Закрыта'
                        ) : (
                            'Открыта'
                        ),
                    ];
                })}
            />
        </section>
    );
}
