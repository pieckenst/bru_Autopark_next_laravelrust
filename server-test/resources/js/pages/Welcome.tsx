import { matches } from '../fleet/usePage';
import { Head, router, useForm } from '@inertiajs/react';
import { useEffect, useState, useRef } from 'react';
import {
    Activity,
    Search,
    X,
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
import { Datasets, type MapInspection } from '../fleet/Datasets';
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
const sectionGroups = [
    ['Работа на линии', ['Смена', 'Назначения', 'Маршруты', 'Расписания']],
    ['Обеспечение', ['Автопарк', 'Ремонт', 'Склад', 'Билеты', 'Расчёты']],
    ['Персонал', ['Сотрудники', 'Структура', 'Рабочее время']],
    ['Управление', ['Отчёты', 'Журнал', 'Пользователи', 'Мой профиль']],
] as const;

function SectionFinder({
    board,
    navigate,
    current,
}: {
    board: Board;
    navigate: (index: number) => void;
    current: number;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [query, search] = useState('');
    const [expanded, expand] = useState<string>('');
    function show(keyboard = false) {
        if (document.querySelector('dialog[open]')) return;
        search('');
        expand(sectionGroups.find(([, items]) => items.some((title) => title === pages[current][0]))?.[0] ?? '');
        const dialog = ref.current;
        if (!dialog) return;
        dialog.showModal();
        dialog.scrollTop = 0;
        if (keyboard || !window.matchMedia('(max-width: 760px)').matches) input.current?.focus();
    }
    useEffect(() => {
        function shortcut(e: KeyboardEvent) {
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK' && !document.querySelector('dialog[open]')) {
                e.preventDefault();
                show(true);
            }
        }
        window.addEventListener('keydown', shortcut);
        return () => window.removeEventListener('keydown', shortcut);
    }, [current]);
    const groups = sectionGroups
        .map(([label, items]) => ({
            label,
            indices: items
                .map((title) => pages.findIndex(([name]) => name === title))
                .filter((i) => i >= 0 && visible(board, i) && matches(query, pages[i][0], label)),
        }))
        .filter((group) => group.indices.length);
    function go(index: number) {
        ref.current?.close();
        navigate(index);
    }
    return (
        <>
            <button
                className="section-trigger"
                aria-haspopup="dialog"
                aria-keyshortcuts="Control+k Meta+k"
                onClick={() => show()}
            >
                <Search />
                Разделы<kbd>Ctrl K</kbd>
            </button>
            <dialog
                className="section-finder"
                ref={ref}
                aria-label="Разделы системы"
                onClick={(e) => {
                    if (e.target !== e.currentTarget) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (
                        e.clientX < rect.left ||
                        e.clientX > rect.right ||
                        e.clientY < rect.top ||
                        e.clientY > rect.bottom
                    )
                        e.currentTarget.close();
                }}
            >
                <div className="row between">
                    <h2>Разделы</h2>
                    <button className="icon" aria-label="Закрыть" onClick={() => ref.current?.close()}>
                        <X />
                    </button>
                </div>
                <input
                    ref={input}
                    aria-label="Поиск раздела"
                    placeholder="Поиск раздела"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && groups.length) {
                            e.preventDefault();
                            go(groups[0].indices[0]);
                        }
                    }}
                />
                {groups.map(({ label, indices }) => {
                    const open = !!query.trim() || expanded === label;
                    return (
                        <section key={label}>
                            {query.trim() ? (
                                <h3>{label}</h3>
                            ) : (
                                <h3>
                                    <button
                                        type="button"
                                        className="section-toggle"
                                        aria-expanded={open}
                                        aria-controls={'group-' + indices[0]}
                                        onClick={() => expand(open ? '' : label)}
                                    >
                                        {label}
                                        <ChevronDown />
                                    </button>
                                </h3>
                            )}
                            <div id={'group-' + indices[0]} className="menu-reveal" inert={!open}>
                                <div>
                                    {indices.map((i) => {
                                        const [name, Icon] = pages[i];
                                        return (
                                            <button
                                                key={i}
                                                aria-current={current === i ? 'page' : undefined}
                                                onClick={() => go(i)}
                                            >
                                                <Icon />
                                                {name}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </section>
                    );
                })}
                {!groups.length && <p role="status">Нет доступных разделов по запросу.</p>}
            </dialog>
        </>
    );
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
    const generation = useRef(0);
    const shiftsByPark = useRef(new Map<number, number>());
    const reads = useRef<AbortController | null>(null);
    function navigate(index: number) {
        setPage(index);
        window.scrollTo({ top: 0 });
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.shell main')?.focus({ preventScroll: true }));
    }
    const imports = useRef<AbortController | null>(null);
    const [context, setContext] = useState<{ generation: number; signal: AbortSignal }>();
    function logout() {
        generation.current++;
        reads.current?.abort();
        imports.current?.abort();
        edit(undefined);
        router.post('/logout');
    }
    async function load(id?: number, calculation?: number, mode: 'login' | 'pick' | 'enter' | 'refresh' = 'refresh') {
        const n = ++generation.current;
        reads.current?.abort();
        const controller = new AbortController();
        reads.current = controller;
        imports.current?.abort();
        edit(undefined);
        setLoading(true);
        setError('');
        if (mode !== 'refresh') {
            setBoard(undefined);
            setNotice('');
        }
        try {
            const shifts = await request<Shift[]>(api, undefined, controller.signal);
            if (generation.current !== n) return;
            setList(shifts);
            const current = id ?? (mode === 'login' && depotsFor(shifts).length === 1 ? shifts[0].id : undefined);
            if (current != null && !shifts.some((s) => s.id === current))
                throw Error('Смена недоступна. Выбери автопарк заново.');
            const next = current
                ? await request<Board>(
                      api + '/' + current + (calculation == null ? '' : '/calculations/' + calculation),
                      undefined,
                      controller.signal,
                  )
                : undefined;
            if (generation.current === n) {
                imports.current = new AbortController();
                setContext({ generation: n, signal: imports.current.signal });
                setBoard(next);
                if (next) shiftsByPark.current.set(next.depot_id, next.id);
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
            reads.current?.abort();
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
                depots={depots.map(
                    (d) =>
                        list.find((s) => s.depot_id === d.depot_id && s.id === shiftsByPark.current.get(d.depot_id)) ??
                        d,
                )}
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
                <div className="navigation-tools">
                    <Brand />
                    <SectionFinder board={b} navigate={navigate} current={page} />
                </div>
                <nav aria-label="Основные разделы">
                    {pages.map(
                        ([name, Icon], i) =>
                            visible(b, i) && (
                                <button
                                    key={name}
                                    data-group={name === 'Сотрудники' || name === 'Пользователи' ? true : undefined}
                                    aria-current={page === i ? 'page' : undefined}
                                    onClick={() => navigate(i)}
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
            <main tabIndex={-1} aria-busy={loading}>
                {loading && (
                    <div role="status" className="work-progress">
                        Обновление смены…
                    </div>
                )}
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
                {(Panel === Dispatch ||
                    Panel === Profile ||
                    Panel === Routes ||
                    Panel === Schedules ||
                    Panel === Catalog) && <MogilevData b={b} open={open} profile={Panel === Profile} />}
                <Panel
                    key={
                        Panel === Routes
                            ? [b.depot_id, b.id, b.date, b.role, b.office.permissions.join(',')].join(':')
                            : b.id
                    }
                    datasets={
                        can(b, 'catalog')
                            ? (onPreview: (value?: MapInspection) => void, layer?: 'stops' | 'routes' | 'matrix') => (
                                  <Datasets
                                      key={context?.generation}
                                      b={b}
                                      open={open}
                                      onPreview={onPreview}
                                      initialLayer={layer}
                                      importSignal={context?.signal}
                                  />
                              )
                            : undefined
                    }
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
