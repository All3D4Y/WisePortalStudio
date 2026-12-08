import React, { useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './components/Toast';
import { StudioShell } from './components/StudioShell';
import { LoginPage } from './pages/LoginPage';
import { attachDraggableModalHandlers } from './utils/modalDrag';

const AppContent: React.FC = () => {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--app-bg)',
          color: 'var(--muted)',
          fontWeight: 700,
        }}
      >
        WISE IVR Studio 초기화 중...
      </div>
    );
  }

  return user ? <StudioShell /> : <LoginPage />;
};

export const App: React.FC = () => {
  useEffect(() => attachDraggableModalHandlers(window), []);

  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
};

export default App;
