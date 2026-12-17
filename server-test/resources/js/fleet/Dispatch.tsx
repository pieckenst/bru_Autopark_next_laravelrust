import { useState } from 'react';
import { ArrowRight, Plus, LockKeyhole, LockKeyholeOpen, Waypoints, Search, TriangleAlert } from 'lucide-react';
import {
    type Tools,
    type Board,
    type Trip,
    can,
    line,
    check,
    field,
    num,
    pick,
    at,
    clock,
    km,
    bus,
    status,
    stop,
    trouble,
    methods,
    stamp,
} from './model';

type PlanningTools = {
    b: Pick<Board, 'calculation' | 'plans' | 'revision' | 'crews' | 'trips' | 'role'> & {
        office: Pick<Board['office'], 'permissions'>;
    };
    open: Tools['open'];
};

function Calculate({ b, open }: PlanningTools) {
    if (!can(b, 'dispatcher')) return null;
    return (
        <button
            className="primary"
            disabled={!b.trips.length}
            onClick={() =>
                open(
                    'Расчёт назначений',
                    { type: 'calculate' },
                    [check('reserve', 'Разрешить резервные автобусы', b.calculation?.alternatives.allow_reserve)],
                    'Сначала сокращаем число непокрытых рейсов, затем километры подачи, число замен и занятых резервных экипажей. Действующий план сохранится до утверждения.',
                )
            }
        >
            <Waypoints />
            Рассчитать план
        </button>
    );
}
function Timeline({ b }: { b: Board }) {
    if (!b.trips.length) return null;
    const first = Math.floor(Math.min(...b.trips.map((t) => t.start_min)) / 30) * 30;
    const last = Math.ceil(Math.max(...b.trips.map((t) => t.end_min)) / 30) * 30;
    const span = last - first;
    const pct = (n: number) => String((n / span) * 100) + '%';
    const step = Math.max(30, Math.ceil(span / 180) * 30);
    const ticks = Math.floor(span / step);
    return (
        <section className="panel timeline">
            <div className="row between">
                <h2>График выпуска</h2>
                <small>План · подготовка {b.prep} мин</small>
            </div>
            <div className="scroll">
                <div className="plot" style={{ minWidth: Math.max(500, span * 1.35) }}>
                    <div className="lane">
                        <small>Экипаж</small>
                        <div className="axis">
                            {Array.from({ length: ticks + 1 }, (_, i) => (
                                <small key={i} style={{ left: pct(step * i) }}>
                                    {clock(first + Math.floor(step * i))}
                                </small>
                            ))}
                        </div>
                    </div>
                    {b.crews.map((c) => (
                        <div className="lane" key={c.id}>
                            <b className={c.ban || c.service_issue ? 'danger' : ''}>
                                №{c.number} {c.reserve && <small>рез.</small>}
                            </b>
                            <div className="track" style={{ backgroundSize: pct(step) + ' 100%' }}>
                                {b.trips
                                    .filter((t) => t.crew_id === c.id)
                                    .map((t) => (
                                        <span
                                            key={t.id}
                                            title={
                                                line(t) +
                                                ' · ' +
                                                clock(t.start_min) +
                                                '–' +
                                                clock(t.end_min) +
                                                ' · ' +
                                                status(b, t)
                                            }
                                            className={
                                                trouble(status(b, t))
                                                    ? 'blocked'
                                                    : t.cancelled != null
                                                      ? 'cancelled'
                                                      : ''
                                            }
                                            style={{
                                                left: pct(t.start_min - first),
                                                width: pct(t.end_min - t.start_min),
                                            }}
                                        >
                                            {t.label} · {stop(b, t.destination)}
                                        </span>
                                    ))}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </section>
    );
}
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
    const problems = b.trips.filter((t) => trouble(status(b, t)));
    const active = b.trips.filter((t) => t.cancelled == null);
    const filtered = b.trips.filter((t) =>
        [line(t), stop(b, t.origin), stop(b, t.destination), bus(b, t.crew_id), status(b, t)]
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase()),
    );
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
                <div className="row between">
                    <h2>
                        Рейсы <small>{filtered.length}</small>
                    </h2>
                    <div className="row">
                        <label className="search">
                            <Search />
                            <input
                                placeholder="Поиск по рейсам"
                                value={query}
                                onChange={(e) => filter(e.target.value)}
                            />
                        </label>
                        {can(b, 'dispatcher') && (
                            <button
                                onClick={() =>
                                    open('Добавить рейс', { type: 'trip' }, [
                                        field('label', 'Обозначение'),
                                        pick(
                                            'line',
                                            'Маршрут и вариант',
                                            b.lines.map((l) => [
                                                l.id,
                                                l.code + ' · ' + l.path.map((id) => stop(b, id)).join(' → '),
                                            ]),
                                        ),
                                        at('start', 'Начало'),
                                        at('end', 'Окончание'),
                                        num('demand', 'Минимум мест'),
                                        num('fare', 'Тариф, коп.', 100),
                                    ])
                                }
                            >
                                <Plus />
                                Рейс
                            </button>
                        )}
                    </div>
                </div>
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
                            {filtered.map((t) => (
                                <tr key={t.id}>
                                    <td data-label="Рейс">
                                        <b>{line(t)}</b>
                                        <small>{t.required} мест</small>
                                    </td>
                                    <td data-label="Направление">
                                        {stop(b, t.origin)} <ArrowRight /> {stop(b, t.destination)}
                                        <small>{km(t.meters)}</small>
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
                {!filtered.length && (
                    <p>{b.trips.length ? 'Совпадений нет' : 'Добавь рейсы и экипажи, затем рассчитай назначения.'}</p>
                )}
            </section>
        </>
    );
}
export function Planning({ b, open }: PlanningTools) {
    const calc = b.calculation,
        sol = calc?.alternatives;
    const approved = calc ? b.plans.find((p) => p.calculation_id === calc.id) : undefined;
    const currentPlan = b.plans[0];
    const activeApproval = approved && approved.version === currentPlan?.version;
    const stale = Boolean(calc && !approved && calc.revision !== b.revision);
    const active = sol?.active_trips ?? b.trips.filter((t) => t.cancelled == null).length;
    return (
        <>
            <div className="row between heading">
                <h1>Назначения</h1>
                <div className="row">
                    {can(b, 'dispatcher') && (
                        <button
                            disabled={
                                !b.crews.length ||
                                !b.trips.some((t) => !t.pinned && t.departed == null && t.cancelled == null)
                            }
                            onClick={() =>
                                open(
                                    'Проверить замену',
                                    { type: 'calculate' },
                                    [
                                        pick(
                                            'trip',
                                            'Рейс',
                                            b.trips
                                                .filter((t) => !t.pinned && t.departed == null && t.cancelled == null)
                                                .map((t) => [
                                                    t.id,
                                                    line(t) + ' · ' + clock(t.start_min) + ' · ' + bus(b, t.crew_id),
                                                ]),
                                        ),
                                        pick(
                                            'crew',
                                            'Назначить экипаж',
                                            b.crews.map((c) => [
                                                c.id,
                                                '№' + c.number + ' · ' + c.driver + (c.reserve ? ' · резерв' : ''),
                                            ]),
                                        ),
                                        check('reserve', 'Разрешить резервные автобусы'),
                                    ],
                                    'Для выбранного рейса расчёт проверит только этот экипаж. Остальные назначения могут измениться. Сохрани результат через утверждение плана.',
                                )
                            }
                        >
                            Проверить замену
                        </button>
                    )}
                    <Calculate b={b} open={open} />
                </div>
            </div>
            {sol && calc ? (
                <>
                    <p>
                        Расчёт №{calc.id} · {sol.allow_reserve ? 'с резервом' : 'без резерва'} · {sol.visited} узлов ·{' '}
                        {sol.limited
                            ? 'лимит поиска, оптимальность не доказана'
                            : sol.best
                              ? 'поиск завершён'
                              : 'нет допустимого решения'}
                    </p>
                    {sol.requested && (
                        <div className="row">
                            Выбор диспетчера · рейс {b.trips.find((t) => t.id === sol.requested?.trip)?.label} →{' '}
                            {bus(b, sol.requested.crew)}
                        </div>
                    )}
                    {approved ? (
                        <p className="row">
                            <span className={'badge' + (activeApproval ? ' green' : '')}>
                                Расчёт утверждён · версия {approved.version}
                            </span>
                            {activeApproval
                                ? 'Действующая версия плана'
                                : 'Сейчас действует версия ' + currentPlan.version}
                        </p>
                    ) : stale ? (
                        <p className="alert">Данные парка изменились после расчёта. Для утверждения пересчитай план.</p>
                    ) : null}
                    <div className="comparison">
                        {(['baseline', 'greedy', 'best'] as const).map((method) => {
                            const p = sol[method];
                            return (
                                <section key={method} className={'panel ' + (method === 'best' ? 'best' : '')}>
                                    <h2>{method === 'baseline' ? 'Проверка прежнего плана' : methods[method]}</h2>
                                    {p ? (
                                        <>
                                            <strong className="big">
                                                {active - p.score.missed} / {active} <em>рейсов</em>
                                            </strong>
                                            <p>
                                                {km(p.score.meters)} подачи · замен {p.score.changes} · резерв{' '}
                                                {p.score.reserves}
                                            </p>
                                            {p.rows.map((r) => (
                                                <div className="assignment" key={r.trip_id}>
                                                    <div className="row between">
                                                        <b>{b.trips.find((t) => t.id === r.trip_id)?.label}</b>
                                                        <span>
                                                            {bus(b, r.crew_id)} · {km(r.deadhead)}
                                                        </span>
                                                    </div>
                                                    {r.reason && (
                                                        <small className={!r.crew_id ? 'danger' : ''}>{r.reason}</small>
                                                    )}
                                                </div>
                                            ))}
                                            {approved?.method === method && (
                                                <span className={'badge' + (activeApproval ? ' green' : '')}>
                                                    Выбран при утверждении
                                                </span>
                                            )}
                                            {!approved && method !== 'baseline' && can(b, 'dispatcher') && (
                                                <button
                                                    disabled={stale}
                                                    className={method === 'best' ? 'primary' : ''}
                                                    onClick={() =>
                                                        open(
                                                            'Утвердить план',
                                                            { type: 'approve', method, calculation: calc.id },
                                                            [field('reason', 'Основание решения')],
                                                            methods[method] + ' · рейсов без экипажа ' + p.score.missed,
                                                        )
                                                    }
                                                >
                                                    Утвердить
                                                </button>
                                            )}
                                        </>
                                    ) : (
                                        <p>Вариант недоступен. Проверь закреплённые рейсы и допуски.</p>
                                    )}
                                </section>
                            );
                        })}
                    </div>
                </>
            ) : (
                <p>Расчёт сравнит действующий план, первый доступный экипаж и поиск по цепочкам рейсов.</p>
            )}
            <section className="panel">
                <h2>История планов</h2>
                {b.plans.map((p) => (
                    <article key={p.version}>
                        <b>
                            Версия {p.version} · {methods[p.method]}
                        </b>
                        <small>{stamp(p.created_at)}</small>
                        <p>{p.reason}</p>
                        <div className="row">
                            {p.rows.map((r) => (
                                <span className="badge" key={r.trip_id}>
                                    {b.trips.find((t) => t.id === r.trip_id)?.label} → {bus(b, r.crew_id)} ·{' '}
                                    {km(r.deadhead)}
                                </span>
                            ))}
                        </div>
                    </article>
                ))}
                {!b.plans.length && <p>План ещё не утверждён.</p>}
            </section>
        </>
    );
}
