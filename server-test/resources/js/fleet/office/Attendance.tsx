import { Duties } from './Duties';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { type Tools, at, can, check, clock, date, field, money, num, pick, stamp } from '../model';
import { choices, day, decisions, hours, office, optional, person, reasons, staff, leaveFields } from './shared';
import { Grid, Search, Status, Tabs } from '../../components/Controls';
import { Register } from '../../components/RegistryReport';
export function Attendance({ b, open }: Tools) {
    const o = b.office;
    const control = can(b, 'control'),
        edit = can(b, 'time'),
        approve = can(b, 'approve_time'),
        hr = can(b, 'hr'),
        review = can(b, 'approve_leave');
    const tabs = [
        ...(hr || review ? ['Отсутствия', 'Календарь'] : []),
        ...(edit || approve || can(b, 'finance') ? ['График', 'Табель', 'Начисления'] : []),
        ...(control ? ['Предсменный контроль'] : []),
    ];
    const [tab, setTab] = useState(tabs[0]),
        [q, setQ] = useState(''),
        [status, filter] = useState('');
    const current = tabs.includes(tab) ? tab : tabs[0];
    const month = b.date.slice(0, 7);
    const match = (id: number) => person(b, id).toLowerCase().includes(q.trim().toLowerCase());
    const records = o.hours.filter((x) => match(x.employee_id));
    const sums = (xs: typeof records) =>
        xs.reduce(
            (a, x) => ({
                minutes: a.minutes + x.minutes,
                pause: a.pause + x.pause,
                amount: a.amount === null || x.amount === null ? null : a.amount + x.amount,
            }),
            { minutes: 0, pause: 0, amount: 0 as number | null },
        );
    const approved = records.filter((x) => x.approved_at);
    const total = sums(approved);
    const active = o.leave.filter(
        (x) => x.status === 'approved' && x.starts.slice(0, 7) <= month && x.ends.slice(0, 7) >= month,
    );
    const requests = o.leave.filter((x) => (!status || x.status === status) && match(x.employee_id));
    const who = pick('employee', 'Сотрудник', staff(b));
    const search = <Search label="Поиск по ФИО" value={q} set={setQ} />;
    return (
        <>
            <div className="row between heading no-print">
                <h1>Рабочее время</h1>
                {current === 'Отсутствия' && hr && (
                    <button
                        className="primary"
                        onClick={() => open('Заявление об отсутствии', office('leave'), [who, ...leaveFields(b)])}
                    >
                        <Plus />
                        Заявление
                    </button>
                )}
                {current === 'Табель' && edit && (
                    <button
                        className="primary"
                        onClick={() =>
                            open(
                                'Запись табеля',
                                office('hours'),
                                [
                                    who,
                                    day('date', 'Дата начала', b.date),
                                    pick('kind', 'Вид времени', choices(hours)),
                                    at('start', 'Начало', 480),
                                    at('end', 'Окончание', 1020),
                                    num('pause', 'Перерыв, мин', 60),
                                    optional(field('note', 'Примечание')),
                                ],
                                'Ставка берётся из назначения на дату работы. В табеле отображается месяц выбранной смены.',
                            )
                        }
                    >
                        <Plus />
                        Внести время
                    </button>
                )}
            </div>
            <Tabs
                items={tabs}
                selected={current}
                change={(t) => {
                    setTab(t);
                    setQ('');
                }}
            />
            {current === 'График' && <Duties b={b} open={open} />}
            {current === 'Отсутствия' && (
                <section className="panel">
                    <div className="row between">
                        <h2>
                            Заявления{' '}
                            <small>Ждут решения · {o.leave.filter((l) => l.status === 'pending').length}</small>
                        </h2>
                        <div className="row">
                            {search}
                            <select
                                aria-label="Статус заявления"
                                value={status}
                                onChange={(e) => filter(e.target.value)}
                            >
                                <option value="">Все статусы</option>
                                {Object.entries(decisions).map(([v, n]) => (
                                    <option key={v} value={v}>
                                        {n}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <Grid
                        head={['Сотрудник', 'Период', 'Основание', 'Решение', 'Действия']}
                        rows={requests.map((l) => {
                            const decide = (status: string) =>
                                open(
                                    decisions[status] + ' · ' + person(b, l.employee_id),
                                    office('decide', { employee: l.employee_id, id: l.id, status }),
                                    [field('note', 'Основание решения')],
                                    date(l.starts) + ' — ' + date(l.ends),
                                );
                            return [
                                <>
                                    <b>{person(b, l.employee_id)}</b>
                                    <small>{reasons[l.kind]}</small>
                                </>,
                                date(l.starts) + ' — ' + date(l.ends),
                                <span className="flow">{l.reason}</span>,
                                <>
                                    {decisions[l.status]}
                                    <small className="flow">
                                        {l.reviewer} {l.decision}
                                    </small>
                                </>,
                                review && l.applicant !== o.uid && o.self !== l.employee_id ? (
                                    <div className="row">
                                        {l.status === 'pending' ? (
                                            <>
                                                <button className="primary" onClick={() => decide('approved')}>
                                                    Согласовать
                                                </button>
                                                <button onClick={() => decide('rejected')}>Отклонить</button>
                                            </>
                                        ) : (
                                            l.status === 'approved' && (
                                                <button onClick={() => decide('cancelled')}>Отменить</button>
                                            )
                                        )}
                                    </div>
                                ) : (
                                    '—'
                                ),
                            ];
                        })}
                    />
                </section>
            )}
            {current === 'Календарь' && (
                <Register
                    b={b}
                    title={'Согласованные отсутствия · ' + month}
                    head={['Сотрудник', 'Вид', 'С', 'По', 'Согласовал']}
                    rows={active.map((x) => [
                        person(b, x.employee_id),
                        reasons[x.kind],
                        date(x.starts),
                        date(x.ends),
                        x.reviewer ?? '—',
                    ])}
                />
            )}
            {current === 'Табель' && (
                <>
                    <section className="panel">
                        <div className="row between">
                            <h2>Табель за {month}</h2>
                            {search}
                        </div>
                        <Grid
                            head={['Сотрудник', 'Дата', 'Интервал', 'Перерыв', 'Часы', 'Сумма, BYN', 'Согласование']}
                            rows={records.map((h) => [
                                <>
                                    <b>{person(b, h.employee_id)}</b>
                                    <small>
                                        {hours[h.kind]} · {h.note}
                                    </small>
                                </>,
                                date(h.work_date),
                                clock(h.start_min) + ' — ' + clock(h.end_min),
                                h.pause + ' мин',
                                clock(h.minutes),
                                h.amount == null ? '—' : money(h.amount),
                                h.approved_at ? (
                                    <span className="badge green">{h.reviewer}</span>
                                ) : (
                                    <div className="row">
                                        {approve && h.employee_id !== o.self && (
                                            <button
                                                onClick={() =>
                                                    open(
                                                        'Подтвердить время',
                                                        office('approve_hours', { employee: h.employee_id, id: h.id }),
                                                        [],
                                                        person(b, h.employee_id) +
                                                            ' · ' +
                                                            date(h.work_date) +
                                                            ' · ' +
                                                            clock(h.minutes) +
                                                            ' ч. После подтверждения удаление запрещено.',
                                                    )
                                                }
                                            >
                                                Подтвердить
                                            </button>
                                        )}
                                        {edit && (
                                            <button
                                                className="danger"
                                                onClick={() =>
                                                    open(
                                                        'Удалить запись',
                                                        office('delete_hours', { employee: h.employee_id, id: h.id }),
                                                        [],
                                                        person(b, h.employee_id) + ' · ' + date(h.work_date),
                                                    )
                                                }
                                            >
                                                Удалить
                                            </button>
                                        )}
                                    </div>
                                ),
                            ])}
                        />
                        <p>
                            Подтверждено {approved.length} из {records.length} · {clock(total.minutes)} ч ·{' '}
                            {total.amount === null ? 'Сумма скрыта' : money(total.amount) + ' BYN'}
                        </p>
                    </section>
                </>
            )}
            {current === 'Начисления' && (
                <Register
                    b={b}
                    title={'Подтверждённое время · ' + month}
                    head={[
                        'Таб. №',
                        'Сотрудник',
                        'Сменных записей',
                        'Часы',
                        'Сверхурочные',
                        'Перерывы',
                        'По тарифу, BYN',
                    ]}
                    rows={o.people
                        .filter((e) => approved.some((x) => x.employee_id === e.id))
                        .map((e) => {
                            const xs = approved.filter((x) => x.employee_id === e.id),
                                s = sums(xs);
                            return [
                                e.personnel_no,
                                e.name,
                                xs.length,
                                clock(s.minutes),
                                clock(sums(xs.filter((x) => x.kind === 'overtime')).minutes),
                                clock(s.pause),
                                s.amount === null ? 'Скрыто' : money(s.amount),
                            ];
                        })}
                    note="Расчёт по тарифу назначения за фактическое время без перерывов. Без налогов, коэффициентов и надбавок."
                />
            )}
            {current === 'Предсменный контроль' && (
                <>
                    <section className="panel">
                        <div className="row between">
                            <h2>Водители · {date(b.date)}</h2>
                            {search}
                        </div>
                        <p>
                            {o.require_check
                                ? 'Требуется положительное заключение по каждому водителю.'
                                : 'Отрицательное заключение запрещает выпуск до повторной проверки.'}
                        </p>
                        <Grid
                            head={['Водитель', 'Борт', 'Кадровый допуск', 'Контроль', 'Действия']}
                            rows={o.people
                                .filter((e) => e.specialty === 'driver' && match(e.id))
                                .map((e) => [
                                    e.name,
                                    b.crews.find((c) => c.driver_id === e.driver_id)?.number ?? 'Резерв',
                                    <Status issue={e.issue} />,
                                    e.check == null ? 'Не пройден' : e.check ? 'Допущен' : 'Отстранён',
                                    <button
                                        disabled={e.id === o.self}
                                        onClick={() =>
                                            open(
                                                'Контроль · ' + e.name,
                                                office('check', { employee: e.id }),
                                                [
                                                    check('passed', 'Разрешить выход на смену'),
                                                    field('note', 'Заключение'),
                                                ],
                                                'Действует последнее заключение на выбранную смену. Оно не отменяет запреты по документам.',
                                            )
                                        }
                                    >
                                        Заключение
                                    </button>,
                                ])}
                        />
                    </section>
                    <section className="panel">
                        <h2>История проверок</h2>
                        <Grid
                            head={['Записано', 'Водитель', 'Результат', 'Заключение']}
                            rows={o.checks.map((x) => [
                                stamp(x.checked_at),
                                person(b, x.employee_id),
                                x.passed ? 'Разрешено' : 'Запрещено',
                                x.note,
                            ])}
                        />
                    </section>
                </>
            )}
        </>
    );
}
