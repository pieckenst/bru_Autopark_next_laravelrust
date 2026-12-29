import type { ReactNode } from 'react';
import { RegistrySearch } from './Registry';

export function Tabs({ items, selected, change }: { items: string[]; selected: string; change: (n: string) => void }) {
    return (
        <div className="subtabs no-print">
            {items.map((item) => (
                <button key={item} aria-pressed={item === selected} onClick={() => change(item)}>
                    {item}
                </button>
            ))}
        </div>
    );
}

export function Status({ issue, ok = 'Допущен' }: { issue: string | null; ok?: string }) {
    return <span className={issue ? 'badge warn' : 'badge green'}>{issue ?? ok}</span>;
}

export function Grid({
    head,
    rows,
    empty = 'Записей пока нет.',
}: {
    head: string[];
    rows: ReactNode[][];
    empty?: string;
}) {
    if (!rows.length) return <p>{empty}</p>;
    return (
        <div className="scroll">
            <table>
                <thead>
                    <tr>
                        {head.map((heading) => (
                            <th key={heading}>{heading}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, i) => (
                        <tr key={i}>
                            {row.map((value, j) => (
                                <td key={head[j]} data-label={head[j]}>
                                    {value}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function Search({
    label = 'Поиск',
    value,
    set,
}: {
    label?: string;
    value: string;
    set: (value: string) => void;
}) {
    return <RegistrySearch label={label} value={value} set={set} />;
}
