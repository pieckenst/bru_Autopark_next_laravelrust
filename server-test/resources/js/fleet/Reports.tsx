import { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { type Tools, bus, date, stamp, stop, clock, money, status, line } from './model';
type Cell = string | number;
function download(rows: Cell[][], name: string) {
    const escape = (v: Cell) => {
        const text = String(v);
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
export function Reports({ b }: Tools) {
    const [mode, setMode] = useState('trips');
    const [filter, setFilter] = useState(0);
    const trips = b.trips.filter((t) => !filter || t.crew_id === filter);
    const fuels = b.fuel.filter((f) => !filter || f.crew_id === filter);
    const title = mode === 'trips' ? 'План и факт по рейсам' : 'Заправки и пробег';
    const headers =
        mode === 'trips'
            ? ['Рейс', 'Откуда', 'Куда', 'Борт', 'План', 'Факт', 'Состояние', 'Подача, м', 'Продажи', 'Возвраты', 'BYN']
            : ['Борт', 'Одометр, км', 'Пробег, км', 'Норма, л', 'Залито, л', 'Стоимость, BYN'];
    const rows: Cell[][] =
        mode === 'trips'
            ? trips.map((t) => [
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
                  t.cancelled == null ? t.deadhead : 0,
                  t.sold,
                  t.refunds,
                  money(t.revenue),
              ])
            : fuels.map((f) => [
                  bus(b, f.crew_id),
                  f.odometer,
                  f.km,
                  ((b.crews.find((c) => c.id === f.crew_id)?.norm_ml_km ?? 0) * f.km) / 1000,
                  f.ml / 1000,
                  money(f.cost),
              ]);
    const totals: Cell[] =
        mode === 'trips'
            ? [
                  'Всего',
                  trips.length,
                  '',
                  '',
                  '',
                  trips.filter((t) => t.arrived != null).length,
                  'выполнено',
                  trips.reduce((a, t) => a + (t.cancelled == null ? t.deadhead : 0), 0),
                  trips.reduce((a, t) => a + t.sold, 0),
                  trips.reduce((a, t) => a + t.refunds, 0),
                  money(trips.reduce((a, t) => a + t.revenue, 0)),
              ]
            : [
                  'Всего',
                  '',
                  fuels.reduce((a, f) => a + f.km, 0),
                  Number(rows.reduce((s, r) => s + Number(r[3]), 0).toFixed(3)),
                  fuels.reduce((a, f) => a + f.ml, 0) / 1000,
                  money(fuels.reduce((a, f) => a + f.cost, 0)),
              ];
    const caption =
        b.depot +
        ' · ' +
        date(b.date) +
        ' · версия ' +
        (b.plans[0]?.version ?? 0) +
        ' · ' +
        (filter ? bus(b, filter) : 'все автобусы');
    return (
        <>
            <div className="row between heading no-print">
                <h1>Отчёты</h1>
                <div className="row">
                    <button onClick={() => download([[title, caption], headers, ...rows, totals], mode + '-' + b.date)}>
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
                    <option value="fuel">Заправки</option>
                </select>
                <select aria-label="Экипаж" value={filter} onChange={(e) => setFilter(Number(e.target.value))}>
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
                                        <td key={j}>{v}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr>
                                {totals.map((v, j) => (
                                    <td key={j}>{v}</td>
                                ))}
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <p>
                    {mode === 'trips'
                        ? 'Подача по плану без отменённых рейсов. Сумма продаж учитывает возвраты.'
                        : 'Норма рассчитана по пробегу. Заправленный объём не показывает фактический расход без остатков в баке.'}
                </p>
            </section>
        </>
    );
}
const actions: Record<string, string> = {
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
    fuel: 'Заправка',
    sell: 'Продажа',
    refund: 'Возврат',
    bus: 'Автобус',
    driver: 'Водитель',
    stop: 'Остановка',
    transfer: 'Подача',
    line: 'Маршрут',
    crew: 'Экипаж',
    trip: 'Рейс',
    shift: 'Смена',
};
export function History({ b }: Tools) {
    return (
        <>
            <h1>Журнал операций</h1>
            <p>Последние 100 действий в выбранной смене</p>
            <section className="panel">
                {b.history.length === 0 && <p>Записей пока нет.</p>}
                {b.history.map((x) => (
                    <details key={x.id}>
                        <summary>
                            <b>{actions[x.action] ?? x.action}</b> · {x.name} · {stamp(x.created_at)}
                        </summary>
                        <pre>{JSON.stringify({ команда: x.payload, результат: x.result }, null, 2)}</pre>
                    </details>
                ))}
            </section>
        </>
    );
}
