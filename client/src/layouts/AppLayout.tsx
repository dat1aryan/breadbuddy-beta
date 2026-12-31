import React from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { BottomNav } from './BottomNav';
import { User } from '../lib/types';

interface AppLayoutProps {
  user: User;
  activeTab: 'dashboard' | 'transactions' | 'aibro' | 'chill' | 'goals' | 'profile' | 'settings';
  onChangeTab: (tabId: 'dashboard' | 'transactions' | 'aibro' | 'chill' | 'goals' | 'profile' | 'settings') => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function AppLayout({ user, activeTab, onChangeTab, onLogout, children }: AppLayoutProps) {
  const mainRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [activeTab]);

  return (
    <div className="bb-workspace h-dvh flex flex-col md:flex-row bg-bb-bg text-white overflow-hidden">
      {/* Permanent Sidebar (Desktop/Tablet) */}
      <Sidebar
        user={user}
        activeTab={activeTab}
        onChangeTab={onChangeTab}
        onLogout={onLogout}
      />

      {/* Main Section */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Header */}
        <Header
          user={user}
          activeTab={activeTab}
          onLogout={onLogout}
          onChangeTab={onChangeTab}
        />

        {/* Dynamic Content Panel — ONLY this scrolls */}
        <main ref={mainRef} className="min-h-0 w-full flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:p-8">
            {children}
          </div>
        </main>
      </div>

      {/* Sticky Bottom Nav (Mobile) */}
      <BottomNav
        activeTab={activeTab}
        onChangeTab={onChangeTab}
      />
    </div>
  );
}
