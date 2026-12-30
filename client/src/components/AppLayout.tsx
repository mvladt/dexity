import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Button, Icon, Text } from '@gravity-ui/uikit';
import {
  Plus,
  ClockArrowRotateLeft,
  Bars,
  ArrowRightFromSquare,
} from '@gravity-ui/icons';
import { useAuthStore } from '../stores/authStore';
import { useChatStore } from '../stores/chatStore';
import { useStreamStore } from '../stores/streamStore';

export function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const navItems = [
    { to: '/', label: 'Новый чат', icon: <Plus />, end: true },
    { to: '/history', label: 'История', icon: <ClockArrowRotateLeft /> },
  ];

  const handleLogout = async () => {
    setMobileOpen(false);
    useStreamStore.getState().cancel();
    useChatStore.getState().reset();
    await logout();
    navigate('/login', { replace: true });
  };

  const email = user?.email ?? '';
  const initial = email.trim().charAt(0).toUpperCase() || '?';

  const nav = (
    <nav className="app-nav">
      <div className="app-nav-title">
        <div className="app-nav-logo">D</div>
        <Text variant="subheader-2">Dexity</Text>
      </div>
      <ul className="app-nav-list">
        {navItems.map(({ to, label, icon, end }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) => `app-nav-item${isActive ? ' app-nav-item--active' : ''}`}
              onClick={() => setMobileOpen(false)}
            >
              {icon}
              <span>{label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
      <div className="app-nav-footer">
        <div className="app-nav-user" title={email}>
          <div className="app-nav-avatar">{initial}</div>
          <span>{email}</span>
        </div>
        <Button view="flat" size="m" title="Выйти" onClick={handleLogout}>
          <Icon data={ArrowRightFromSquare} />
        </Button>
      </div>
    </nav>
  );

  return (
    <div className="app-layout">
      {/* Desktop nav */}
      <div className="app-nav-desktop">{nav}</div>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="app-nav-overlay"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <div className={`app-nav-mobile${mobileOpen ? ' app-nav-mobile--open' : ''}`}>{nav}</div>

      <div className="app-main">
        {/* Mobile header */}
        <div className="app-mobile-header">
          <Button view="flat" size="s" onClick={() => setMobileOpen(true)}>
            <Bars />
          </Button>
          <div className="app-nav-title">
            <div className="app-nav-logo">D</div>
            <Text variant="subheader-2">Dexity</Text>
          </div>
        </div>

        <Outlet />
      </div>
    </div>
  );
}
