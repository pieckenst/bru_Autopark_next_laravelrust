import { useState } from 'react';
import { ArrowRight, BusFront, LogOut, MapPin, Plus, RefreshCw } from 'lucide-react';
import { date, request, roles, type Shift } from './model';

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
    const [name, rename] = useState('Автопарк Могилёва');
    const [preset, choose] = useState('mogilev_full');
    const [saving, save] = useState(false);
    const [failure, warn] = useState('');
    const admin =
        depots.find((d) => d.depot_id === current && d.role === 'admin') ?? depots.find((d) => d.role === 'admin');
    const busy = loading || saving;
    async function submit() {
        if (busy || !admin || !name.trim()) return;
        save(true);
        warn('');
        try {
            const result = await request<{ id: number }>('/api/v1/depots', {
                source: admin.depot_id,
                name: name.trim(),
                preset,
            });
            showForm(false);
            select(result.id);
        } catch (e) {
            warn((e as Error).message);
        } finally {
            save(false);
        }
    }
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
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submit();
                        }}
                    >
                        <h1>Новый автопарк</h1>
                        <label>
                            Название автопарка
                            <input
                                maxLength={120}
                                required
                                value={name}
                                disabled={busy}
                                onChange={(e) => rename(e.target.value)}
                            />
                        </label>
                        <fieldset disabled={busy}>
                            <legend>Начальные данные</legend>
                            {[
                                [
                                    'mogilev_full',
                                    'Могилёв · весь парк',
                                    '233 машины из реестра Fotobus и расписание BTrans. 976 сотрудников, ремонты, склад, продажи и три утренние смены смоделированы.',
                                ],
                                [
                                    'mogilev',
                                    'Могилёв · только маршрутная сеть',
                                    '44 маршрута, 88 направлений и 329 названий остановок. Отправления есть для 81 направления. Снимок от 17.12.2026.',
                                ],
                                [
                                    'empty',
                                    'Пустой парк',
                                    'Только первая смена, базовые подразделения и должности. Маршруты можно добавить позже.',
                                ],
                            ].map(([value, label, description]) => (
                                <label key={value} className="preset">
                                    <input
                                        type="radio"
                                        name="preset"
                                        checked={preset === value}
                                        value={value}
                                        onChange={() => {
                                            choose(value);
                                            if (!name.trim() || name === 'Автопарк Могилёва')
                                                rename(value !== 'empty' ? 'Автопарк Могилёва' : '');
                                        }}
                                    />
                                    <span>
                                        <b>{label}</b>
                                        <small>{description}</small>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        <p>
                            У нового парка будет отдельная смена. Доступ получишь только ты. Данные остальных парков
                            сохранятся.
                        </p>
                        {failure && (
                            <p role="alert" className="alert">
                                {failure}
                            </p>
                        )}
                        <div className="row end">
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                    showForm(false);
                                    warn('');
                                }}
                            >
                                Отмена
                            </button>
                            <button className="primary" disabled={busy || !name.trim()}>
                                {saving ? 'Создание…' : 'Создать и открыть'}
                                <ArrowRight />
                            </button>
                        </div>
                    </form>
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
                        {loading && <p role="status">Загрузка…</p>}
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
