import { useState, type ReactNode } from 'react';

import { Search, X, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from 'lucide-react';

export function matches(query: string, ...values: unknown[]) {
    const normalize = (v: string) => v.toLocaleLowerCase('ru').replaceAll('ё', 'е');
    const text = normalize(values.join(' '));
    return normalize(query.trim())
        .split(/\s+/)
        .every((word) => text.includes(word));
}

export function RegistrySearch({ value, set, label }: { value: string; set: (v: string) => void; label: string }) {
    return (
        <div className="registry-search no-print">
            <Search aria-hidden />
            <input
                type="search"
                aria-label={label}
                placeholder={label}
                value={value}
                onChange={(e) => set(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Escape' && value) {
                        e.preventDefault();
                        e.stopPropagation();
                        set('');
                    }
                }}
            />
            {value && (
                <button
                    type="button"
                    className="icon"
                    aria-label={'Очистить · ' + label}
                    onClick={(e) => {
                        e.currentTarget.parentElement?.querySelector('input')?.focus();
                        set('');
                    }}
                >
                    <X />
                </button>
            )}
        </div>
    );
}

// Page after filtering so a search or CSV export still sees the entire directory.
export function usePage<T>(items: T[], filter: string, size = 30) {
    const [limit, resize] = useState(size);
    const [position, move] = useState({ filter, index: 0 });
    if (position.filter !== filter) move({ filter, index: 0 });
    const last = Math.max(0, Math.ceil(items.length / limit) - 1);
    const index = position.filter === filter ? Math.min(last, position.index) : 0;
    const start = index * limit;
    return {
        rows: items.slice(start, start + limit),
        reveal: (row: number) => {
            if (row >= 0 && row < items.length) move({ filter, index: Math.floor(row / limit) });
        },
        navigation: items.length > size && (
            <div className="row no-print pager">
                <label>
                    <span>Строк</span>
                    <select
                        value={limit}
                        onChange={(e) => {
                            resize(Number(e.target.value));
                            move({ filter, index: 0 });
                        }}
                    >
                        {[size, size * 2, size * 4].map((n) => (
                            <option key={n}>{n}</option>
                        ))}
                    </select>
                </label>
                <button
                    type="button"
                    disabled={!index}
                    aria-label="Первая страница"
                    onClick={() => move({ filter, index: 0 })}
                >
                    <ChevronFirst />
                </button>
                <button
                    type="button"
                    aria-label="Назад"
                    disabled={!index}
                    onClick={() => move({ filter, index: index - 1 })}
                >
                    <ChevronLeft />
                </button>
                <small aria-live="polite">
                    {start + 1}–{Math.min(start + limit, items.length)} из {items.length}
                </small>
                <button
                    type="button"
                    aria-label="Далее"
                    disabled={index === last}
                    onClick={() => move({ filter, index: index + 1 })}
                >
                    <ChevronRight />
                </button>
                <button
                    type="button"
                    disabled={index === last}
                    aria-label="Последняя страница"
                    onClick={() => move({ filter, index: last })}
                >
                    <ChevronLast />
                </button>
            </div>
        ),
    };
}

export function RegistryBar({
    label,
    query,
    search,
    pager,
    children,
}: {
    label: string;
    query: string;
    search: (value: string) => void;
    pager: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className="registry-container no-print">
            <div className="registry-bar no-print" role="group" aria-label={label + ' и управление'}>
                <RegistrySearch label={label} value={query} set={search} />
                {pager}
                <div className="button-group">{children}</div>
            </div>
        </div>
    );
}
