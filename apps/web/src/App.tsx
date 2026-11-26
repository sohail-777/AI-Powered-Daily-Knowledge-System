import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { todayKey } from '@dks/shared';
import { AppProvider, useApp } from './state/app';
import { Shell } from './ui/components/Shell';
import { DayRoute } from './ui/pages/DayPage';
import { SearchPage } from './ui/pages/SearchPage';
import { SignInPage } from './ui/pages/SignInPage';
import type { ReactElement } from 'react';

function RequireSession({ children }: { children: ReactElement }) {
  const { session } = useApp();
  return session ? children : <Navigate to="/signin" replace />;
}

export function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/signin" element={<SignInPage />} />
          <Route element={<RequireSession><Shell /></RequireSession>}>
            <Route path="/" element={<Navigate to={`/day/${todayKey()}`} replace />} />
            <Route path="/day/:date" element={<DayRoute />} />
            <Route path="/search" element={<SearchPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AppProvider>
  );
}
