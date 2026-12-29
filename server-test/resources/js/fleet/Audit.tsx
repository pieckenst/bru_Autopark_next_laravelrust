import { type Board, roles, clock, date, money, channels, methods, weekdaysLabel } from './model';
const fields: Record<string, string> = {
    id: 'Запись',
    trip: 'Рейс',
    crew: 'Экипаж',
    driver: 'Водитель',
    number: 'Номер',
    reserve: 'Резерв',
    requested: 'Ручное назначение',
    calculation: 'Расчёт',
    method: 'Метод',
    plan: 'План',
    reason: 'Основание',
    note: 'Примечание',
    kind: 'Вид',
    minute: 'Время',
    absent: 'Отсутствует',
    available: 'Готовность',
    until: 'Конец',
    break_start: 'Перерыв с',
    break_end: 'Перерыв до',
    work: 'Работа',
    labor: 'Стоимость',
    order: 'Наряд',
    incident: 'Инцидент',
    bay: 'Пост',
    bus: 'Борт',
    part: 'Запчасть',
    sku: 'Артикул',
    unlink: 'Отвязка личного дела',
    previous_employee_id: 'Прежнее личное дело',
    transfer: 'Перегон',
    yard: 'Депо',
    verified_only: 'Только проверенные переезды',
    provenance: 'Происхождение данных',
    quality: 'Качество',
    geometry: 'Геометрия',
    qty: 'Количество',
    price: 'Цена',
    name: 'Название',
    model: 'Модель',
    capacity: 'Мест',
    odometer: 'Одометр, км',
    ml: 'Заправлено, мл',
    cost: 'Стоимость',
    channel: 'Канал',
    tariff: 'Тариф',
    ticket: 'Билет',
    label: 'Рейс',
    demand: 'Спрос',
    fare: 'Цена',
    line: 'Маршрут',
    path: 'Путь',
    meters: 'Метры',
    minutes: 'Минуты',
    code: 'Код',
    date: 'Дата',
    copy: 'Копирование',
    pinned: 'Зафиксирован',
    unit: 'Единица',
    supplier: 'Поставщик',
    minimum: 'Минимум',
    due_date: 'Дата ТО',
    due_km: 'Пробег ТО',
    every_days: 'Период, дней',
    every_km: 'Интервал, км',
    initial: 'Начало, км',
    final_km: 'Конец, км',
    before: 'Выезд, мл',
    after: 'Возврат, мл',
    title: 'Наименование',
    position: 'Должность',
    active: 'Действует',
    slots: 'Ставок',
    role: 'Роль',
    capability: 'Полномочие',
    grant: 'Выдать',
    enabled: 'Доступ',
    target: 'Пользователь',
    directions: 'Направлений',
    retrieved: 'Дата источника',
    employee: 'Сотрудник',
    basis: 'Основание',
    hourly: 'Тариф',
    serial: 'Номер',
    issuer: 'Кем выдан',
    issued: 'Дата выдачи',
    expires: 'Окончание',
    mandatory: 'Обязательный',
    phone: 'Телефон',
    email: 'Почта',
    given: 'Имя',
    surname: 'Фамилия',
    patronymic: 'Отчество',
    birth: 'Дата рождения',
    address: 'Адрес',
    start: 'Начало',
    end: 'Окончание',
    passed: 'Допуск',
    status: 'Состояние',
    require_check: 'Обязательный контроль',
    scheduled: 'Требовать график',
    year: 'Год',
    allotted: 'Дней',
    carry: 'Перенос',
    department: 'Подразделение',
    parent: 'Вышестоящее подразделение',
    requirements: 'Требования',
    specialty: 'Специализация',
    relation: 'Кем приходится',
    priority: 'Основной',
    terms: 'Условия',
    probation: 'Испытание по',
    provider: 'Организация',
    course: 'Курс',
    first: 'С',
    last: 'По',
    pause: 'Перерыв, мин',
    pattern: 'График',
    source: 'Источник',
    count: 'Количество',
    template: 'Шаблон расписания',
    weekdays: 'Дни недели',
    mode: 'Исключение',
    run: 'Пакет',
    created: 'Создано записей',
    existing: 'Уже существует',
    new_shifts: 'Создано смен',
    last_start: 'Последнее отправление',
    headway: 'Интервал, мин',
    duration: 'Время в пути, мин',
};
const names: Record<string, string> = {
    ...methods,
    ...channels,
    depart: 'Отправление',
    arrive: 'Прибытие',
    cancel: 'Отмена',
    approved: 'Согласовано',
    rejected: 'Отклонено',
    cancelled: 'Отменено',
    passed: 'Пройдено',
    failed: 'Не пройдено',
    cash: 'Наличные',
    card: 'Карта',
    receive: 'Приход',
    reserve: 'Резерв',
    consume: 'Списание',
    release: 'Снятие резерва',
    withdraw: 'Отзыв заявки',
    fulfill: 'Поставка',
    request: 'Заявка',
    return: 'Возврат',
    regular: 'Работа',
    annual: 'Трудовой отпуск',
    training: 'Обучение',
    assessment: 'Аттестация',
    license: 'Удостоверение',
    safety: 'Инструктаж',
    medical: 'Медосмотр',
    sick: 'Больничный',
    include: 'Включить дату',
    exclude: 'Исключить дату',
    normal: 'По шаблону',
};
export function Audit({ b, data }: { b: Board; data: Record<string, unknown> | null }) {
    if (!data) return null;
    const rows = Object.entries(data).filter(([k, v]) => v != null && !['type', 'action'].includes(k));
    if (!rows.length) return null;
    function display(k: string, v: unknown): string {
        if (typeof v === 'boolean') return v ? 'Да' : 'Нет';
        if (typeof v === 'number') {
            if (['start', 'end', 'minute', 'available', 'break_start', 'break_end', 'until', 'last_start'].includes(k))
                return clock(v);
            if (['price', 'cost', 'hourly', 'labor', 'fare'].includes(k)) return money(v) + ' BYN';
            if (k === 'weekdays') return weekdaysLabel(v);
            const lookup: Record<string, () => string | undefined> = {
                template: () => b.timetable.find((t) => t.id === v)?.label,
                line: () => {
                    const l = b.lines.find((l) => l.id === v);
                    return l && '№' + l.code + ' · вариант ' + l.variant;
                },
                origin: () => b.stops.find((s) => s.id === v)?.name,
                destination: () => b.stops.find((s) => s.id === v)?.name,
                location: () => b.stops.find((s) => s.id === v)?.name,
                yard: () => b.stops.find((s) => s.id === v)?.name,
                bay: () => b.bays.find((x) => x.id === v)?.name,
                trip: () => b.trips.find((t) => t.id === v)?.label,
                crew: () => b.crews.find((c) => c.id === v)?.number,
                bus: () => b.buses.find((x) => x.id === v)?.number,
                position: () => b.office.positions.find((p) => p.id === v)?.title,
                employee: () => b.office.people.find((e) => e.id === v)?.name,
                previous_employee_id: () => b.office.people.find((e) => e.id === v)?.name,
                target: () => b.office.users.find((u) => u.id === v)?.name,
                driver: () => b.drivers.find((d) => d.id === v)?.name,
                part: () => b.parts.find((p) => p.id === v)?.name,
            };
            return lookup[k]?.() ?? String(v);
        }
        if (typeof v === 'string') {
            if (k === 'quality') return v === 'verified' ? 'Проверено' : 'Оценка';
            if (k === 'role') return roles[v] ?? v;
            if (k === 'capability') return b.office.capabilities.find((c) => c.code === v)?.label ?? v;
            if (
                [
                    'date',
                    'retrieved',
                    'start',
                    'end',
                    'issued',
                    'expires',
                    'birth',
                    'probation',
                    'first',
                    'last',
                    'due_date',
                    'license_until',
                    'work_date',
                ].includes(k) &&
                /^\d{4}-\d{2}-\d{2}$/.test(v)
            )
                return date(v);
            return ['method', 'kind', 'status', 'channel', 'mode'].includes(k) ? (names[v] ?? v) : v;
        }
        if (Array.isArray(v)) {
            if (k === 'coordinates') return String(v.length) + ' точек';
            if (k === 'path') return v.map((id) => b.stops.find((s) => s.id === id)?.name ?? String(id)).join(' → ');
            return v.map((item) => display(k, item)).join('; ');
        }
        if (v && typeof v === 'object')
            return Object.entries(v)
                .map(([field, value]) => (fields[field] ?? field) + ' · ' + display(field, value))
                .join(', ');
        return '—';
    }
    return (
        <dl className="audit">
            {rows.map(([key, value]) => (
                <div key={key}>
                    <dt>{fields[key] ?? key}</dt>
                    <dd>{display(key, value)}</dd>
                </div>
            ))}
        </dl>
    );
}
