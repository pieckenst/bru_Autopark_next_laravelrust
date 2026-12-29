import { useState } from 'react';
import { Download } from 'lucide-react';
import { clock } from './model';
import { sourceLabel } from './Geography';
import { Grid, Search } from '../components/Controls';
import { usePage } from '../components/Registry';
import { download } from '../components/csv';
import { sourceSummary, type Reference } from './datasetFiles';
import { coverageNote, timeSource, durationLabel, distanceLabel, sumMileage, type PlanRow } from './mileage';

const byRoute = (a: string, b: string) => a.localeCompare(b, 'ru', { numeric: true });
const normalize = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
const busLabel = ({ row, crew }: PlanRow) =>
    crew ? '№' + crew.number : row.crew_id == null ? 'Без экипажа' : 'Экипаж ' + row.crew_id;
function note(r: PlanRow) {
    if (r.state === 'cancelled') return 'Рейс отменён';
    if (r.distance?.total === null) return 'Нет данных о расстоянии';
    return r.row.reason || '';
}

export function mileageRows(items: PlanRow[], sources?: Reference[] | null) {
    return [
        [
            'Маршрут',
            'Рейс',
            'Отправление',
            'Откуда',
            'Куда',
            'Автобус',
            'Водитель',
            'По маршруту, м',
            'Подача, м',
            'Возврат, м',
            'Без пассажиров, мин',
            'Всего, м',
            'Длина пути',
            'Начало подачи',
            'Источник подачи',
            'Депо возврата',
            'Источник возврата',
            'Примечание',
            'Исходные наборы',
            'Источник времени подачи',
            'Источник времени возврата',
        ],
        ...items.map((r) => [
            r.trip?.code ?? '',
            r.trip?.label ?? r.row.trip_id,
            r.trip ? clock(r.trip.start_min) : '',
            r.from ?? '',
            r.to ?? '',
            busLabel(r),
            r.crew?.driver ?? '',
            r.distance?.service ?? '',
            r.distance?.deadhead ?? '',
            r.distance?.homebound ?? '',
            r.distance ? (r.distance.minutes ?? 'Нет данных') : '',
            r.distance?.total ?? '',
            !r.distance || r.distance.service === null ? '' : r.distance.estimated ? 'Оценка' : 'Реестр',
            r.distance ? (r.origin ?? '') : '',
            r.distance?.deadhead ? sourceLabel(r.row.inbound?.provenance) : '',
            r.distance ? (r.yard ?? '') : '',
            r.distance?.homebound ? sourceLabel(r.row.homebound?.provenance) : '',
            note(r),
            sourceSummary(sources),
            r.distance?.deadhead ? timeSource(r.row.inbound) : '',
            r.distance?.homebound ? timeSource(r.row.homebound) : '',
        ]),
    ];
}

