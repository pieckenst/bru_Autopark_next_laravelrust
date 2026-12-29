import { useState } from 'react';
import { Preventive, Technician } from '../Registers';
import { usePage } from '../../components/Registry';
import { Search } from '../../components/Controls';
import { Plus, ShieldAlert } from 'lucide-react';
import { type Tools, can, field, pick, at, num, stamp, money, date } from '../model';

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
