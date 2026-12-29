import { useForm } from '@inertiajs/react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import {
    ArrowLeft,
    ArrowRight,
    BusFront,
    CircleHelp,
    Eye,
    EyeOff,
    LoaderCircle,
    LockKeyhole,
    Mail,
} from 'lucide-react';
import { ResponsiveButton } from '../components/ResponsiveButton';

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
    inputRef,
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
    inputRef?: Ref<HTMLInputElement>;
}) {
    return (
        <div className="auth-field">
            <label htmlFor={id}>{label}</label>
            <div className={`auth-input-wrap${error ? ' has-error' : ''}`}>
                <span className="auth-input-icon" aria-hidden="true">
                    {type === 'email' ? <Mail /> : <LockKeyhole />}
                </span>
                <input
                    ref={inputRef}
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
                <span className="auth-field-error" id={`${id}-error`} role="alert">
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
    const [stage, setStage] = useState<'email' | 'password'>('email');
    const [checkingEmail, setCheckingEmail] = useState(false);
    const [emailFormatError, setEmailFormatError] = useState('');
    const [passwordVisible, setPasswordVisible] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const emailInput = useRef<HTMLInputElement>(null);
    const passwordInput = useRef<HTMLInputElement>(null);
    const email = form.data.email.trim();
    const credentialsError = form.hasErrors;

    useEffect(() => {
        if (stage === 'email') emailInput.current?.focus();
        if (stage === 'password') passwordInput.current?.focus();
    }, [stage]);

    function advanceToPassword(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const input = emailInput.current;
        if (!input) return;
        input.value = input.value.trim();
        form.setData('email', input.value);
        if (!input.validity.valid) {
            setEmailFormatError(
                input?.validity.valueMissing ? 'Укажите электронную почту.' : 'Проверьте формат электронной почты.',
            );
            input?.focus();
            return;
        }

        setEmailFormatError('');
        form.clearErrors();
        setCheckingEmail(true);
        window.setTimeout(() => {
            form.setData('email', email);
            setCheckingEmail(false);
            setStage('password');
        }, 420);
    }

    function submitPassword(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        form.post('/login', {
            onFinish: () => form.reset('password'),
        });
    }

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
                <section
                    className={`auth-card${checkingEmail ? ' is-checking-email' : ''}`}
                    aria-labelledby="auth-title"
                >
                    <div className="auth-card-brand">
                        <ProductMark />
                    </div>
                    <div className="auth-heading">
                        <h1 id="auth-title">{stage === 'email' ? 'Вход в систему' : 'Введите пароль'}</h1>
                        <p>
                            {stage === 'email'
                                ? 'Управление пассажирскими перевозками'
                                : 'Введите пароль от рабочей учётной записи'}
                        </p>
                    </div>

                    {checkingEmail ? (
                        <div className="auth-checking" role="status" aria-label="Продолжение входа">
                            <LoaderCircle className="auth-spinner" aria-hidden="true" />
                        </div>
                    ) : (
                        <div className="auth-stage" key={stage}>
                            {stage === 'email' ? (
                                <form className="auth-form" noValidate onSubmit={advanceToPassword}>
                                    <LoginField
                                        id="login-email"
                                        label="Электронная почта"
                                        type="email"
                                        autoComplete="username"
                                        placeholder="name@company.ru"
                                        value={form.data.email}
                                        error={emailFormatError}
                                        onChange={(value) => {
                                            form.setData('email', value);
                                            setEmailFormatError('');
                                        }}
                                        inputRef={emailInput}
                                    />
                                    <ResponsiveButton
                                        className="primary auth-submit"
                                        type="submit"
                                        label="Продолжить"
                                        icon={<ArrowRight />}
                                        compactAtNarrow
                                    />
                                    <p className="auth-agreement">
                                        Используйте учётную запись, предоставленную администратором системы.
                                    </p>
                                </form>
                            ) : (
                                <form className="auth-form" onSubmit={submitPassword}>
                                    <div className="auth-account">
                                        <span className="auth-account-icon" aria-hidden="true">
                                            <Mail />
                                        </span>
                                        <span className="auth-account-email">{email}</span>
                                        <button
                                            className="auth-account-edit"
                                            type="button"
                                            aria-label="Изменить электронную почту"
                                            onClick={() => {
                                                form.reset('password');
                                                form.clearErrors();
                                                setPasswordVisible(false);
                                                setStage('email');
                                            }}
                                        >
                                            <ArrowLeft aria-hidden="true" />
                                        </button>
                                    </div>
                                    {credentialsError && (
                                        <p className="auth-error" role="alert">
                                            Не удалось выполнить вход. Проверьте электронную почту и пароль.
                                        </p>
                                    )}
                                    <LoginField
                                        id="login-password"
                                        label="Пароль"
                                        type={passwordVisible ? 'text' : 'password'}
                                        autoComplete="current-password"
                                        placeholder="Введите пароль"
                                        value={form.data.password}
                                        onChange={(value) => form.setData('password', value)}
                                        inputRef={passwordInput}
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
                                    <ResponsiveButton
                                        className="primary auth-submit"
                                        type="submit"
                                        disabled={form.processing}
                                        aria-busy={form.processing}
                                        label={form.processing ? 'Выполняется вход' : 'Войти'}
                                        icon={
                                            form.processing ? <LoaderCircle className="auth-spinner" /> : <ArrowRight />
                                        }
                                        compactAtNarrow
                                    />
                                    <p className="auth-agreement">Используйте пароль от рабочей учётной записи.</p>
                                </form>
                            )}
                        </div>
                    )}

                    <div className="auth-help">
                        <ResponsiveButton
                            className="auth-help-toggle"
                            label={helpOpen ? 'Скрыть информацию' : 'Нужна помощь со входом?'}
                            icon={<CircleHelp />}
                            compactAtNarrow
                            aria-expanded={helpOpen}
                            onClick={() => setHelpOpen((open) => !open)}
                        />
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
