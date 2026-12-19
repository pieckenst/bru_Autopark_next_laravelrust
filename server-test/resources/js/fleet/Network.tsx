import { usePage } from './usePage';
import { sourceFields, sourceLabel } from './Geography';
import { distanceLabel, estimatedLines } from './mileage';
import { Imports, Editions, TripPath, stopForm } from './RouteData';
import { useState } from 'react';
import { Plus, Search, Printer } from 'lucide-react';
import { Timetable } from './Timetable';
import { type Board, type Open, at, bus, can, clock, date, field, num, pick, status, stop } from './model';

type NetworkBoard = Pick<Board, 'lines' | 'stops' | 'transfers' | 'role'> &
    Partial<Pick<Board, 'date' | 'network' | 'depot_id' | 'mogilev_populated'>> & {
        office: Pick<Board['office'], 'permissions'>;
    };
type ScheduleBoard = NetworkBoard & Pick<Board, 'id' | 'revision' | 'date' | 'depot' | 'trips' | 'crews' | 'timetable'>;
type Variant = Board['lines'][number];

function quantity(n: number, forms: [string, string, string]) {
    const mod = n % 100;
    return n + ' ' + forms[mod >= 11 && mod <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2];
}

function direction(b: Pick<Board, 'stops'>, l: Variant) {
    return stop(b, l.path[0]) + ' → ' + stop(b, l.path[l.path.length - 1]);
}

function variantLabel(b: Pick<Board, 'stops'>, l: Variant, fullPath = false) {
    const path = fullPath ? l.path.map((id) => stop(b, id)).join(' → ') : direction(b, l);
    return '№' + l.code + ' · вариант ' + l.variant + ' · ' + path;
}

export function orderedVariants(lines: Board['lines']) {
    return [...lines].sort(
        (a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true }) || a.variant - b.variant || a.id - b.id,
    );
}

export function scheduledTrips(trips: Board['trips'], line: number) {
    return trips
        .filter((t) => t.line_id === line)
        .sort((a, b) => a.start_min - b.start_min || a.end_min - b.end_min || a.id - b.id);
}

export function addTrip(b: Pick<Board, 'lines' | 'stops'>, open: Open, selected?: number) {
    open('Добавить рейс', { type: 'trip' }, [
        field('label', 'Обозначение'),
        pick(
            'line',
            'Маршрут и вариант',
            orderedVariants(b.lines).map((l) => [l.id, variantLabel(b, l, true)]),
            selected,
        ),
        at('start', 'Начало'),
        at('end', 'Окончание'),
        num('demand', 'Минимум мест'),
        num('fare', 'Тариф, коп.', 100),
    ]);
}

