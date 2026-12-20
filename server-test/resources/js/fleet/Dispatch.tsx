import { useState } from 'react';
import { usePage } from './usePage';
import { PlanMileage } from './PlanMileage';
import {
    type PlanRow,
    type PlanBoard,
    durationLabel,
    distanceLabel,
    estimatedService,
    planIndex,
    sumMileage,
} from './mileage';
import { addTrip } from './Network';
import { ArrowRight, Plus, LockKeyhole, LockKeyholeOpen, Waypoints, Search, TriangleAlert } from 'lucide-react';
import {
    type Tools,
    type Board,
    type Trip,
    can,
    line,
    check,
    field,
    pick,
    at,
    clock,
    bus,
    status,
    stop,
    trouble,
    methods,
    stamp,
} from './model';

type PlanningTools = {
    b: PlanBoard &
        Pick<Board, 'id' | 'calculation' | 'plans' | 'revision' | 'role' | 'yard' | 'verified_only'> &
        Partial<Pick<Board, 'transfers' | 'yard_exit' | 'yard_entry' | 'plan_sources'>> & {
            office: Pick<Board['office'], 'permissions'>;
        };
    open: Tools['open'];
};

function DepotRoads({ b }: Pick<PlanningTools, 'b'>) {
    const yard = b.yard;
    if (yard == null || !b.transfers) return null;
    const known = new Map(b.transfers.map((x) => [x.origin + '/' + x.destination, x]));
    const required = new Map<string, string>();
    const possible = new Map<string, string>();
    function inspect(group: Map<string, string>, a: number, z: number) {
        const key = a + '/' + z;
        if (a === z || required.has(key)) return;
        const x = known.get(key);
        if (x && (!b.verified_only || x.provenance?.quality === 'verified')) return;
        possible.delete(key);
        group.set(key, stop(b, a) + ' → ' + stop(b, z) + (x ? ' · нет проверки' : ' · нет пути'));
    }
    const last = new Map<number, number>();
    const ordered = b.trips
        .filter((t) => t.cancelled == null)
        .sort(
            (a, b) =>
                (a.departed ?? a.start_min) - (b.departed ?? b.start_min) ||
                Number(a.departed == null) - Number(b.departed == null) ||
                a.id - b.id,
        );
    for (const t of ordered) {
        if (t.crew_id == null) {
            inspect(possible, b.yard_exit ?? yard, t.origin);
            inspect(possible, t.destination, b.yard_entry ?? yard);
            continue;
        }
        if (t.departed == null) inspect(required, last.get(t.crew_id) ?? b.yard_exit ?? yard, t.origin);
        last.set(t.crew_id, t.destination);
    }
    for (const destination of last.values()) inspect(required, destination, b.yard_entry ?? yard);
    if (!required.size && !possible.size) return null;
    const list = (items: Map<string, string>, title: string) =>
        items.size > 0 && (
            <>
                <strong>{title}</strong>
                <ul>
                    {[...items].map(([key, message]) => (
                        <li key={key}>{message}</li>
                    ))}
                </ul>
            </>
        );
    return (
        <details>
            <summary>Недостающие прямые переезды · {required.size + possible.size}</summary>
            {list(required, 'Обязательные связи текущего плана')}
            {list(possible, 'Возможные связи для неназначенных рейсов')}
            <small>
                Прямая подача из депо и возврат нужны только на границах выхода. Между рейсами проверяется переход от
                предыдущей конечной.
            </small>
        </details>
    );
}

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
                    'Сначала сокращаем число непокрытых рейсов, затем холостой пробег, минуты без пассажиров, число замен и резервных экипажей. Действующий план сохранится до утверждения.',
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
    const estimated = estimatedService(b);
    const problems = b.trips.filter((t) => trouble(status(b, t)));
    const active = b.trips.filter((t) => t.cancelled == null);
    const filtered = b.trips.filter((t) =>
        [line(t), stop(b, t.origin), stop(b, t.destination), bus(b, t.crew_id), status(b, t)]
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase()),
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
                <div className="row between">
                    <h2>
                        Рейсы <small>{filtered.length}</small>
                    </h2>
                    <div className="row">
                        {page.navigation}
                        <label className="search">
                            <Search />
                            <input
                                placeholder="Поиск по рейсам"
                                value={query}
                                onChange={(e) => filter(e.target.value)}
                            />
                        </label>
                        {can(b, 'dispatcher') && (
                            <button onClick={() => addTrip(b, open)}>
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
                {!filtered.length && (
                    <p>{b.trips.length ? 'Совпадений нет' : 'Добавь рейсы и экипажи, затем рассчитай назначения.'}</p>
                )}
            </section>
        </>
    );
}
export function serviceChanges(first: PlanRow[], next: PlanRow[]) {
    const previous = new Map(first.map((x) => [x.row.trip_id, x]));
    if (
        first.length !== next.length ||
        previous.size !== first.length ||
        new Set(next.map((x) => x.row.trip_id)).size !== next.length
    )
        return null;
    const changes: { id: number; label: string; status: 'lost' | 'added' | 'changed' }[] = [];
    for (const entry of next) {
        const id = entry.row.trip_id;
        const old = previous.get(id);
        if (!old || (old.state === 'cancelled') !== (entry.state === 'cancelled')) return null;
        if (entry.state === 'cancelled' || entry.row.crew_id === old.row.crew_id) continue;
        const label = entry.trip ? line(entry.trip) + ' · ' + clock(entry.trip.start_min) : 'Рейс №' + id;
        const status = entry.state === 'missing' ? 'lost' : old.state === 'missing' ? 'added' : 'changed';
        changes.push({ id, label, status });
    }
    return changes;
}
function ServiceComparison({ greedy, best }: { greedy: PlanRow[]; best: PlanRow[] }) {
    const changes = serviceChanges(greedy, best);
    if (!changes) return <p role="status">Состав исходных рейсов различается. Построчное сравнение недоступно.</p>;
    if (!changes.length) return <p>Первый подходящий и поиск по цепочкам дали одинаковые назначения.</p>;
    const names = { lost: 'Остались без экипажа', added: 'Получили экипаж', changed: 'Другой экипаж' };
    return (
        <details className="panel coverage-changes">
            <summary>Поиск по цепочкам по сравнению с первым подходящим · изменено {changes.length}</summary>
            <div>
                {(['lost', 'added', 'changed'] as const).map((key) => {
                    const rows = changes.filter((c) => c.status === key);
                    return (
                        <section key={key}>
                            <h3>
                                {names[key]} · {rows.length}
                            </h3>
                            {rows.map((x) => (
                                <p key={x.id}>{x.label}</p>
                            ))}
                        </section>
                    );
                })}
            </div>
        </details>
    );
}
export function Planning({ b, open }: PlanningTools) {
    const calc = b.calculation,
        sol = calc?.alternatives;
    const approved = calc ? b.plans.find((p) => p.calculation_id === calc.id) : undefined;
    const currentPlan = b.plans[0];
    const activeApproval = approved && approved.version === currentPlan?.version;
    const stale = Boolean(calc && !approved && (calc.legacy_matrix || calc.revision !== b.revision));
    const [selected, select] = useState('');
    const context = [currentPlan?.version, calc?.id].join('/') + '/';
    const measure = planIndex(b);
    const variants = (['baseline', 'greedy', 'best'] as const).map((method) => {
        const p = sol?.[method];
        const rows = p && calc ? measure(p.rows, calc.id) : [];
        return {
            method,
            p,
            rows,
            key: 'calc-' + calc?.id + '-' + method,
            title: method === 'baseline' ? 'Проверка прежнего плана' : methods[method],
        };
    });
    const versions = b.plans.map((plan) => ({
        key: 'plan-' + plan.version,
        title: 'Версия ' + plan.version + ' · ' + methods[plan.method],
        plan,
    }));
    const options = [...versions, ...variants.filter((v) => v.p)];
    const choice = options.find((v) => context + v.key === selected) ?? options[0];
    const plan = choice && 'plan' in choice ? choice.plan : undefined;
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
            <section className="panel row between">
                <div>
                    <b>
                        {b.yard == null ? 'Старт по экипажам · без возврата' : 'Выезд и возврат · ' + stop(b, b.yard)}
                    </b>
                    <small className="block">
                        {b.verified_only
                            ? 'Только проверенные переезды'
                            : 'Допускаются оценки и переезды без источника'}
                    </small>
                    {b.yard_exit != null && b.yard_entry != null && (
                        <small className="block">
                            Выезд · {stop(b, b.yard_exit)} / Въезд · {stop(b, b.yard_entry)}
                        </small>
                    )}
                    <DepotRoads b={b} />
                </div>
                {can(b, 'dispatcher') &&
                    (b.trips.some((t) => t.departed != null) ? (
                        <small>После первого отправления режим смены зафиксирован.</small>
                    ) : (
                        <button
                            onClick={() =>
                                open(
                                    'Режим выхода на смену',
                                    { type: 'depot_run' },
                                    [
                                        {
                                            ...pick(
                                                'yard',
                                                'Остановка депо',
                                                b.stops.map((s) => [s.id, s.name]),
                                                b.yard ?? undefined,
                                            ),
                                            optional: true,
                                        },
                                        check('verified_only', 'Только проверенные переезды', b.verified_only),
                                    ],
                                    'Все экипажи выезжают из выбранного депо и возвращаются до конца работы. Без депо остаются их начальные остановки. Переезды задаются в разделе «Маршруты». После изменения пересчитай план.',
                                )
                            }
                        >
                            Настроить выход
                        </button>
                    ))}
            </section>
            {sol && calc ? (
                <>
                    <p>
                        Расчёт №{calc.id} · {sol.allow_reserve ? 'с резервом' : 'без резерва'} · узлов поиска{' '}
                        {sol.visited} ·{' '}
                        {sol.limited
                            ? (sol.termination === 'node_limit'
                                  ? 'лимит узлов'
                                  : sol.termination === 'time_limit'
                                    ? 'лимит времени'
                                    : 'лимит поиска') + ', оптимальность не доказана'
                            : sol.best
                              ? 'поиск завершён'
                              : 'нет допустимого решения'}
                        <small className="block">
                            {sol.algorithm && <span>Алгоритм {sol.algorithm} · </span>}
                            {sol.yard == null ? 'Без возврата в депо' : 'Депо · ' + stop(b, sol.yard)} ·{' '}
                            {sol.verified_only ? 'только проверенные переезды' : 'разрешены непроверенные переезды'}
                        </small>
                    </p>
                    {sol.requested && (
                        <div>
                            <div className="row">
                                Выбор диспетчера · рейс {b.trips.find((t) => t.id === sol.requested?.trip)?.label} →{' '}
                                {bus(b, sol.requested.crew)}
                            </div>
                            <small>Действующий план — исходный вариант сравнения без обязательной замены.</small>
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
                    ) : calc.legacy_matrix ? (
                        <p className="alert">
                            Расчёт сделан до обновления матрицы переездов. Для утверждения пересчитай план.
                        </p>
                    ) : stale ? (
                        <p className="alert">Данные парка изменились после расчёта. Для утверждения пересчитай план.</p>
                    ) : null}
                    {sol.greedy && sol.best && (
                        <ServiceComparison
                            greedy={variants.find((v) => v.method === 'greedy')!.rows}
                            best={variants.find((v) => v.method === 'best')!.rows}
                        />
                    )}
                    <div className="comparison">
                        {variants.map(({ method, p, rows, key, title }) => {
                            const sum = sumMileage(rows);
                            return (
                                <section key={method} className={'panel ' + (method === 'best' ? 'best' : '')}>
                                    <h2>{title}</h2>
                                    {p ? (
                                        <>
                                            <strong className="big">
                                                {active - p.score.missed} / {active} <em>рейсов</em>
                                            </strong>
                                            <dl className="plan-comparison">
                                                <dt>По маршрутам</dt>
                                                <dd>
                                                    {sum.assigned ? distanceLabel(sum.service, sum.estimated) : '—'}
                                                </dd>
                                                <dt>Подача</dt>
                                                <dd>
                                                    {sum.assigned
                                                        ? distanceLabel(sum.deadhead, sum.inboundUncertain)
                                                        : '—'}
                                                </dd>
                                                <dt>Возврат</dt>
                                                <dd>
                                                    {sum.assigned && sol.yard != null
                                                        ? distanceLabel(sum.homebound, sum.returnUncertain)
                                                        : '—'}
                                                </dd>
                                                <dt>Без пассажиров</dt>
                                                <dd>{sum.assigned ? durationLabel(sum) : '—'}</dd>
                                                <dt>Всего</dt>
                                                <dd>
                                                    <b>
                                                        {sum.assigned
                                                            ? distanceLabel(sum.total, sum.estimated || sum.uncertain)
                                                            : '—'}
                                                    </b>
                                                </dd>
                                            </dl>
                                            {sum.uncertain && <small>Есть непроверенные переезды</small>}
                                            <p>
                                                Замен {p.score.changes} · резерв {p.score.reserves}
                                            </p>
                                            <button
                                                aria-pressed={choice?.key === key}
                                                aria-controls="plan-details"
                                                onClick={() => {
                                                    select(context + key);
                                                    const table = document.getElementById('plan-details');
                                                    table?.focus({ preventScroll: true });
                                                    table?.scrollIntoView({ block: 'start' });
                                                }}
                                            >
                                                Рейсы варианта
                                            </button>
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
                                        <p>
                                            Вариант недоступен. Проверь закрепления, допуски и пути подачи и возврата.
                                        </p>
                                    )}
                                </section>
                            );
                        })}
                    </div>
                </>
            ) : !currentPlan ? (
                <p>Расчёт сравнит действующий план, первый доступный экипаж и поиск по цепочкам рейсов.</p>
            ) : null}
            <section id="plan-details" tabIndex={-1} className="panel plan-details">
                <div className="row between">
                    <div>
                        <h2>{plan || !choice ? 'История планов' : 'Расчёт №' + calc?.id + ' · ' + choice.title}</h2>
                        {plan && (
                            <small>
                                {plan === currentPlan ? 'Действующий план' : 'На дату утверждения'} ·{' '}
                                {stamp(plan.created_at)} · {plan.reason}
                            </small>
                        )}
                        {!plan && choice && <small>На момент расчёта</small>}
                    </div>
                    {choice && (
                        <select
                            aria-label="Версия плана"
                            value={choice.key}
                            onChange={(e) => select(context + e.target.value)}
                        >
                            {versions.length > 0 && (
                                <optgroup label="История планов">
                                    {versions.map((v) => (
                                        <option key={v.key} value={v.key}>
                                            {v.title}
                                            {v.plan === currentPlan ? ' · действует' : ''}
                                        </option>
                                    ))}
                                </optgroup>
                            )}
                            {variants.some((v) => v.p) && (
                                <optgroup label={'Расчёт №' + calc?.id}>
                                    {variants.map(
                                        (v) =>
                                            v.p && (
                                                <option key={v.key} value={v.key}>
                                                    {v.title}
                                                </option>
                                            ),
                                    )}
                                </optgroup>
                            )}
                        </select>
                    )}
                </div>
                {choice ? (
                    <PlanMileage
                        sources={plan ? b.plan_sources?.[plan.version] : calc?.sources}
                        name={'shift-' + b.id + '-' + choice.key}
                        rows={
                            'plan' in choice
                                ? measure(
                                      choice.plan.rows,
                                      choice.plan === currentPlan ? undefined : choice.plan.calculation_id,
                                  )
                                : choice.rows
                        }
                    />
                ) : (
                    <p>План ещё не утверждён.</p>
                )}
            </section>
        </>
    );
}
