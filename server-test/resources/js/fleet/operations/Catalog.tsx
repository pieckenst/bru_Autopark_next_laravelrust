import { useState } from 'react';
import { Vehicle, FleetFilter, filterBuses, states } from '../Vehicle';
import { Consumption, Substitute, Changes } from '../Registers';
import { usePage } from '../../components/Registry';
import { Plus, ShieldAlert } from 'lucide-react';
import { type Tools, type Option, can, pick, field, at, num, check, clock, date, stop } from '../model';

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
