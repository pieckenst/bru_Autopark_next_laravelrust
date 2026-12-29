import { mogilevBatch } from './mileage';
import { BusFront } from 'lucide-react';
import { useState } from 'react';
import { type Tools, date } from './model';

function SourceNotice({ storageKey, profile }: { storageKey: string; profile: boolean }) {
    const [visible, show] = useState(() => {
        if (typeof window === 'undefined') return true;
        try {
            return window.localStorage.getItem(storageKey) !== 'hidden';
        } catch {
            return true;
        }
    });
    function change(next: boolean) {
        show(next);
        try {
            if (next) window.localStorage.removeItem(storageKey);
            else window.localStorage.setItem(storageKey, 'hidden');
        } catch {
            // With storage disabled the choice still applies while this park is open.
        }
    }
    return (
        <>
            {visible && (
                <div className="source-notice">
                    <details className="mogilev-note">
                        <summary>Могилёв · расписание из источника, работа парка смоделирована</summary>
                        <p>
                            Отправления от конечных и названия остановок взяты из BTrans на 17.12.2026. Полная выборка
                            доступна в разделе «Расписания» → «Отправления из источников». Для 7 из 88 направлений время
                            отправления неизвестно.
                        </p>
                        <p>
                            При заполнении созданы три утренние смены по 120 рейсов. Время в пути, расстояния, спрос и
                            фактическое выполнение рассчитаны для работы диспетчера. Тарифы взяты с сайта перевозчика.
                        </p>
                        <p>
                            Реестр Fotobus дал госномера, модели, статусы и известные бортовые номера и годы выпуска.
                            Комплектация, документы, пробег, персонал, ремонт, склад и денежные операции смоделированы.
                        </p>
                    </details>
                    <button
                        type="button"
                        className="no-print"
                        aria-label="Скрыть памятку об источниках"
                        title="Вернуть можно в разделе «Мой профиль»"
                        onClick={() => change(false)}
                    >
                        Скрыть
                    </button>
                </div>
            )}
            {profile && (
                <section className="panel no-print">
                    <label className="toggle">
                        Показывать памятку об источниках данных
                        <input type="checkbox" checked={visible} onChange={(e) => change(e.target.checked)} />
                    </label>
                    <small>Настройка действует для этой учётной записи и выбранного автопарка в этом браузере.</small>
                </section>
            )}
        </>
    );
}

export function MogilevData({ b, open, profile = false }: Tools & { profile?: boolean }) {
    if (b.demo && profile)
        return (
            <p className="panel">
                Начальный набор записей смоделирован. Сведения о перевозках и персонале требуют сверки с документами
                предприятия.
            </p>
        );
    if (b.mogilev_populated) {
        const userId = b.office.uid;
        const key = 'autopark.sourceNotice.' + userId + '.' + b.depot_id;
        return <SourceNotice key={key} storageKey={key} profile={profile} />;
    }
    if (
        b.role !== 'admin' ||
        b.buses.length ||
        b.lines.length ||
        !b.network.batches.some((x) => x.version === mogilevBatch)
    )
        return null;
    return (
        <section className="panel row between mogilev-start">
            <div>
                <h2>Подготовить автопарк к работе</h2>
                <p>
                    233 машины из открытого реестра и расписание Могилёва. Данные 976 сотрудников, ремонты и работа трёх
                    смен смоделированы.
                </p>
            </div>
            <button
                type="button"
                className="primary"
                onClick={() =>
                    open(
                        'Заполнить автопарк',
                        { type: 'populate_mogilev' },
                        [],
                        'В парке «' +
                            b.depot +
                            '» появятся рейсы на ' +
                            date(b.date) +
                            ' и два предыдущих дня. Отправления взяты из BTrans. Данные о кадрах, комплектации, ремонте, продажах и расчётах смоделированы. Операция выполняется один раз. Другие парки сохранятся.',
                    )
                }
            >
                <BusFront /> Заполнить автопарк
            </button>
        </section>
    );
}
