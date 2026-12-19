import { sourceLabel } from './Geography';
import { coverageNote, timeSource, estimatedService, mileage, sumMileage } from './mileage';
import { Audit } from './Audit';
import { useState } from 'react';
import { sourceSummary } from './datasetFiles';
import { Download, Printer } from 'lucide-react';
import { type Tools, can, channels, bus, date, stamp, stop, clock, money, status, line } from './model';
type Cell = string | number;
const displayCell = (v: Cell) => (typeof v === 'number' ? String(v).replace('.', ',') : v);
export function download(rows: Cell[][], name: string) {
    const escape = (v: Cell) => {
        const text = displayCell(v);
        const safe = typeof v === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    const body = rows.map((r) => r.map(escape).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
type Report = { title: string; headers: string[]; rows: Cell[][]; totals: Cell[]; note: string };
export function report(b: Tools['b'], mode: string, filter: number): Report {
    const trips = b.trips.filter((t) => !filter || t.crew_id === filter);
    const sum = (values: number[]) => values.reduce((a, n) => a + n, 0);
    if (mode === 'consumption') {
        const rows = b.office.consumption.filter((x) => !filter || x.crew_id === filter);
        const liters = (ml: number) => ml / 1000;
        return {
            title: 'Расход по закрытым ведомостям',
            headers: [
                'Борт',
                'Пробег, км',
                'Выезд, л',
                'Залито, л',
                'Возврат, л',
                'Норма, л',
                'Расход, л',
                'Отклонение, л',
            ],
            rows: rows.map((x) => [
                bus(b, x.crew_id),
                x.distance,
                liters(x.before_ml),
                liters(x.bought_ml),
                liters(x.after_ml),
                liters(x.expected_ml),
                liters(x.used_ml),
                liters(x.variance),
            ]),
            totals: [
                'Итого',
                sum(rows.map((x) => x.distance)),
                liters(sum(rows.map((x) => x.before_ml))),
                liters(sum(rows.map((x) => x.bought_ml))),
                liters(sum(rows.map((x) => x.after_ml))),
                liters(sum(rows.map((x) => x.expected_ml))),
                liters(sum(rows.map((x) => x.used_ml))),
                liters(sum(rows.map((x) => x.variance))),
            ],
            note: 'Расход равен начальному остатку плюс заправки за вычетом конечного остатка. Положительное отклонение означает превышение нормы.',
        };
    }
    if (mode === 'month') {
        const records = b.office.month;
        const columns = [
            'planned',
            'completed',
            'cancelled',
            'tickets',
            'revenue',
            'fuel',
            'labor',
            'materials',
            'payroll',
        ] as const;
        const amounts = (xs: typeof records) =>
            columns.map((col, i) => {
                const total = sum(xs.map((x) => x[col]));
                return i >= 4 ? money(total) : total;
            });
        return {
            title: 'Экономика парка · ' + b.date.slice(0, 7),
            headers: [
                'Дата',
                'План',
                'Выполнено',
                'Отмены',
                'Билеты',
                'Выручка',
                'Заправки',
                'Работы',
                'Детали',
                'Табель',
            ],
            rows: records.map((x) => [date(x.day), ...amounts([x])]),
            totals: ['Итого', ...amounts(records)],
            note: 'Суммы в BYN. Билеты и выручка учтены за вычетом возвратов по дате рейса. Заправки относятся к смене, ремонт к началу наряда. Табель показан справочно по подтверждённым часам. Стоимость работ может включать оплату механиков.',
        };
    }

    if (mode === 'sales') {
        const ids = new Set(trips.map((t) => t.id));
        const tickets = b.tickets.filter((t) => ids.has(t.trip_id));
        const counts = (label: string, items: typeof tickets) => {
            const refunds = items.filter((t) => t.refunded_at != null);
            const sold = sum(items.map((t) => t.fare)),
                back = sum(refunds.map((t) => t.fare));
            return [
                label,
                items.length,
                refunds.length,
                items.length - refunds.length,
                money(sold),
                money(back),
                money(sold - back),
            ];
        };
        return {
            title: 'Продажи по каналам',
            headers: ['Канал', 'Выдано', 'Возвраты', 'Действует', 'Продано, BYN', 'Возвращено, BYN', 'Выручка, BYN'],
            rows: Object.entries(channels).map(([id, name]) =>
                counts(
                    name,
                    tickets.filter((t) => t.channel === id),
                ),
            ),
            totals: counts('Всего', tickets),
            note: 'Показаны продажи на рейсы выбранной смены с учётом всех проведённых возвратов. Борт определяется по действующему плану.',
        };
    }
    if (mode === 'repair') {
        const costs = b.orders
            .filter((o) => o.starts.slice(0, 10) === b.date)
            .map((o) => {
                const i = b.incidents.find((i) => i.id === o.incident_id);
                const number = b.buses.find((x) => x.id === i?.bus_id)?.number;
                const parts = sum(b.balances.filter((x) => x.order_id === o.id).map((x) => x.cost));
                const labor = o.labor_cost ?? 0;
                return { o, i, number, parts, labor };
            });
        const parts = sum(costs.map((x) => x.parts)),
            labor = sum(costs.map((x) => x.labor));
        return {
            title: 'Прямые затраты на ремонт',
            headers: [
                'Наряд',
                'Борт',
                'Неисправность',
                'Пост',
                'Состояние',
                'Детали, BYN',
                'Работы, BYN',
                'Всего, BYN',
            ],
            rows: costs.map(({ o, i, number, parts, labor }) => [
                o.id,
                '№' + number,
                i?.defect ?? '—',
                b.bays.find((x) => x.id === o.bay_id)?.name ?? '—',
                !o.finished_at ? 'Ремонт' : i?.closed_at ? 'Допущен' : 'Контроль',
                money(parts),
                money(labor),
                money(parts + labor),
            ]),
            totals: ['Всего', costs.length, '', '', '', money(parts), money(labor), money(parts + labor)],
            note: 'По дате начала окна ремонта во всём парке. Детали учтены по списаниям за вычетом возвратов. Стоимость работы добавляется при закрытии наряда.',
        };
    }
    if (mode === 'fuel') {
        const fuels = b.fuel.filter((f) => !filter || f.crew_id === filter);
        const norm = (f: (typeof fuels)[number]) => (b.crews.find((c) => c.id === f.crew_id)?.norm_ml_km ?? 0) * f.km;
        return {
            title: 'Заправки и пробег',
            headers: ['Борт', 'Одометр, км', 'Пробег, км', 'Норма, л', 'Залито, л', 'Стоимость, BYN'],
            rows: fuels.map((f) => [bus(b, f.crew_id), f.odometer, f.km, norm(f) / 1000, f.ml / 1000, money(f.cost)]),
            totals: [
                'Всего',
                '',
                sum(fuels.map((f) => f.km)),
                sum(fuels.map(norm)) / 1000,
                sum(fuels.map((f) => f.ml)) / 1000,
                money(sum(fuels.map((f) => f.cost))),
            ],
            note: 'Норма рассчитана по пробегу. Заправленный объём не показывает фактический расход без остатков в баке.',
        };
    }
    const estimated = estimatedService(b);
    const distances = trips.map((t) => mileage(t, t, estimated(t)));
    const totals = sumMileage(distances);
    const metric = (n: number | null, approx: boolean) => (n === null ? 'Нет данных' : approx ? '≈ ' + n : n);
    const columns = (d: (typeof distances)[number]['distance']) =>
        d
            ? [
                  metric(d.service, d.estimated),
                  metric(d.deadhead, d.inboundUncertain),
                  metric(d.homebound, d.returnUncertain),
                  metric(d.minutes, d.modeled),
                  metric(d.total, d.estimated || d.uncertain),
              ]
            : ['—', '—', '—', '—', '—'];
    return {
        title: 'План и факт по рейсам',
        headers: [
            'Рейс',
            'Откуда',
            'Куда',
            'Борт',
            'План',
            'Факт',
            'Состояние',
            'По маршруту, м',
            'Подача, м',
            'Возврат, м',
            'Без пассажиров, мин',
            'Всего, м',
            'Источники переездов',
            'Продажи',
            'Возвраты',
            'BYN',
        ],
        rows: trips.map((t, i) => [
            line(t),
            stop(b, t.origin),
            stop(b, t.destination),
            bus(b, t.crew_id),
            clock(t.start_min) + '–' + clock(t.end_min),
            t.cancelled != null
                ? clock(t.cancelled)
                : t.departed == null
                  ? '—'
                  : clock(t.departed) + (t.arrived == null ? '' : '–' + clock(t.arrived)),
            status(b, t),
            ...columns(distances[i].distance),
            distances[i].distance
                ? [
                      t.deadhead
                          ? 'Подача · ' + sourceLabel(t.inbound?.provenance) + ' · ' + timeSource(t.inbound)
                          : '',
                      t.homebound
                          ? 'Возврат · ' + sourceLabel(t.homebound.provenance) + ' · ' + timeSource(t.homebound)
                          : '',
                  ]
                      .filter(Boolean)
                      .join(' / ')
                : '',
            t.sold,
            t.refunds,
            money(t.revenue),
        ]),
        totals: [
            'Всего · ' + trips.length,
            '',
            '',
            '',
            '',
            trips.filter((t) => t.arrived != null).length,
            'выполнено',
            ...columns(totals.assigned ? totals : null),
            '',
            sum(trips.map((t) => t.sold)),
            sum(trips.map((t) => t.refunds)),
            money(sum(trips.map((t) => t.revenue))),
        ],
        note:
            'Пробег по плану включает маршрут, подачу и предусмотренный планом возврат для назначенных рейсов без отмен.' +
            (totals.estimated ? ' Включены оценочные длины направлений.' : '') +
            (totals.uncertain ? ' Есть непроверенные переезды.' : '') +
            (totals.unspecifiedTime ? ' Для части переездов не указан источник времени.' : '') +
            (' ' + coverageNote(distances)).trimEnd(),
    };
}
export function Reports({ b }: Tools) {
    const [selected, setMode] = useState('trips');
    const [filter, setFilter] = useState(0);
    const sales = can(b, 'finance') || can(b, 'cashier'),
        fuel = can(b, 'finance') || can(b, 'dispatcher'),
        repair = can(b, 'finance') || can(b, 'mechanic');
    const modes: Record<string, boolean> = {
        trips: true,
        sales,
        repair,
        fuel,
        consumption: fuel,
        month: can(b, 'finance'),
    };
    const mode = modes[selected] ? selected : 'trips';
    const all = mode === 'repair' || mode === 'month';
    const data = report(b, mode, filter);
    if (!sales && mode === 'trips') {
        data.headers.splice(-3);
        data.rows.forEach((r) => r.splice(-3));
        data.totals.splice(-3);
    } else if (mode === 'trips') {
        data.note += ' Сумма продаж учитывает возвраты.';
    }
    const { title, headers, rows, totals, note } = data;
    const caption =
        b.depot +
        ' · ' +
        date(b.date) +
        ' · версия ' +
        (b.plans[0]?.version ?? 0) +
        ' · ' +
        (filter && !all ? bus(b, filter) : 'все автобусы') +
        ' · ' +
        sourceSummary(b.plans[0] ? b.plan_sources?.[b.plans[0].version] : b.sources);
    return (
        <>
            <div className="row between heading no-print">
                <h1>Отчёты</h1>
                <div className="row">
                    <button
                        onClick={() =>
                            download(
                                [[title, caption], headers, ...rows, totals, ['Примечание', note]],
                                mode + '-' + b.date,
                            )
                        }
                    >
                        <Download />
                        CSV
                    </button>
                    <button className="primary" onClick={() => window.print()}>
                        <Printer />
                        Печать / PDF
                    </button>
                </div>
            </div>
            <div className="row no-print">
                <select aria-label="Вид отчёта" value={mode} onChange={(e) => setMode(e.target.value)}>
                    <option value="trips">Рейсы</option>
                    {fuel && <option value="fuel">Заправки</option>}
                    {fuel && <option value="consumption">Расход топлива</option>}
                    {can(b, 'finance') && <option value="month">Экономика за месяц</option>}
                    {repair && <option value="repair">Ремонт</option>}
                    {sales && <option value="sales">Продажи по каналам</option>}
                </select>
                <select
                    disabled={all}
                    aria-label="Экипаж"
                    value={all ? 0 : filter}
                    onChange={(e) => setFilter(Number(e.target.value))}
                >
                    <option value={0}>Все автобусы</option>
                    {b.crews.map((c) => (
                        <option key={c.id} value={c.id}>
                            №{c.number}
                        </option>
                    ))}
                </select>
            </div>
            <section className="panel report">
                <h2>{title}</h2>
                <p>{caption}</p>
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                {headers.map((v) => (
                                    <th key={v}>{v}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => (
                                <tr key={i}>
                                    {r.map((v, j) => (
                                        <td key={j}>{displayCell(v)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr>
                                {totals.map((v, j) => (
                                    <td key={j}>{displayCell(v)}</td>
                                ))}
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <p>{note}</p>
            </section>
        </>
    );
}
const actions: Record<string, string> = {
    vehicle: 'Карточка автобуса',
    populate_mogilev: 'Заполнение парка Могилёва',
    network: 'Маршрутная сеть',
    ledger: 'Расчёты и снабжение',
    service_plan: 'Регламент ТО',
    service_start: 'Плановое ТО',
    technician: 'Механик',
    substitute: 'Замена водителя',
    tariff: 'Тариф',
    tariff_active: 'Доступность тарифа',
    reorder: 'Нормы запаса',
    calculate: 'Расчёт',
    approve: 'Утверждение плана',
    pin: 'Фиксация экипажа',
    event: 'Событие рейса',
    availability: 'Готовность экипажа',
    defect: 'Запрет выпуска',
    order: 'Ремонтный наряд',
    finish: 'Завершение работ',
    inspect: 'Повторный допуск',
    movement: 'Движение на складе',
    part: 'Запчасть',
    bay: 'Ремонтный пост',
    meter: 'Ведомость топлива',
    reopen_fuel: 'Уточнение остатков',
    fuel: 'Заправка',
    sell: 'Продажа',
    refund: 'Возврат',
    bus: 'Автобус',
    driver: 'Водитель',
    stop: 'Остановка',
    transfer: 'Подача',
    depot_run: 'Выезд и возврат в депо',
    line: 'Маршрут',
    crew: 'Экипаж',
    trip: 'Рейс',
    shift: 'Смена',
    timetable_template: 'Шаблон расписания',
    timetable_series: 'Интервальный ряд',
    timetable_active: 'Действие шаблона',
    timetable_exception: 'Календарное исключение',
    timetable_generate: 'Формирование расписания',
};
export function History({ b }: Tools) {
    const [query, filter] = useState(''),
        [action, set] = useState('');
    const items = b.history.filter(
        (x) =>
            (!action || x.action === action) &&
            [x.name, actions[x.action], stamp(x.created_at), JSON.stringify(x.payload)]
                .join(' ')
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
    );
    return (
        <>
            <h1>Журнал операций</h1>
            <div className="row between">
                <p>Последние 100 операций смены · найдено {items.length}</p>
                <div className="row">
                    <input
                        type="search"
                        aria-label="Поиск по журналу"
                        value={query}
                        placeholder="Автор, дата или текст"
                        onChange={(e) => filter(e.target.value)}
                    />
                    <select aria-label="Вид операции" value={action} onChange={(e) => set(e.target.value)}>
                        <option value="">Все действия</option>
                        {Array.from(new Set(b.history.map((x) => x.action))).map((a) => (
                            <option key={a} value={a}>
                                {actions[a] ?? a}
                            </option>
                        ))}
                    </select>
                </div>
            </div>
            <section className="panel">
                {items.length === 0 && <p>Записей пока нет.</p>}
                {items.map((x) => (
                    <details key={x.id}>
                        <summary>
                            <b>{actions[x.action] ?? x.action}</b> · {x.name} · {stamp(x.created_at)}
                        </summary>
                        {x.payload ? (
                            <>
                                <Audit b={b} data={x.payload} />
                                <small>Результат</small>
                                <Audit b={b} data={x.result} />
                            </>
                        ) : (
                            <p>Подробности ограничены правами доступа.</p>
                        )}
                    </details>
                ))}
            </section>
        </>
    );
}
