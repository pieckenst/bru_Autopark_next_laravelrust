import { useEffect, useState } from 'react';
import { pick, request, roles, type Shift, type Tools } from '../model';
import { usePage, RegistrySearch, matches } from '../../components/Registry';
import { choices } from './shared';

type Member = {
    id: number;
    name: string;
    email: string;
    role: string | null;
    enabled: boolean | null;
    active: boolean;
};

export function accessLabel(member: Member) {
    if (!member.role) return 'Нет доступа';
    return (
        roles[member.role] +
        (member.active ? ' · действует' : member.enabled ? ' · вне периода работы' : ' · заблокирован')
    );
}

export function ParkAccess({ b, open, parks, user }: Tools & { parks: Shift[]; user?: number }) {
    const [park, choose] = useState(parks[0]?.depot_id);
    const [outbound, change] = useState(user != null);
    const [query, search] = useState('');
    const [onlyNew, filter] = useState(false);
    const [attempt, retry] = useState(0);
    const other = parks.find((p) => p.depot_id === park) ?? parks[0];
    const source = outbound ? b : other;
    const destination = outbound ? other : b;
    const url = '/api/v1/depots/' + destination.depot_id + '/member-candidates/' + source.depot_id;
    const [result, receive] = useState<{ board: typeof b; url: string; rows?: Member[]; error?: string }>();
    useEffect(() => {
        const ctrl = new AbortController();
        receive(undefined);
        request<Member[]>(url, undefined, ctrl.signal).then(
            (rows) => {
                if (!ctrl.signal.aborted) receive({ board: b, url, rows });
            },
            (err: Error) => {
                if (!ctrl.signal.aborted) receive({ board: b, url, error: err.message });
            },
        );
        return () => ctrl.abort();
    }, [b, url, attempt]);
    const current = result?.board === b && result.url === url ? result : undefined;
    const list = (current?.rows ?? []).filter(
        (x) => (!onlyNew || !x.role) && matches(query, x.name, x.email) && (user == null || !outbound || x.id === user),
    );
    const page = usePage(list, JSON.stringify([url, query, onlyNew, user]), 12);
    return (
        <section className="panel">
            <h2>Доступ между автопарками</h2>
            <div className="row">
                <label>
                    Направление
                    <select value={outbound ? 'out' : 'in'} onChange={(e) => change(e.target.value === 'out')}>
                        <option value="in">В текущий парк</option>
                        <option value="out">Из текущего парка</option>
                    </select>
                </label>
                <label>
                    {outbound ? 'Предоставить доступ в' : 'Выбрать пользователя из'}
                    <select value={other.depot_id} onChange={(e) => choose(Number(e.target.value))}>
                        {parks.map((p) => (
                            <option key={p.depot_id} value={p.depot_id}>
                                {p.depot}
                            </option>
                        ))}
                    </select>
                </label>
                <RegistrySearch value={query} set={search} label="Имя или почта" />
                <label className="row">
                    <input type="checkbox" checked={onlyNew} onChange={(e) => filter(e.target.checked)} />
                    Без назначения
                </label>
            </div>
            <p>
                Пользователи из «{source.depot}». Роль, блокировка и личное дело меняются в разделе «Учётные записи»
                парка «{destination.depot}».
            </p>
            {!current ? (
                <p role="status">Загрузка пользователей…</p>
            ) : current.error ? (
                <p role="alert">
                    {current.error} <button onClick={() => retry(attempt + 1)}>Повторить</button>
                </p>
            ) : (
                <>
                    {!list.length && <p role="status">Нет пользователей по выбранным условиям.</p>}
                    {page.rows.map((m) => (
                        <div className="row between member-line" key={m.id}>
                            <span>
                                <b>{m.name}</b>
                                <small>{m.email}</small>
                            </span>
                            <span>{accessLabel(m)}</span>
                            {m.role == null && (
                                <button
                                    onClick={() =>
                                        open(
                                            'Предоставить доступ · ' + m.name,
                                            {
                                                type: 'depot_grant',
                                                source: source.depot_id,
                                                destination: destination.depot_id,
                                                target: m.id,
                                            },
                                            [pick('role', 'Роль в принимающем парке', choices(roles), 'viewer')],
                                            m.email +
                                                ' · ' +
                                                source.depot +
                                                ' → ' +
                                                destination.depot +
                                                '. Сохранится текущий логин. Личное дело и полномочия не переносятся.',
                                        )
                                    }
                                >
                                    Предоставить доступ
                                </button>
                            )}
                        </div>
                    ))}
                    {page.navigation}
                </>
            )}
        </section>
    );
}
