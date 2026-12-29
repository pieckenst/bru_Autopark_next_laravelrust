import { useEffect, useState } from 'react';
import {
    type Board,
    type Bus,
    type Tools,
    api,
    can,
    check,
    clock,
    date,
    field,
    km,
    money,
    num,
    pick,
    request,
    stamp,
} from './model';
import { Grid, Search, Tabs } from '../components/Controls';
import { choices, day, optional } from './office/shared';
import { download } from '../components/csv';

export const states: Record<string, string> = {
    active: 'В эксплуатации',
    reserve: 'Резерв',
    idle: 'Простой',
    archived: 'Архив',
};
export type Card = {
    bus: number;
    vin?: string;
    sourcePlate?: string;
    sourceStatus?: 'operating' | 'out' | 'storage';
    maker: string;
    model: string;
    plate: string;
    year?: number;
    modification?: string;
    category: string;
    owner: string;
    seated: number;
    standing: number;
    columns: number;
    exits: number;
    accessible?: string;
    special?: string;
    ramp: boolean;
    ac: boolean;
    wifi: boolean;
    charging: boolean;
};
type Log = {
    documents: { id: number; kind: string; number: string; issued: string; expires: string; mandatory: boolean }[];
    components: {
        id: number;
        title: string;
        serial: string;
        installed_at: string;
        installed_km: number;
        removed_at: string | null;
        removed_km: number | null;
        warranty: string | null;
    }[];
    events: {
        recorded_at: string;
        author: string;
        odometer: number;
        details: Card & {
            action: string;
            reason: string;
            source: string;
            place: string;
            fuel_ml: number | null;
            title: string;
            serial: string;
            kind: string;
            number: string;
            state: string;
            expires: string;
            previous?: { plate: string; kind: string; number: string; expires: string };
        };
    }[];
    trips: {
        label: string;
        code: string;
        date: string;
        start: number;
        departed: number | null;
        arrived: number | null;
        cancelled: number | null;
        meters: number;
        revenue: number | null;
    }[];
    services: { title: string; due_km: number; due_date: string }[];
    fuel: { date: string; ml: number; odometer: number; cost: number | null }[];
};
export function filterBuses(b: Board, q: string, scope: string, order: string) {
    const normalize = (s: string) => s.toUpperCase().replace(/[-\s]/g, '');
    const key = normalize(q);
    const model = (s: string) => normalize(s).replace(/^МАЗ/, 'MAZ').replace(/^ГАЗ/, 'GAZ');
    const plate = key.replace(/[АВЕКМНОРСТУХІ]/g, (c) => 'ABEKMHOPCTYXI'['АВЕКМНОРСТУХІ'.indexOf(c)]);
    const vins = new Map(b.cards.map((c) => [c.bus, c.vin]));
    return b.buses
        .filter(
            (x) =>
                (scope === 'current' ? x.state !== 'archived' : scope === x.state) &&
                (x.plate?.includes(plate) ||
                    model(x.model).includes(model(key)) ||
                    [x.number, vins.get(x.id)].some((v) => v && normalize(v).includes(key))),
        )
        .sort((a, z) =>
            order === 'km' ? z.odometer - a.odometer : a.number.localeCompare(z.number, 'ru', { numeric: true }),
        );
}
export function FleetFilter({
    b,
    buses,
    query,
    search,
    scope,
    filter,
    order,
    sort,
}: {
    b: Board;
    buses: Bus[];
    query: string;
    search: (s: string) => void;
    scope: string;
    filter: (s: string) => void;
    order: string;
    sort: (s: string) => void;
}) {
    return (
        <div className="row">
            <Search label="Борт, госномер, модель, VIN" value={query} set={search} />
            <select aria-label="Статус автобуса" value={scope} onChange={(e) => filter(e.target.value)}>
                <option value="current">Без архива</option>
                {Object.entries(states).map(([v, n]) => (
                    <option key={v} value={v}>
                        {n}
                    </option>
                ))}
            </select>
            <select aria-label="Порядок автобусов" value={order} onChange={(e) => sort(e.target.value)}>
                <option value="number">По номеру</option>
                <option value="km">По убыванию пробега</option>
            </select>
            <button
                onClick={() =>
                    download(
                        [
                            ['Борт', 'Госномер', 'VIN', 'Модель', 'Вместимость', 'Пробег', 'Статус'],
                            ...buses.map((x) => [
                                x.number,
                                x.plate ?? '',
                                b.cards.find((c) => c.bus === x.id)?.vin ?? '',
                                x.model,
                                x.capacity,
                                x.odometer,
                                states[x.state],
                            ]),
                        ],
                        'Автопарк-' + b.date,
                    )
                }
            >
                CSV · {buses.length}
            </button>
        </div>
    );
}
function cabin(c: Card) {
    const accessible = c.accessible?.split(',').map(Number),
        special = c.special?.split(',').map(Number);
    return (
        <>
            <p>
                {c.seated} сидячих · {c.standing} стоячих · выходов {c.exits}
            </p>
            <p>
                {[c.ramp && 'Пандус', c.ac && 'Кондиционер', c.wifi && 'Wi-Fi', c.charging && 'Зарядки']
                    .filter(Boolean)
                    .join(' · ')}
            </p>
            <div className="scroll">
                <div className="seats" style={{ gridTemplateColumns: 'repeat(' + c.columns + ', 3rem)' }}>
                    {Array.from({ length: c.seated }, (_, i) => i + 1).map((n) => (
                        <span className="badge" key={n}>
                            {n}
                            {accessible?.includes(n) ? ' Д' : special?.includes(n) ? ' С' : ''}
                        </span>
                    ))}
                </div>
            </div>
            <small>Д — доступное место · С — специальное место</small>
        </>
    );
}

