import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Button, Provider, ToasterComponent, ToasterProvider } from '@gravity-ui/uikit';
import { toaster } from '@gravity-ui/uikit/toaster-singleton';
import { useAuthStore } from './stores/authStore';
import { LoginPage } from './pages/LoginPage';
import { ChatPage } from './pages/ChatPage';
import { AuthCard } from './components/AuthCard';

export default function App() {
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const checkAuth = useAuthStore((s) => s.checkAuth);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  const authenticated = status === 'authenticated';

  return (
    <Provider theme="system" lang="ru">
      <ToasterProvider toaster={toaster}>
        <ToasterComponent />
        {status === 'checking' ? null : status === 'error' ? (
          <AuthCard title="Не удалось проверить вход" description={error}>
            <Button view="action" size="l" width="max" onClick={() => void checkAuth()}>
              Повторить
            </Button>
          </AuthCard>
        ) : (
          <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
              <Route
                path="/login"
                element={authenticated ? <Navigate to="/" replace /> : <LoginPage />}
              />
              {/* Один маршрут на все адреса чата: контейнер не пересоздаётся при переходах. */}
              <Route
                path="*"
                element={authenticated ? <ChatPage /> : <Navigate to="/login" replace />}
              />
            </Routes>
          </BrowserRouter>
        )}
      </ToasterProvider>
    </Provider>
  );
}
