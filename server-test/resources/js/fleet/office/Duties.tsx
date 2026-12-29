import { useState } from 'react';
import { Plus } from 'lucide-react';
import { type Tools, at, can, clock, date, num, pick, field } from '../model';
import { Grid, Search, Status } from '../../components/Controls';
import { choices, day, hours, office, optional, person, staff } from './shared';
import type { Office } from './types';

export function Duties({ b, open, employee }: Tools & { employee?: number }) {
    const [query, filter] = useState('');
    const o = b.office,
        edit = !employee && can(b, 'time');
    const add = () =>
        open(
            'Построить график',
            office('duty'),
            [
                pick('employee', 'Сотрудник', staff(b)),
                day('first', 'Первый день', b.date),
                day('last', 'Последний день включительно', b.date),
                pick(
                    'pattern',
                    'Повторение',
                    choices({
                        daily: 'Каждый день',
                        workdays: 'Понедельник — пятница',
                        '2on2off': 'Два через два',
                        alternate: 'Через день',
                    }),
                ),
                pick(
                    'kind',
                    'Занятость',
                    choices(hours).filter((x) => x[0] !== 'overtime'),
                ),
                at('start', 'Начало', 420),
                at('end', 'Конец', 960),
                num('pause', 'Перерывы, мин', 60),
            ],
            'Серия создаётся целиком или отклоняется при пересечении с работой или отсутствием. Для ночной смены укажи конец после 24:00.',
        );
    const rows = o.duties.filter(
        (x) =>
            (!employee || x.employee_id === employee) &&
            person(b, x.employee_id).toLowerCase().includes(query.trim().toLowerCase()),
    );
    function actual(x: Office['duties'][number]) {
        const date = x.starts.slice(0, 10),
            start = Number(x.starts.slice(11, 13)) * 60 + Number(x.starts.slice(14, 16));
        open(
            'Внести фактическое время',
            office('hours', { employee: x.employee_id, date }),
            [
                pick('kind', 'Вид', choices(hours), x.kind),
                at('start', 'Начало', start),
                at('end', 'Конец', start + x.minutes + x.pause),
                num('pause', 'Перерыв, мин', x.pause),
                optional(field('note', 'Примечание')),
            ],
            person(b, x.employee_id) + ' · ' + date,
        );
    }
    return (
        <section className="panel">
            <div className="row between">
                <h2>План работы · {b.date.slice(0, 7)}</h2>
                <div className="row no-print">
                    {!employee && <Search label="Поиск по ФИО" value={query} set={filter} />}
                    {edit && (
                        <button className="primary" onClick={add}>
                            <Plus />
                            Построить график
                        </button>
                    )}
                </div>
            </div>
            <Grid
                head={['Сотрудник', 'Дата', 'Окно', 'Часы', 'Занятость', 'Доступность', 'Действия']}
                rows={rows.map((x) => {
                    const recorded = o.hours.some(
                        (h) =>
                            h.employee_id === x.employee_id &&
                            h.work_date === x.starts.slice(0, 10) &&
                            clock(h.start_min) === x.starts.slice(11, 16),
                    );
                    return [
                        person(b, x.employee_id),
                        date(x.starts),
                        x.starts.slice(11, 16) +
                            ' — ' +
                            x.ends.slice(11, 16) +
                            (x.ends.slice(0, 10) !== x.starts.slice(0, 10) ? ' +1' : ''),
                        clock(x.minutes),
                        hours[x.kind],
                        <Status issue={x.issue} ok={recorded ? 'В табеле' : 'По плану'} />,
                        edit && !recorded && (
                            <div className="row">
                                <button onClick={() => actual(x)}>В табель</button>
                                <button
                                    onClick={() =>
                                        open(
                                            'Снять плановую смену',
                                            office('remove_duty', { id: x.id, employee: x.employee_id }),
                                            [],
                                            person(b, x.employee_id) +
                                                ' · ' +
                                                date(x.starts) +
                                                '. Проверь назначения на эту дату.',
                                        )
                                    }
                                >
                                    Снять
                                </button>
                            </div>
                        ),
                    ];
                })}
            />
            {can(b, 'hr') && (
                <p>
                    Обязательную проверку графика для выпуска и назначения на ремонт можно включить в личном деле
                    сотрудника.
                </p>
            )}
        </section>
    );
}
