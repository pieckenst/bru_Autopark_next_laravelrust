import { useState } from 'react';
import { RegistryBar, matches, usePage } from '../components/Registry';
import { Audit } from './Audit';
import { type Tools, stamp } from './model';

const actions: Record<string, string> = {
    dataset: 'Версии геоданных',
    vehicle: 'Карточка автобуса',
    populate_mogilev: 'Заполнение парка Могилёва',
    network: 'Маршрутная сеть',
    ledger: 'Расчёты и снабжение',
    service_plan: 'Регламент ТО',
    service_start: 'Плановое ТО',
    technician: 'Механик',
    substitute: 'Замена водителя',
    tariff: 'Тариф',
    tariff_active: 'Доступность тарифа',
    reorder: 'Нормы запаса',
    calculate: 'Расчёт',
    approve: 'Утверждение плана',
    pin: 'Фиксация экипажа',
    event: 'Событие рейса',
    availability: 'Готовность экипажа',
    defect: 'Запрет выпуска',
    order: 'Ремонтный наряд',
    finish: 'Завершение работ',
    inspect: 'Повторный допуск',
    movement: 'Движение на складе',
    part: 'Запчасть',
    bay: 'Ремонтный пост',
    meter: 'Ведомость топлива',
    reopen_fuel: 'Уточнение остатков',
    fuel: 'Заправка',
    sell: 'Продажа',
    refund: 'Возврат',
    bus: 'Автобус',
    driver: 'Водитель',
    stop: 'Остановка',
    transfer: 'Подача',
    depot_run: 'Выезд и возврат в депо',
    line: 'Маршрут',
    crew: 'Экипаж',
    trip: 'Рейс',
    shift: 'Смена',
    timetable_template: 'Шаблон расписания',
    timetable_series: 'Интервальный ряд',
    timetable_active: 'Действие шаблона',
    timetable_exception: 'Календарное исключение',
    timetable_generate: 'Формирование расписания',
};

export function History({ b }: Tools) {
    const [query, filter] = useState(''),
        [action, set] = useState('');
    const items = b.history.filter(
        (item) =>
            (!action || item.action === action) &&
            matches(
                query,
                item.name,
                actions[item.action] ?? item.action,
                stamp(item.created_at),
                JSON.stringify(item.payload),
            ),
    );
    const page = usePage(items, JSON.stringify([query, action]), 20);
    return (
        <>
            <h1>Журнал операций</h1>
            <p>Последние 100 операций смены · найдено {items.length}</p>
            <RegistryBar label="Поиск по журналу" query={query} search={filter} pager={page.navigation}>
                <select aria-label="Вид операции" value={action} onChange={(event) => set(event.target.value)}>
                    <option value="">Все действия</option>
                    {Array.from(new Set(b.history.map((item) => item.action))).map((value) => (
                        <option key={value} value={value}>
                            {actions[value] ?? value}
                        </option>
                    ))}
                </select>
            </RegistryBar>
            <section className="panel">
                {!items.length && <p>{b.history.length ? 'По заданным условиям записей нет.' : 'Записей пока нет.'}</p>}
                {page.rows.map((item) => (
                    <details key={item.id}>
                        <summary>
                            <b>{actions[item.action] ?? item.action}</b> · {item.name} · {stamp(item.created_at)}
                        </summary>
                        {item.payload ? (
                            <>
                                <Audit b={b} data={item.payload} />
                                <small>Результат</small>
                                <Audit b={b} data={item.result} />
                            </>
                        ) : (
                            <p>Подробности ограничены правами доступа.</p>
                        )}
                    </details>
                ))}
            </section>
        </>
    );
}
