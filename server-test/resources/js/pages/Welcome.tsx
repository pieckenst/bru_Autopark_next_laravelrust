import { Head, router, useForm } from '@inertiajs/react';
import { useEffect, useState, useRef } from 'react';
import {
    Activity,
    BusFront,
    CalendarDays,
    ChartNoAxesCombined,
    ChevronDown,
    ChevronRight,
    ClipboardClock,
    Boxes,
    LogOut,
    Plus,
    RefreshCw,
    Route,
    MapPin,
    CalendarClock,
    Ticket,
    Wallet,
    Wrench,
    ArrowRight,
    Users,
    Building2,
    Clock3,
    ShieldCheck,
    CircleUserRound,
} from 'lucide-react';
import { RustArtwork } from '../welcome/artwork';
import { type Board, type Command, type Open, type Shift, api, request, can, date, roles, check } from '../fleet/model';
import { datesFor, DepotPicker, depotsFor } from '../fleet/Depots';
import { MogilevData } from '../fleet/Mogilev';
import { Dialog, type Editor } from '../fleet/Dialog';
import { Dispatch, Planning } from '../fleet/Dispatch';
import { Workshop, Stock, Catalog, Sales } from '../fleet/Operations';
import { Routes, Schedules } from '../fleet/Network';
import { Datasets } from '../fleet/Datasets';
import { Ledger } from '../fleet/Ledger';
import { Reports, History } from '../fleet/Reports';