export function Routes({ b, open }: { b: NetworkBoard; open: Open }) {
    const [query, setQuery] = useState('');
    const [source, showSource] = useState(!b.lines.length && Boolean(b.network?.batches.length));
    const [current, select] = useState<number>();
    const focused = b.lines.find((l) => l.id === current);
    const [stopQuery, setStopQuery] = useState('');
    const estimates = estimatedLines(b);
    const edit = can(b, 'catalog');
    const stops = b.stops.map((s): [number, string] => [s.id, s.name]);
    const lines = orderedVariants(b.lines);
    const filtered = lines.filter((l) =>
        [l.code, '№' + l.code, direction(b, l), ...l.path.map((id) => stop(b, id))]
            .join(' ')
            .toLocaleLowerCase('ru')
            .includes(query.trim().toLocaleLowerCase('ru')),
    );
    const filteredStops = [...b.stops]
        .sort((a, c) => a.name.localeCompare(c.name, 'ru'))
        .filter((s) =>
            [s.name, s.code, s.address]
                .join(' ')
                .toLocaleLowerCase('ru')
                .includes(stopQuery.trim().toLocaleLowerCase('ru')),
        );
    const directions = usePage(filtered, query, 12);
    const stationPage = usePage(filteredStops, stopQuery, 12);
    const [roadQuery, findRoad] = useState('');
    const roads = b.transfers.filter((x) =>
        [stop(b, x.origin), stop(b, x.destination), sourceLabel(x.provenance)]
            .join(' ')
            .toLowerCase()
            .includes(roadQuery.trim().toLowerCase()),
    );
    const transfers = usePage(roads, roadQuery, 12);
    return (
        <>
            <div className="row between heading">
                <h1>Маршруты</h1>
                {edit && (
                    <button
                        className="primary"
                        onClick={() =>
                            open(
                                'Направление',
                                { type: 'line' },
                                [
                                    field('code', 'Номер маршрута'),
                                    { kind: 'path', name: 'path', label: 'Остановки по порядку', options: stops },
                                    num('meters', 'Протяжённость, м'),
                                ],
                                'Повторный номер создаст следующий вариант маршрута.',
                            )
                        }
                        disabled={stops.length < 2}
                    >
                        <Plus /> Направление
                    </button>
                )}
            </div>
            <div className="subtabs no-print">
                <button aria-pressed={!source} onClick={() => showSource(false)}>
                    Реестр
                </button>
                <button aria-pressed={source} onClick={() => showSource(true)}>
                    Могилёв · источники и импорт
                </button>
            </div>
            {source ? (
                <Imports b={b} open={open} />
            ) : (
                <>
                    {focused && <Editions key={focused.id} b={b} open={open} line={focused} />}
                    <section className="panel">
                        <div className="row between">
                            <h2>Реестр маршрутов и направлений</h2>
                            {directions.navigation}
                            <label className="search">
                                <Search />
                                <input
                                    aria-label="Поиск маршрута"
                                    placeholder="Номер или остановка"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                />
                            </label>
                        </div>
                        <p>
                            {quantity(new Set(lines.map((l) => l.code)).size, ['маршрут', 'маршрута', 'маршрутов'])} ·{' '}
                            {quantity(lines.length, ['направление', 'направления', 'направлений'])} ·{' '}
                            {quantity(b.stops.length, ['остановка', 'остановки', 'остановок'])}
                        </p>
                        <div className="scroll">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Маршрут</th>
                                        <th>Вариант</th>
                                        <th>Направление и остановки</th>
                                        <th>Расстояние</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {directions.rows.map((l) => (
                                        <tr key={l.id}>
                                            <td data-label="Маршрут">
                                                <b>№{l.code}</b>
                                            </td>
                                            <td data-label="Вариант">
                                                {l.variant}{' '}
                                                <button onClick={() => select(current === l.id ? undefined : l.id)}>
                                                    {current === l.id ? 'Закрыть' : 'Версии и объезды'}
                                                </button>
                                            </td>
                                            <td data-label="Направление">
                                                <b>{direction(b, l)}</b>
                                                <details className="route-stops">
                                                    <summary>
                                                        {quantity(l.path.length, [
                                                            'остановка',
                                                            'остановки',
                                                            'остановок',
                                                        ])}
                                                    </summary>
                                                    <ol>
                                                        {l.path.map((id, index) => (
                                                            <li key={index}>{stop(b, id)}</li>
                                                        ))}
                                                    </ol>
                                                </details>
                                            </td>
                                            <td data-label="Расстояние">
                                                {distanceLabel(l.meters, estimates.has(l.id))}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!filtered.length && (
                            <p>
                                {lines.length ? 'По запросу маршруты не найдены.' : 'Маршруты ещё не внесены в реестр.'}
                            </p>
                        )}
                    </section>
                    <section className="panel">
                        <div className="row between">
                            <h2>Справочник остановок</h2>
                            {stationPage.navigation}
                            <div className="row">
                                <label className="search">
                                    <Search />
                                    <input
                                        aria-label="Поиск остановки"
                                        placeholder="Название остановки"
                                        value={stopQuery}
                                        onChange={(e) => setStopQuery(e.target.value)}
                                    />
                                </label>
                                {edit && (
                                    <button
                                        onClick={() =>
                                            open('Новая остановка', { type: 'stop' }, [field('name', 'Название')])
                                        }
                                    >
                                        <Plus /> Остановка
                                    </button>
                                )}
                            </div>
                        </div>
                        <div className="scroll">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Остановка</th>
                                        <th>Маршруты</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {stationPage.rows.map((s) => (
                                        <tr key={s.id}>
                                            <td data-label="Остановка">
                                                <b>{s.name}</b>
                                                <small>
                                                    {[
                                                        s.code,
                                                        s.address,
                                                        s.zone,
                                                        s.accessible == null
                                                            ? null
                                                            : s.accessible
                                                              ? 'Доступна'
                                                              : 'Нет безбарьерной посадки',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </small>
                                                {s.latitude != null && s.longitude != null && (
                                                    <a
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        href={
                                                            'https://www.openstreetmap.org/?mlat=' +
                                                            s.latitude +
                                                            '&mlon=' +
                                                            s.longitude +
                                                            '#map=17/' +
                                                            s.latitude +
                                                            '/' +
                                                            s.longitude
                                                        }
                                                    >
                                                        {s.latitude}, {s.longitude}
                                                    </a>
                                                )}
                                                <small>
                                                    {s.latitude == null
                                                        ? s.platforms?.length
                                                            ? 'Координаты платформ'
                                                            : 'Нет координат'
                                                        : sourceLabel(s.provenance)}
                                                </small>
                                                {s.platforms?.map((p) => (
                                                    <small key={p.key}>
                                                        {p.key} · {p.direction} · {p.coordinates[1]}, {p.coordinates[0]}{' '}
                                                        · набор №{p.dataset} ·{' '}
                                                        {p.quality === 'verified' ? 'Проверено' : 'Оценка'}
                                                    </small>
                                                ))}
                                                {edit && <button onClick={() => stopForm(s, open)}>Реквизиты</button>}
                                            </td>
                                            <td data-label="Маршруты">
                                                {[
                                                    ...new Set(
                                                        lines
                                                            .filter((l) => l.path.includes(s.id))
                                                            .map((l) => '№' + l.code),
                                                    ),
                                                ].join(', ') || '—'}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!filteredStops.length && (
                            <p>
                                {b.stops.length
                                    ? 'По запросу остановки не найдены.'
                                    : 'Остановки ещё не внесены в справочник.'}
                            </p>
                        )}
                    </section>
                    <section className="panel road-register">
                        <div className="row between">
                            <h2>Переезды между остановками</h2>
                            {transfers.navigation}
                            <label className="search">
                                <Search />
                                <input
                                    aria-label="Поиск переезда"
                                    placeholder="Остановка или источник"
                                    value={roadQuery}
                                    onChange={(e) => findRoad(e.target.value)}
                                />
                            </label>
                            {edit && (
                                <button
                                    onClick={() =>
                                        open(
                                            'Дорожный переезд',
                                            { type: 'transfer' },
                                            [
                                                pick('origin', 'Откуда', stops),
                                                pick('destination', 'Куда', stops, stops[1]?.[0]),
                                                num('minutes', 'Время, мин'),
                                                num('meters', 'Расстояние, м'),
                                                ...sourceFields(true),
                                            ],
                                            'Новая версия действует с даты выбранной смены до следующей версии. Обратный путь задаётся отдельно. Проверяй проезд автобуса по направлению.',
                                        )
                                    }
                                    disabled={stops.length < 2}
                                >
                                    <Plus /> Переезд
                                </button>
                            )}
                        </div>
                        <p>
                            Проверено {b.transfers.filter((x) => x.provenance?.quality === 'verified').length} из{' '}
                            {b.transfers.length}
                            {b.date && ' · на ' + date(b.date)}. Для подачи и возврата нужны отдельные направления.
                        </p>
                        <div className="scroll">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Откуда</th>
                                        <th>Куда</th>
                                        <th>Время</th>
                                        <th>Расстояние</th>
                                        <th>Источник и качество</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {transfers.rows.map((x) => (
                                        <tr key={x.origin + '-' + x.destination}>
                                            <td data-label="Откуда">{stop(b, x.origin)}</td>
                                            <td data-label="Куда">{stop(b, x.destination)}</td>
                                            <td data-label="Время">{x.minutes} мин</td>
                                            <td data-label="Расстояние">
                                                {distanceLabel(x.meters, x.provenance?.quality !== 'verified')}
                                            </td>
                                            <td data-label="Источник и качество">
                                                {sourceLabel(x.provenance)}
                                                <small>
                                                    {x.dataset
                                                        ? 'Набор №' +
                                                          x.dataset +
                                                          ' · ' +
                                                          x.feature +
                                                          ' · ' +
                                                          (x.time_basis === 'gps'
                                                              ? 'измерение GPS'
                                                              : 'расчётное время') +
                                                          (x.starts ? ' · С ' + date(x.starts) : '')
                                                        : x.starts
                                                          ? 'С ' + date(x.starts) + ' · версия ' + x.version
                                                          : 'Исходные данные'}
                                                    {!x.provenance && ' · не проверено'}
                                                </small>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {!b.transfers.length && <p>Перегоны между остановками не заданы.</p>}
                        {!!b.transfers.length && !roads.length && <p>Переезды не найдены.</p>}
                    </section>
                </>
            )}
        </>
    );
}

export function Schedules({ b, open }: { b: ScheduleBoard; open: Open }) {
    const [mode, setMode] = useState<'daily' | 'calendar' | 'source'>(
        !b.trips.length && !b.lines.length && b.network?.batches.length ? 'source' : 'daily',
    );
    const [code, setCode] = useState('');
    const [variant, setVariant] = useState('');
    const lines = orderedVariants(b.lines);
    const estimates = estimatedLines(b);
    const codes = [...new Set(lines.map((l) => l.code))];
    const currentCode = codes.includes(code) ? code : '';
    const variants = lines.filter((l) => !currentCode || l.code === currentCode);
    const currentVariant = variants.some((l) => String(l.id) === variant) ? variant : '';
    const selected = variants.filter((l) => !currentVariant || String(l.id) === currentVariant);
    const count = selected.reduce((total, l) => total + scheduledTrips(b.trips, l.id).length, 0);
    return (
        <>
            <div className="row between heading">
                <h1>Расписания маршрутов</h1>
                <div className="row">
                    <button onClick={() => window.print()}>
                        <Printer /> Печать
                    </button>
                    {mode === 'daily' && can(b, 'dispatcher') && (
                        <button
                            className="primary"
                            disabled={!selected.length}
                            onClick={() =>
                                addTrip(
                                    { lines: selected, stops: b.stops },
                                    open,
                                    selected.length === 1 ? selected[0].id : undefined,
                                )
                            }
                        >
                            <Plus /> Рейс
                        </button>
                    )}
                </div>
            </div>
            <div className="subtabs no-print">
                <button aria-pressed={mode === 'daily'} onClick={() => setMode('daily')}>
                    По дате
                </button>
                <button aria-pressed={mode === 'calendar'} onClick={() => setMode('calendar')}>
                    Календарные шаблоны
                </button>
                <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
                    Могилёв · отправления
                </button>
            </div>
            {mode === 'source' ? (
                <Imports b={b} open={open} readOnly />
            ) : mode === 'calendar' ? (
                <Timetable b={b} open={open} options={lines.map((l) => [l.id, variantLabel(b, l, true)])} />
            ) : (
                <>
                    <section className="panel">
                        <div className="row between">
                            <h2>
                                {date(b.date)} · {b.depot}
                            </h2>
                            <div className="row no-print">
                                <select
                                    aria-label="Маршрут"
                                    value={currentCode}
                                    onChange={(e) => {
                                        setCode(e.target.value);
                                        setVariant('');
                                    }}
                                >
                                    <option value="">Все маршруты</option>
                                    {codes.map((c) => (
                                        <option key={c} value={c}>
                                            №{c}
                                        </option>
                                    ))}
                                </select>
                                <select
                                    aria-label="Направление"
                                    value={currentVariant}
                                    onChange={(e) => setVariant(e.target.value)}
                                >
                                    <option value="">Все направления</option>
                                    {variants.map((l) => (
                                        <option key={l.id} value={l.id}>
                                            {variantLabel(b, l)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        <p>
                            {quantity(selected.length, ['направление', 'направления', 'направлений'])} ·{' '}
                            {quantity(count, ['рейс', 'рейса', 'рейсов'])}. Время после полуночи относится к следующим
                            календарным суткам (24:00 и далее).
                        </p>
                    </section>
                    {selected.map((l) => {
                        const trips = scheduledTrips(b.trips, l.id);
                        return (
                            <section className="panel" key={l.id}>
                                <div className="row between">
                                    <h2>{variantLabel(b, l)}</h2>
                                    <span>
                                        {quantity(trips.length, ['рейс', 'рейса', 'рейсов'])} ·{' '}
                                        {trips.some((t) => t.edition_id) ? 'Базовый путь ' : ''}
                                        {distanceLabel(l.meters, estimates.has(l.id))}
                                    </span>
                                </div>
                                <p>{l.path.map((id) => stop(b, id)).join(' → ')}</p>
                                {trips.length ? (
                                    <div className="scroll">
                                        <table>
                                            <thead>
                                                <tr>
                                                    <th>Рейс</th>
                                                    <th>Отправление по плану</th>
                                                    <th>Прибытие по плану</th>
                                                    <th>Время в пути</th>
                                                    <th>Автобус</th>
                                                    <th>Состояние</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {trips.map((t) => (
                                                    <tr key={t.id}>
                                                        <td data-label="Рейс">
                                                            <b>{t.label}</b>
                                                            <TripPath b={b} t={t} />
                                                        </td>
                                                        <td data-label="Отправление">{clock(t.start_min)}</td>
                                                        <td data-label="Прибытие">{clock(t.end_min)}</td>
                                                        <td data-label="Время в пути">{t.end_min - t.start_min} мин</td>
                                                        <td data-label="Автобус">{bus(b, t.crew_id)}</td>
                                                        <td data-label="Состояние">{status(b, t)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                ) : (
                                    <p>На выбранную дату рейсы не запланированы.</p>
                                )}
                            </section>
                        );
                    })}
                    {!selected.length && (
                        <section className="panel">
                            <p>Для составления расписания добавь маршрут в реестр.</p>
                        </section>
                    )}
                </>
            )}
        </>
    );
}
