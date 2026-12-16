import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X, Plus, ChevronRight } from 'lucide-react';
import type { Command, Field } from './model';
export type Editor = { title: string; command: Command; fields: Field[]; description?: string; key: string };
function PathInput({ field }: { field: Field }) {
    const [nodes, setNodes] = useState<number[]>([]);
    const options = field.options ?? [];
    const select = useRef<HTMLSelectElement>(null);
    return (
        <div className="path">
            <input type="hidden" name={field.name} value={nodes.join(',')} />
            <div className="row">
                <select ref={select} aria-label="Остановка">
                    {options.map(([id, n]) => (
                        <option key={id} value={id}>
                            {n}
                        </option>
                    ))}
                </select>
                <button
                    type="button"
                    disabled={!options.length}
                    onClick={() => setNodes([...nodes, Number(select.current?.value)])}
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
function control(f: Field) {
    const props = { name: f.name, required: !f.optional, defaultValue: f.value == null ? undefined : String(f.value) };
    if (f.kind === 'path') return <PathInput field={f} />;
    if (f.options)
        return (
            <select {...props}>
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
                minLength={f.name === 'current_password' ? 1 : 10}
                maxLength={200}
            />
        );
    if (f.kind === 'check') return <input type="checkbox" name={f.name} defaultChecked={!!f.value} />;
    if (f.kind === 'clock')
        return (
            <input
                {...props}
                placeholder="ЧЧ:ММ"
                pattern="([0-3]?[0-9]|4[0-7]):[0-5][0-9]|48:00"
                title="ЧЧ:ММ, после полуночи — 24:00 и далее"
            />
        );
    return <input {...props} type={f.kind ?? 'text'} min={f.kind === 'number' ? 0 : undefined} maxLength={200} />;
}
function value(f: Field, data: FormData) {
    const entry = data.get(f.name);
    const raw = typeof entry === 'string' ? entry.trim() : '';
    if (f.kind === 'check') return data.has(f.name);
    if (f.kind === 'password') return entry;
    if (raw === '' && f.optional) return null;
    if (f.kind === 'path') return raw ? raw.split(',').map(Number) : [];
    if (f.kind === 'clock') {
        if (!raw) return null;
        const [h, m] = raw.split(':').map(Number);
        return h * 60 + m;
    }
    if (f.kind === 'number' || typeof f.options?.[0]?.[0] === 'number') return Number(raw);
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
    useEffect(() => {
        const el = ref.current;
        el?.showModal();
        return () => el?.close();
    }, []);
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (busy) return;
        const data = new FormData(e.currentTarget),
            cmd = { ...editor.command };
        for (const f of editor.fields) cmd[f.name] = value(f, data);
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
        setBusy(true);
        setError('');
        try {
            await save(cmd, editor.key);
        } catch (err) {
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
            <form onSubmit={(e) => void submit(e)}>
                <div className="row between">
                    <h2 id="modal-heading">{editor.title}</h2>
                    <button className="icon" aria-label="Закрыть" type="button" disabled={busy} onClick={close}>
                        <X />
                    </button>
                </div>
                {editor.description && <p>{editor.description}</p>}
                {editor.fields.map((f) => (
                    <label key={f.name} className={f.kind === 'check' ? 'toggle' : ''}>
                        {f.label}
                        {control(f)}
                    </label>
                ))}
                {editor.fields.some((f) => f.kind === 'clock') && (
                    <small>Для следующего дня укажи 24:30 вместо 00:30.</small>
                )}
                {error && (
                    <p className="alert" role="alert">
                        {error}
                    </p>
                )}
                <div className="row end">
                    <button type="button" disabled={busy} onClick={close}>
                        Отмена
                    </button>
                    <button className="primary" disabled={busy}>
                        {busy ? 'Сохранение…' : 'Подтвердить'}
                    </button>
                </div>
            </form>
        </dialog>
    );
}
