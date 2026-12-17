import { useState } from 'react';

// Page after filtering so a search or CSV export still sees the entire directory.
export function usePage<T>(items: T[], filter: string, size = 30) {
    const [position, move] = useState({ filter, index: 0 });
    if (position.filter !== filter) move({ filter, index: 0 });
    const last = Math.max(0, Math.ceil(items.length / size) - 1);
    const index = position.filter === filter ? Math.min(last, position.index) : 0;
    const start = index * size;
    return {
        rows: items.slice(start, start + size),
        navigation: last > 0 && (
            <div className="row no-print">
                <button type="button" disabled={!index} onClick={() => move({ filter, index: index - 1 })}>
                    Назад
                </button>
                <small aria-live="polite">
                    {start + 1}–{Math.min(start + size, items.length)} из {items.length}
                </small>
                <button type="button" disabled={index === last} onClick={() => move({ filter, index: index + 1 })}>
                    Далее
                </button>
            </div>
        ),
    };
}