export function PlanMileage({ rows, name, sources }: { rows: PlanRow[]; name: string; sources?: Reference[] | null }) {
    const [query, search] = useState('');
    const [route, chooseRoute] = useState('');
    const [scope, chooseScope] = useState('');
    const codes = [...new Set(rows.flatMap(({ trip }) => (trip ? [trip.code] : [])))].sort(byRoute);
    const code = codes.includes(route) ? route : '';
    const term = normalize(query);
    const items = rows
        .filter((r) => {
            if (code && r.trip?.code !== code) return false;
            if (scope === 'transfer' && (r.distance?.deadhead ?? 0) <= 0) return false;
            if (scope === 'return' && !r.distance?.homebound) return false;
            if (scope === 'uncertain' && !r.distance?.uncertain) return false;
            if (scope && !['transfer', 'return', 'uncertain'].includes(scope) && scope !== r.state) return false;
            return (
                !term ||
                normalize(
                    [
                        r.trip?.label,
                        r.trip && '№' + r.trip.code,
                        r.from,
                        r.to,
                        r.origin,
                        r.yard,
                        busLabel(r),
                        r.crew?.driver,
                    ].join(' '),
                ).includes(term)
            );
        })
        .sort(
            (a, b) =>
                (a.trip?.start_min ?? Infinity) - (b.trip?.start_min ?? Infinity) || a.row.trip_id - b.row.trip_id,
        );
    const page = usePage(items, JSON.stringify([name, code, scope, term]), 12);
    const sum = sumMileage(items);
    const coverage = coverageNote(items);
    const active = items.filter((r) => r.state !== 'cancelled').length;
    const filtered = Boolean(term || scope || code);
    return (
        <>
            <small>{sourceSummary(sources)}</small>
            <div className="row between plan-filters">
                <div className="row">
                    <Search label="Рейс, остановка, борт, водитель" value={query} set={search} />
                    <select aria-label="Маршрут" value={code} onChange={(e) => chooseRoute(e.target.value)}>
                        <option value="">Все маршруты</option>
                        {codes.map((c) => (
                            <option value={c} key={c}>
                                №{c}
                            </option>
                        ))}
                    </select>
                    <select aria-label="Назначения" value={scope} onChange={(e) => chooseScope(e.target.value)}>
                        <option value="">Все рейсы</option>
                        <option value="assigned">С экипажем</option>
                        <option value="transfer">С подачей</option>
                        <option value="return">С возвратом</option>
                        <option value="uncertain">Непроверенные переезды</option>
                        <option value="missing">Без экипажа</option>
                        <option value="cancelled">Отменённые</option>
                    </select>
                    {filtered && (
                        <button
                            onClick={() => {
                                search('');
                                chooseRoute('');
                                chooseScope('');
                            }}
                        >
                            Сбросить
                        </button>
                    )}
                </div>
                <button disabled={!items.length} onClick={() => download(mileageRows(items, sources), name)}>
                    <Download />
                    CSV · {items.length}
                </button>
            </div>
            {items.length > 0 && (
                <>
                    <div className="stats plan-stats" aria-live="polite">
                        <div>
                            <small>{filtered ? 'Назначено по фильтру' : 'Назначено'}</small>
                            <strong>
                                {sum.assigned} <em>/ {active}</em>
                            </strong>
                        </div>
                        <div>
                            <small>По маршрутам</small>
                            <strong>{sum.assigned ? distanceLabel(sum.service, sum.estimated) : '—'}</strong>
                        </div>
                        <div>
                            <small>Подача</small>
                            <strong>{sum.assigned ? distanceLabel(sum.deadhead, sum.inboundUncertain) : '—'}</strong>
                            {!!sum.homebound && (
                                <small>Возврат · {distanceLabel(sum.homebound, sum.returnUncertain)}</small>
                            )}
                        </div>
                        <div>
                            <small>Плановый пробег</small>
                            <strong>
                                {sum.assigned ? distanceLabel(sum.total, sum.estimated || sum.uncertain) : '—'}
                            </strong>
                            {sum.assigned > 0 && <small>Без пассажиров · {durationLabel(sum)}</small>}
                        </div>
                    </div>
                    {coverage && <p>{coverage}</p>}
                    <div className="row between plan-info">
                        <small>
                            {filtered && 'Найдено ' + items.length + ' из ' + rows.length + '. '}
                            {sum.assigned > 0 && sum.deadhead === 0
                                ? 'Для назначенных рейсов подача не требуется.'
                                : 'Подача — путь без пассажиров до начала рейса.'}
                            {!!sum.homebound && ' Возврат учтён у последнего рейса экипажа.'}
                            {sum.estimated && ' ≈ Есть оценочные длины маршрутов.'}
                            {sum.uncertain && ' ≈ Есть непроверенные переезды.'}
                        </small>
                        {page.navigation}
                    </div>
                </>
            )}
            <Grid
                head={['Рейс', 'Направление', 'Экипаж', 'По маршруту', 'Подача и возврат', 'Всего']}
                empty={filtered ? 'Нет рейсов по выбранным условиям.' : 'Нет рейсов в плане.'}
                rows={page.rows.map((r) => {
                    const { trip, distance: d } = r;
                    return [
                        <div>
                            <b>{trip ? '№' + trip.code + ' · ' + clock(trip.start_min) : 'Рейс ' + r.row.trip_id}</b>
                            <small>{trip?.label}</small>
                        </div>,
                        <div>
                            {r.from ?? '—'} → {r.to ?? '—'}
                            {trip?.edition_id != null && <small>Версия пути №{trip.edition_id}</small>}
                            {d && (d.deadhead || d.homebound) ? (
                                <details>
                                    <summary>Переезды</summary>
                                    {!!d.deadhead && (
                                        <small>
                                            {r.origin ?? 'Подача'} → {r.from} · {sourceLabel(r.row.inbound?.provenance)}
                                        </small>
                                    )}
                                    {!!d.homebound && (
                                        <small>
                                            {r.to} → {r.yard} · {sourceLabel(r.row.homebound?.provenance)}
                                        </small>
                                    )}
                                </details>
                            ) : null}
                        </div>,
                        <div>
                            <b>{busLabel(r)}</b>
                            <small>{r.crew?.driver}</small>
                            {note(r) && (
                                <small className={r.state === 'missing' || d?.total === null ? 'danger' : ''}>
                                    {note(r)}
                                </small>
                            )}
                        </div>,
                        d ? distanceLabel(d.service, d.estimated) : '—',
                        !d ? (
                            '—'
                        ) : (
                            <div>
                                {d.deadhead === 0 ? (
                                    <small>Без подачи</small>
                                ) : (
                                    distanceLabel(d.deadhead, r.row.inbound?.provenance?.quality !== 'verified')
                                )}
                                {r.row.inbound && ' · ' + r.row.inbound.minutes + ' мин · ' + timeSource(r.row.inbound)}
                                {r.row.homebound && (
                                    <small>
                                        Возврат ·{' '}
                                        {distanceLabel(d.homebound, r.row.homebound.provenance?.quality !== 'verified')}{' '}
                                        · {r.row.homebound.minutes} мин · {timeSource(r.row.homebound)}
                                    </small>
                                )}
                            </div>
                        ),
                        d ? <b>{distanceLabel(d.total, d.estimated || d.uncertain)}</b> : '—',
                    ];
                })}
            />
            {page.navigation}
        </>
    );
}
