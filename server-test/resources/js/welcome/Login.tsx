import { useForm } from '@inertiajs/react';
import { useState, type ReactNode } from 'react';
import { ArrowRight, BusFront, CircleHelp, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail } from 'lucide-react';

function ProductMark() {
    return (
        <div className="auth-mark" aria-hidden="true">
            <BusFront />
        </div>
    );
}

function LoginBackdrop() {
    return (
        <svg className="auth-backdrop" viewBox="0 0 1600 900" preserveAspectRatio="none" aria-hidden="true">
            <path d="M800 0v900" />
            <circle cx="800" cy="450" r="690" />
            <circle cx="800" cy="450" r="465" />
            <path d="M0 450h1600" />
        </svg>
    );
}

function LoginField({
    id,
    label,
    type,
    value,
    placeholder,
    error,
    onChange,
    autoComplete,
    trailing,
}: {
    id: string;
    label: string;
    type: string;
    value: string;
    placeholder: string;
    error?: string;
    onChange: (value: string) => void;
    autoComplete: string;
    trailing?: ReactNode;
}) {
    return (
        <div className="auth-field">
            <label htmlFor={id}>{label}</label>
            <div className={`auth-input-wrap${error ? ' has-error' : ''}`}>
                <span className="auth-input-icon" aria-hidden="true">
                    {type === 'email' ? <Mail /> : <LockKeyhole />}
                </span>
                <input
                    id={id}
                    type={type}
                    autoComplete={autoComplete}
                    required
                    value={value}
                    placeholder={placeholder}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? `${id}-error` : undefined}
                    onChange={(event) => onChange(event.target.value)}
                />
                {trailing}
            </div>
            {error && (
                <span className="auth-field-error" id={`${id}-error`}>
                    {error}
                </span>
            )}
        </div>
    );
}

function AuthFooter() {
    return (
        <footer className="auth-footer">
            <span>Автопарк · система управления перевозками</span>
            <span>Доступ предоставляется сотрудникам предприятия</span>
        </footer>
    );
}

export function Login() {
    const form = useForm({ email: '', password: '' });
    const [passwordVisible, setPasswordVisible] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const emailError = typeof form.errors.email === 'string' ? form.errors.email : undefined;
    const passwordError = typeof form.errors.password === 'string' ? form.errors.password : undefined;

    return (
        <main className="login">
            <LoginBackdrop />
            <header className="auth-topbar">
                <div className="auth-topbar-brand">
                    <ProductMark />
                    <span>Автопарк</span>
                </div>
                <span className="auth-topbar-note">Рабочая система предприятия</span>
            </header>

            <div className="auth-content">
                <section className="auth-card" aria-labelledby="auth-title">
                    <div className="auth-card-brand">
                        <ProductMark />
                    </div>
                    <div className="auth-heading">
                        <h1 id="auth-title">Вход в систему</h1>
                        <p>Управление пассажирскими перевозками</p>
                    </div>

                    <form
                        className="auth-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            form.post('/login', { onFinish: () => form.reset('password') });
                        }}
                    >
                        <LoginField
                            id="login-email"
                            label="Электронная почта"
                            type="email"
                            autoComplete="username"
                            placeholder="name@company.ru"
                            value={form.data.email}
                            error={emailError}
                            onChange={(value) => form.setData('email', value)}
                        />
                        <LoginField
                            id="login-password"
                            label="Пароль"
                            type={passwordVisible ? 'text' : 'password'}
                            autoComplete="current-password"
                            placeholder="Введите пароль"
                            value={form.data.password}
                            error={passwordError}
                            onChange={(value) => form.setData('password', value)}
                            trailing={
                                <button
                                    className="auth-password-toggle"
                                    type="button"
                                    aria-label={passwordVisible ? 'Скрыть пароль' : 'Показать пароль'}
                                    aria-pressed={passwordVisible}
                                    onClick={() => setPasswordVisible((visible) => !visible)}
                                >
                                    {passwordVisible ? <EyeOff /> : <Eye />}
                                </button>
                            }
                        />

                        {form.hasErrors && !emailError && !passwordError && (
                            <p className="auth-error" role="alert">
                                Не удалось выполнить вход. Проверьте данные и повторите попытку.
                            </p>
                        )}

                        <button
                            className="primary auth-submit"
                            type="submit"
                            disabled={form.processing}
                            aria-busy={form.processing}
                        >
                            {form.processing ? (
                                <>
                                    <LoaderCircle className="auth-spinner" aria-hidden="true" />
                                    Проверяем данные…
                                </>
                            ) : (
                                <>
                                    Войти
                                    <ArrowRight aria-hidden="true" />
                                </>
                            )}
                        </button>
                        <p className="auth-agreement">
                            Используйте учётные данные, предоставленные администратором системы.
                        </p>
                    </form>

                    <div className="auth-help">
                        <button
                            className="auth-help-toggle"
                            type="button"
                            aria-expanded={helpOpen}
                            onClick={() => setHelpOpen((open) => !open)}
                        >
                            <CircleHelp aria-hidden="true" />
                            {helpOpen ? 'Скрыть информацию' : 'Нужна помощь со входом?'}
                        </button>
                        {helpOpen && (
                            <p className="auth-help-panel" role="status">
                                Обратитесь к администратору доступа вашего автопарка, чтобы проверить учётную запись.
                            </p>
                        )}
                    </div>
                </section>
                <p className="auth-security-note">
                    <LockKeyhole aria-hidden="true" />
                    Доступ к рабочим данным защищён учётной записью
                </p>
            </div>

            <AuthFooter />
        </main>
    );
}
