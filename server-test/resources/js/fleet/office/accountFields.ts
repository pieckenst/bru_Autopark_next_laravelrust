import type { Field } from '../model';

export const passwordFields: Field[] = [
    { name: 'password', label: 'Новый пароль · от 10 символов', kind: 'password' },
    { name: 'confirm', label: 'Повтор пароля', kind: 'password' },
];
