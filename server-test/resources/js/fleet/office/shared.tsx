import { flushSync } from 'react-dom';
import { RegistrySearch, matches, usePage } from '../usePage';
import { Audit } from '../Audit';
import { useEffect, useState, type ReactNode } from 'react';
import { Download, Printer } from 'lucide-react';
import { api, request, pick, type Field, type Option, field, type Board, date, stamp } from '../model';
import { download } from '../Reports';
export const office = (action: string, data: Record<string, unknown> = {}) => ({ type: 'office', action, ...data });
export const optional = (f: Field): Field => ({ ...f, optional: true });
export const day = (name: string, label: string, value?: string): Field => ({ name, label, kind: 'date', value });
export const email = (value?: string): Field => ({ name: 'email', label: 'Электронная почта', kind: 'email', value });
export const person = (b: Board, id: number | null) => b.office.people.find((e) => e.id === id)?.name ?? '—';
export const dept = (b: Board, id: number | null) => b.office.departments.find((d) => d.id === id)?.name ?? '—';
export const choices = (map: Record<string, string>): Option[] => Object.entries(map);
export const staff = (b: Board): Option[] =>
    b.office.people.filter((e) => e.position_id).map((e) => [e.id, e.name + ' · ' + e.personnel_no]);
export const postList = (b: Board): Option[] =>
    b.office.positions
        .filter((x) => x.active)
        .map((x) => [x.id, x.title + ' · ' + dept(b, x.department_id) + ' (' + x.filled + '/' + x.slots + ')']);
export const kinds: Record<string, string> = {
    document: 'Документ',
    license: 'Удостоверение',
    medical: 'Медосмотр',
    training: 'Обучение',
    assessment: 'Аттестация',
    safety: 'Инструктаж',
};
export const reasons: Record<string, string> = {
    annual: 'Трудовой отпуск',
    unpaid: 'Без сохранения оплаты',
    sick: 'Больничный',
    study: 'Отпуск в связи с обучением',
    business: 'Командировка',
    absence: 'Иное отсутствие',
};
export const decisions: Record<string, string> = {
    pending: 'На рассмотрении',
    approved: 'Согласовано',
    rejected: 'Отклонено',
    cancelled: 'Отменено',
};
export const hours: Record<string, string> = {
    regular: 'Работа',
    overtime: 'Сверхурочная',
    training: 'Обучение',
    standby: 'Резерв',
    repair: 'Ремонт',
};
const labels: Record<string, string> = {
    staff_demo: 'Начальное заполнение кадрового реестра',
    secondary: 'Совмещение ролей',
    agreement: 'Договор',
    end_agreement: 'Закрытие договора',
    entitlement: 'Лимит отпуска',
    course: 'Курс',
    enroll: 'Запись на обучение',
    result: 'Результат обучения',
    duty: 'Построение графика',
    remove_duty: 'Отмена плановой смены',
    schedule: 'Контроль графика',
    department: 'Подразделение',
    position: 'Штатная единица',
    rule: 'Требование',
    remove_rule: 'Снятие требования',
    hire: 'Приём',
    profile: 'Анкета',
    transfer: 'Перевод',
    dismiss: 'Увольнение',
    contact: 'Контакт',
    delete_contact: 'Удаление контакта',
    credential: 'Выдача документа',
    revoke: 'Отзыв документа',
    leave: 'Заявление',
    decide: 'Рассмотрение',
    hours: 'Запись табеля',
    approve_hours: 'Подтверждение табеля',
    delete_hours: 'Снятие записи',
    check: 'Предсменный контроль',
    policy: 'Условия выпуска',
    identity: 'Изменение данных',
    membership: 'Изменение доступа',
    sessions: 'Завершение сессий',
    role_permission: 'Права роли',
    delegate: 'Делегирование',
    withdraw: 'Отзыв права',
    populate_mogilev: 'Заполнение парка Могилёва',
    depot_create: 'Создание автопарка',
    depot_grant: 'Доступ к автопарку',
    create: 'Создание записи',
    reset: 'Сброс пароля',
};
export function Events({ b, employee, security = false }: { b: Board; employee?: number; security?: boolean }) {
    const [history, setHistory] = useState<{
        board: Board;
        employee: number;
        rows?: Board['office']['events'];
        error?: string;
    }>();
    useEffect(() => {
        if (security || !employee) return;
        let active = true;
        request<Board['office']['events']>(api + '/' + b.id + '/employees/' + employee + '/history')
            .then((rows) => {
                if (active) setHistory({ board: b, employee, rows });
            })
            .catch((e: Error) => {
                if (active) setHistory({ board: b, employee, error: e.message });
            });
        return () => {
            active = false;
        };
    }, [b, employee, security]);
    const current = history?.board === b && history.employee === employee ? history : undefined;
    const entries = security ? b.office.security : employee ? current?.rows : b.office.events;
    if (!entries) return <p role="status">{current?.error ?? 'Загрузка истории…'}</p>;
    return (
        <section className="panel">
            <div className="row between">
                <h2>{security ? 'Аудит доступа' : 'Кадровый журнал'}</h2>
                <small>
                    {employee ? 'Все операции сотрудника' : 'Последние ' + (security ? 200 : 500) + ' операций парка'}
                </small>
            </div>
            {entries.length === 0 && <p>Записей пока нет.</p>}
            {entries.map((x) => (
                <details key={x.id}>
                    <summary>
                        <strong>{labels[x.action] ?? x.action}</strong> ·{' '}
                        {'target' in x
                            ? (b.office.users.find((u) => u.id === x.target)?.name ?? 'Парк')
                            : person(b, x.employee_id)}{' '}
                        · {x.author} · {stamp('created_at' in x ? x.created_at : x.recorded_at)}
                    </summary>
                    <Audit b={b} data={x.details} />
                </details>
            ))}
        </section>
    );
}
// Creation provenance never replaces the contents of an editable or historical field.
export function originLabel(record: import('./types').Origin) {
    switch (record.record_origin) {
        case 'initial':
            return 'Начальный набор записей · смоделировано';
        case 'mogilev_model':
            return 'Модель парка Могилёва · смоделировано';
        case 'entered':
            return 'Введено в системе';
        default:
            return 'Происхождение не установлено';
    }
}
export function recordValue(record: import('./types').Origin, value: string) {
    return value + ' · ' + originLabel(record);
}

