import { progressionEngine } from '../engines/progressionEngine';
import { profileRepository } from '../repositories/profileRepository';
import { saveBatch, startSync, SyncStatus } from '../repositories/sync';
import { useEffect, useState, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Receipt } from 'lucide-react';
import { User, Summary } from '../lib/types';
import { clearAuth, setAuth, getToken } from '../lib/auth';
import { AppLayout } from '../layouts/AppLayout';
import { Card } from './ui/Card';
import { DashboardOverview } from '../features/dashboard/DashboardOverview';
import { ExpenseList } from '../features/transaction/ExpenseList';
import { AIBro } from '../features/chat/AIBro';
import { ChillZone } from '../features/chill/ChillZone';
import { GoalsZone } from '../features/goals/GoalsZone';
import { UserProfile } from '../features/profile/UserProfile';
import { Settings } from '../features/settings/Settings';
import { DailyWelcomeModal } from '../features/dashboard/components/DailyWelcomeModal';
import { financeEngine } from '../lib/financeEngine';
import { subscriptionEngine } from '../lib/subscriptionEngine';
import { api } from '../lib/api';

interface DashboardProps {
  user: User;
  onDailyBreadShown: () => void;
  onLogout: () => void;
  onUpdateUser: (user: User) => void;
}

type TabType = 'dashboard' | 'transactions' | 'aibro' | 'chill' | 'goals' | 'profile' | 'settings';

