import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vite-plus/test';
import { datesFor, depotsFor, DepotPicker } from './Depots';

const first = { id: 10, depot_id: 1, role: 'viewer', depot: 'Автопарк №1', date: '2026-12-17' };
const second = { id: 11, depot_id: 2, role: 'admin', depot: 'Могилёв', date: first.date };
const shifts = [{ ...first, id: 8, date: '2026-12-16' }, second, first];
describe('Выбор автопарка', () => {
    it('разделяет одинаковые даты по идентификатору и выбирает последнюю смену каждого парка', () => {
        expect(depotsFor(shifts)).toEqual([first, second]);
        expect(datesFor(shifts, 2)).toEqual([second]);
        expect(datesFor(shifts, 1)).toHaveLength(2);
        expect(depotsFor([first, { ...second, depot: first.depot }])).toHaveLength(2);
    });
    it('показывает роль в каждом парке и разрешает создание только администратору', () => {
        const props = { user: 'Иван', loading: false, error: '', select: vi.fn(), refresh: vi.fn(), logout: vi.fn() };
        const both = renderToStaticMarkup(<DepotPicker {...props} depots={depotsFor(shifts)} />);
        expect(both).toContain('Могилёв');
        expect(both).toContain('Администратор');
        expect(both).toContain('Наблюдатель');
        expect(both).toContain('Создать автопарк');
        const one = renderToStaticMarkup(<DepotPicker {...props} depots={[first]} />);
        expect(one).not.toContain('Создать автопарк');
        expect(one).not.toContain('Могилёв');
    });
});
