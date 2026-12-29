import { type Board, type Field, field, pick } from '../model';
import { day, email, optional, postList } from './shared';
import type { Office, Person } from './types';

export const identityFields = (employee?: Person): Field[] => [
    field('number', 'Табельный номер', employee?.personnel_no),
    field('surname', 'Фамилия', employee?.surname),
    field('given', 'Имя', employee?.given_name),
    optional(field('patronymic', 'Отчество', employee?.patronymic)),
    optional(field('phone', 'Телефон', employee?.phone)),
    optional(email(employee?.email)),
];

export const orderFields = (b: Board) => [
    day('date', 'Действует с', b.date),
    field('order', 'Номер приказа'),
    field('basis', 'Основание'),
];

export const positionField = (b: Board, id?: number) => pick('position', 'Должность и подразделение', postList(b), id);

export function credentialValidity(c: Office['credentials'][number], dt: string) {
    if (c.revoked_at && c.revoked_at <= dt) return 'Отозван';
    if (c.issued > dt) return 'Ожидается';
    const end = [c.expires, c.revoked_at].filter((x): x is string => !!x).sort()[0];
    if (!end) return 'Бессрочно';
    const days = (Date.parse(end) - Date.parse(dt)) / 86400000;
    return days < 0 ? 'Истёк' : days <= 30 ? 'До 30 дней' : 'Действует';
}