export function Dashboard({ user, onDailyBreadShown, onLogout, onUpdateUser }: DashboardProps) {
  const sync = useRef<ReturnType<typeof startSync>>();
  const [status, setStatus] = useState<SyncStatus>({ message: 'Checking for updates…' });
  const [ready, setReady] = useState(false);
  const [snapshot, setSnapshot] = useState(0);
  const [shortcut, setShortcut] = useState<'expense' | 'allowance' | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // Tab navigation derived directly from URL search param to prevent state synchronization race conditions
  const [searchParams, setSearchParams] = useSearchParams();
  const tabFromUrl = searchParams.get('tab') as TabType | null;
  const validTabs: TabType[] = [
    'dashboard',
    'transactions',
    'aibro',
    'chill',
    'goals',
    'profile',
    'settings',
  ];
  const activeTab: TabType = tabFromUrl && validTabs.includes(tabFromUrl) ? tabFromUrl : 'dashboard';

  const handleTabChange = (tabId: TabType) => {
    if (tabId === 'dashboard') {
      const newParams = new URLSearchParams(searchParams);
      newParams.delete('tab');
      setSearchParams(newParams, { replace: true });
    } else {
      setSearchParams({ tab: tabId }, { replace: true });
    }
  };

  const fetchSummary = async () => {
    try {
      const data = financeEngine.getSummary(user.id, user.monthlyAllowance, user.currency);
      setSummary(data);
    } catch (err) {
      console.error('Failed to load dashboard summary:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSummary();
  }, [refreshKey, user.monthlyAllowance, user.name, user.currency, user.id]);

  useEffect(() => {
    const token = getToken();
    let mounted = true;
    sync.current = startSync(
      user.id,
      (state) => {
        setStatus(state);
        setReady(true);
      },
      () => {
        setRefreshKey((k) => k + 1);
        setSnapshot((k) => k + 1);
      },
    );
    api
      .me()
      .then((fresh) => {
        if (
          mounted &&
          token &&
          getToken() === token &&
          fresh.id === user.id &&
          (fresh.monthlyAllowance !== user.monthlyAllowance ||
            fresh.name !== user.name ||
            fresh.currency !== user.currency)
        ) {
          setAuth(token, fresh);
          onUpdateUser(fresh);
        }
      })
      .catch(() => {
        /* Cached profile is available offline. */
      });
    return () => {
      mounted = false;
      sync.current?.stop();
    };
  }, [user.id]);

  useEffect(() => {
    if (!ready || status.conflicts) return;
    const joinKey = `breadbuddy_join_date_${user.id}`;
    if (!localStorage.getItem(joinKey)) {
      try {
        saveBatch({ [joinKey]: profileRepository.getJoinDate(user.id) });
      } catch {
        console.warn('Could not save join date');
      }
    }
    const visit = () => {
      if (!document.hidden) progressionEngine.record(user.id, 'daily_login');
    };
    visit();
    progressionEngine.record(user.id);
    window.dispatchEvent(new Event('rewards-refreshed'));
    document.addEventListener('visibilitychange', visit);
    const check = () => {
      try {
        subscriptionEngine.reconcileSubscriptions(user.id);
      } catch {
        setStatus({ message: 'Could not record renewals. Check device storage and retry.' });
      }
    };
    check();
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      document.removeEventListener('visibilitychange', visit);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [user.id, user.currency, ready, snapshot, status.conflicts]);

  useEffect(() => {
    const handleUpdate = () => {
      setRefreshKey((k) => k + 1);
    };
    window.addEventListener('finance-updated', handleUpdate);
    return () => {
      window.removeEventListener('finance-updated', handleUpdate);
    };
  }, []);

  const handleLogout = () => {
    clearAuth();
    onLogout();
  };

  if (!ready)
    return (
      <div role="status" className="p-6">
        {status.message}
      </div>
    );

  return (
    <AppLayout user={user} activeTab={activeTab} onChangeTab={handleTabChange} onLogout={handleLogout}>
      {status.message && (
        <div role="status" className="mb-3 rounded-lg bg-bb-surface p-3 text-sm">
          {status.message}
          {status.conflicts ? (
            <div className="flex flex-wrap gap-3">
              <span>{status.conflicts.map((k) => k.slice(11, k.lastIndexOf('_'))).join(', ')}</span>
              <button className="underline" onClick={() => sync.current?.resolve('local')}>
                Keep this device
              </button>
              <button className="underline" onClick={() => sync.current?.resolve('server')}>
                Use server copy
              </button>
            </div>
          ) : (
            ready && (
              <button className="ml-3 underline" onClick={() => sync.current?.retry()}>
                Retry
              </button>
            )
          )}
        </div>
      )}
      {activeTab === 'dashboard' && (
        <DashboardOverview
          user={user}
          summary={summary}
          loading={loading}
          onRefresh={() => setRefreshKey((k) => k + 1)}
          onUpdateUser={onUpdateUser}
          onNavigateTab={handleTabChange}
          shortcut={shortcut}
          onShortcutHandled={() => setShortcut(null)}
        />
      )}

      {activeTab === 'transactions' && (
        <Card glassy className="p-6 border-white/10 space-y-4">
          <div className="border-b border-white/5 pb-4 select-none flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-bb-lime/10 border border-bb-lime/20 flex items-center justify-center text-bb-lime shadow-sm shadow-bb-lime/10 flex-shrink-0">
              <Receipt size={18} />
            </div>
            <h2 className="text-xl md:text-2xl font-display font-black tracking-tight text-bb-text-primary uppercase">
              Transactions
            </h2>
          </div>
          <ExpenseList refreshKey={refreshKey} user={user} onRefresh={() => setRefreshKey((k) => k + 1)} />
        </Card>
      )}

      {activeTab === 'aibro' && <AIBro user={user} />}

      {activeTab === 'chill' && <ChillZone />}

      {activeTab === 'goals' && <GoalsZone key={snapshot} user={user} />}

      {activeTab === 'profile' && <UserProfile user={user} onUpdateUser={onUpdateUser} />}

      {activeTab === 'settings' && <Settings user={user} onUpdateUser={onUpdateUser} />}

      <DailyWelcomeModal
        userId={user.id}
        currency={user.currency || '₹'}
        remainingCash={summary ? summary.remaining : 0}
        onDailyBreadShown={onDailyBreadShown}
        onAddTransaction={() => {
          handleTabChange('dashboard');
          setShortcut('expense');
        }}
        onEditAllowance={() => {
          handleTabChange('dashboard');
          setShortcut('allowance');
        }}
        onOpenGoals={() => handleTabChange('goals')}
      />
    </AppLayout>
  );
}
