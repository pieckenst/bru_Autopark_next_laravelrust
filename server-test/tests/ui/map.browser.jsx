import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Map as LeafletMap } from 'leaflet';
import '../../resources/css/app.css';
import { Datasets } from '../../resources/js/fleet/Datasets';
import { Routes } from '../../resources/js/fleet/Network';

const date = '2026-12-20';
const datasets = [1, 2, 3].map((id) => ({
    id,
    count: 1,
    history: [],
    checksum: String(id),
    state: id === 1 ? 'active' : 'archived',
    manifest: {
        kind: 'stops',
        version: 'v' + id,
        starts: date,
        ends: date,
        retrieved: date,
        source: 'OSM',
        license: 'ODbL',
        quality: 'estimate',
        routing: { line: 1 },
    },
}));
const b = {
    id: 7,
    date,
    role: 'admin',
    office: { permissions: [] },
    datasets,
    lines: [{ id: 2, code: '2', variant: 1, path: [1, 2], meters: 1500 }],
    transfers: [],
    stops: [
        { id: 1, name: 'Парк', latitude: 53, longitude: 30 },
        { id: 2, name: 'Вокзал' },
    ],
};
const root = createRoot(document.querySelector('main'));
const maps = [];
LeafletMap.addInitHook(function () {
    maps.push(this);
});
function check(ok, label) {
    if (!ok) throw Error(label);
}
const find = (selector) => document.querySelector(selector);
const button = (text) => Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === text);
const delay = () => new Promise((resolve) => setTimeout(resolve, 25));
async function wait(condition, message) {
    for (let i = 0; i < 100; i++) {
        if (condition()) return;
        await delay();
    }
    throw Error(message);
}
function change(select, value) {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
}

async function run() {
    let release;
    let offline = false;
    window.fetch = async (url) => {
        if (url.endsWith('/osm-stops'))
            return Response.json([
                {
                    id: 'node/3',
                    name: 'Вокзал',
                    kind: 'stop',
                    date: date + 'T12:00:00Z',
                    received: date,
                    points: [[30.1, 53.1]],
                },
            ]);
        if (offline) throw new TypeError('offline');
        const against = Number(new URL(url, 'https://local.invalid').searchParams.get('against'));
        if (against === 3)
            await new Promise((resolve) => {
                release = resolve;
            });
        const point = { id: 'same', stop: 1, geometry: { type: 'Point', coordinates: [against === 3 ? 31 : 30, 53] } };
        return Response.json({ against, manifest: datasets[0].manifest, features: [point], changes: [] });
    };
    const board = { ...b, has_osm_stops: true };
    const open = () => {};
    flushSync(() =>
        root.render(
            <Routes
                b={board}
                open={open}
                datasets={(onPreview, initialLayer) => (
                    <Datasets b={board} open={open} onPreview={onPreview} initialLayer={initialLayer} />
                )}
            />,
        ),
    );
    await wait(() => find('.mobile-route-picker select'), 'Нет выбора направления');
    const mobile = window.innerWidth <= 760;
    const picker = find('.mobile-route-picker select');
    const line = find('.line-list button[title]');
    check(
        mobile ? picker.clientWidth > 0 && !line.clientWidth : line.clientWidth > 0 && !picker.clientWidth,
        'Конфликт списков направлений',
    );
    if (mobile) change(picker, '2');
    else line.click();
    await wait(
        () => find('.platform-draft select:not(:disabled)'),
        'Активный пакет закрыл черновик другого направления',
    );
    check(
        find('.platform-draft').textContent.includes('Вокзал') &&
            document.querySelectorAll('.platform-draft select').length === 1,
        'Лишние платформы',
    );
    check(find('.map-canvas').clientWidth > 0 && find('.map-canvas').clientHeight > 0, 'Нулевой размер карты');
    find('.platform-draft').open = true;
    change(find('.platform-draft select'), 'node/3');
    maps[0].setView([53.05, 30.05], 13, { animate: false });
    button('Платформы').focus();
    button('Платформы').click();
    const selector = 'select[aria-label="Объект карты"]';
    await wait(() => find(selector) && !button('В границы').disabled, 'Первая версия не открылась');
    change(find(selector), 'same');
    await wait(() => button('Уточнить координаты'), 'Не выбран объект');
    button('Уточнить координаты').click();
    await wait(() => find('.map-form'), 'Нет формы корректировки');
    change(find('select[aria-label="Сравнить с версией"]'), '3');
    await wait(() => release && !find(selector), 'Старый объект остался в DOM');
    check(!find('.map-form') && button('В границы').disabled, 'Старая правка доступна при загрузке');
    release();
    await wait(
        () => find(selector) && !button('В границы').disabled && Math.abs(maps[0].getCenter().lng - 31) < 0.01,
        'Карта не перешла к новым границам',
    );
    check(
        maps.length === 1 && !find(selector).value && !find('.map-form'),
        'Сменился экземпляр карты или перенеслась правка',
    );

    check(
        document.querySelectorAll('.leaflet-container').length === 1 && find('.map-canvas').clientWidth > 0,
        'Вторая карта или скрытый слой',
    );
    check(document.documentElement.scrollWidth <= window.innerWidth + 1, 'Горизонтальная прокрутка при сравнении');
    offline = true;
    change(find('select[aria-label="Сравнить с версией"]'), '2');
    await wait(
        () => button('Повторить загрузку объектов') && !button('В границы').disabled,
        'Ошибка сравнения заблокировала карту',
    );
    check(!find(selector) && !find('.map-form'), 'Объекты остались при ошибке');
    offline = false;
    button('Повторить загрузку объектов').focus();
    button('Повторить загрузку объектов').click();
    await wait(() => find(selector) && !button('Повторить загрузку объектов'), 'Повтор загрузки не сработал');
    check(find('.route-tools').contains(document.activeElement), 'Потерян фокус после повтора');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !find('.route-tools') && document.activeElement === button('Платформы'), 'Не восстановлен фокус');
    await wait(
        () => !find(selector) && !find('.route-tools') && Math.abs(maps[0].getCenter().lng - 30.05) < 0.001,
        'Не восстановилась область маршрута',
    );
    check(
        maps[0].getZoom() === 13 && find('.platform-draft select').value === 'node/3',
        'Потерян масштаб или выбор платформы',
    );
    button('Источники и импорт').click();
    await wait(() => find('.route-tools input[type="file"]'), 'Импорт не открылся');
    check(
        maps.length === 1 && find('.map-canvas').clientWidth > 0 && find('tr[aria-selected="true"]'),
        'Потеряны карта или выбор в реестре',
    );
    button('Геоданные').click();
    await wait(() => find(selector), 'Не открылись геоданные');
    release = undefined;
    change(find('select[aria-label="Сравнить с версией"]'), '3');
    await wait(() => release, 'Нет отложенного запроса');
    flushSync(() => root.render(<Routes b={{ ...board, role: 'viewer', datasets: undefined }} open={open} />));
    release();
    await delay();
    check(
        !find(selector) && !find('.route-tools') && !find('.platform-draft') && !button('Геоданные'),
        'Запоздалый ответ вернул инструменты после отзыва прав',
    );
    check(maps.length === 1 && !button('В границы').disabled, 'Карта недоступна после смены прав');
}
function finish(message) {
    window.parent.postMessage({ type: 'map-result', message }, '*');
}
run()
    .then(() => finish('map-ok'))
    .catch((error) => finish(String(error)));