function CardRevision({ d }: { d: Log['events'][number]['details'] }) {
    const [open, setOpen] = useState(false);
    return (
        <details onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary>
                {d.previous?.plate ?? '—'} → {d.plate} · {states[d.state]} · {d.reason}
            </summary>
            {d.number} · {d.model} · {d.vin ?? 'VIN не указан'} · {d.owner}
            {open && cabin(d)}
        </details>
    );
}

export function Vehicle({ b, bus, open, close }: Tools & { bus: Bus; close: () => void }) {
    const [selected, set] = useState('Паспорт');
    const tab = selected === 'Экономика' && !can(b, 'finance') ? 'Паспорт' : selected;
    const [response, show] = useState<{ board: Board; id: number; data?: Log; error?: string }>();
    useEffect(() => {
        let active = true;
        request<Log>(api + '/' + b.id + '/vehicles/' + bus.id)
            .then((data) => {
                if (active) show({ board: b, id: bus.id, data });
            })
            .catch((e: Error) => {
                if (active) show({ board: b, id: bus.id, error: e.message });
            });
        return () => {
            active = false;
        };
    }, [b, bus.id]);
    const log = response?.board === b && response.id === bus.id ? response : undefined;
    const data = log?.data;
    const c = b.cards.find((x) => x.bus === bus.id);
    const command = (action: string) => ({ type: 'vehicle', action, bus: bus.id });
    const edit = () =>
        open(
            'Паспорт автобуса',
            command('card'),
            [
                field('number', 'Гаражный номер', bus.number),
                field('plate', 'Государственный номер', bus.plate ?? ''),
                c?.sourcePlate && !c.vin ? optional(field('vin', 'VIN')) : field('vin', 'VIN', c?.vin),
                field('maker', 'Производитель', c?.maker),
                field('model', 'Модель', bus.model),
                optional(field('modification', 'Модификация', c?.modification)),
                c?.sourcePlate && !c.year ? optional(num('year', 'Год выпуска')) : num('year', 'Год выпуска', c?.year),
                field('category', 'Вид транспорта', c?.category),
                field('owner', 'Принадлежность', c?.owner),
                pick('state', 'Статус', choices(states), bus.state),
                num('seated', 'Сидячие места', c?.seated),
                num('standing', 'Стоячие места', c?.standing),
                num('columns', 'Мест в ряду', c?.columns),
                num('exits', 'Выходы', c?.exits),
                optional(field('accessible', 'Доступные места через запятую', c?.accessible)),
                optional(field('special', 'Специальные места через запятую', c?.special)),
                check('ramp', 'Пандус', c?.ramp),
                check('ac', 'Кондиционер', c?.ac),
                check('wifi', 'Wi-Fi', c?.wifi),
                check('charging', 'Зарядки', c?.charging),
                field('reason', 'Основание изменения'),
            ],
            'Общая вместимость равна сумме сидячих и стоячих мест. Схема и прежние номера останутся в истории.',
        );
    const incidents = b.incidents.filter((x) => x.bus_id === bus.id);
    const location = data?.events.find((e) => e.details.action === 'position');
    return (
        <>
            <div className="row between heading">
                <h1>
                    №{bus.number} · {bus.model}
                </h1>
                <div className="row">
                    <button onClick={close}>К списку</button>
                    {can(b, 'catalog') && (
                        <button className="primary" onClick={edit}>
                            {c ? 'Изменить паспорт' : 'Заполнить паспорт'}
                        </button>
                    )}
                </div>
            </div>
            <Tabs
                items={[
                    'Паспорт',
                    'Документы',
                    'Агрегаты',
                    'Рейсы',
                    'ТО',
                    'ГСМ',
                    'Инциденты',
                    ...(can(b, 'finance') ? ['Экономика'] : []),
                    'История',
                ]}
                selected={tab}
                change={set}
            />
            <section className="panel">
                <h2>
                    {tab} · {bus.plate ?? 'Госномер не указан'}
                </h2>
                {tab === 'Паспорт' && (
                    <>
                        <p>
                            {states[bus.state]} · {bus.capacity} мест · {bus.odometer} км · {bus.norm_ml_km} мл/км
                        </p>
                        {c && (
                            <>
                                <b>
                                    {c.maker} · {c.modification} {c.year ? c.year + ' г.' : 'Год неизвестен'} · VIN{' '}
                                    {c.vin ?? 'не указан'}
                                </b>
                                <p>
                                    {c.category} · {c.owner}
                                </p>
                                {c.sourceStatus && (
                                    <p>
                                        Fotobus · {c.sourcePlate} ·{' '}
                                        {
                                            {
                                                operating: 'В эксплуатации',
                                                out: 'Вне эксплуатации',
                                                storage: 'Длительное хранение',
                                            }[c.sourceStatus]
                                        }{' '}
                                        на момент сверки
                                    </p>
                                )}
                                {cabin(c)}
                            </>
                        )}
                        {location && (
                            <p>
                                Последняя отметка · {location.details.place} · {stamp(location.recorded_at)} ·{' '}
                                {location.details.source} · {location.odometer} км{' '}
                                {location.details.fuel_ml != null && ' · ' + location.details.fuel_ml / 1000 + ' л'}
                            </p>
                        )}
                        {can(b, 'dispatcher') && (
                            <button
                                disabled={!b.stops.length}
                                onClick={() =>
                                    open('Отметить положение', command('position'), [
                                        pick(
                                            'location',
                                            'Остановка или стоянка',
                                            b.stops.map((x) => [x.id, x.name]),
                                        ),
                                        optional(num('fuel_ml', 'Остаток, мл')),
                                        field('source', 'Источник сведений'),
                                    ])
                                }
                            >
                                Отметить положение
                            </button>
                        )}
                    </>
                )}
                {!data ? (
                    <p>{log?.error ?? 'Загрузка карточки…'}</p>
                ) : (
                    <>
                        {tab === 'Документы' && (
                            <>
                                {can(b, 'catalog') && (
                                    <button
                                        onClick={() =>
                                            open(
                                                'Документ автобуса',
                                                command('document'),
                                                [
                                                    pick(
                                                        'kind',
                                                        'Вид',
                                                        ['Техосмотр', 'Страховка', 'Регистрация', 'Лицензия'].map(
                                                            (s) => [s, s],
                                                        ),
                                                    ),
                                                    field('number', 'Номер'),
                                                    day('issued', 'Начало действия'),
                                                    day('expires', 'Действует по'),
                                                    check('mandatory', 'Обязателен для выпуска'),
                                                ],
                                                'Для продления обязательного допуска внеси новый документ того же вида с отметкой об обязательности.',
                                            )
                                        }
                                    >
                                        Внести документ
                                    </button>
                                )}
                                <Grid
                                    head={[
                                        'Вид',
                                        'Номер',
                                        'Срок',
                                        'Выпуск',
                                        'На дату смены',
                                        ...(can(b, 'catalog') ? ['Исправление'] : []),
                                    ]}
                                    rows={data.documents.map((x) => [
                                        x.kind,
                                        x.number,
                                        date(x.issued) + ' — ' + date(x.expires),
                                        x.mandatory ? 'Обязателен' : 'Справочно',
                                        x.expires < b.date ? 'Истёк' : x.issued > b.date ? 'Ожидается' : 'Действует',
                                        ...(can(b, 'catalog')
                                            ? [
                                                  <button
                                                      onClick={() =>
                                                          open(
                                                              'Исправить срок документа',
                                                              { ...command('correct_document'), document: x.id },
                                                              [
                                                                  day('expires', 'Действует по', x.expires),
                                                                  field('reason', 'Основание исправления'),
                                                              ],
                                                              x.kind +
                                                                  ' №' +
                                                                  x.number +
                                                                  ' от ' +
                                                                  date(x.issued) +
                                                                  '. Для продления внеси новый документ. Исправление сохранится в истории автобуса.',
                                                          )
                                                      }
                                                  >
                                                      Исправить срок
                                                  </button>,
                                              ]
                                            : []),
                                    ])}
                                />
                            </>
                        )}
                        {tab === 'Агрегаты' && (
                            <>
                                {can(b, 'mechanic') && (
                                    <button
                                        onClick={() =>
                                            open('Установка агрегата', command('install'), [
                                                field('title', 'Агрегат'),
                                                field('serial', 'Серийный номер'),
                                                optional(day('warranty', 'Гарантия по')),
                                            ])
                                        }
                                    >
                                        Установить
                                    </button>
                                )}
                                <Grid
                                    head={['Узел', 'Серийный номер', 'Установка', 'Пробег, км', 'Гарантия', 'Снятие']}
                                    rows={data.components.map((x) => [
                                        x.title,
                                        x.serial,
                                        stamp(x.installed_at),
                                        (x.removed_km ?? bus.odometer) - x.installed_km,
                                        x.warranty ? date(x.warranty) : '—',
                                        x.removed_at ? (
                                            stamp(x.removed_at)
                                        ) : can(b, 'mechanic') ? (
                                            <button
                                                onClick={() =>
                                                    open('Снятие агрегата', { ...command('remove'), component: x.id }, [
                                                        field('reason', 'Основание'),
                                                    ])
                                                }
                                            >
                                                Снять
                                            </button>
                                        ) : (
                                            'Установлен'
                                        ),
                                    ])}
                                />
                            </>
                        )}
                        {tab === 'Рейсы' && (
                            <>
                                <p>Последние 200 назначений</p>
                                <Grid
                                    head={['Дата', 'Маршрут', 'Рейс', 'План', 'Выезд', 'Прибытие', 'Длина']}
                                    rows={data.trips.map((x) => [
                                        date(x.date),
                                        x.code,
                                        x.label,
                                        clock(x.start),
                                        x.cancelled != null ? 'Отменён' : clock(x.departed),
                                        clock(x.arrived),
                                        km(x.meters),
                                    ])}
                                />
                            </>
                        )}
                        {tab === 'ТО' && (
                            <Grid
                                head={['Вид работ', 'К дате', 'Пробег, км', 'Осталось, км']}
                                rows={data.services.map((x) => [
                                    x.title,
                                    date(x.due_date),
                                    x.due_km,
                                    x.due_km - bus.odometer,
                                ])}
                            />
                        )}
                        {tab === 'ГСМ' && (
                            <>
                                <p>Последние 200 заправок</p>
                                <Grid
                                    head={['Смена', 'Одометр, км', 'Объём, л']}
                                    rows={data.fuel.map((x) => [
                                        date(x.date),
                                        x.odometer,
                                        String(x.ml / 1000).replace('.', ','),
                                    ])}
                                />
                            </>
                        )}
                        {tab === 'Инциденты' && (
                            <Grid
                                head={['Дата', 'Дефект', 'Работы', 'Заключение']}
                                rows={incidents.map((x) => [
                                    stamp(x.created_at),
                                    x.defect,
                                    b.orders.find((o) => o.incident_id === x.id)?.work ?? '—',
                                    x.inspection ?? 'Открыт',
                                ])}
                            />
                        )}
                        {tab === 'Экономика' && (
                            <>
                                <p>По последним 200 назначениям и 200 заправкам. Суммы в BYN.</p>
                                <Grid
                                    head={['Смена', 'Статья', 'Сумма']}
                                    rows={[
                                        ...data.trips.map((x) => [
                                            date(x.date),
                                            'Выручка · ' + x.label,
                                            money(x.revenue!),
                                        ]),
                                        ...data.fuel.map((x) => [date(x.date), 'Заправка', money(x.cost!)]),
                                    ]}
                                />
                            </>
                        )}
                        {tab === 'История' && (
                            <Grid
                                head={['Дата', 'Автор', 'Пробег, км', 'Событие']}
                                rows={data.events.map((x) => {
                                    const d = x.details;
                                    return [
                                        stamp(x.recorded_at),
                                        x.author,
                                        x.odometer,
                                        d.action === 'card' ? (
                                            <CardRevision d={d} />
                                        ) : d.action === 'correct_document' && d.previous ? (
                                            d.previous.kind +
                                            ' №' +
                                            d.previous.number +
                                            ' · срок ' +
                                            date(d.previous.expires) +
                                            ' → ' +
                                            date(d.expires) +
                                            ' · ' +
                                            d.reason
                                        ) : d.action === 'position' ? (
                                            d.place +
                                            ' · ' +
                                            d.source +
                                            (d.fuel_ml != null ? ' · ' + d.fuel_ml / 1000 + ' л' : '')
                                        ) : d.action === 'install' ? (
                                            'Установка · ' + d.title + ' · ' + d.serial
                                        ) : d.action === 'remove' ? (
                                            'Снятие · ' + d.reason
                                        ) : (
                                            d.kind + ' · ' + d.number
                                        ),
                                    ];
                                })}
                            />
                        )}
                    </>
                )}
            </section>
        </>
    );
}
