import { Courses, ContractRegister } from './Lifecycle';
import { useState } from 'react';
import { ArrowLeft, UserPlus, Printer } from 'lucide-react';
import { type Tools, date } from '../model';
import { Events, recordValue, kinds, office, dept, person } from './shared';
import { Grid, Search, Status, Tabs } from '../../components/Controls';
import { Register } from '../../components/RegistryReport';
import { RecordCard } from './RecordCard';
import { credentialValidity, identityFields, orderFields, positionField } from './PersonnelFields';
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
    const expiring = Array.from(current.values()).filter((c) =>
        ['До 30 дней', 'Истёк'].includes(credentialValidity(c, b.date)),
    );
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
                            [...identityFields(), positionField(b), ...orderFields(b)],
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
                        credentialValidity(c, b.date),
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