export function Tabs({ items, selected, change }: { items: string[]; selected: string; change: (n: string) => void }) {
    return (
        <div className="subtabs no-print">
            {items.map((x) => (
                <button key={x} aria-pressed={x === selected} onClick={() => change(x)}>
                    {x}
                </button>
            ))}
        </div>
    );
}
export function Status({ issue, ok = 'Допущен' }: { issue: string | null; ok?: string }) {
    return <span className={issue ? 'badge warn' : 'badge green'}>{issue ?? ok}</span>;
}
export function Grid({
    head,
    rows,
    empty = 'Записей пока нет.',
}: {
    head: string[];
    rows: ReactNode[][];
    empty?: string;
}) {
    if (!rows.length) return <p>{empty}</p>;
    return (
        <div className="scroll">
            <table>
                <thead>
                    <tr>
                        {head.map((h) => (
                            <th key={h}>{h}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, i) => (
                        <tr key={i}>
                            {r.map((v, j) => (
                                <td key={head[j]} data-label={head[j]}>
                                    {v}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
export function Search({ label = 'Поиск', value, set }: { label?: string; value: string; set: (s: string) => void }) {
    return <RegistrySearch label={label} value={value} set={set} />;
}
export function Register({
    b,
    title,
    head,
    rows,
    note,
}: {
    b: Board;
    title: string;
    head: string[];
    rows: (string | number)[][];
    note?: string;
}) {
    const [search, setSearch] = useState('');
    const filtered = rows.filter((r) => matches(search, ...r));
    const page = usePage(filtered, JSON.stringify([title, search]));
    const [printing, setPrinting] = useState(false);
    useEffect(() => {
        const before = () => flushSync(() => setPrinting(true));
        const after = () => setPrinting(false);
        window.addEventListener('beforeprint', before);
        window.addEventListener('afterprint', after);
        return () => {
            window.removeEventListener('beforeprint', before);
            window.removeEventListener('afterprint', after);
        };
    }, []);
    const meta = b.depot + ' · ' + date(b.date) + ' · ' + filtered.length + ' строк';
    return (
        <section className="panel report">
            <div className="row between">
                <div>
                    <h2>{title}</h2>
                    <small>{meta}</small>
                </div>
                <div className="row no-print">
                    <Search value={search} set={setSearch} />
                    <button
                        onClick={() =>
                            download(
                                [[title, meta], head, ...filtered, ...(note ? [[note]] : [])],
                                title + '-' + b.date,
                            )
                        }
                    >
                        <Download />
                        CSV
                    </button>
                    <button onClick={() => window.print()}>
                        <Printer />
                        Печать / PDF
                    </button>
                </div>
            </div>
            {page.navigation}
            <Grid head={head} rows={printing ? filtered : page.rows} />
            {note && <p>{note}</p>}
        </section>
    );
}
export function leaveFields(b: Board): Field[] {
    return [
        pick('kind', 'Вид отсутствия', choices(reasons)),
        day('start', 'Начало', b.date),
        day('end', 'Окончание включительно', b.date),
        field('reason', 'Основание'),
    ];
}
