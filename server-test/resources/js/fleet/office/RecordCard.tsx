import { Agreements, Allowance, Courses } from './Lifecycle';
import { Duties } from './Duties';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { type Tools, check, clock, date, field, money, pick } from '../model';
import {
    Events,
    choices,
    recordValue,
    originLabel,
    day,
    decisions,
    dept,
    hours,
    kinds,
    office,
    optional,
    reasons,
} from './shared';
import { Grid, Status, Tabs } from '../../components/Controls';
import type { Person } from './types';
import { credentialValidity, identityFields, orderFields, positionField } from './PersonnelFields';

export function RecordCard({ b, open, e, readonly = false }: Tools & { e: Person; readonly?: boolean }) {
    const o = b.office,
        employee = e.id;
    const [tab, change] = useState('Анкета');
    const self = <T extends { employee_id: number }>(x: T) => x.employee_id === e.id;
    const contracts = o.contracts.filter(self);
    const credentials = o.credentials.filter(self);
    const rules = o.rules.filter((r) => r.position_id === e.position_id);
    const add = (kind = 'document', title = '') =>
        open(
            'Новый документ · ' + e.name,
            office('credential', { employee }),
            [
                pick('kind', 'Тип', choices(kinds), kind),
                field('title', 'Наименование', title),
                field('serial', 'Серия и номер / протокол'),
                field('issuer', 'Организация, выдавшая документ'),
                day('issued', 'Выдан', b.date),
                optional(day('expires', 'Действует по включительно')),
                check('mandatory', 'Требовать продления для допуска'),
            ],
            'Удостоверение водителя регистрируется под названием «Категория D». Для продления создай новую запись.',
        );
    return (
        <>
            <div className="row between heading">
                <div>
                    <p className="overline">Личное дело · {e.personnel_no}</p>
                    <small>{originLabel(e)}</small>
                    <h1>{e.name}</h1>
                    <p>
                        {e.position ?? 'Вне штата'} · {dept(b, e.department_id)} · {date(b.date)}
                    </p>
                </div>
                <Status issue={e.issue} ok="Доступен" />
            </div>
            <Tabs
                items={[
                    'Анкета',
                    'Назначения',
                    'Документы и обучение',
                    'Отсутствия',
                    'График',
                    'Табель',
                    ...(!readonly ? ['История'] : []),
                ]}
                selected={tab}
                change={change}
            />
            {tab === 'Анкета' && (
                <div className="split">
                    <section className="panel">
                        <div className="row between">
                            <h2>Персональные данные</h2>
                            {!readonly && (
                                <button
                                    onClick={() =>
                                        open('Изменение данных', office('profile', { employee }), [
                                            ...identityFields(e),
                                            optional(day('birth', 'Дата рождения', e.birth_date)),
                                            optional(field('address', 'Адрес', e.address)),
                                        ])
                                    }
                                >
                                    Редактировать
                                </button>
                            )}
                        </div>
                        {[
                            ['Дата рождения', e.birth_date ? date(e.birth_date) : '—'],
                            ['Телефон', e.phone],
                            ['Почта', e.email],
                            ['Адрес', e.address],
                            ['Дата приёма', date(e.hired)],
                            ['Прекращение работы', e.dismissed ? date(e.dismissed) : '—'],
                        ].map(([k, v]) => (
                            <article key={k} className="row between">
                                <small>{k}</small>
                                <span>{v || '—'}</span>
                            </article>
                        ))}
                    </section>
                    <section className="panel">
                        <div className="row between">
                            <h2>Экстренные контакты</h2>
                            {!readonly && (
                                <button
                                    onClick={() =>
                                        open('Контактное лицо', office('contact', { employee }), [
                                            field('name', 'ФИО'),
                                            field('relation', 'Кем приходится'),
                                            field('phone', 'Телефон'),
                                            check('priority', 'Основной контакт'),
                                        ])
                                    }
                                >
                                    <Plus />
                                    Контакт
                                </button>
                            )}
                        </div>
                        {o.contacts.filter(self).map((x) => (
                            <article key={x.id} className="row between">
                                <span>
                                    <strong>{x.name}</strong>{' '}
                                    {x.priority && <span className="badge green">Основной</span>}
                                    <small>
                                        {x.relation} · {x.phone}
                                    </small>
                                </span>
                                {!readonly && (
                                    <button
                                        onClick={() =>
                                            open(
                                                'Удалить контакт',
                                                office('delete_contact', { employee, id: x.id }),
                                                [],
                                                x.name,
                                            )
                                        }
                                    >
                                        Удалить
                                    </button>
                                )}
                            </article>
                        ))}
                        {!o.contacts.some(self) && <p>Телефоны для экстренной связи не указаны.</p>}
                    </section>
                </div>
            )}
            {tab === 'Назначения' && <Agreements b={b} open={open} employee={employee} readonly={readonly} />}
            {tab === 'Отсутствия' && <Allowance b={b} open={open} employee={employee} readonly={readonly} />}
            {tab === 'Документы и обучение' && <Courses b={b} open={open} employee={employee} />}
            {tab === 'Назначения' && (
                <section className="panel">
                    <div className="row between">
                        <h2>Движение по штату</h2>
                        {!readonly && !e.dismissed && (
                            <div className="row">
                                <button
                                    onClick={() =>
                                        open(
                                            'Перевод · ' + e.name,
                                            office('transfer', { employee }),
                                            [positionField(b, e.position_id ?? undefined), ...orderFields(b)],
                                            'Для изменения тарифа выбери ту же должность. Ставка зафиксируется на дату нового назначения.',
                                        )
                                    }
                                >
                                    Перевести
                                </button>
                                <button
                                    className="danger"
                                    onClick={() =>
                                        open(
                                            'Увольнение · ' + e.name,
                                            office('dismiss', { employee }),
                                            orderFields(b),
                                            'Укажи первый день вне штата. С этой даты доступ в парк прекратится.',
                                        )
                                    }
                                >
                                    Уволить
                                </button>
                            </div>
                        )}
                    </div>
                    <Grid
                        head={['Начало', 'До (искл.)', 'Должность', 'Тариф, BYN/ч', 'Приказ', 'Основание']}
                        rows={contracts.map((c) => {
                            const p = o.positions.find((x) => x.id === c.position_id);
                            return [
                                date(c.starts),
                                c.ends ? date(c.ends) : '—',
                                <>
                                    {p?.title}
                                    <small>{dept(b, p?.department_id ?? null)}</small>
                                </>,
                                money(c.rate),
                                c.order_no,
                                recordValue(c, c.basis),
                            ];
                        })}
                    />
                </section>
            )}
            {tab === 'Документы и обучение' && (
                <>
                    <section className="panel">
                        <div className="row between">
                            <h2>Требования должности</h2>
                            {!readonly && (
                                <button className="primary" onClick={() => add()}>
                                    <Plus />
                                    Документ
                                </button>
                            )}
                        </div>
                        <div className="row">
                            {e.specialty === 'driver' && (
                                <button disabled={readonly} onClick={() => add('license', 'Категория D')}>
                                    Удостоверение · Категория D
                                </button>
                            )}
                            {rules.map((r) => (
                                <button key={r.id} disabled={readonly} onClick={() => add(r.kind, r.title)}>
                                    {kinds[r.kind]} · {r.title}
                                </button>
                            ))}
                        </div>
                        {!rules.length && e.specialty !== 'driver' && <p>Особых требований к должности нет.</p>}
                    </section>
                    <section className="panel">
                        <h2>Документы, обучение и аттестации</h2>
                        <Grid
                            head={['Тип', 'Реквизиты', 'Организация', 'Выдан', 'Действует по', 'Состояние', 'Действия']}
                            rows={credentials.map((c) => [
                                kinds[c.kind],
                                <>
                                    <b>{c.title}</b>
                                    <small>
                                        {c.serial}
                                        {c.mandatory ? ' · продление обязательно' : ''}
                                    </small>
                                </>,
                                recordValue(c, c.issuer),
                                date(c.issued),
                                c.expires ? date(c.expires) : '—',
                                <>
                                    {credentialValidity(c, b.date)}
                                    {c.revoked_at && (
                                        <small>
                                            Отзыв {date(c.revoked_at)} · {c.reason}
                                        </small>
                                    )}
                                </>,
                                !readonly && (
                                    <div className="row">
                                        <button onClick={() => add(c.kind, c.title)}>Продлить</button>
                                        {!c.revoked_at && (
                                            <button
                                                className="danger"
                                                onClick={() =>
                                                    open(
                                                        'Отзыв · ' + c.title,
                                                        office('revoke', { employee, id: c.id }),
                                                        [
                                                            day('date', 'Дата отзыва', b.date),
                                                            field('reason', 'Основание'),
                                                        ],
                                                    )
                                                }
                                            >
                                                Отозвать
                                            </button>
                                        )}
                                    </div>
                                ),
                            ])}
                        />
                    </section>
                </>
            )}
            {tab === 'Отсутствия' && (
                <section className="panel">
                    <h2>Заявления и решения</h2>
                    <Grid
                        head={['Вид', 'С', 'По', 'Причина', 'Статус', 'Решение']}
                        rows={o.leave
                            .filter(self)
                            .map((x) => [
                                reasons[x.kind],
                                date(x.starts),
                                date(x.ends),
                                x.reason,
                                decisions[x.status],
                                x.decision ?? '—',
                            ])}
                    />
                </section>
            )}
            {tab === 'График' && (
                <>
                    <div className="row between">
                        <p>
                            {e.scheduled
                                ? 'Для работы нужно окно в графике.'
                                : 'Для выпуска достаточно окна экипажа и допусков.'}
                        </p>
                        {!readonly && (
                            <button
                                onClick={() =>
                                    open(
                                        'Проверка графика',
                                        office('schedule', { employee }),
                                        [check('scheduled', 'Ограничить работу графиком', e.scheduled)],
                                        'Вне рабочего графика выпуск и назначение механиком будут запрещены.',
                                    )
                                }
                            >
                                Настроить
                            </button>
                        )}
                    </div>
                    <Duties b={b} open={open} employee={employee} />
                </>
            )}
            {tab === 'Табель' && (
                <section className="panel">
                    <h2>Рабочее время за {b.date.slice(0, 7)}</h2>
                    <Grid
                        head={['Дата', 'Вид', 'Начало', 'Конец', 'Минут', 'Сумма, BYN', 'Согласовано']}
                        rows={o.hours
                            .filter(self)
                            .map((x) => [
                                date(x.work_date),
                                hours[x.kind],
                                clock(x.start_min),
                                clock(x.end_min),
                                x.minutes,
                                x.amount == null ? '—' : money(x.amount),
                                x.reviewer ?? '—',
                            ])}
                    />
                </section>
            )}
            {tab === 'История' && !readonly && <Events b={b} employee={employee} />}
        </>
    );
}
