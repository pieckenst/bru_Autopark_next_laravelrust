import { Plus } from 'lucide-react';
import { type Tools, type Field, date, field, num, pick, roles } from '../model';
import {
    Grid,
    Register,
    allowanceBasis,
    choices,
    courseProvider,
    day,
    kinds,
    office,
    optional,
    staff,
    person,
} from './shared';
import type { Account } from './types';
type Detail = Tools & { employee: number; readonly: boolean };

export function Secondary({ b, open, user }: Tools & { user: Account }) {
    const target = user.id;
    const extra = b.office.secondary.filter((r) => r.user_id === target);
    const options = choices(roles).filter(
        ([r]) => ![user.role, 'admin', 'employee', 'viewer'].includes(String(r)) && !extra.some((x) => x.role === r),
    );
    if (user.role === 'admin' || !user.enabled) return null;
    return (
        <div className="row">
            <small>Совмещение</small>
            {extra.map((r) => (
                <button
                    key={r.role}
                    title="Снять роль"
                    onClick={() =>
                        open(
                            'Снять роль · ' + roles[r.role],
                            office('secondary', { target, role: r.role, grant: false }),
                            [],
                            user.name,
                        )
                    }
                >
                    {roles[r.role]} ×
                </button>
            ))}
            <button
                disabled={!options.length}
                onClick={() =>
                    open(
                        'Совмещение · ' + user.name,
                        office('secondary', { target, grant: true }),
                        [pick('role', 'Дополнительная роль', options)],
                        'Права ролей суммируются. Блокировка снимает дополнительные роли и временные права.',
                    )
                }
            >
                <Plus />
                Добавить роль
            </button>
        </div>
    );
}
export function Agreements({ b, open, employee, readonly }: Detail) {
    const o = b.office;
    return (
        <section className="panel">
            <div className="row between">
                <h2>Трудовые договоры</h2>
                {!readonly && (
                    <button
                        className="primary"
                        onClick={() =>
                            open(
                                'Заключить договор',
                                office('agreement', { employee }),
                                [
                                    field('number', 'Номер договора'),
                                    day('start', 'Начало', b.date),
                                    optional(day('end', 'Последний день')),
                                    optional(day('probation', 'Испытание по')),
                                    field('terms', 'Условия'),
                                ],
                                'Оставь окончание пустым для бессрочного договора. После окончания срочного договора работа требует продления.',
                            )
                        }
                    >
                        <Plus />
                        Договор
                    </button>
                )}
            </div>
            <Grid
                head={['Договор', 'Первый день', 'Последний день', 'Испытание по', 'Условия', 'Действия']}
                rows={o.agreements
                    .filter((x) => x.employee_id === employee)
                    .map((x) => [
                        x.number,
                        date(x.starts),
                        x.ends ? date(x.ends) : 'Бессрочно',
                        x.probation_until ? date(x.probation_until) : '—',
                        <span className="flow">
                            {x.terms}
                            <small>{x.end_reason}</small>
                        </span>,
                        !readonly && !x.end_reason && (
                            <button
                                onClick={() =>
                                    open(
                                        'Закрыть договор · ' + x.number,
                                        office('end_agreement', { id: x.id, employee }),
                                        [day('date', 'Последний день', b.date), field('reason', 'Основание')],
                                        'Завершение договора ограничивает допуск к работе. Увольнение оформляется отдельным приказом.',
                                    )
                                }
                            >
                                Закрыть
                            </button>
                        ),
                    ])}
            />
        </section>
    );
}
export function Allowance({ b, employee, open, readonly }: Detail) {
    const entries = b.office.entitlements.filter((x) => x.employee_id === employee);
    const budget = (year = Number(b.date.slice(0, 4))) => {
        const x = entries.find((a) => a.year === year);
        open(
            'Дни трудового отпуска',
            office('entitlement', { employee }),
            [
                num('year', 'Календарный год', year),
                num('allotted', 'Предоставлено дней', x?.allotted),
                num('carry', 'Перенесено дней', x?.carry ?? 0),
                field('basis', 'Основание', x && allowanceBasis(b, employee, x.basis)),
            ],
            'Для указанного года будет установлен новый лимит. Согласованные календарные дни учитываются автоматически.',
        );
    };
    return (
        <section className="panel">
            <div className="row between">
                <h2>Остатки отпусков</h2>
                {!readonly && (
                    <button onClick={() => budget()}>
                        <Plus />
                        Задать лимит
                    </button>
                )}
            </div>
            <Grid
                head={['Год', 'Дано', 'Перенос', 'Согласовано', 'Осталось', 'Основание', 'Действия']}
                empty="Лимиты по годам не заданы. Заявления согласуются без проверки остатка."
                rows={entries.map((x) => [
                    x.year,
                    x.allotted,
                    x.carry,
                    x.booked,
                    x.remaining,
                    allowanceBasis(b, employee, x.basis),
                    !readonly && <button onClick={() => budget(x.year)}>Изменить</button>,
                ])}
            />
        </section>
    );
}
const results: Record<string, string> = {
    planned: 'Записан',
    passed: 'Пройдено',
    failed: 'Не пройдено',
    cancelled: 'Отменено',
};
export function Courses({ b, open, employee }: Tools & { employee?: number }) {
    const o = b.office;
    const editable = !employee;
    return (
        <>
            {editable && (
                <div className="row between">
                    <p>Занятия занимают полные дни. Участники недоступны для выпуска и ремонта.</p>
                    <button
                        className="primary"
                        onClick={() =>
                            open(
                                'Запланировать обучение',
                                office('course'),
                                [
                                    pick(
                                        'kind',
                                        'Формат',
                                        choices(kinds).filter(([v]) =>
                                            ['training', 'assessment', 'safety'].includes(String(v)),
                                        ),
                                    ),
                                    field('title', 'Тема / квалификация'),
                                    field('provider', 'Организация'),
                                    day('start', 'Начало', b.date),
                                    day('end', 'Окончание', b.date),
                                    num('capacity', 'Мест', 10),
                                ],
                                'Для выполнения требования должности наименование и формат должны совпасть.',
                            )
                        }
                    >
                        <Plus />
                        Обучение
                    </button>
                </div>
            )}
            {!o.courses.length && <p>Запланированных занятий нет.</p>}
            {o.courses.map((c) => {
                const entries = o.enrollment.filter(
                    (x) => x.course_id === c.id && (!employee || employee === x.employee_id),
                );
                if (!editable && !entries.length) return null;
                return (
                    <section className="panel" key={c.id}>
                        <div className="row between">
                            <div>
                                <h2>
                                    {c.title}
                                    <small>{kinds[c.kind]}</small>
                                </h2>
                                <p>
                                    {courseProvider(b, c)} · {date(c.starts)} — {date(c.ends)} · {c.filled} /{' '}
                                    {c.capacity} мест
                                </p>
                            </div>
                            {editable && (
                                <button
                                    disabled={c.filled >= c.capacity}
                                    onClick={() =>
                                        open(
                                            'Запись на обучение',
                                            office('enroll', { course: c.id }),
                                            [
                                                pick(
                                                    'employee',
                                                    'Сотрудник',
                                                    staff(b).filter(
                                                        ([id]) =>
                                                            !o.enrollment.some(
                                                                (x) =>
                                                                    x.course_id === c.id &&
                                                                    x.employee_id === id &&
                                                                    x.status !== 'cancelled',
                                                            ),
                                                    ),
                                                ),
                                            ],
                                            c.title,
                                        )
                                    }
                                >
                                    <Plus />
                                    Участник
                                </button>
                            )}
                        </div>
                        <Grid
                            head={['Участник', 'Состояние', 'Заключение', 'Номер документа', 'Действия']}
                            rows={entries.map((x) => {
                                const finish = (status: string) => {
                                    const fields: Field[] = [field('note', 'Заключение')];
                                    if (status === 'passed')
                                        fields.push(
                                            field('serial', 'Номер свидетельства / протокола'),
                                            optional(day('expires', 'Действует по')),
                                        );
                                    open(
                                        results[status] + ' · ' + person(b, x.employee_id),
                                        office('result', { id: x.id, employee: x.employee_id, status }),
                                        fields,
                                        status === 'passed'
                                            ? 'В личное дело будет добавлен документ по итогам обучения.'
                                            : c.title,
                                    );
                                };
                                return [
                                    person(b, x.employee_id),
                                    results[x.status],
                                    x.note ?? '—',
                                    o.credentials.find((r) => r.id === x.credential_id)?.serial ?? '—',
                                    editable && x.status === 'planned' && (
                                        <div className="row">
                                            <button disabled={c.ends > o.today} onClick={() => finish('passed')}>
                                                Зачесть
                                            </button>
                                            <button disabled={c.ends > o.today} onClick={() => finish('failed')}>
                                                Не зачесть
                                            </button>
                                            <button onClick={() => finish('cancelled')}>Снять</button>
                                        </div>
                                    ),
                                ];
                            })}
                        />
                    </section>
                );
            })}
        </>
    );
}
export function ContractRegister({ b }: Pick<Tools, 'b'>) {
    return (
        <Register
            b={b}
            title="Сроки трудовых договоров"
            head={['Сотрудник', 'Номер', 'С', 'По', 'Испытание', 'Состояние']}
            rows={b.office.agreements.map((x) => [
                person(b, x.employee_id),
                x.number,
                date(x.starts),
                x.ends ? date(x.ends) : 'Бессрочно',
                x.probation_until ? date(x.probation_until) : '—',
                x.starts > b.date
                    ? 'Ожидается'
                    : x.ends && x.ends < b.date
                      ? 'Завершён'
                      : x.ends && Date.parse(x.ends) - Date.parse(b.date) <= 30 * 86400000
                        ? 'До 30 дней'
                        : 'Действует',
            ])}
        />
    );
}
