import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vite-plus/test';
import raw from '../../../database/data/mogilev-20261217.json?raw';
import type { Board, Trip } from './model';
import { matchingDirections, PassengerSchedule } from './Passenger';
import { parsePack, TripPath } from './RouteData';
import { filterBuses } from './Vehicle';

describe('Публикация сети', () => {
    it('различает трассы, отправления и дни движения в снимке Могилёва', () => {
        const { routes } = parsePack(raw);
        expect(routes).toHaveLength(88);
        expect(new Set(routes.map((r) => r.code)).size).toBe(44);
        expect(routes.filter((r) => r.schedules.length)).toHaveLength(81);
        expect(routes.find((r) => r.external_id === '6-1')?.schedules).toEqual([
            { days: 31, minutes: [395, 469, 538, 987, 1053] },
        ]);
        expect(routes.some((r) => r.schedules.some((t) => t.days === 96))).toBe(true);
    });
    it('ищет номер маршрута отдельно от номеров в названиях остановок', () => {
        const { routes } = parsePack(raw);
        for (const term of ['6', '№ 6'])
            expect(matchingDirections(routes, term).map((r) => r.external_id)).toEqual(['6-1', '6-2']);
        expect(matchingDirections(routes, 'люБУжский').length).toBeGreaterThanOrEqual(2);
    });
    it('показывает в пассажирском виде только отправления выбранного дня', () => {
        const { routes, retrieved } = parsePack(raw);
        const data = { depot: 'Могилёв', routes, retrieved };
        const render = (day: string) =>
            renderToStaticMarkup(<PassengerSchedule data={data} initialQuery="6" day={day} back={() => {}} />);
        const monday = render('2026-12-14');
        expect(monday).toContain('06:35');
        expect(monday).not.toContain('Подготовить публикацию');
        expect(render('2026-12-13')).toContain('На этот день отправления не указаны.');
    });
    it('отклоняет повтор идентификатора, пересечение дней и дубли времени', () => {
        const pack = parsePack(raw);
        const first = pack.routes[0];
        expect(() => parsePack(JSON.stringify({ ...pack, retrieved: [pack.retrieved] }))).toThrow('Проверь формат');
        const rejects = (routes: typeof pack.routes, direction = 1) =>
            expect(() => parsePack(JSON.stringify({ ...pack, routes }))).toThrow('Направление ' + direction);
        rejects([first, first], 2);
        rejects([
            {
                ...first,
                schedules: [
                    { days: 31, minutes: [12] },
                    { days: 4, minutes: [56] },
                ],
            },
        ]);
        rejects([{ ...first, schedules: [{ days: 31, minutes: [12, 12] }] }]);
    });
    it('показывает промежуточную стоянку по сохранённой версии после полуночи', () => {
        const b = {
            stops: [{ id: 2, name: 'Центр' }],
            network: {
                editions: [
                    {
                        id: 5,
                        detour: true,
                        reason: 'Ремонт',
                        points: [{ stop: 2, arrival: 15, departure: 17, meters: 700 }],
                    },
                ],
            },
        } as unknown as Board;
        const t = { edition_id: 5, meters: 2000, start_min: 1430, end_min: 1460 } as Trip;
        const html = renderToStaticMarkup(<TripPath b={b} t={t} />);
        expect(html).toContain('Объезд №5');
        expect(html).toContain('Центр · 24:05 – 24:07');
        expect(renderToStaticMarkup(<TripPath b={b} t={{ ...t, edition_id: null }} />)).toBe('');
    });
});
it('сопоставляет буквы госномера и разделяет архив и текущий парк', () => {
    const bus = { id: 1, number: '103', model: 'МАЗ', plate: 'AE12346', state: 'active' };
    const b = { cards: [], buses: [bus, { ...bus, id: 2, state: 'archived' }] } as unknown as Board;
    expect(filterBuses(b, 'MAZ', 'current', 'number')).toEqual([bus]);
    expect(filterBuses(b, 'ае 1234-6', 'current', 'number')).toEqual([bus]);
    expect(filterBuses(b, 'AE', 'archived', 'number').map((x) => x.id)).toEqual([2]);
});
