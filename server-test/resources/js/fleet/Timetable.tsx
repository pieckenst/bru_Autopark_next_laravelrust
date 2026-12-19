import { usePage } from './usePage';
import { useState } from 'react';
import { Plus, CalendarDays } from 'lucide-react';
import {
    type Board,
    type Open,
    type Option,
    type TimetableTemplate,
    api,
    at,
    can,
    clock,
    date,
    field,
    num,
    pick,
    request,
    weekdaysLabel,
} from './model';

type CalendarBoard = Pick<Board, 'id' | 'revision' | 'date' | 'timetable' | 'role'> & {
    office: Pick<Board['office'], 'permissions'>;
};
type PreviewRow = {
    day: string;
    template_id: number;
    line_id: number;
    label: string;
    start_min: number;
    end_min: number;
    status: 'new' | 'existing' | 'conflict';
    conflict: string | null;
};
type Preview = {
    rows: PreviewRow[];
    revision: number;
    new: number;
    existing: number;
    conflicts: number;
    new_shifts: number;
};
export function templateForm(b: Pick<Board, 'date'>, open: Open, options: Option[], t?: TimetableTemplate) {
    open(
        t ? 'Изменить шаблон' : 'Новый шаблон',
        { type: 'timetable_template', template: t?.id ?? null },
        [
            field('label', 'Обозначение рейса', t?.label),
            pick('line', 'Маршрут и вариант', options, t?.line_id),
            at('start', 'Отправление', t?.start_min),
            at('end', 'Прибытие', t?.end_min),
            num('demand', 'Минимум мест', t?.demand),
            num('fare', 'Тариф, коп.', t?.fare ?? 100),
            { name: 'first', label: 'Действует с', kind: 'date', value: t?.first_date ?? b.date },
            {
                name: 'last',
                label: 'Действует по (включительно)',
                kind: 'date',
                optional: true,
                value: t?.last_date ?? '',
            },
            { name: 'weekdays', label: 'Дни движения', kind: 'weekdays', value: t?.weekdays ?? 31 },
        ],
        'Изменение шаблона не меняет уже сформированные рейсы.',
    );
}
function seriesForm(b: Pick<Board, 'date'>, open: Open, options: Option[]) {
    open(
        'Интервальный ряд',
        { type: 'timetable_series' },
        [
            field('label', 'Обозначение ряда'),
            pick('line', 'Маршрут и вариант', options),
            at('start', 'Первое отправление'),
            at('last_start', 'Последнее допустимое отправление'),
            num('duration', 'Время в пути, мин'),
            num('headway', 'Интервал движения, мин'),
            num('demand', 'Минимум мест'),
            num('fare', 'Тариф, коп.', 100),
            { name: 'first', label: 'Действует с', kind: 'date', value: b.date },
            { name: 'last', label: 'Действует по (включительно)', kind: 'date', optional: true },
            { name: 'weekdays', label: 'Дни движения', kind: 'weekdays', value: 31 },
        ],
        'Создаст отдельный шаблон каждого отправления (не более 250), обозначение будет дополнено временем. Ряды для часов пик и межпика задаются отдельно.',
    );
}
function exceptionForm(open: Open, t: TimetableTemplate, day: string, mode = 'exclude') {
    open(
        'Календарное исключение',
        { type: 'timetable_exception', template: t.id },
        [
            { name: 'date', label: 'Эксплуатационные сутки', kind: 'date', value: day },
            pick(
                'mode',
                'Движение',
                [
                    ['exclude', 'Исключить дату'],
                    ['include', 'Включить дату'],
                    ['normal', 'По дням недели'],
                ],
                mode,
            ),
        ],
        'Исключение применяется при формировании новых рейсов, не отменяет существующие.',
    );
}
export function Timetable({ b, open, options }: { b: CalendarBoard; open: Open; options: Option[] }) {
    const edit = can(b, 'dispatcher');
    const [query, setQuery] = useState('');
    const [archived, showArchived] = useState(false);
    const [first, setFirst] = useState(b.date);
    const [last, setLast] = useState(b.date);
    const [result, setResult] = useState<Preview>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [page, setPage] = useState(0);
    const [direction, setDirection] = useState('');
    const [conflictsOnly, setConflictsOnly] = useState(false);
    const previewRows = result?.rows.filter((r) => !conflictsOnly || r.status === 'conflict') ?? [];
    const current = result?.revision === b.revision;
    const label = (id: number) => options.find(([key]) => key === id)?.[1] ?? '—';
    const filtered = b.timetable.filter(
        (t) =>
            (t.active || archived) &&
            (t.label + ' ' + label(t.line_id)).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')),
    );
    const templates = usePage(filtered, query + String(archived), 50);
    function clear() {
        setResult(undefined);
        setError('');
        setPage(0);
        setConflictsOnly(false);
    }
    async function preview() {
        setBusy(true);
        clear();
        try {
            setResult(
                await request<Preview>(
                    api +
                        '/' +
                        b.id +
                        '/timetable/' +
                        encodeURIComponent(first) +
                        '/' +
                        encodeURIComponent(last) +
                        (direction ? '?line=' + encodeURIComponent(direction) : ''),
                ),
            );
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    }
    const size = 100;
    return (
        <>
            <section className="panel">
                <div className="row between">
                    <h2>Календарь движения</h2>
                    <div className="row">
                        <input
                            type="search"
                            aria-label="Поиск шаблона"
                            placeholder="Рейс или маршрут"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                        <label className="toggle">
                            <input
                                type="checkbox"
                                checked={archived}
                                onChange={(e) => showArchived(e.target.checked)}
                            />{' '}
                            Архив
                        </label>
                        {edit && (
                            <button disabled={!options.length} onClick={() => seriesForm(b, open, options)}>
                                <Plus /> Интервальный ряд
                            </button>
                        )}
                        {edit && (
                            <button
                                className="primary"
                                disabled={!options.length}
                                onClick={() => templateForm(b, open, options)}
                            >
                                <Plus /> Шаблон
                            </button>
                        )}
                    </div>
                </div>
                {templates.navigation}
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Рейс / направление</th>
                                <th>Отправление — прибытие</th>
                                <th>Дни движения</th>
                                <th>Период действия</th>
                                <th>Исключения</th>
                                {edit && <th>Операции</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {templates.rows.map((t) => (
                                <tr key={t.id}>
                                    <td data-label="Рейс">
                                        <b>{t.label}</b>
                                        <small>{label(t.line_id)}</small>
                                        {!t.active && <span className="badge">Архив</span>}
                                    </td>
                                    <td data-label="Время">
                                        {clock(t.start_min)} — {clock(t.end_min)}
                                        <small>
                                            {t.demand} мест · {t.fare} коп.
                                        </small>
                                    </td>
                                    <td data-label="Дни">{weekdaysLabel(t.weekdays)}</td>
                                    <td data-label="Период">
                                        {t.periods?.length
                                            ? t.periods.map((p) => date(p.starts) + ' — ' + date(p.ends)).join(', ')
                                            : date(t.first_date) +
                                              ' — ' +
                                              (t.last_date ? date(t.last_date) : 'без окончания')}
                                    </td>
                                    <td data-label="Исключения">
                                        {t.exceptions.length ? (
                                            <details>
                                                <summary>{t.exceptions.length}</summary>
                                                {t.exceptions.map((e) => (
                                                    <div key={e.date} className="row">
                                                        <small>
                                                            {date(e.date)} · {e.included ? 'Включён' : 'Исключён'}
                                                        </small>
                                                        {edit && !t.geo_set && (
                                                            <button
                                                                onClick={() =>
                                                                    exceptionForm(
                                                                        open,
                                                                        t,
                                                                        e.date,
                                                                        e.included ? 'include' : 'exclude',
                                                                    )
                                                                }
                                                            >
                                                                Изменить
                                                            </button>
                                                        )}
                                                    </div>
                                                ))}
                                            </details>
                                        ) : (
                                            '—'
                                        )}
                                    </td>
                                    {edit &&
                                        (t.geo_set ? (
                                            <td data-label="Операции">Набор №{t.geo_set}</td>
                                        ) : (
                                            <td data-label="Операции">
                                                <div className="row">
                                                    <button onClick={() => templateForm(b, open, options, t)}>
                                                        Изменить
                                                    </button>
                                                    <button onClick={() => exceptionForm(open, t, b.date)}>
                                                        Исключение
                                                    </button>
                                                    <button
                                                        onClick={() =>
                                                            open(
                                                                t.active ? 'Архивировать шаблон' : 'Возобновить шаблон',
                                                                {
                                                                    type: 'timetable_active',
                                                                    template: t.id,
                                                                    active: !t.active,
                                                                },
                                                                [],
                                                                t.label + '. Сформированные рейсы сохранятся.',
                                                            )
                                                        }
                                                    >
                                                        {t.active ? 'Архивировать' : 'Возобновить'}
                                                    </button>
                                                </div>
                                            </td>
                                        ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {!filtered.length && <p>Нет шаблонов по выбранным условиям.</p>}
            </section>
            {edit && (
                <section className="panel">
                    <div className="row between">
                        <h2>Формирование расписания на период</h2>
                        <div className="row no-print">
                            <select
                                aria-label="Направление для формирования"
                                value={direction}
                                disabled={busy}
                                onChange={(e) => {
                                    setDirection(e.target.value);
                                    clear();
                                }}
                            >
                                <option value="">Все направления</option>
                                {options.map(([id, name]) => (
                                    <option key={id} value={id}>
                                        {name}
                                    </option>
                                ))}
                            </select>
                            <label>
                                С{' '}
                                <input
                                    type="date"
                                    aria-label="Начало периода"
                                    value={first}
                                    disabled={busy}
                                    onChange={(e) => {
                                        setFirst(e.target.value);
                                        clear();
                                    }}
                                />
                            </label>
                            <label>
                                По{' '}
                                <input
                                    type="date"
                                    aria-label="Конец периода"
                                    value={last}
                                    disabled={busy}
                                    onChange={(e) => {
                                        setLast(e.target.value);
                                        clear();
                                    }}
                                />
                            </label>
                            <button disabled={busy || !first || !last || first > last} onClick={() => void preview()}>
                                <CalendarDays /> {busy ? 'Проверка…' : 'Предпросмотр'}
                            </button>
                        </div>
                    </div>
                    <p>
                        Действующие шаблоны выбранных направлений, до 31 суток и 5000 рейсов за один запуск. Недостающие
                        смены создаются без экипажей; существующие рейсы, продажи и назначения не изменяются.
                    </p>
                    {error && (
                        <p role="alert" className="alert">
                            {error}
                        </p>
                    )}
                    {result && (
                        <>
                            <div className="row between">
                                <div className="row">
                                    <span className="badge green">Новых: {result.new}</span>
                                    <span className="badge">Существующих: {result.existing}</span>
                                    <span className={result.conflicts ? 'badge warn' : 'badge'}>
                                        Конфликтов: {result.conflicts}
                                    </span>
                                    <span className="badge">Новых смен: {result.new_shifts}</span>
                                </div>
                                <button
                                    className="primary"
                                    disabled={!current || !result.new || !!result.conflicts || busy}
                                    onClick={() =>
                                        open(
                                            'Сформировать расписание',
                                            {
                                                type: 'timetable_generate',
                                                first,
                                                last,
                                                line: direction ? Number(direction) : null,
                                            },
                                            [],
                                            date(first) +
                                                ' — ' +
                                                date(last) +
                                                '. Новых рейсов: ' +
                                                result.new +
                                                '. Новых смен: ' +
                                                result.new_shifts +
                                                '. Существующие рейсы не изменятся.',
                                        )
                                    }
                                >
                                    Сформировать
                                </button>
                            </div>
                            {!current && (
                                <p className="alert">
                                    Данные изменились. Обнови смену при необходимости и повтори предпросмотр.
                                </p>
                            )}
                            {!!result.conflicts && (
                                <p className="alert">
                                    Устрани конфликты перед формированием. Пакет сохраняется целиком.
                                </p>
                            )}
                            {!!result.conflicts && (
                                <label className="toggle no-print">
                                    <input
                                        type="checkbox"
                                        checked={conflictsOnly}
                                        onChange={(e) => {
                                            setConflictsOnly(e.target.checked);
                                            setPage(0);
                                        }}
                                    />
                                    Только конфликты
                                </label>
                            )}
                            <div className="scroll">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Дата</th>
                                            <th>Рейс</th>
                                            <th>Направление</th>
                                            <th>Время</th>
                                            <th>Результат проверки</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {previewRows.slice(page * size, (page + 1) * size).map((r) => (
                                            <tr key={r.day + '-' + r.template_id}>
                                                <td data-label="Дата">{date(r.day)}</td>
                                                <td data-label="Рейс">{r.label}</td>
                                                <td data-label="Направление">{label(r.line_id)}</td>
                                                <td data-label="Время">
                                                    {clock(r.start_min)} — {clock(r.end_min)}
                                                </td>
                                                <td data-label="Результат">
                                                    <span
                                                        className={
                                                            r.status === 'conflict'
                                                                ? 'badge warn'
                                                                : r.status === 'new'
                                                                  ? 'badge green'
                                                                  : 'badge'
                                                        }
                                                    >
                                                        {r.status === 'conflict'
                                                            ? r.conflict
                                                            : r.status === 'new'
                                                              ? 'Будет создан'
                                                              : 'Уже существует'}
                                                    </span>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {!result.rows.length && <p>На указанные даты нет действующих шаблонов.</p>}
                            {previewRows.length > size && (
                                <div className="row end no-print">
                                    <button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                                        Назад
                                    </button>
                                    <small>
                                        {page + 1} / {Math.ceil(previewRows.length / size)}
                                    </small>
                                    <button
                                        disabled={(page + 1) * size >= previewRows.length}
                                        onClick={() => setPage((p) => p + 1)}
                                    >
                                        Далее
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </section>
            )}
        </>
    );
}
