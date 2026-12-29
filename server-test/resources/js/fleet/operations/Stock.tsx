import { Supplies } from '../Registers';
import { optional } from '../office/shared';
import { Plus } from 'lucide-react';
import { type Tools, type Option, can, field, num, pick, money } from '../model';

const movements: Option[] = [
    ['reserve', 'Зарезервировать'],
    ['release', 'Снять резерв'],
    ['consume', 'Списать из резерва'],
    ['return', 'Вернуть со списания'],
    ['request', 'Заявка на поставку'],
    ['withdraw', 'Отозвать заявку'],
    ['fulfill', 'Принять по заявке'],
];
export function Stock({ b, open }: Tools) {
    const edit = can(b, 'stock');
    const orders: Option[] = b.orders
        .filter((o) => !o.finished_at)
        .map((o) => [o.id, 'Наряд №' + o.id + ' · ' + b.incidents.find((i) => i.id === o.incident_id)?.defect]);
    return (
        <>
            <div className="row between heading">
                <h1>Склад запчастей</h1>
                {edit && (
                    <button
                        className="primary"
                        onClick={() =>
                            open('Новая позиция', { type: 'part' }, [
                                field('sku', 'Артикул'),
                                field('name', 'Название'),
                                num('price', 'Цена за штуку, коп.'),
                            ])
                        }
                    >
                        <Plus />
                        Запчасть
                    </button>
                )}
            </div>
            <section className="panel">
                <div className="scroll">
                    <table>
                        <thead>
                            <tr>
                                <th>Позиция</th>
                                <th>Цена, BYN</th>
                                <th>На складе</th>
                                <th>Резерв</th>
                                <th>Свободно</th>
                                <th>Заказано</th>
                                <th>Движение</th>
                            </tr>
                        </thead>
                        <tbody>
                            {b.parts.map((p) => (
                                <tr key={p.id}>
                                    <td data-label="Позиция">
                                        <b>{p.name}</b>
                                        <small>
                                            {p.sku} · {p.unit} · мин. {p.minimum}
                                        </small>
                                    </td>
                                    <td data-label="Цена, BYN">{money(p.price)}</td>
                                    <td data-label="На складе">{p.on_hand}</td>
                                    <td data-label="Резерв">{p.reserved}</td>
                                    <td data-label="Свободно" className={!p.free || p.free < p.minimum ? 'danger' : ''}>
                                        {p.free}
                                    </td>
                                    <td data-label="Заказано">{p.requested}</td>
                                    <td data-label="Движение">
                                        {edit && (
                                            <div className="row">
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Приход · ' + p.name,
                                                            { type: 'movement', kind: 'receive', part: p.id },
                                                            [num('qty', 'Количество', 1)],
                                                        )
                                                    }
                                                >
                                                    Приход
                                                </button>
                                                <button
                                                    onClick={() =>
                                                        open(
                                                            'Пополнение · ' + p.name,
                                                            { type: 'reorder', part: p.id },
                                                            [
                                                                field('unit', 'Единица измерения', p.unit),
                                                                num('minimum', 'Минимальный остаток', p.minimum),
                                                                optional(
                                                                    field('supplier', 'Поставщик', p.supplier ?? ''),
                                                                ),
                                                            ],
                                                        )
                                                    }
                                                >
                                                    Нормы
                                                </button>
                                                <button
                                                    disabled={!orders.length}
                                                    onClick={() =>
                                                        open(p.name, { type: 'movement', part: p.id }, [
                                                            pick('order', 'Открытый наряд', orders),
                                                            pick('kind', 'Операция', movements),
                                                            num('qty', 'Количество', 1),
                                                        ])
                                                    }
                                                >
                                                    По наряду
                                                </button>
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
            <section className="panel">
                <h2>Запчасти по нарядам</h2>
                {!b.balances.length && (
                    <p>Для резервирования или заявки на поставку открой наряд в разделе «Ремонт».</p>
                )}
                {b.balances.map((x) => (
                    <article key={x.order_id + '-' + x.part_id}>
                        <b>
                            Наряд №{x.order_id} · {b.parts.find((p) => p.id === x.part_id)?.name}
                        </b>
                        <p>
                            Заявка {x.requested} · резерв {x.reserved} · списано {x.used} · стоимость {money(x.cost)}{' '}
                            BYN
                        </p>
                    </article>
                ))}
            </section>
            <Supplies b={b} />
        </>
    );
}
