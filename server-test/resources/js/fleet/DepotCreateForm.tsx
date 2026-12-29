import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { request, type Shift } from './model';

const presets = [
    ['empty', 'Пустой парк', 'Только первая смена, базовые подразделения и должности. Маршруты можно добавить позже.'],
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
] as const;

type Props = {
    admin: Shift;
    loading: boolean;
    cancel: () => void;
    select: (id: number) => void;
};

export function DepotCreateForm({ admin, loading, cancel, select }: Props) {
    const [name, rename] = useState('');
    const [preset, choose] = useState<(typeof presets)[number][0]>('empty');
    const [saving, save] = useState(false);
    const [failure, warn] = useState('');
    const busy = loading || saving;

    async function submit() {
        const title = name.trim();
        if (busy || !title) return;
        save(true);
        warn('');
        try {
            const result = await request<{ id: number }>('/api/v1/depots', {
                source: admin.depot_id,
                name: title,
                preset,
            });
            select(result.id);
        } catch (e) {
            warn((e as Error).message);
        } finally {
            save(false);
        }
    }

    return (
        <form
            onSubmit={(event) => {
                event.preventDefault();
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
                    onChange={(event) => rename(event.target.value)}
                />
            </label>
            <fieldset disabled={busy}>
                <legend>Начальные данные</legend>
                {presets.map(([value, label, description]) => (
                    <label key={value} className="preset">
                        <input
                            type="radio"
                            name="preset"
                            checked={preset === value}
                            value={value}
                            onChange={() => choose(value)}
                        />
                        <span>
                            <b>{label}</b>
                            <small>{description}</small>
                        </span>
                    </label>
                ))}
            </fieldset>
            <p>У нового парка будет отдельная смена. Доступ получишь только ты. Данные остальных парков сохранятся.</p>
            {failure && (
                <p role="alert" className="alert">
                    {failure}
                </p>
            )}
            <div className="row end form-actions">
                <button type="button" disabled={busy} onClick={cancel}>
                    Отмена
                </button>
                <button className="primary" disabled={busy || !name.trim()}>
                    {saving ? 'Создание…' : 'Создать и открыть'}
                    <ArrowRight />
                </button>
            </div>
        </form>
    );
}
