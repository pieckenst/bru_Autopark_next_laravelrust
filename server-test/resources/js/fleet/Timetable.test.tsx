import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vite-plus/test';
import { Timetable, templateForm } from './Timetable';
import { type Board, type TimetableTemplate, weekdaysLabel } from './model';
const template: TimetableTemplate = {
    id: 1,
    line_id: 7,
    label: 'Н-01',
    start_min: 1500,
    end_min: 1560,
    demand: 50,
    fare: 100,
    first_date: '2027-01-04',
    last_date: null,
    weekdays: 31,
    active: true,
    exceptions: [{ date: '2027-01-05', included: false }],
};
const b = {
    id: 1,
    revision: 1,
    date: '2027-01-04',
    role: 'viewer',
    office: { permissions: [] },
    timetable: [template, { ...template, id: 2, label: 'Архивный рейс', active: false }],
} satisfies Pick<Board, 'id' | 'revision' | 'date' | 'role' | 'timetable'> & {
    office: Pick<Board['office'], 'permissions'>;
};
const options: [number, string][] = [[7, '№12 · Парк → Центр → Восточная']];
describe('Calendar timetables', () => {
    it('displays the service-day clock and actual weekday/exceptions without editing controls for viewers', () => {
        const html = renderToStaticMarkup(<Timetable b={b} options={options} open={vi.fn()} />);
        expect(html).toContain('25:00');
        expect(html).toContain('26:00');
        expect(html).toContain('Пн, Вт, Ср, Чт, Пт');
        expect(html).toContain('05.01.2027');
        expect(html).not.toContain('Предпросмотр');
        expect(html).not.toContain('Архивный рейс');
        expect(html).not.toContain('Интервальный ряд');
        expect(weekdaysLabel(96)).toBe('Сб, Вс');
    });
    it('exposes generation and interval controls to a dispatcher with delegated access', () => {
        const html = renderToStaticMarkup(
            <Timetable b={{ ...b, office: { permissions: ['dispatcher'] } }} options={options} open={vi.fn()} />,
        );
        expect(html).toContain('Предпросмотр');
        expect(html).toContain('Направление для формирования');
        expect(html).toContain('Интервальный ряд');
        expect(html).toContain('Архивировать');
    });
    it('preserves the full template values on edit, including night times and weekday mask', () => {
        const open = vi.fn();
        templateForm(b, open, options, template);
        expect(open).toHaveBeenCalledWith(
            'Изменить шаблон',
            { type: 'timetable_template', template: 1 },
            expect.arrayContaining([
                expect.objectContaining({ name: 'line', value: 7, options }),
                expect.objectContaining({ name: 'start', value: '25:00' }),
                expect.objectContaining({ name: 'end', value: '26:00' }),
                expect.objectContaining({ name: 'weekdays', kind: 'weekdays', value: 31 }),
                expect.objectContaining({ name: 'last', optional: true, value: '' }),
            ]),
            expect.any(String),
        );
    });
});
