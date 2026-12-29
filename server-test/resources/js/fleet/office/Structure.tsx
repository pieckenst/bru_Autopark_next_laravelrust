import { useState } from 'react';
import { Plus } from 'lucide-react';
import { type Tools, type Field, type Option, check, field, money, num, pick } from '../model';
import { Grid, Tabs } from '../../components/Controls';
import { Register } from '../../components/RegistryReport';
import { choices, dept, kinds, office, optional } from './shared';
import type { Department, Position } from './types';
const specialties: Record<string, string> = {
    driver: 'Вождение',
    mechanic: 'Ремонт',
    dispatcher: 'Перевозки',
    cashier: 'Продажи',
    stock: 'Снабжение',
    office: 'Администрация',
};
export function Structure({ b, open }: Tools) {
    const o = b.office;
    const [tab, set] = useState('Штатное расписание');
    const units = (exclude?: number, current?: number | null): Option[] =>
        o.departments
            .filter((x) => (x.active || x.id === current) && x.id !== exclude)
            .map((x) => [x.id, x.code + ' · ' + x.name]);
    const department = (d?: Department) =>
        open(
            d ? 'Редактировать подразделение' : 'Новое подразделение',
            office('department', { id: d?.id }),
            [
                field('code', 'Код', d?.code),
                field('name', 'Наименование', d?.name),
                optional(pick('parent', 'Подчиняется', units(d?.id, d?.parent_id), d?.parent_id ?? '')),
                check('active', 'Действует', d?.active ?? true),
            ],
            'Закрыть подразделение можно после закрытия подчинённых подразделений и должностей.',
        );
    const position = (p?: Position) => {
        const fields: Field[] = p
            ? []
            : [pick('department', 'Подразделение', units()), pick('specialty', 'Направление', choices(specialties))];
        open(
            p ? 'Редактировать должность' : 'Новая должность',
            office('position', { id: p?.id, department: p?.department_id, specialty: p?.specialty }),
            [
                ...fields,
                field('title', 'Наименование', p?.title),
                num('slots', 'Количество ставок', p?.slots ?? 1),
                num('hourly', 'Часовой тариф, коп.', p?.hourly ?? 0),
                optional(field('requirements', 'Требования к кандидату', p?.requirements ?? '')),
                check('active', 'Открыта для приёма', p?.active ?? true),
            ],
            'Изменение тарифа применяется к новым назначениям. Для действующего работника оформи перевод.',
        );
    };
    const posts = o.positions.filter((x) => x.active);
    const sum = (f: (p: Position) => number) => posts.reduce((n, x) => n + f(x), 0);
    return (
        <>
            <div className="row between heading no-print">
                <h1>Структура парка</h1>
                <div className="row">
                    <button onClick={() => department()}>
                        <Plus />
                        Подразделение
                    </button>
                    <button className="primary" onClick={() => position()}>
                        <Plus />
                        Должность
                    </button>
                </div>
            </div>
            <Tabs items={['Штатное расписание', 'Подразделения', 'Допуски', 'Ведомость']} selected={tab} change={set} />
            {tab === 'Штатное расписание' && (
                <>
                    <div className="stats">
                        {[
                            ['Подразделения', units().length],
                            ['Ставки', sum((x) => x.slots)],
                            ['Занято', sum((x) => x.filled)],
                            ['Вакансии', sum((x) => x.slots - x.filled)],
                        ].map(([label, n]) => (
                            <div key={label}>
                                <small>{label}</small>
                                <strong>{n}</strong>
                            </div>
                        ))}
                    </div>
                    <section className="panel">
                        <h2>Должности</h2>
                        <Grid
                            head={['Должность', 'Подразделение', 'Занято', 'Тариф, BYN/ч', 'Требования', 'Действия']}
                            rows={o.positions.map((p) => [
                                <>
                                    <b>{p.title}</b>
                                    <small>{specialties[p.specialty]}</small>
                                </>,
                                dept(b, p.department_id),
                                p.active ? p.filled + ' / ' + p.slots : 'Закрыта',
                                money(p.hourly ?? 0),
                                <span className="flow">{p.requirements || '—'}</span>,
                                <button onClick={() => position(p)}>Изменить</button>,
                            ])}
                        />
                    </section>
                </>
            )}
            {tab === 'Подразделения' && (
                <section className="panel">
                    <h2>Подразделения и подчинение</h2>
                    <Grid
                        head={['Код', 'Подразделение', 'Подчиняется', 'Сотрудники', 'Состояние', 'Действия']}
                        rows={o.departments.map((d) => [
                            d.code,
                            d.name,
                            dept(b, d.parent_id),
                            o.people.filter((e) => e.department_id === d.id).length,
                            d.active ? 'Действует' : 'Закрыто',
                            <button onClick={() => department(d)}>Изменить</button>,
                        ])}
                    />
                </section>
            )}
            {tab === 'Допуски' && (
                <>
                    <p>
                        Проверка действует на дату работы. Для водителей дополнительно требуется действующее
                        удостоверение «Категория D».
                    </p>
                    {posts.map((p) => (
                        <section className="panel" key={p.id}>
                            <div className="row between">
                                <h2>
                                    {p.title}
                                    <small>{dept(b, p.department_id)}</small>
                                </h2>
                                <button
                                    onClick={() =>
                                        open(
                                            'Требование · ' + p.title,
                                            office('rule', { position: p.id }),
                                            [
                                                pick('kind', 'Тип документа', choices(kinds)),
                                                field('title', 'Обязательное наименование'),
                                            ],
                                            'Без этого документа сотрудники на должности будут недоступны.',
                                        )
                                    }
                                >
                                    <Plus />
                                    Требование
                                </button>
                            </div>
                            {o.rules
                                .filter((r) => r.position_id === p.id)
                                .map((r) => (
                                    <article key={r.id} className="row between">
                                        <span>
                                            {kinds[r.kind]} · {r.title}
                                        </span>
                                        <button
                                            onClick={() =>
                                                open(
                                                    'Снять требование',
                                                    office('remove_rule', { id: r.id }),
                                                    [],
                                                    p.title + ' · ' + r.title,
                                                )
                                            }
                                        >
                                            Снять
                                        </button>
                                    </article>
                                ))}
                            {!o.rules.some((r) => r.position_id === p.id) && (
                                <small>Дополнительных требований нет</small>
                            )}
                        </section>
                    ))}
                </>
            )}
            {tab === 'Ведомость' && (
                <Register
                    b={b}
                    title="Штатное расписание"
                    head={['Подразделение', 'Должность', 'Ставок', 'Работают', 'Свободно', 'Тариф, BYN/ч']}
                    rows={posts.map((p) => [
                        dept(b, p.department_id),
                        p.title,
                        p.slots,
                        p.filled,
                        p.slots - p.filled,
                        money(p.hourly ?? 0),
                    ])}
                />
            )}
        </>
    );
}
