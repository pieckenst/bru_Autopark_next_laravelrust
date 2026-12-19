import { Courses, Agreements, Allowance, ContractRegister } from './Lifecycle';
import { Duties } from './Duties';
import { useState } from 'react';
import { ArrowLeft, Plus, UserPlus, Printer } from 'lucide-react';
import { type Tools, type Field, type Board, check, clock, date, field, money, pick } from '../model';
import {
    Events,
    Grid,
    Register,
    Search,
    Status,
    Tabs,
    choices,
    recordValue,
    originLabel,
    day,
    decisions,
    dept,
    email,
    hours,
    kinds,
    office,
    optional,
    person,
    postList,
    reasons,
} from './shared';
import type { Person, Office } from './types';

const identity = (e?: Person): Field[] => [
    field('number', 'Табельный номер', e?.personnel_no),
    field('surname', 'Фамилия', e?.surname),
    field('given', 'Имя', e?.given_name),
    optional(field('patronymic', 'Отчество', e?.patronymic)),
    optional(field('phone', 'Телефон', e?.phone)),
    optional(email(e?.email)),
];
const order = (b: Board) => [
    day('date', 'Действует с', b.date),
    field('order', 'Номер приказа'),
    field('basis', 'Основание'),
];
const position = (b: Board, id?: number) => pick('position', 'Должность и подразделение', postList(b), id);
function validity(c: Office['credentials'][number], dt: string) {
    if (c.revoked_at && c.revoked_at <= dt) return 'Отозван';
    if (c.issued > dt) return 'Ожидается';
    const end = [c.expires, c.revoked_at].filter((x): x is string => !!x).sort()[0];
    if (!end) return 'Бессрочно';
    const days = (Date.parse(end) - Date.parse(dt)) / 86400000;
    return days < 0 ? 'Истёк' : days <= 30 ? 'До 30 дней' : 'Действует';
}
export function Personnel({ b, open }: Tools) {
    const o = b.office;
    const [query, filter] = useState(''),
        [department, setDept] = useState(0),
        [selected, select] = useState(0),
        [tab, setTab] = useState('Сотрудники'),
        [state, show] = useState('active');
    const e = o.people.find((x) => x.id === selected);
    const active = o.people.filter((x) => x.position_id);
    const list = o.people.filter(
        (x) =>
            (!department || x.department_id === department) &&
            [x.name, x.position, x.personnel_no, x.phone, x.email]
                .join(' ')
                .toLowerCase()
                .includes(query.trim().toLowerCase()) &&
            (state === 'all' ||
                (state === 'active' ? x.position_id : state === 'issues' ? x.position_id && x.issue : !x.position_id)),
    );
    const keyOf = (c: (typeof o.credentials)[number]) => JSON.stringify([c.employee_id, c.kind, c.title.toLowerCase()]);
    const current = new Map<string, (typeof o.credentials)[number]>();
    for (const c of o.credentials) {
        if (c.issued > b.date || (c.revoked_at && c.revoked_at <= b.date)) continue;
        const key = keyOf(c),
            prev = current.get(key);
        if (!prev || c.issued > prev.issued || (c.issued === prev.issued && c.id > prev.id)) current.set(key, c);
    }
    const expiring = Array.from(current.values()).filter((c) => ['До 30 дней', 'Истёк'].includes(validity(c, b.date)));
    if (e)
        return (
            <>
                <div className="row between no-print">
                    <button onClick={() => select(0)}>
                        <ArrowLeft />К списку
                    </button>
                    <button onClick={() => window.print()}>
                        <Printer />
                        Печать карточки
                    </button>
                </div>
                <RecordCard key={selected} b={b} open={open} e={e} />
            </>
        );
    return (
        <>
            <div className="row between heading no-print">
                <h1>Кадровый учёт</h1>
                <button
                    className="primary"
                    onClick={() =>
                        open(
                            'Приём на работу',
                            office('hire'),
                            [...identity(), position(b), ...order(b)],
                            'Для водителя после приёма внеси удостоверение «Категория D».',
                        )
                    }
                >
                    <UserPlus />
                    Принять на работу
                </button>
            </div>
            <Tabs
                items={['Сотрудники', 'Сроки документов', 'Договоры', 'Обучение', 'Приказы', 'Журнал']}
                selected={tab}
                change={setTab}
            />
            {tab === 'Сотрудники' && (
                <>
                    <div className="stats">
                        {[
                            ['В штате', active.length],
                            ['Водители', active.filter((x) => x.specialty === 'driver').length],
                            ['Недоступны', active.filter((x) => x.issue).length],
                            ['Проверить документы', expiring.length],
                        ].map(([label, n]) => (
                            <div key={label}>
                                <small>{label}</small>
                                <strong>{n}</strong>
                            </div>
                        ))}
                    </div>
                    <section className="panel">
                        <div className="row between">
                            <h2>
                                Личные дела <small>{list.length}</small>
                            </h2>
                            <div className="row no-print">
                                <Search label="ФИО, номер или должность" value={query} set={filter} />
                                <select
                                    aria-label="Подразделение"
                                    value={department}
                                    onChange={(ev) => setDept(Number(ev.target.value))}
                                >
                                    <option value={0}>Все подразделения</option>
                                    {o.departments.map((d) => (
                                        <option key={d.id} value={d.id}>
                                            {d.name}
                                        </option>
                                    ))}
                                </select>
                                <select aria-label="Состояние" value={state} onChange={(ev) => show(ev.target.value)}>
                                    <option value="active">В штате</option>
                                    <option value="issues">Недоступны</option>
                                    <option value="other">Вне штата</option>
                                    <option value="all">Все дела</option>
                                </select>
                            </div>
                        </div>
                        <Grid
                            head={['Сотрудник', 'Должность', 'Принят', 'Телефон', 'На дату смены', 'Дело']}
                            empty="По текущим условиям сотрудников нет."
                            rows={list.map((p) => [
                                <>
                                    <b>{p.name}</b>
                                    <small>{p.personnel_no}</small>
                                </>,
                                <>
                                    {p.position ?? '—'}
                                    <small>{dept(b, p.department_id)}</small>
                                </>,
                                date(p.hired),
                                p.phone ?? '—',
                                <Status issue={p.issue} ok="Доступен" />,
                                <button onClick={() => select(p.id)}>Открыть</button>,
                            ])}
                        />
                    </section>
                </>
            )}
            {tab === 'Сроки документов' && (
                <Register
                    b={b}
                    title="Реестр документов и квалификаций"
                    head={['Состояние', 'Сотрудник', 'Тип', 'Наименование', 'Номер', 'Срок', 'Источник']}
                    rows={o.credentials.map((c) => [
                        validity(c, b.date),
                        person(b, c.employee_id),
                        kinds[c.kind],
                        c.title,
                        c.serial,
                        c.expires ? date(c.expires) : '—',
                        recordValue(c, c.issuer),
                    ])}
                    note="Состояние на выбранную дату. Для контроля продления отфильтруй список по «До 30 дней» или «Истёк»."
                />
            )}
            {tab === 'Обучение' && <Courses b={b} open={open} />}
            {tab === 'Договоры' && <ContractRegister b={b} />}
            {tab === 'Приказы' && (
                <Register
                    b={b}
                    title="Приказы о движении персонала"
                    head={['Приказ', 'Дата', 'Сотрудник', 'Действие', 'Должность', 'Основание', 'Оформил']}
                    rows={o.staffing_orders.map((x) => [
                        x.order_no,
                        date(x.effective),
                        person(b, x.employee_id),
                        x.kind === 'hire' ? 'Приём' : x.kind === 'transfer' ? 'Перевод' : 'Увольнение',
                        x.job_title ?? '—',
                        recordValue(x, x.basis),
                        x.author,
                    ])}
                />
            )}
            {tab === 'Журнал' && <Events b={b} />}
        </>
    );
}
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
                                            ...identity(e),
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
                                            [position(b, e.position_id ?? undefined), ...order(b)],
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
                                            order(b),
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
                                    {validity(c, b.date)}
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
