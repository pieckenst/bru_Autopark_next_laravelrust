import { useState } from 'react';
import { usePage, matches, RegistryBar } from '../components/Registry';
import { Calculate, Timeline } from './Planning';
import { distanceLabel, estimatedService } from './mileage';
import { addTrip } from './Network';
import { ArrowRight, Plus, LockKeyhole, LockKeyholeOpen, TriangleAlert } from 'lucide-react';
import { type Tools, type Trip, can, line, field, at, clock, bus, status, stop, trouble } from './model';

function Controls({ b, open, t }: { t: Trip } & Tools) {
    if (!can(b, 'dispatcher') || t.cancelled != null || t.arrived != null) return null;
    const trip = t.id;
    const event = (kind: string, label: string) =>
        open(label + ' · ' + line(t), { type: 'event', kind, trip }, [
            at(
                'minute',
                'Фактическое время',
                kind === 'arrive' ? (t.departed != null && t.departed < t.end_min ? t.end_min : null) : t.start_min,
            ),
            { ...field('note', kind === 'cancel' ? 'Причина отмены' : 'Примечание'), optional: kind !== 'cancel' },
        ]);
    if (t.departed != null) return <button onClick={() => event('arrive', 'Прибытие')}>Прибытие</button>;
    return (
        <div className="row">
            {t.crew_id && (
                <button
                    className="icon"
                    title={t.pinned ? 'Снять фиксацию' : 'Закрепить экипаж'}
                    onClick={() =>
                        open(
                            t.pinned ? 'Снять фиксацию' : 'Закрепить экипаж',
                            { type: 'pin', trip, pinned: !t.pinned },
                            [],
                            line(t) + ' · ' + bus(b, t.crew_id),
                        )
                    }
                >
                    {t.pinned ? <LockKeyhole /> : <LockKeyholeOpen />}
                </button>
            )}
            <button
                disabled={
                    !t.crew_id ||
                    !!b.crews.find((c) => c.id === t.crew_id && (c.ban || c.service_issue || c.absent || !c.licensed))
                }
                onClick={() => event('depart', 'Отправление')}
            >
                Отправление
            </button>
            <button onClick={() => event('cancel', 'Отмена рейса')}>Отменить</button>
        </div>
    );
}
export function Dispatch({ b, open }: Tools) {
    const [query, filter] = useState('');
    const estimated = estimatedService(b);
    const problems = b.trips.filter((t) => trouble(status(b, t)));
    const active = b.trips.filter((t) => t.cancelled == null);
    const filtered = b.trips.filter((t) =>
        matches(query, line(t), stop(b, t.origin), stop(b, t.destination), bus(b, t.crew_id), status(b, t)),
    );
    const page = usePage(filtered, query, 15);
    return (
        <>
            <div className="row between heading">
                <div>
                    <p className="overline">Диспетчерская · версия {b.plans[0]?.version ?? 0}</p>
                    <h1>Выпуск на линию</h1>
                </div>
                <Calculate b={b} open={open} />
            </div>
            <div className="stats">
                <div>
                    <small>Назначено</small>
                    <strong>
                        {active.length - problems.length} <em>/ {active.length}</em>
                    </strong>
                </div>
                <div>
                    <small>На линии</small>
                    <strong>{active.filter((t) => t.departed != null && t.arrived == null).length}</strong>
                </div>
                <div>
                    <small>Завершено</small>
                    <strong>{active.filter((t) => t.arrived != null).length}</strong>
                </div>
                <div>
                    <small>Запрет выпуска</small>
                    <strong
                        className={
                            b.incidents.some((i) => !i.closed_at) ||
                            b.office.service.some((x) => x.days <= 0 || x.remaining <= 0)
                                ? 'danger'
                                : ''
                        }
                    >
                        {
                            new Set([
                                ...b.incidents.filter((i) => !i.closed_at).map((i) => i.bus_id),
                                ...b.office.service.filter((x) => x.days <= 0 || x.remaining <= 0).map((x) => x.bus_id),
                            ]).size
                        }
                    </strong>
                </div>
            </div>
            {problems.length > 0 && (
                <div className="alert row">
                    <TriangleAlert />
                    Проверь назначения на рейсы {problems.map((t) => t.label).join(', ')}. При необходимости сними
                    фиксацию и пересчитай план.
                </div>
            )}
            <Timeline b={b} />
            <section className="panel">
                <h2>
                    Рейсы <small>{filtered.length}</small>
                </h2>
                <RegistryBar label="Поиск по рейсам" query={query} search={filter} pager={page.navigation}>
                    {can(b, 'dispatcher') && (
                        <button onClick={() => addTrip(b, open)}>
                            <Plus />
                            Рейс
                        </button>
                    )}
                </RegistryBar>
                {!filtered.length && (
                    <p>{b.trips.length ? 'Рейсы по запросу не найдены.' : 'На смену рейсы не назначены.'}</p>
                )}
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Рейс</th>
                                <th>Направление</th>
                                <th>План</th>
                                <th>Автобус</th>
                                <th>Состояние</th>
                                <th>Факт</th>
                                {can(b, 'dispatcher') && <th>Операции</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {page.rows.map((t) => (
                                <tr key={t.id}>
                                    <td data-label="Рейс">
                                        <b>{line(t)}</b>
                                        <small>{t.required} мест</small>
                                    </td>
                                    <td data-label="Направление">
                                        {stop(b, t.origin)} <ArrowRight /> {stop(b, t.destination)}
                                        <small>{distanceLabel(t.meters, estimated(t))}</small>
                                    </td>
                                    <td data-label="План">
                                        {clock(t.start_min)} – {clock(t.end_min)}
                                    </td>
                                    <td data-label="Автобус">
                                        {bus(b, t.crew_id)}
                                        <small>{b.crews.find((c) => c.id === t.crew_id)?.driver}</small>
                                    </td>
                                    <td data-label="Состояние">
                                        <span
                                            className={
                                                'badge ' +
                                                (trouble(status(b, t)) ? 'warn' : t.cancelled != null ? '' : 'green')
                                            }
                                        >
                                            {status(b, t)}
                                        </span>
                                        {t.conflict && <small className="danger">{t.conflict}</small>}
                                    </td>
                                    <td data-label="Факт">
                                        {t.cancelled != null
                                            ? clock(t.cancelled)
                                            : clock(t.departed) + ' / ' + clock(t.arrived)}
                                    </td>
                                    {can(b, 'dispatcher') && (
                                        <td data-label="Операции">
                                            <Controls b={b} open={open} t={t} />
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {page.navigation}
            </section>
        </>
    );
}
