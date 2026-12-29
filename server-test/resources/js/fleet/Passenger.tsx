import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { clock, date, weekdayNames } from './model';

export type PassengerRoute = {
    code: string;
    source: string;
    stops: string[];
    schedules: { days: number; minutes: number[] }[];
};
export type PassengerData = { depot: string; retrieved: string; routes: PassengerRoute[] };

export function matchingDirections<T extends PassengerRoute>(routes: T[], query: string) {
    const term = query.trim().toLowerCase();
    if (!term) return routes;
    if (/^\d+$/.test(term) || term.startsWith('№')) {
        return routes.filter((r) => r.code.toLowerCase() === term.replace(/^№\s*/, ''));
    }
    return routes.filter((r) => r.code.toLowerCase() === term || r.stops.some((s) => s.toLowerCase().includes(term)));
}

export function PassengerSchedule({
    data,
    initialQuery,
    day,
    back,
}: {
    data: PassengerData;
    initialQuery: string;
    day: string;
    back: () => void;
}) {
    const [query, search] = useState(initialQuery);
    const [weekday, select] = useState((new Date(day).getUTCDay() + 6) % 7);
    const routes = matchingDirections(data.routes, query);
    return (
        <section className="panel passenger">
            <div className="row between">
                <h2>{data.depot} · Расписание для пассажиров</h2>
                <button className="no-print" onClick={back}>
                    <ArrowLeft />
                    Закрыть предпросмотр
                </button>
            </div>
            <p>
                Снимок от {date(data.retrieved)}. Время указано для первой остановки. После полуночи отсчёт продолжается
                с 24:00.
            </p>
            <div className="row">
                <label>
                    Маршрут или остановка
                    <input
                        type="search"
                        value={query}
                        placeholder="Например, №6"
                        onChange={(e) => search(e.target.value)}
                    />
                </label>
                <label>
                    День недели
                    <select value={weekday} onChange={(e) => select(Number(e.target.value))}>
                        {weekdayNames.map((name, i) => (
                            <option key={i} value={i}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            <p role="status">
                {routes.length ? 'Найдено направлений · ' + routes.length : 'Нет подходящих направлений'}
            </p>
            {routes.map((r, index) => {
                const service = r.schedules.find((t) => t.days & (1 << weekday));
                return (
                    <article key={r.code + '-' + index + '-' + r.stops.join('|')}>
                        <div className="row between">
                            <b>
                                №{r.code} · {r.stops[0]} → {r.stops.at(-1)}
                            </b>
                            <a href={r.source} target="_blank" rel="noreferrer">
                                Источник
                            </a>
                        </div>
                        {service ? (
                            <div className="row departures">
                                {service.minutes.map((minute) => (
                                    <span key={minute}>{clock(minute)}</span>
                                ))}
                            </div>
                        ) : (
                            <p>
                                {r.schedules.length
                                    ? 'На этот день отправления не указаны.'
                                    : 'Расписание требует сверки.'}
                            </p>
                        )}
                        <details>
                            <summary>Остановки · {r.stops.length}</summary>
                            <ol>
                                {r.stops.map((stop, i) => (
                                    <li key={i}>
                                        {i + 1}. {stop}
                                    </li>
                                ))}
                            </ol>
                        </details>
                    </article>
                );
            })}
        </section>
    );
}