import { Personnel } from '../fleet/office/Personnel';
import { Accounts, Profile } from '../fleet/office/Accounts';
import { Structure } from '../fleet/office/Structure';
import { Attendance } from '../fleet/office/Attendance';
function Brand() {
    return (
        <strong className="brand">
            <span>
                <BusFront size={20} />
            </span>
            Автопарк
        </strong>
    );
}
function Login() {
    const f = useForm({ email: '', password: '' });
    return (
        <main className="login">
            <section>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        f.post('/login', { onFinish: () => f.reset('password') });
                    }}
                >
                    <Brand />
                    <div>
                        <h1>Вход в систему</h1>
                        <p>Управление пассажирскими перевозками</p>
                    </div>
                    <label>
                        Электронная почта
                        <input
                            type="email"
                            autoComplete="username"
                            required
                            value={f.data.email}
                            onChange={(e) => f.setData('email', e.target.value)}
                        />
                    </label>
                    <label>
                        Пароль
                        <input
                            type="password"
                            autoComplete="current-password"
                            required
                            value={f.data.password}
                            onChange={(e) => f.setData('password', e.target.value)}
                        />
                    </label>
                    {f.hasErrors && (
                        <p className="alert" role="alert">
                            Проверь почту и пароль.
                        </p>
                    )}
                    <button className="primary" disabled={f.processing}>
                        Войти <ArrowRight />
                    </button>
                </form>
                <div className="cover" aria-hidden="true">
                    <RustArtwork />
                    <div className="route-line">
                        <i /> Парк <span />
                        <i /> Западная <span />
                        <i /> Восточная
                    </div>
                </div>
            </section>
        </main>
    );
}
const pages = [
    ['Смена', Activity, Dispatch],
    ['Назначения', Route, Planning],
    ['Автопарк', BusFront, Catalog],
    ['Маршруты', MapPin, Routes],
    ['Геоданные', MapPin, Datasets],
    ['Расписания', CalendarClock, Schedules],
    ['Ремонт', Wrench, Workshop],
    ['Склад', Boxes, Stock],
    ['Билеты', Ticket, Sales],
    ['Расчёты', Wallet, Ledger],
    ['Отчёты', ChartNoAxesCombined, Reports],
    ['Журнал', ClipboardClock, History],
    ['Сотрудники', Users, Personnel],
    ['Структура', Building2, Structure],
    ['Рабочее время', Clock3, Attendance],
    ['Пользователи', ShieldCheck, Accounts],
    ['Мой профиль', CircleUserRound, Profile],
] as const;
function visible(b: Board | undefined, index: number) {
    const name = pages[index][0];
    if (!b) return name === 'Смена';
    const allowed: Record<(typeof pages)[number][0], string[]> = {
        Смена: [],
        Назначения: [],
        Автопарк: [],
        Маршруты: [],
        Геоданные: ['catalog'],
        Расписания: [],
        Расчёты: ['finance', 'stock'],
        Отчёты: [],
        'Мой профиль': [],
        Ремонт: ['mechanic', 'stock', 'finance'],
        Склад: ['stock', 'mechanic', 'finance'],
        Билеты: ['cashier', 'finance'],
        Журнал: ['audit'],
        Сотрудники: ['hr'],
        Структура: ['hr'],
        'Рабочее время': ['hr', 'time', 'approve_leave', 'approve_time', 'finance', 'control'],
        Пользователи: ['admin'],
    };
    return !allowed[name].length || allowed[name].some((permission) => can(b, permission));
}
function Console({ user }: { user: string }) {
    const [page, setPage] = useState(0),
        [list, setList] = useState<Shift[]>([]),
        [b, setBoard] = useState<Board>(),
        [editor, edit] = useState<Editor>(),
        [lastShift, remember] = useState<number>(),
        [loading, setLoading] = useState(true),
        [error, setError] = useState(''),
        [notice, setNotice] = useState('');
    const [layer, selectLayer] = useState<'stops' | 'routes' | 'matrix'>();
    const generation = useRef(0);
    const imports = useRef<AbortController | null>(null);
    const [context, setContext] = useState<{ generation: number; signal: AbortSignal }>();
    function logout() {
        generation.current++;
        imports.current?.abort();
        edit(undefined);
        router.post('/logout');
    }
    async function load(id?: number, calculation?: number, mode: 'login' | 'pick' | 'enter' | 'refresh' = 'refresh') {
        const n = ++generation.current;
        imports.current?.abort();
        edit(undefined);
        setLoading(true);
        setError('');
        if (mode !== 'refresh') {
            selectLayer(undefined);
            setBoard(undefined);
            setNotice('');
        }
        try {
            const shifts = await request<Shift[]>(api);
            if (generation.current !== n) return;
            setList(shifts);
            const current = id ?? (mode === 'login' && depotsFor(shifts).length === 1 ? shifts[0].id : undefined);
            if (current != null && !shifts.some((s) => s.id === current))
                throw Error('Смена недоступна. Выбери автопарк заново.');
            const next = current
                ? await request<Board>(
                      api + '/' + current + (calculation == null ? '' : '/calculations/' + calculation),
                  )
                : undefined;
            if (generation.current === n) {
                imports.current = new AbortController();
                setContext({ generation: n, signal: imports.current.signal });
                setBoard(next);
                if (next && mode !== 'refresh') {
                    const openNetwork = !next.trips.length && !next.lines.length && next.network.batches.length > 0;
                    setPage(openNetwork ? pages.findIndex(([title]) => title === 'Маршруты') : 0);
                } else setPage((i) => (visible(next, i) ? i : 0));
            }
        } catch (e) {
            if (generation.current === n) {
                setError((e as Error).message);
                setBoard(undefined);
            }
        } finally {
            if (generation.current === n) setLoading(false);
        }
    }
    useEffect(() => {
        void load(undefined, undefined, 'login');
        return () => {
            generation.current++;
            imports.current?.abort();
        };
    }, []);
    useEffect(() => {
        if (!notice) return;
        const id = setTimeout(() => setNotice(''), 3400);
        return () => clearTimeout(id);
    }, [notice]);
    const open: Open = (title, command, fields = [], description) => {
        if (!loading) edit({ title, command, fields, description, key: crypto.randomUUID() });
    };
    async function save(command: Command, key: string) {
        if (!b) return;
        const started = generation.current;
        const { type, ...data } = command;
        const url = api + '/' + b.id;
        let result: { id?: number; calculation?: number; created?: number; new_shifts?: number } = {};
        if (type === 'user_create') await request(url + '/users', { revision: b.security_revision, ...data });
        else if (type === 'depot_grant')
            await request('/api/v1/depots/' + data.destination + '/members', {
                source: data.source,
                target: data.target,
                role: data.role,
            });
        else if (type === 'user_reset')
            await request(url + '/users/' + data.target + '/password', {
                revision: b.security_revision,
                password: data.password,
            });
        else if (type === 'password') await request('/api/v1/password', data);
        else
            result = await request<typeof result>(url + '/operations', {
                key,
                revision: b.revision,
                command: ['office', 'vehicle', 'network', 'ledger'].includes(type) ? { type, change: data } : command,
            });
        if (started !== generation.current) return;
        edit(undefined);
        if (command.type === 'calculate' || command.type === 'approve')
            setPage(pages.findIndex(([name]) => name === 'Назначения'));
        if (command.type === 'shift' || command.type === 'populate_mogilev') setPage(0);
        setNotice(
            command.type === 'calculate'
                ? 'Сохранён расчёт №' + result.calculation
                : command.type === 'approve'
                  ? 'Новая версия плана утверждена'
                  : command.type === 'timetable_generate'
                    ? 'Создано рейсов: ' + result.created + ' · смен: ' + result.new_shifts
                    : command.type === 'timetable_series'
                      ? 'Создано шаблонов: ' + result.created
                      : 'Операция выполнена',
        );
        const reviewedCalculation =
            command.type === 'approve' && typeof command.calculation === 'number'
                ? command.calculation
                : result.calculation;
        await load(command.type === 'shift' ? result.id : b.id, reviewedCalculation);
    }
    const depots = depotsFor(list);
    if (!b) {
        const previous = list.find((s) => s.id === lastShift);
        return (
            <DepotPicker
                user={user}
                depots={depots.map((d) => (previous?.depot_id === d.depot_id ? previous : d))}
                current={previous?.depot_id}
                error={error}
                loading={loading}
                select={(id) => void load(id, undefined, 'enter')}
                refresh={() => void load(undefined, undefined, 'pick')}
                logout={logout}
            />
        );
    }
    const [heading, , Panel] = pages[page];
    return (
        <div className="shell">
            <aside>
                <Brand />
                <nav>
                    {pages.map(
                        ([name, Icon], i) =>
                            visible(b, i) && (
                                <button
                                    key={name}
                                    data-group={name === 'Сотрудники' || name === 'Пользователи' ? true : undefined}
                                    aria-current={page === i ? 'page' : undefined}
                                    onClick={() => {
                                        selectLayer(undefined);
                                        setPage(i);
                                    }}
                                >
                                    <Icon />
                                    {name}
                                    {name === 'Ремонт' && b?.incidents.some((x) => !x.closed_at) && (
                                        <i className="dot" />
                                    )}
                                </button>
                            ),
                    )}
                </nav>
                <div className="identity">
                    <div>
                        <strong>{user}</strong>
                        <small>{roles[b.role]}</small>
                    </div>
                    <button className="icon" aria-label="Выйти" onClick={logout}>
                        <LogOut />
                    </button>
                </div>
            </aside>
            <main>
                <header>
                    <div className="row">
                        <button
                            className="depot-switch"
                            title="Сменить автопарк"
                            aria-label={'Сменить автопарк · ' + b.depot}
                            disabled={loading}
                            onClick={() => {
                                remember(b.id);
                                void load(undefined, undefined, 'pick');
                            }}
                        >
                            <span>{b.depot}</span>
                            <ChevronDown />
                        </button>
                        <ChevronRight />
                        <b>{heading}</b>
                    </div>
                    <div className="row">
                        <label className="date">
                            <CalendarDays />
                            <select
                                aria-label="Дата смены"
                                value={b.id}
                                disabled={loading}
                                onChange={(e) => void load(Number(e.target.value))}
                            >
                                {datesFor(list, b.depot_id).map((s) => (
                                    <option key={s.id} value={s.id}>
                                        {date(s.date)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        {can(b, 'dispatcher') && (
                            <button
                                className="icon"
                                title="Создать смену"
                                aria-label="Создать смену"
                                disabled={loading}
                                onClick={() =>
                                    open(
                                        'Новая смена',
                                        { type: 'shift' },
                                        [
                                            { name: 'date', label: 'Эксплуатационные сутки', kind: 'date' },
                                            check('copy', 'Скопировать рейсы и экипажи', true),
                                        ],
                                        'Назначения, продажи и факты останутся в исходной смене.',
                                    )
                                }
                            >
                                <Plus />
                            </button>
                        )}
                        <button
                            className="icon"
                            title="Обновить смену"
                            aria-label="Обновить смену"
                            disabled={loading}
                            onClick={() => void load(b.id)}
                        >
                            <RefreshCw />
                        </button>
                        <button className="icon mobile" aria-label="Выход" onClick={logout}>
                            <LogOut />
                        </button>
                    </div>
                </header>
                <MogilevData b={b} open={open} profile={Panel === Profile} />
                <Panel
                    key={Panel === Datasets ? context?.generation : b.id}
                    initialLayer={layer}
                    manageLayer={(value: 'stops' | 'routes' | 'matrix') => {
                        if (can(b, 'catalog')) {
                            selectLayer(value);
                            setPage(pages.findIndex(([title]) => title === 'Геоданные'));
                        }
                    }}
                    importSignal={context?.signal}
                    b={b}
                    open={open}
                    depots={depots}
                />
            </main>
            {editor && <Dialog editor={editor} close={() => edit(undefined)} save={save} />}
            {notice && (
                <div className="toast" role="status">
                    {notice}
                </div>
            )}
        </div>
    );
}
export default function Welcome({ user }: { user: string | null }) {
    return (
        <>
            <Head title="Автопарк" />
            {user ? <Console user={user} /> : <Login />}
        </>
    );
}
