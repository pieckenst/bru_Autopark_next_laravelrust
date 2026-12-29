import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Search, X, type LucideIcon } from 'lucide-react';
import { ResponsiveButton } from './ResponsiveButton';
import { matches } from './Registry';

type FinderItem = {
    index: number;
    title: string;
    icon: LucideIcon;
};

type FinderGroup = {
    label: string;
    items: FinderItem[];
};

type Props = {
    groups: FinderGroup[];
    current: number;
    navigate: (index: number) => void;
};

export function SectionFinder({ groups, navigate, current }: Props) {
    const ref = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [query, search] = useState('');
    const [expanded, expand] = useState('');
    function show(keyboard = false) {
        if (document.querySelector('dialog[open]')) return;
        search('');
        expand(groups.find(({ items }) => items.some(({ index }) => index === current))?.label ?? '');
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
    }, [current, groups]);
    const visibleGroups = groups
        .map(({ label, items }) => ({
            label,
            items: items.filter(({ title }) => matches(query, title, label)),
        }))
        .filter((group) => group.items.length);
    function go(index: number) {
        ref.current?.close();
        navigate(index);
    }
    return (
        <>
            <ResponsiveButton
                className="section-trigger"
                label="Разделы"
                icon={<Search />}
                compactAtNarrow
                aria-haspopup="dialog"
                aria-keyshortcuts="Control+k Meta+k"
                onClick={() => show()}
                trailing={<kbd>Ctrl K</kbd>}
            />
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
                        if (e.key === 'Enter' && visibleGroups.length) {
                            e.preventDefault();
                            go(visibleGroups[0].items[0].index);
                        }
                    }}
                />
                {visibleGroups.map(({ label, items }) => {
                    const open = !!query.trim() || expanded === label;
                    const firstIndex = items[0].index;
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
                                        aria-controls={'group-' + firstIndex}
                                        onClick={() => expand(open ? '' : label)}
                                    >
                                        {label}
                                        <ChevronDown />
                                    </button>
                                </h3>
                            )}
                            <div id={'group-' + firstIndex} className="menu-reveal" inert={!open}>
                                <div>
                                    {items.map(({ index, title, icon: Icon }) => (
                                        <button
                                            key={index}
                                            aria-current={current === index ? 'page' : undefined}
                                            onClick={() => go(index)}
                                        >
                                            <Icon />
                                            {title}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </section>
                    );
                })}
                {!visibleGroups.length && <p role="status">Нет доступных разделов по запросу.</p>}
            </dialog>
        </>
    );
}
