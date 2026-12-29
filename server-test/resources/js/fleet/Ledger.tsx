import { useState } from 'react';
import { type Tools, can, date, field, money, num, pick, stamp } from './model';
import { Grid, Tabs } from '../components/Controls';
import { Register } from '../components/RegistryReport';
import { day, hours } from './office/shared';

type Entry = { day: string; minutes: number; kind: string; rate: number; amount: number };
type Sheet = {
    id: number;
    items: Entry[];
    base: number;
    bonus: number;
    deduction: number;
    reason: string;
    net: number;
    approved_at: string | null;
    paid_at: string | null;
    reference: string | null;
};
export type LedgerData = {
    purchases: {
        id: number;
        part_id: number;
        reference: string;
        supplier: string;
        qty: number;
        price: number;
        received: number;
        due: string;
        paid?: number;
        debt?: number;
        receipts: { reference: string; date: string; qty: number }[];
        payments: { reference: string; date: string; amount: number }[];
    }[];
    wages: {
        employee: number;
        personnel_no: string;
        name: string;
        period: string;
        pending: number;
        items: Entry[];
        base: number;
        sheet: Sheet | null;
        stale: boolean;
    }[];
};
const action = (action: string, data: Record<string, unknown> = {}) => ({ type: 'ledger', action, ...data });
export function Ledger({ b, open }: Tools) {
    const stock = can(b, 'stock'),
        finance = can(b, 'finance');
    const [selected, set] = useState('Снабжение');
    const tab = finance ? selected : 'Снабжение';
    const { purchases, wages } = b.ledger;
    const outstanding = wages.reduce((sum, w) => sum + (w.sheet?.approved_at && !w.sheet.paid_at ? w.sheet.net : 0), 0);
    return (
        <>
            <div className="row between heading">
                <h1>Расчёты</h1>
                {stock && tab === 'Снабжение' && (
                    <button
                        className="primary"
                        disabled={!b.parts.length}
                        onClick={() =>
                            open('Заказ поставщику', action('purchase'), [
                                pick(
                                    'part',
                                    'Позиция',
                                    b.parts.map((p) => [p.id, p.sku + ' · ' + p.name + ' · ' + p.unit]),
                                ),
                                field('supplier', 'Поставщик'),
                                field('reference', 'Номер заказа'),
                                num('qty', 'Количество'),
                                num('price', 'Цена за единицу, коп.'),
                                day('due', 'Срок поставки'),
                            ])
                        }
                    >
                        Заказать
                    </button>
                )}
            </div>
            {finance && <Tabs items={['Снабжение', 'Персонал']} selected={tab} change={set} />}
            {tab === 'Снабжение' ? (
                <section className="panel">
                    <h2>Заказы и приёмка</h2>
                    <p>
                        Принято на {money(purchases.reduce((s, p) => s + p.received * p.price, 0))} BYN
                        {finance &&
                            ' · долг поставщикам ' + money(purchases.reduce((s, p) => s + (p.debt ?? 0), 0)) + ' BYN'}
                    </p>
                    <Grid
                        head={[
                            'Поставщик',
                            'Позиция',
                            'Срок',
                            'Получено',
                            'Цена, BYN',
                            ...(finance ? ['Оплачено', 'Долг'] : []),
                            'Операции',
                        ]}
                        rows={purchases.map((p) => {
                            const part = b.parts.find((x) => x.id === p.part_id);
                            const left = p.qty - p.received;
                            const debt = p.debt;
                            return [
                                <details>
                                    <summary>
                                        {p.supplier} · №{p.reference}
                                    </summary>
                                    {p.receipts.map((x) => (
                                        <p key={x.reference}>
                                            Приход №{x.reference} · {stamp(x.date)} · {x.qty} {part?.unit}
                                        </p>
                                    ))}
                                    {finance &&
                                        p.payments.map((x) => (
                                            <p key={x.reference}>
                                                Платёж №{x.reference} · {stamp(x.date)} · {money(x.amount)} BYN
                                            </p>
                                        ))}
                                </details>,
                                part?.name,
                                <span className={left && p.due < b.office.today ? 'danger' : ''}>{date(p.due)}</span>,
                                p.received + ' / ' + p.qty + ' ' + part?.unit,
                                money(p.price),
                                ...(finance
                                    ? [p.paid == null ? '—' : money(p.paid), debt == null ? '—' : money(debt)]
                                    : []),
                                <div className="row">
                                    {stock && left > 0 && (
                                        <button
                                            onClick={() =>
                                                open(
                                                    'Приёмка на склад',
                                                    action('receive', { purchase: p.id }),
                                                    [field('reference', 'Накладная'), num('qty', 'Количество', left)],
                                                    p.supplier + ' · ' + part?.name,
                                                )
                                            }
                                        >
                                            Принять
                                        </button>
                                    )}
                                    {finance && debt != null && debt > 0 && (
                                        <button
                                            onClick={() =>
                                                open(
                                                    'Регистрация оплаты',
                                                    action('pay_supplier', { purchase: p.id }),
                                                    [
                                                        field('reference', 'Номер платежа'),
                                                        num('amount', 'Сумма, коп.', debt),
                                                    ],
                                                    'По документам банка. Остаток ' + money(debt) + ' BYN.',
                                                )
                                            }
                                        >
                                            Учесть оплату
                                        </button>
                                    )}
                                    {!left && (finance ? debt === 0 && 'Закрыт' : 'Принято')}
                                </div>,
                            ];
                        })}
                        empty="Заказов пока нет. Позиции для заказа добавляются на складе."
                    />
                </section>
            ) : (
                <>
                    <section className="panel">
                        <h2>Расчёт заработной платы · {b.date.slice(0, 7)}</h2>
                        <p>
                            Осталось выплатить по утверждённым листкам {money(outstanding)} BYN. Месяц определяется
                            датой начала работы. Суммы в BYN.
                        </p>
                        {!wages.length && <p>В этом месяце в табеле нет записей.</p>}
                        {wages.map((w) => {
                            const p = w.sheet;
                            const own = w.employee === b.office.self;
                            return (
                                <article key={w.employee}>
                                    <div className="row between">
                                        <b>
                                            {w.personnel_no} · {w.name}
                                        </b>
                                        <div className="row">
                                            <span className="badge">
                                                {p?.paid_at
                                                    ? 'Выплачено'
                                                    : p?.approved_at
                                                      ? 'Утверждено'
                                                      : w.pending
                                                        ? 'Не подтверждено записей · ' + w.pending
                                                        : p
                                                          ? w.stale
                                                              ? 'Нужен перерасчёт'
                                                              : 'Подготовлено'
                                                          : 'По табелю'}
                                            </span>
                                            {!own && !p?.approved_at && (
                                                <button
                                                    disabled={w.pending > 0}
                                                    onClick={() =>
                                                        open(
                                                            'Расчётный листок',
                                                            action('prepare', { employee: w.employee }),
                                                            [
                                                                num('bonus', 'Доплата, коп.', p?.bonus ?? 0),
                                                                num('deduction', 'Удержание, коп.', p?.deduction ?? 0),
                                                                field('reason', 'Основание', p?.reason),
                                                            ],
                                                            w.name + ' · по табелю ' + money(w.base) + ' BYN',
                                                        )
                                                    }
                                                >
                                                    {p ? 'Пересчитать' : 'Рассчитать'}
                                                </button>
                                            )}
                                            {!own && p && !p.approved_at && (
                                                <button
                                                    disabled={!!w.pending || w.stale}
                                                    onClick={() =>
                                                        open(
                                                            'Утвердить расчёт',
                                                            action('approve', { sheet: p.id }),
                                                            [],
                                                            w.name +
                                                                ' · ' +
                                                                money(p.net) +
                                                                ' BYN. Табель сотрудника за месяц будет закрыт.',
                                                        )
                                                    }
                                                >
                                                    Утвердить
                                                </button>
                                            )}
                                            {!own && p?.approved_at && !p.paid_at && (
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Подтвердить выплату',
                                                            action('pay', { sheet: p.id }),
                                                            [field('reference', 'Платёжный документ')],
                                                            w.name +
                                                                ' · ' +
                                                                money(p.net) +
                                                                ' BYN. Только регистрация по документу.',
                                                        )
                                                    }
                                                >
                                                    Учесть выплату
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <details>
                                        <summary>
                                            По табелю {money(w.base)}{' '}
                                            {p && ' · ' + (w.stale ? 'прежний расчёт ' : 'к выплате ') + money(p.net)}
                                        </summary>
                                        <Grid
                                            head={['День', 'Вид', 'Минуты', 'Тариф', 'Начислено']}
                                            rows={w.items.map((i) => [
                                                date(i.day),
                                                hours[i.kind],
                                                i.minutes,
                                                money(i.rate),
                                                money(i.amount),
                                            ])}
                                        />
                                        {p && (
                                            <p>
                                                {p.reason} · доплата {money(p.bonus)} · удержано {money(p.deduction)}{' '}
                                                {p.paid_at && ' · ' + stamp(p.paid_at) + ' · ' + p.reference}
                                            </p>
                                        )}
                                    </details>
                                </article>
                            );
                        })}
                    </section>
                    <Register
                        b={b}
                        title="Расчётная ведомость"
                        head={['Таб. №', 'Сотрудник', 'По тарифу', 'Доплата', 'Удержано', 'К выплате', 'Платёж']}
                        rows={wages.flatMap((w) =>
                            w.sheet?.approved_at
                                ? [
                                      [
                                          w.personnel_no,
                                          w.name,
                                          money(w.sheet.base),
                                          money(w.sheet.bonus),
                                          money(w.sheet.deduction),
                                          money(w.sheet.net),
                                          w.sheet.reference ?? 'Ожидается',
                                      ],
                                  ]
                                : [],
                        )}
                        note="В ведомость входят утверждённые расчёты за выбранный месяц."
                    />
                </>
            )}
        </>
    );
}
