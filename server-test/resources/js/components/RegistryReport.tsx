import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import { RegistryBar, matches, usePage } from './Registry';
import { Grid } from './Controls';
import { ResponsiveButton } from './ResponsiveButton';
import { download } from './csv';
import { type Board, date } from '../fleet/model';

export function Register({
    b,
    title,
    head,
    rows,
    note,
}: {
    b: Board;
    title: string;
    head: string[];
    rows: (string | number)[][];
    note?: string;
}) {
    const [search, setSearch] = useState('');
    const filtered = rows.filter((row) => matches(search, ...row));
    const page = usePage(filtered, JSON.stringify([title, search]));
    const [printing, setPrinting] = useState(false);
    useEffect(() => {
        const before = () => flushSync(() => setPrinting(true));
        const after = () => setPrinting(false);
        window.addEventListener('beforeprint', before);
        window.addEventListener('afterprint', after);
        return () => {
            window.removeEventListener('beforeprint', before);
            window.removeEventListener('afterprint', after);
        };
    }, []);
    const meta = b.depot + ' · ' + date(b.date) + ' · ' + filtered.length + ' строк';
    return (
        <section className="panel report">
            <div className="row between">
                <div>
                    <h2>{title}</h2>
                    <small>{meta}</small>
                </div>
            </div>
            <RegistryBar label="Поиск" query={search} search={setSearch} pager={page.navigation}>
                <ResponsiveButton
                    label="CSV"
                    icon={<Download />}
                    compactAtNarrow
                    onClick={() =>
                        download([[title, meta], head, ...filtered, ...(note ? [[note]] : [])], title + '-' + b.date)
                    }
                />
                <ResponsiveButton
                    label="Печать / PDF"
                    icon={<Printer />}
                    compactAtNarrow
                    onClick={() => window.print()}
                />
            </RegistryBar>
            <Grid head={head} rows={printing ? filtered : page.rows} />
            {note && <p>{note}</p>}
        </section>
    );
}
