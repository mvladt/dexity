import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import {
  Button,
  Flex,
  Loader,
  Provider,
  ToasterComponent,
  ToasterProvider,
} from '@gravity-ui/uikit';
import { toaster } from '@gravity-ui/uikit/toaster-singleton';
import { LoginPage } from './pages/LoginPage';
import { AuthCard } from './components/AuthCard';

// Чат тяжёлый (AIKit и markdown) — грузим отдельно, чтобы вход открывался быстро.
const ChatPage = lazy(() => import('./pages/ChatPage'));

const loading = (
  <Flex height="100%" alignItems="center" justifyContent="center">
    <Loader size="l" />
  </Flex>
);

export default function App() {
  // undefined — вход ещё проверяется, null — гость.
  const [email, setEmail] = useState<string | null>();
  const [failed, setFailed] = useState(false);

  const checkAuth = async () => {
    setFailed(false);
    try {
      const res = await fetch('/api/auth/me');
      if (res.status === 401) return setEmail(null);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEmail(((await res.json()) as { email: string }).email);
    } catch {
      setFailed(true);
    }
  };

  useEffect(() => {
    void checkAuth();
  }, []);

  return (
    <Provider theme="system" lang="ru">
      <ToasterProvider toaster={toaster}>
        <ToasterComponent />
        {failed ? (
          <AuthCard
            title="Не удалось проверить вход"
            description="Проверьте соединение и попробуйте ещё раз."
          >
            <Button view="action" size="l" width="max" onClick={() => void checkAuth()}>
              Повторить
            </Button>
          </AuthCard>
        ) : email === undefined ? null : (
          // startTransition выключен: отложенный переход мог отрисоваться после отказа
          // в вопросе и открыть уже удалённый чат.
          <BrowserRouter future={{ v7_startTransition: false, v7_relativeSplatPath: true }}>
            <Routes>
              <Route
                path="/login"
                element={email ? <Navigate to="/" replace /> : <LoginPage onLogin={setEmail} />}
              />
              {/* Один маршрут на все адреса чата: контейнер не пересоздаётся при переходах. */}
              <Route
                path="*"
                element={
                  email ? (
                    <Suspense fallback={loading}>
                      <ChatPage email={email} />
                    </Suspense>
                  ) : (
                    <Navigate to="/login" replace />
                  )
                }
              />
            </Routes>
          </BrowserRouter>
        )}
      </ToasterProvider>
    </Provider>
  );
}
