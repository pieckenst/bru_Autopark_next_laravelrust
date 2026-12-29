import { accessLabel } from './office/ParkAccess';
import { matches, RegistrySearch } from '../components/Registry';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vite-plus/test';
import { MogilevData } from './Mogilev';
import { originLabel, recordValue } from './office/shared';
import type { Board } from './model';
import { datesFor, depotsFor, DepotPicker } from './Depots';

const first = { id: 10, depot_id: 1, role: 'viewer', depot: 'Автопарк №1', date: '2026-12-17' };
const second = { id: 11, depot_id: 2, role: 'admin', depot: 'Могилёв', date: first.date };
const shifts = [{ ...first, id: 8, date: '2026-12-16' }, second, first];
describe('Выбор автопарка', () => {
    it('сохраняет происхождение начальных записей и не меняет чужие реквизиты', () => {
        const b = {
            demo: true,
            office: {
                people: [
                    { id: 1, personnel_no: 'У-201' },
                    { id: 2, personnel_no: 'У-301' },
                ],
                credentials: [{ employee_id: 1, serial: 'МС-У-201', issuer: 'Учебный пример' }],
                courses: [{ id: 5, title: 'Охрана труда', kind: 'safety', provider: 'Учебный центр' }],
                enrollment: [{ course_id: 5, employee_id: 2 }],
            },
        } as unknown as Board;
        const original = 'Учебный контракт';
        const credential = b.office.credentials[0];
        const course = b.office.courses[0];
        expect(renderToStaticMarkup(<MogilevData b={b} open={vi.fn()} profile />)).toContain(
            'Начальный набор записей смоделирован',
        );
        expect(originLabel({ record_origin: 'initial' })).toContain('смоделировано');
        expect(originLabel(course)).toContain('не установлено');
        expect(originLabel({ record_origin: 'entered' })).toContain('Введено');
        for (const [record, value] of [
            [course, course.provider],
            [credential, credential.issuer],
            [credential, original],
        ] as const) {
            expect(renderToStaticMarkup(recordValue(record, value))).toBe(value + ' · Происхождение не установлено');
            expect(renderToStaticMarkup(recordValue({ ...record, record_origin: 'initial' }, value))).toBe(
                value + ' · Начальный набор записей · смоделировано',
            );
        }
        expect(credential.issuer).toBe('Учебный пример');
    });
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
        expect(one).toContain('Выбор автопарка');
        expect(one).toContain('Автопарк №1');
        const loading = renderToStaticMarkup(<DepotPicker {...props} depots={[first]} loading />);
        expect(loading).toContain('Загружаем доступные автопарки');
    });
});

it('предлагает заполнить только исходный парк администратору и отмечает происхождение данных для всех ролей', () => {
    const base = {
        role: 'admin',
        office: { uid: 42 },
        depot_id: 7,
        buses: [],
        lines: [],
        network: { batches: [{ version: 'mogilev-btrans-20261217' }] },
    } as unknown as Board;
    const render = (b: Board) => renderToStaticMarkup(<MogilevData b={b} open={vi.fn()} />);
    expect(render(base)).toContain('Заполнить автопарк');
    expect(render({ ...base, role: 'viewer' })).toBe('');
    expect(render({ ...base, network: { ...base.network, batches: [] } })).toBe('');
    const filled = render({ ...base, role: 'viewer', mogilev_populated: true });
    expect(filled).toContain('Скрыть памятку об источниках');
    expect(filled).toContain('Fotobus');
    expect(filled).toContain('BTrans');
    expect(filled).not.toContain('Заполнить автопарк');
});

it('читает видимость памятки из настроек текущего пользователя и парка', () => {
    const render = (uid: number, depot: number, profile = false) => {
        const b = { office: { uid }, depot_id: depot, mogilev_populated: true } as Board;
        return renderToStaticMarkup(<MogilevData b={b} open={vi.fn()} profile={profile} />);
    };
    vi.stubGlobal('window', {
        localStorage: { getItem: (key: string) => (key === 'autopark.sourceNotice.1.10' ? 'hidden' : null) },
    });
    try {
        expect(render(1, 10)).toBe('');
        expect(render(1, 10, true)).toContain('Показывать памятку об источниках данных');
        expect(render(1, 10, true)).not.toContain('Fotobus');
        expect(render(1, 11)).toContain('Fotobus');
        expect(render(2, 10)).toContain('Fotobus');
        vi.stubGlobal('window', {
            get localStorage() {
                throw new Error('Storage disabled');
            },
        });
        expect(render(1, 10)).toContain('Fotobus');
    } finally {
        vi.unstubAllGlobals();
    }
});

it('различает новый, действующий, приостановленный и заблокированный доступ', () => {
    const member = { id: 5, name: 'Пользователь', email: '', role: null, enabled: null, active: false };
    expect(accessLabel(member)).toBe('Нет доступа');
    const linked = { ...member, role: 'viewer', enabled: true };
    expect(accessLabel(linked)).toContain('вне периода');
    expect(accessLabel({ ...linked, enabled: false })).toContain('заблокирован');
    expect(accessLabel({ ...linked, active: true })).toBe('Наблюдатель · действует');
});
it('ищет все слова в разных полях и предлагает очистку только для непустой строки', () => {
    expect(matches('  ЦЕНТР   семен ', 'Семён', 'Центральная')).toBe(true);
    expect(matches('центр юг', 'Центр', null)).toBe(false);
    const render = (q: string) => renderToStaticMarkup(<RegistrySearch label="Поиск" value={q} set={() => {}} />);
    for (const q of ['', 'а']) expect(render(q)).toContain('class="registry-search no-print"');
    expect(render('')).not.toContain('Очистить');
    expect(render('а')).toContain('Очистить');
});
