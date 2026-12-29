import { useState } from 'react';
import { ArrowRight, BusFront, LoaderCircle, LogOut, MapPin, Plus, RefreshCw } from 'lucide-react';
import { date, roles, type Shift } from './model';
import { DepotCreateForm } from './DepotCreateForm';

export function depotsFor(shifts: Shift[]) {
    const latest = new Map<number, Shift>();
    for (const shift of shifts) {
        const previous = latest.get(shift.depot_id);
        if (!previous || previous.date < shift.date) latest.set(shift.depot_id, shift);
    }
    return [...latest.values()].sort((a, b) => a.depot.localeCompare(b.depot, 'ru', { numeric: true }));
}

export function datesFor(shifts: Shift[], depotId: number) {
    return shifts.filter((s) => s.depot_id === depotId);
}

type PickerProps = {
    user: string;
    depots: Shift[];
    current?: number;
    select: (id: number) => void;
    refresh: () => void;
    logout: () => void;
    error: string;
    loading: boolean;
};

export function DepotPicker({ user, depots, current, select, refresh, logout, error, loading }: PickerProps) {
    const [create, showForm] = useState(false);
    const admin =
        depots.find((d) => d.depot_id === current && d.role === 'admin') ?? depots.find((d) => d.role === 'admin');
    const busy = loading;
    return (
        <main className="depot-picker">
            <section>
                <div className="row between">
                    <strong className="brand">
                        <span>
                            <BusFront />
                        </span>
                        Автопарк
                    </strong>
                    <button disabled={busy} onClick={logout}>
                        <LogOut />
                        Выйти
                    </button>
                </div>
                {create && admin ? (
                    <DepotCreateForm
                        admin={admin}
                        loading={loading}
                        cancel={() => showForm(false)}
                        select={(id) => {
                            showForm(false);
                            select(id);
                        }}
                    />
                ) : (
                    <>
                        <div>
                            <h1>Выбор автопарка</h1>
                            <p>{user} · Доступные парки</p>
                        </div>
                        {error && (
                            <p role="alert" className="alert">
                                {error}
                            </p>
                        )}
                        {loading && (
                            <div className="depot-loading" role="status">
                                <LoaderCircle className="auth-spinner" aria-hidden="true" />
                                <span>Загружаем доступные автопарки</span>
                            </div>
                        )}
                        {!loading && !error && !depots.length && (
                            <p>Нет доступных смен. Проверь назначение сотрудника в парке.</p>
                        )}
                        <div className="depot-list">
                            {depots.map((d) => (
                                <button
                                    key={d.depot_id}
                                    onClick={() => select(d.id)}
                                    disabled={busy}
                                    aria-current={d.depot_id === current ? 'true' : undefined}
                                >
                                    <MapPin />
                                    <span>
                                        <b>{d.depot}</b>
                                        <small>
                                            {roles[d.role]} · Смена {date(d.date)}
                                        </small>
                                    </span>
                                    <ArrowRight />
                                </button>
                            ))}
                        </div>
                        <div className="row between">
                            <button disabled={busy} onClick={refresh}>
                                <RefreshCw />
                                Обновить
                            </button>
                            {admin && (
                                <button className="primary" disabled={busy} onClick={() => showForm(true)}>
                                    <Plus />
                                    Создать автопарк
                                </button>
                            )}
                        </div>
                    </>
                )}
            </section>
        </main>
    );
}
