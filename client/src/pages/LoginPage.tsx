import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Flex, Icon, Text, TextInput } from '@gravity-ui/uikit';
import { ArrowRight } from '@gravity-ui/icons';
import { useAuthStore } from '../stores/authStore';
import { api, ApiError } from '../services/api';
import { AuthCard } from '../components/AuthCard';

const ERROR_MESSAGES: Record<string, string> = {
  invalid_email: 'Проверьте адрес почты',
  invalid_code: 'Неверный код',
  code_expired: 'Код истёк, запросите новый',
  too_many_attempts: 'Слишком много попыток, запросите новый код',
  email_failed: 'Письмо не отправилось, попробуйте ещё раз',
  rate_limited: 'Слишком часто. Попробуйте чуть позже',
};

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    return (err.code && ERROR_MESSAGES[err.code]) || err.message || fallback;
  }
  return fallback;
}

export function LoginPage() {
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [alreadySent, setAlreadySent] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const setUser = useAuthStore((s) => s.setUser);
  const navigate = useNavigate();

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const sendCode = async (targetEmail: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.post<{ ok: boolean; alreadySent?: boolean }>('/api/auth/code', {
        email: targetEmail.trim(),
      });
      setAlreadySent(Boolean(res.alreadySent));
      setStep('code');
      setCode('');
      setCooldown(60);
    } catch (err) {
      setError(errorText(err, 'Письмо не отправилось, попробуйте ещё раз'));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    await sendCode(email);
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.post<{ email: string }>('/api/auth/login', {
        email: email.trim(),
        code,
      });
      setUser({ email: res.email });
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err, 'Не удалось войти, попробуйте ещё раз'));
    } finally {
      setLoading(false);
    }
  };

  const handleChangeEmail = () => {
    setStep('email');
    setCode('');
    setAlreadySent(false);
    setError('');
    setCooldown(0);
  };

  const handleResend = async () => {
    if (cooldown > 0 || loading) return;
    await sendCode(email);
  };

  return (
    <AuthCard
      title="Войти в Dexity"
      description="Чат с ИИ, который ищет в интернете и показывает источники"
    >
      {step === 'email' ? (
        <form onSubmit={handleEmailSubmit}>
          <Flex direction="column" gap="spacing-3">
            <Flex direction="column" gap="spacing-1">
              <label htmlFor="login-email">
                <Text color="secondary">Почта</Text>
              </label>
              <TextInput
                id="login-email"
                value={email}
                onUpdate={setEmail}
                type="email"
                placeholder="user@example.com"
                size="l"
                disabled={loading}
                autoComplete="email"
                controlProps={{ inputMode: 'email' }}
                autoFocus
                validationState={error ? 'invalid' : undefined}
                errorMessage={error}
              />
            </Flex>
            <Button
              type="submit"
              view="action"
              size="l"
              width="max"
              loading={loading}
              disabled={!email.trim()}
            >
              <Icon data={ArrowRight} size={16} />
              Получить код
            </Button>
          </Flex>
        </form>
      ) : (
        <form onSubmit={handleCodeSubmit}>
          <Flex direction="column" gap="spacing-3">
            <Flex direction="column" gap="spacing-1">
              <Text variant="body-2" color="secondary">
                {alreadySent ? 'Код уже отправлен, проверьте почту' : 'Код отправлен на'}
              </Text>
              {!alreadySent && (
                <Text variant="subheader-2" wordBreak="break-all">
                  {email.trim()}
                </Text>
              )}
            </Flex>
            <Flex direction="column" gap="spacing-1">
              <label htmlFor="login-code">
                <Text color="secondary">Код из письма</Text>
              </label>
              <TextInput
                id="login-code"
                value={code}
                onUpdate={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
                type="text"
                placeholder="000000"
                size="l"
                disabled={loading}
                autoFocus
                controlProps={{
                  autoComplete: 'one-time-code',
                  inputMode: 'numeric',
                  maxLength: 6,
                }}
                validationState={error ? 'invalid' : undefined}
                errorMessage={error}
              />
            </Flex>
            <Button
              type="submit"
              view="action"
              size="l"
              width="max"
              loading={loading}
              disabled={code.length !== 6}
            >
              <Icon data={ArrowRight} size={16} />
              Войти
            </Button>
            <Flex justifyContent="space-between" gap="spacing-2" wrap>
              <Button type="button" view="flat" size="m" disabled={loading} onClick={handleChangeEmail}>
                Изменить почту
              </Button>
              <Button
                type="button"
                view="flat"
                size="m"
                disabled={loading || cooldown > 0}
                onClick={handleResend}
              >
                {cooldown > 0 ? `Отправить ещё раз (${cooldown} с)` : 'Отправить ещё раз'}
              </Button>
            </Flex>
          </Flex>
        </form>
      )}
    </AuthCard>
  );
}
