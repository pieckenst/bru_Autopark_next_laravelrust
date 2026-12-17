import { useState } from 'react';
import { Download } from 'lucide-react';
import { clock } from './model';
import { Grid, Search } from './office/shared';
import { usePage } from './usePage';
import { download } from './Reports';
import { distanceLabel, sumMileage, type PlanRow } from './mileage';

const byRoute = (a: string, b: string) => a.localeCompare(b, 'ru', { numeric: true });
const normalize = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
const busLabel = ({ row, crew }: PlanRow) =>
    crew ? '№' + crew.number : row.crew_id == null ? 'Без экипажа' : 'Экипаж ' + row.crew_id;
function note(r: PlanRow) {
    if (r.state === 'cancelled') return 'Рейс отменён';
    if (r.distance?.total === null) return 'Нет данных о расстоянии';
    return r.row.reason || '';
}

function exportRows(items: PlanRow[], name: string) {
    download(
        [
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
                'Всего, м',
                'Длина пути',
                'Примечание',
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
                r.distance?.total ?? '',
                !r.distance || r.distance.service === null ? '' : r.distance.estimated ? 'Оценка' : 'Реестр',
                note(r),
            ]),
        ],
        name,
    );
}

export function PlanMileage({ rows, name }: { rows: PlanRow[]; name: string }) {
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
            if (scope && scope !== 'transfer' && scope !== r.state) return false;
            return (
                !term ||
                normalize(
                    [r.trip?.label, r.trip && '№' + r.trip.code, r.from, r.to, busLabel(r), r.crew?.driver].join(' '),
                ).includes(term)
            );
        })
        .sort(
            (a, b) =>
                (a.trip?.start_min ?? Infinity) - (b.trip?.start_min ?? Infinity) || a.row.trip_id - b.row.trip_id,
        );
    const page = usePage(items, JSON.stringify([name, code, scope, term]), 12);
    const sum = sumMileage(items);
    const active = items.filter((r) => r.state !== 'cancelled').length;
    const filtered = Boolean(term || scope || code);
    return (
        <>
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
                <button disabled={!items.length} onClick={() => exportRows(items, name)}>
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
                            <strong>{sum.assigned ? distanceLabel(sum.deadhead) : '—'}</strong>
                        </div>
                        <div>
                            <small>Плановый пробег</small>
                            <strong>{sum.assigned ? distanceLabel(sum.total, sum.estimated) : '—'}</strong>
                        </div>
                    </div>
                    <div className="row between plan-info">
                        <small>
                            {filtered && 'Найдено ' + items.length + ' из ' + rows.length + '. '}
                            {sum.assigned > 0 && sum.deadhead === 0
                                ? 'Для назначенных рейсов подача не требуется.'
                                : 'Подача — путь без пассажиров до начала рейса.'}
                            {sum.estimated && ' ≈ В расчёте принято 500 м между остановками.'}
                        </small>
                        {page.navigation}
                    </div>
                </>
            )}
            <Grid
                head={['Рейс', 'Направление', 'Экипаж', 'По маршруту', 'Подача', 'Всего']}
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
                        !d ? '—' : d.deadhead === 0 ? <small>Без подачи</small> : distanceLabel(d.deadhead),
                        d ? <b>{distanceLabel(d.total, d.estimated)}</b> : '—',
                    ];
                })}
            />
            {page.navigation}
        </>
    );
}
