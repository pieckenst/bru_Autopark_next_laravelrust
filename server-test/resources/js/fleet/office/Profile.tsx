import { KeyRound } from 'lucide-react';
import { type Tools, roles } from '../model';
import { leaveFields, office } from './shared';
import { RecordCard } from './RecordCard';
import { passwordFields } from './accountFields';

export function Profile({ b, open }: Tools) {
    const o = b.office,
        me = o.people.find((employee) => employee.id === o.self);
    return (
        <>
            <div className="row between heading">
                <h1>Мой профиль</h1>
                <button
                    onClick={() =>
                        open('Изменение пароля', { type: 'password' }, [
                            { name: 'current_password', kind: 'password', label: 'Текущий пароль' },
                            ...passwordFields,
                        ])
                    }
                >
                    <KeyRound />
                    Сменить пароль
                </button>
            </div>
            <div className="row">
                <span className="badge green">{roles[b.role]}</span>
                <span>{b.depot}</span>
                {me && (
                    <button
                        className="primary"
                        onClick={() => open('Моё заявление', office('leave', { employee: me.id }), leaveFields(b))}
                    >
                        Подать заявление
                    </button>
                )}
            </div>
            {me ? (
                <RecordCard b={b} open={open} e={me} readonly />
            ) : (
                <section className="panel">
                    <h2>Связь с сотрудником</h2>
                    <p>
                        Для доступа к документам, табелю и заявлениям администратор может привязать учётную запись к
                        личному делу.
                    </p>
                </section>
            )}
        </>
    );
}
