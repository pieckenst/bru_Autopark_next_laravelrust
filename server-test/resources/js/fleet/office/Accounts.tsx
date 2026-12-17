import { Secondary } from './Lifecycle';
import { useState } from 'react';
import { KeyRound, Plus, LockKeyhole, LockKeyholeOpen, ShieldCheck } from 'lucide-react';
import { type Tools, type Shift, type Field, type Option, check, date, field, pick, roles, stamp } from '../model';
import {
    Events,
    Grid,
    Search,
    Status,
    Tabs,
    choices,
    day,
    leaveFields,
    email,
    office,
    optional,
    person,
} from './shared';
import type { Account } from './types';
import { RecordCard } from './Personnel';

const passwords: Field[] = [
    { name: 'password', label: 'Новый пароль · от 10 символов', kind: 'password' },
    { name: 'confirm', label: 'Повтор пароля', kind: 'password' },
];
export function Accounts({ b, open, depots = [] }: Tools & { depots?: Shift[] }) {
    const destinations: Option[] = depots
        .filter((d) => d.role === 'admin' && d.depot_id !== b.depot_id)
        .map((d) => [d.depot_id, d.depot]);
    const o = b.office;
    const [tab, set] = useState('Учётные записи'),
        [query, filter] = useState(''),
        [role, choose] = useState('dispatcher'),
        [status, show] = useState('');
    const capability = (code: string) => o.capabilities.find((c) => c.code === code)?.label ?? code;
    const linked = (u?: Account) => {
        const selector = pick(
            'employee',
            'Личное дело',
            o.people
                .filter(
                    (e) =>
                        (e.id === u?.employee_id || !e.dismissed || e.dismissed > o.today) &&
                        !o.users.some((x) => x.id !== u?.id && x.employee_id === e.id),
                )
                .map((e) => [e.id, e.name + ' · ' + e.personnel_no]),
            u?.employee_id ?? '',
        );
        return u?.employee_id == null ? optional(selector) : selector;
    };
    const chooseRole = (value = 'employee') => pick('role', 'Роль в парке', choices(roles), value);
    const create = () =>
        open(
            'Новый пользователь',
            { type: 'user_create' },
            [field('name', 'Отображаемое имя'), email(), linked(), chooseRole(), ...passwords],
            'Личное дело открывает самообслуживание. Вход доступен только в период работы в парке.',
        );
    const active = o.users.filter((x) => x.effective !== null);
    const users = o.users.filter(
        (u) =>
            (!status || u.role === status || o.secondary.some((x) => x.role === status && x.user_id === u.id)) &&
            [u.email, u.name, person(b, u.employee_id)].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    );
    const options: Option[] = o.capabilities.map((c) => [c.code, c.label]);
    return (
        <>
            <div className="row between heading">
                <h1>Пользователи и доступ</h1>
                <button className="primary" onClick={create}>
                    <Plus />
                    Пользователь
                </button>
            </div>
            <Tabs
                items={['Учётные записи', 'Матрица прав', 'Делегирование', 'Условия выпуска', 'Аудит']}
                selected={tab}
                change={set}
            />
            {tab === 'Учётные записи' && (
                <>
                    <div className="stats">
                        {[
                            ['Пользователи', o.users.length],
                            ['Есть доступ', active.length],
                            ['Связаны с делом', o.users.filter((x) => x.employee_id).length],
                            ['Сессии локальных записей', o.users.reduce((n, x) => n + (x.sessions ?? 0), 0)],
                        ].map(([label, n]) => (
                            <div key={label}>
                                <small>{label}</small>
                                <strong>{n}</strong>
                            </div>
                        ))}
                    </div>
                    <section className="panel">
                        <div className="row between">
                            <h2>Доступ к парку · {users.length}</h2>
                            <div className="row">
                                <Search value={query} set={filter} label="Имя или почта" />
                                <select
                                    aria-label="Фильтр по роли"
                                    value={status}
                                    onChange={(e) => show(e.target.value)}
                                >
                                    <option value="">Все роли</option>
                                    {choices(roles).map(([v, n]) => (
                                        <option key={v} value={v}>
                                            {n}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        {users.map((u) => {
                            const target = u.id,
                                me = target === o.uid;
                            return (
                                <details key={target} className="account">
                                    <summary>
                                        <span className="account-line">
                                            <span>
                                                <strong>
                                                    {u.name}
                                                    {me ? ' · я' : ''}
                                                </strong>
                                                <small>{u.email}</small>
                                            </span>
                                            <span>
                                                {roles[u.role]}
                                                <small>{person(b, u.employee_id)}</small>
                                            </span>
                                            <span>
                                                <Status
                                                    issue={
                                                        !u.enabled
                                                            ? 'Заблокирован'
                                                            : !u.effective
                                                              ? 'Вне периода работы'
                                                              : null
                                                    }
                                                    ok="Активен"
                                                />
                                            </span>
                                            <span>
                                                {u.shared ? (
                                                    'Несколько парков'
                                                ) : (
                                                    <>
                                                        {u.last_login ? stamp(u.last_login) : 'Входов не было'}
                                                        <small>Сессии · {u.sessions}</small>
                                                    </>
                                                )}
                                            </span>
                                        </span>
                                    </summary>
                                    <div className="row">
                                        {u.effective?.map((c) => (
                                            <span className="badge" key={c}>
                                                {capability(c)}
                                            </span>
                                        ))}
                                        {!u.effective?.length && <small>Дополнительных прав нет</small>}
                                    </div>
                                    {!me && <Secondary user={u} b={b} open={open} />}
                                    {!me && (
                                        <div className="row">
                                            <button
                                                disabled={u.shared}
                                                title={
                                                    u.shared
                                                        ? 'Управление общей учётной записью из одного парка недоступно'
                                                        : undefined
                                                }
                                                onClick={() =>
                                                    open('Имя и почта', office('identity', { target }), [
                                                        field('name', 'Отображаемое имя', u.name),
                                                        email(u.email),
                                                    ])
                                                }
                                            >
                                                Редактировать
                                            </button>
                                            <button
                                                onClick={() =>
                                                    open(
                                                        'Доступ · ' + u.name,
                                                        office('membership', { target, enabled: u.enabled }),
                                                        [chooseRole(u.role), linked(u)],
                                                        u.shared
                                                            ? 'Изменятся только права в этом парке.'
                                                            : 'Сохранение завершит сессии пользователя этого парка.',
                                                    )
                                                }
                                            >
                                                Роль и сотрудник
                                            </button>
                                            <button
                                                onClick={() =>
                                                    open(
                                                        'Временное право · ' + u.name,
                                                        office('delegate', { target }),
                                                        [
                                                            pick('capability', 'Полномочие', options),
                                                            day('start', 'С', o.today),
                                                            day('end', 'По включительно', o.today),
                                                            field('reason', 'Основание'),
                                                        ],
                                                    )
                                                }
                                                disabled={!u.enabled}
                                            >
                                                Делегировать
                                            </button>
                                            <button
                                                disabled={u.shared}
                                                title={
                                                    u.shared
                                                        ? 'Управление общей учётной записью из одного парка недоступно'
                                                        : undefined
                                                }
                                                onClick={() =>
                                                    open(
                                                        'Сброс пароля · ' + u.name,
                                                        { type: 'user_reset', target },
                                                        passwords,
                                                        'Активные сеансы будут завершены.',
                                                    )
                                                }
                                            >
                                                <KeyRound />
                                                Сбросить пароль
                                            </button>
                                            <button
                                                disabled={u.shared}
                                                title={
                                                    u.shared
                                                        ? 'Управление общей учётной записью из одного парка недоступно'
                                                        : undefined
                                                }
                                                onClick={() =>
                                                    open(
                                                        'Завершить сессии · ' + u.name,
                                                        office('sessions', { target }),
                                                        [],
                                                        'Потребуется повторный вход.',
                                                    )
                                                }
                                            >
                                                Завершить сессии
                                            </button>
                                            {destinations.length > 0 && u.effective && (
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Доступ в другой парк · ' + u.name,
                                                            { type: 'depot_grant', target },
                                                            [
                                                                pick('destination', 'Другой автопарк', destinations),
                                                                chooseRole('viewer'),
                                                            ],
                                                            'Сохранится тот же логин. Личное дело и права исходного парка не переносятся. Существующий доступ в другом парке останется без изменений.',
                                                        )
                                                    }
                                                >
                                                    Доступ в другой парк
                                                </button>
                                            )}
                                            {u.employee_id != null && (
                                                <button
                                                    className="danger"
                                                    onClick={() =>
                                                        open(
                                                            'Отвязать личное дело · ' + u.name,
                                                            office('membership', {
                                                                target,
                                                                employee: null,
                                                                role: u.role,
                                                                enabled: false,
                                                                unlink: true,
                                                            }),
                                                            [],
                                                            'Учётная запись будет заблокирована. Для восстановления доступа понадобится отдельное действие.',
                                                        )
                                                    }
                                                >
                                                    Отвязать и заблокировать
                                                </button>
                                            )}
                                            <button
                                                className={u.enabled ? 'danger' : ''}
                                                onClick={() =>
                                                    open(
                                                        (u.enabled ? 'Заблокировать · ' : 'Разблокировать · ') + u.name,
                                                        office('membership', {
                                                            target,
                                                            employee: u.employee_id,
                                                            enabled: !u.enabled,
                                                            role: u.role,
                                                        }),
                                                        [],
                                                        u.enabled
                                                            ? 'Дополнительные роли и делегированные права будут отозваны.'
                                                            : 'Доступ восстановится в пределах периода работы.',
                                                    )
                                                }
                                            >
                                                {u.enabled ? <LockKeyhole /> : <LockKeyholeOpen />}
                                                {u.enabled ? 'Заблокировать' : 'Разблокировать'}
                                            </button>
                                        </div>
                                    )}
                                </details>
                            );
                        })}
                        {!users.length && <p>Пользователи не найдены.</p>}
                    </section>
                </>
            )}
            {tab === 'Матрица прав' && (
                <section className="panel">
                    <div className="row between">
                        <h2>Права роли</h2>
                        <select aria-label="Роль" value={role} onChange={(e) => choose(e.target.value)}>
                            {choices(roles).map(([id, title]) => (
                                <option value={id} key={id}>
                                    {title}
                                </option>
                            ))}
                        </select>
                    </div>
                    <p>
                        Пользователей с этой ролью в парке ·{' '}
                        {
                            o.users.filter(
                                (u) =>
                                    u.role === role || o.secondary.some((x) => x.role === role && x.user_id === u.id),
                            ).length
                        }
                        . Изменения действуют со следующего запроса. Управление доступом закреплено за администратором.
                    </p>
                    <Grid
                        head={['Полномочие', 'У роли', 'Другие роли с этим правом', 'Изменение']}
                        rows={o.capabilities.map((c) => {
                            const granted = o.matrix.filter((m) => m.capability === c.code).map((m) => m.role);
                            const has = role === 'admin' || granted.includes(role);
                            return [
                                c.label,
                                has ? <span className="badge green">Да</span> : '—',
                                <span className="flow">
                                    {granted
                                        .filter((r) => r !== role)
                                        .map((r) => roles[r])
                                        .join(', ') || '—'}
                                </span>,
                                <button
                                    disabled={role === 'admin'}
                                    onClick={() =>
                                        open(
                                            (has ? 'Отозвать право' : 'Выдать право') + ' · ' + roles[role],
                                            office('role_permission', { role, capability: c.code, grant: !has }),
                                            [],
                                            c.label + ' · изменение коснётся всей роли в парке.',
                                        )
                                    }
                                >
                                    {has ? 'Отозвать' : 'Разрешить'}
                                </button>,
                            ];
                        })}
                    />
                </section>
            )}
            {tab === 'Делегирование' && (
                <section className="panel">
                    <h2>Временные права</h2>
                    <Grid
                        empty="Временных прав нет. Для выдачи раскрой учётную запись."
                        head={['Пользователь', 'Полномочие', 'Период', 'Основание', 'Состояние']}
                        rows={o.delegations.map((g) => [
                            o.users.find((u) => u.id === g.user_id)?.name,
                            capability(g.capability),
                            date(g.starts) + ' — ' + date(g.ends),
                            <span className="flow">{g.reason}</span>,
                            g.revoked_at ? (
                                'Отозвано'
                            ) : g.ends < o.today ? (
                                'Истекло'
                            ) : (
                                <button
                                    onClick={() =>
                                        open(
                                            'Отозвать право',
                                            office('withdraw', { id: g.id, target: g.user_id }),
                                            [],
                                            capability(g.capability),
                                        )
                                    }
                                >
                                    Отозвать
                                </button>
                            ),
                        ])}
                    />
                </section>
            )}
            {tab === 'Условия выпуска' && (
                <section className="panel">
                    <h2>Предсменный контроль</h2>
                    <p>
                        {o.require_check
                            ? 'Каждому водителю нужно положительное заключение перед выпуском.'
                            : 'При отсутствии заключения действуют требования должности.'}{' '}
                        Отрицательное заключение всегда запрещает выпуск.
                    </p>
                    <button
                        onClick={() =>
                            open(
                                'Настройка контроля',
                                office('policy'),
                                [check('require_check', 'Требовать допуск в каждой смене', o.require_check)],
                                'Изменение затронет все смены парка.',
                            )
                        }
                    >
                        <ShieldCheck />
                        Настроить контроль
                    </button>
                </section>
            )}
            {tab === 'Аудит' && <Events b={b} security />}
        </>
    );
}
export function Profile({ b, open }: Tools) {
    const o = b.office,
        me = o.people.find((e) => e.id === o.self);
    return (
        <>
            <div className="row between heading">
                <h1>Мой профиль</h1>
                <button
                    onClick={() =>
                        open('Изменение пароля', { type: 'password' }, [
                            { name: 'current_password', kind: 'password', label: 'Текущий пароль' },
                            ...passwords,
                        ])
                    }
                >
                    <KeyRound />
                    Сменить пароль
                </button>
            </div>
            <div className="row">
                <span className="badge green">{roles[b.role]}</span>
                <span>{b.depot}</span>
                {me && (
                    <button
                        className="primary"
                        onClick={() => open('Моё заявление', office('leave', { employee: me.id }), leaveFields(b))}
                    >
                        Подать заявление
                    </button>
                )}
            </div>
            {me ? (
                <RecordCard b={b} open={open} e={me} readonly />
            ) : (
                <section className="panel">
                    <h2>Связь с сотрудником</h2>
                    <p>
                        Для доступа к документам, табелю и заявлениям администратор может привязать учётную запись к
                        личному делу.
                    </p>
                </section>
            )}
        </>
    );
}
