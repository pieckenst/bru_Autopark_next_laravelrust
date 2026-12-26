import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X, Plus, ChevronRight } from 'lucide-react';
import { UncertainSave, weekdayNames, type Command, type Field } from './model';
import { readGeography } from './Geography';
export type Editor = { title: string; command: Command; fields: Field[]; description?: string; key: string };
function PathInput({ field }: { field: Field }) {
    const [nodes, setNodes] = useState<number[]>([]);
    const options = field.options ?? [];
    const select = useRef<HTMLSelectElement>(null);
    const [selected, choose] = useState(Number(options[0]?.[0]));
    useEffect(() => {
        select.current?.setCustomValidity(
            !field.optional && nodes.length < 2 ? 'Включи в маршрут минимум две остановки.' : '',
        );
    }, [nodes, field.optional]);
    return (
        <div className="path">
            <input type="hidden" name={field.name} value={nodes.join(',')} />
            <div className="row">
                <select ref={select} onChange={(e) => choose(Number(e.target.value))} aria-label="Остановка">
                    {options.map(([id, n]) => (
                        <option key={id} value={id}>
                            {n}
                        </option>
                    ))}
                </select>
                <button
                    type="button"
                    disabled={!options.length || selected === nodes.at(-1)}
                    onClick={() => setNodes([...nodes, selected])}
                >
                    <Plus />
                    Включить
                </button>
            </div>
            <div className="row">
                {nodes.map((id, i) => (
                    <span key={i}>
                        {options.find((x) => x[0] === id)?.[1]}
                        {i + 1 < nodes.length && <ChevronRight />}
                    </span>
                ))}
                {nodes.length > 0 && (
                    <button type="button" onClick={() => setNodes(nodes.slice(0, -1))}>
                        Убрать последнюю
                    </button>
                )}
            </div>
        </div>
    );
}
function validNewPassword(value: string) {
    // Match Rust's chars().count(): count Unicode scalar values, not UTF-16 code units.
    let length = 0;
    for (const _ of value) length++;
    return length >= 10 && new TextEncoder().encode(value).length <= 72;
}
function control(f: Field, trip?: string) {
    const props = { name: f.name, required: !f.optional, defaultValue: f.value == null ? undefined : String(f.value) };
    if (f.kind === 'decimal') return <input {...props} type="number" step="any" />;
    if (f.kind === 'geometry') return <textarea {...props} rows={3} maxLength={100000} spellCheck={false} />;
    if (f.kind === 'path') return <PathInput field={f} />;
    if (f.options)
        return (
            <select key={f.optionsFor ? JSON.stringify([trip, f.options.map(([id]) => id)]) : f.name} {...props}>
                {f.optional && <option value="">Не выбрано</option>}
                {!f.optional && !f.options.length && <option value="">Нет доступных записей</option>}
                {f.options.map(([id, n]) => (
                    <option key={id} value={id}>
                        {n}
                    </option>
                ))}
            </select>
        );
    if (f.kind === 'password')
        return (
            <input
                {...props}
                type="password"
                autoComplete={f.name === 'current_password' ? 'current-password' : 'new-password'}
                onInput={(e) => {
                    const value = e.currentTarget.value;
                    e.currentTarget.setCustomValidity(
                        f.name !== 'current_password' && value && !validNewPassword(value)
                            ? 'Пароль должен содержать минимум 10 символов, максимум 72 байта.'
                            : '',
                    );
                }}
            />
        );
    if (f.kind === 'check') return <input type="checkbox" name={f.name} defaultChecked={!!f.value} />;
    if (f.kind === 'clock')
        return (
            <input
                {...props}
                placeholder="ЧЧ:ММ"
                pattern={
                    f.name === 'available' ? '([0-3]?[0-9]|4[0-7]):[0-5][0-9]' : '([0-3]?[0-9]|4[0-7]):[0-5][0-9]|48:00'
                }
                title={f.name === 'available' ? 'ЧЧ:ММ, 00:00–47:59' : 'ЧЧ:ММ, 00:00–48:00'}
            />
        );
    return <input {...props} type={f.kind ?? 'text'} min={f.kind === 'number' ? 0 : undefined} maxLength={200} />;
}
function value(f: Field, data: FormData) {
    const entry = data.get(f.name);
    const raw = typeof entry === 'string' ? entry.trim() : '';
    if (f.kind === 'check') return data.has(f.name);
    if (f.kind === 'weekdays') return data.getAll(f.name).reduce<number>((mask, day) => mask | Number(day), 0);
    if (f.kind === 'password') return entry;
    if (raw === '' && f.optional) return null;
    if (f.kind === 'path') return raw ? raw.split(',').map(Number) : [];
    if (f.kind === 'clock') {
        if (!raw) return null;
        const [h, m] = raw.split(':').map(Number);
        return h * 60 + m;
    }
    if (f.kind === 'number' || f.kind === 'decimal' || typeof f.options?.[0]?.[0] === 'number') return Number(raw);
    return raw;
}
export function Dialog({
    editor,
    close,
    save,
}: {
    editor: Editor;
    close: () => void;
    save: (cmd: Command, key: string) => Promise<void>;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [values, setValues] = useState<Record<string, string>>({});
    const fields = editor.fields.map((f) => (f.optionsFor ? { ...f, options: f.optionsFor(values) } : f));
    const [pending, setPending] = useState<Command | null>();
    const locked = busy || pending !== undefined;
    useEffect(() => {
        const el = ref.current;
        el?.showModal();
        el?.querySelector<HTMLElement>('fieldset :is(input:not([type=hidden]),select,textarea):enabled')?.focus();
        return () => el?.close();
    }, []);
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (busy || pending === null) return;
        const cmd = pending ?? { ...editor.command };
        if (!pending) {
            const data = new FormData(e.currentTarget);
            for (const f of fields) cmd[f.name] = value(f, data);
            if ('geo_source' in cmd) {
                try {
                    readGeography(cmd);
                } catch (err) {
                    setError((err as Error).message);
                    return;
                }
            }
            if (fields.some((f) => f.kind === 'weekdays' && !cmd[f.name])) {
                setError('Выбери хотя бы один день недели.');
                return;
            }
            if (cmd.type === 'network' && cmd.action === 'stop' && cmd.accessible != null)
                cmd.accessible = cmd.accessible === 'yes';
            if (typeof cmd.password === 'string' && !validNewPassword(cmd.password)) {
                setError('Пароль должен содержать минимум 10 символов, максимум 72 байта.');
                return;
            }
            if ('confirm' in cmd) {
                if (cmd.password !== cmd.confirm) {
                    setError('Пароли не совпадают');
                    return;
                }
                delete cmd.confirm;
            }
            if (cmd.type === 'calculate' && cmd.crew != null) {
                cmd.requested = { trip: cmd.trip, crew: cmd.crew };
                delete cmd.trip;
                delete cmd.crew;
            }
        }
        setBusy(true);
        setError('');
        try {
            await save(cmd, editor.key);
        } catch (err) {
            if (err instanceof UncertainSave) setPending(err.retryable ? (pending ?? cmd) : null);
            setError((err as Error).message);
            setBusy(false);
        }
    }
    return (
        <dialog
            ref={ref}
            aria-labelledby="modal-heading"
            onCancel={(e) => {
                e.preventDefault();
                if (!busy) close();
            }}
        >
            <form
                aria-busy={busy}
                aria-describedby={editor.description ? 'action-description' : undefined}
                onChange={(e) => {
                    const target = e.target;
                    if (
                        (target instanceof HTMLSelectElement || target instanceof HTMLInputElement) &&
                        target.name &&
                        target.type !== 'password'
                    )
                        setValues((v) => ({ ...v, [target.name]: target.value }));
                }}
                onSubmit={(e) => void submit(e)}
            >
                <div className="row between">
                    <h2 id="modal-heading">{editor.title}</h2>
                    <button className="icon" aria-label="Закрыть" type="button" disabled={busy} onClick={close}>
                        <X />
                    </button>
                </div>
                {editor.description && <p id="action-description">{editor.description}</p>}
                <fieldset disabled={locked} style={{ display: 'contents' }}>
                    {fields.map((f) =>
                        f.kind === 'weekdays' ? (
                            <fieldset key={f.name} className="weekdays">
                                <legend>{f.label}</legend>
                                <div className="row">
                                    {weekdayNames.map((day, i) => (
                                        <label key={day} className="toggle">
                                            <input
                                                type="checkbox"
                                                name={f.name}
                                                value={1 << i}
                                                defaultChecked={Boolean(Number(f.value) & (1 << i))}
                                            />
                                            {day}
                                        </label>
                                    ))}
                                </div>
                            </fieldset>
                        ) : (
                            <label key={f.name} className={f.kind === 'check' ? 'toggle' : ''}>
                                <span>
                                    {f.label}
                                    {f.optional && f.kind !== 'check' && <small> · необязательно</small>}
                                </span>
                                {control(f, values.trip)}
                            </label>
                        ),
                    )}
                </fieldset>
                {fields.some((f) => f.kind === 'password') && (
                    <small>Новый пароль — минимум 10 символов, максимум 72 байта.</small>
                )}
                {editor.fields.some((f) => f.kind === 'clock') && (
                    <small>Для следующего дня укажи 24:30 вместо 00:30.</small>
                )}
                {error && (
                    <p className="alert" role="alert">
                        {error}
                    </p>
                )}
                <div className="form-actions">
                    <button type="button" disabled={busy} onClick={close}>
                        Отмена
                    </button>
                    <button className="primary" disabled={busy || pending === null}>
                        {busy ? 'Сохранение…' : pending ? 'Повторить запрос' : 'Подтвердить'}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
