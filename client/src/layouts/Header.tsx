import { useState, useEffect } from 'react';
import { Bell, ChevronRight, LogOut, Trash2, User as UserIcon, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import { Dropdown } from '../components/ui/Dropdown';
import { NotificationBadge } from '../components/ui/NotificationBadge';
import { Avatar } from '../components/ui/Avatar';
import { Drawer } from '../components/ui/Drawer';
import { Badge } from '../components/ui/Badge';
import { User } from '../lib/types';
import { notificationEngine, NotificationItem } from '../lib/notificationEngine';
import { useAmbientAI } from '../hooks/useAmbientInsights';

interface HeaderProps {
  user: User;
  activeTab: string;
  onLogout: () => void;
  onChangeTab?: (tabId: any) => void;
}

export function Header({ user, activeTab, onLogout, onChangeTab }: HeaderProps) {
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const ambient = useAmbientAI();
  const proactiveAlerts = ambient?.alerts || [];

  useEffect(() => {
    const handleNotifUpdate = () => {
      setNotifications(notificationEngine.getNotifications(user.id, user.currency, user.monthlyAllowance));
    };
    // Reading the first notification can initialize profile data and request sync.
    handleNotifUpdate();
    window.addEventListener('notifications-updated', handleNotifUpdate);
    return () => window.removeEventListener('notifications-updated', handleNotifUpdate);
  }, [user.id, user.currency, user.monthlyAllowance]);

  const tabNames: Record<string, string> = {
    dashboard:    'Overview',
    transactions: 'Transactions',
    aibro:        'AI Bro',
    chill:        'Chill Zone',
    goals:        'Saving Goals',
    profile:      'User Profile',
    settings:     'Settings',
  };

  const currentTabName = tabNames[activeTab] || 'Overview';

  const userMenuItems = [
    {
      label: 'View Profile',
      icon: <UserIcon size={14} />,
      onClick: () => onChangeTab?.('profile'),
    },
    {
      label: 'Settings',
      icon: <SettingsIcon size={14} />,
      onClick: () => onChangeTab?.('settings'),
    },
    {
      label: 'Log Out',
      icon: <LogOut size={14} className="text-bb-coral" />,
      onClick: onLogout,
      danger: true,
    },
  ];

  const unreadLocalCount = notifications.filter((n) => !n.read).length;
  const unreadCount = unreadLocalCount + proactiveAlerts.length;

  const handleMarkAsRead = (id: number) => {
    notificationEngine.markAsRead(user.id, id);
  };

  const handleDismiss = (id: number) => {
    notificationEngine.dismissNotification(user.id, id);
  };

  const handleDismissAlert = (alertId: string) => {
    void ambient?.dismissAlert(alertId);
  };

  const handleMarkAllRead = () => {
    notificationEngine.markAllAsRead(user.id);
  };

  const hasAnyItems = notifications.length > 0 || proactiveAlerts.length > 0;

  return (
    <header className="sticky top-0 z-30 bg-bb-surface border-b-[3px] border-black px-4 md:px-8 py-3.5 flex items-center justify-between">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 select-none" aria-label="Breadcrumb">
        <span className="font-mono text-[10px] font-bold text-bb-text-muted uppercase tracking-[0.12em]">
          BreadBuddy
        </span>
        <ChevronRight size={10} className="text-bb-text-muted" />
        <span className="font-mono text-[10px] font-bold text-bb-violet uppercase tracking-[0.12em]">
          {currentTabName}
        </span>
      </div>

      {/* Right: Bell + Avatar */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => setIsNotifOpen(true)}
          aria-label="Open notifications"
          className={[
            'relative flex items-center justify-center',
            'w-9 h-9',
            'bg-bb-surface border-2 border-bb-border rounded-bb-sm',
            'text-bb-text-muted',
            'hover:bg-bb-bg hover:border-black hover:text-bb-text-primary',
            'transition-colors duration-100 outline-none',
            'focus-visible:ring-2 focus-visible:ring-bb-violet/50',
          ].join(' ')}
        >
          <Bell size={16} />
          <NotificationBadge count={unreadCount} />
        </button>

        <Dropdown
          align="right"
          items={userMenuItems}
          trigger={
            <button className="flex items-center justify-center rounded-bb-sm outline-none cursor-pointer">
              <Avatar name={user.name || 'bestie'} userId={user.id} size="sm" />
            </button>
          }
        />
      </div>

      {/* Notification Drawer */}
      <Drawer
        isOpen={isNotifOpen}
        onClose={() => setIsNotifOpen(false)}
        title={<span className="gradient-text text-xl md:text-2xl font-display font-black">Notifications</span>}
      >
        <div className="flex flex-col gap-4">
          {unreadLocalCount > 0 && (
            <div className="flex justify-end items-center">
              <button
                onClick={handleMarkAllRead}
                className="text-[10px] font-bold text-bb-coral hover:text-bb-text-primary transition-colors font-mono uppercase tracking-wider"
              >
                Mark all read
              </button>
            </div>
          )}

          {!hasAnyItems ? (
            <div className="py-20 text-center space-y-3 select-none">
              <span className="text-4xl block">📭</span>
              <h4 className="text-sm font-bold text-bb-text-primary">
                No new notifications
              </h4>
              <p className="text-xs text-bb-text-secondary max-w-[200px] mx-auto">
                We&apos;ll alert you here when there&apos;s an update.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Proactive AI Bro Alerts */}
              {proactiveAlerts.map((alert) => {
                const isWarning = alert.severity === 'critical' || alert.severity === 'warning';
                const isCelebration = alert.severity === 'celebration';
                return (
                  <div
                    key={`ai-alert-${alert.id}`}
                    className={[
                      'p-3.5 rounded-bb-sm flex gap-3 relative',
                      'border-2 transition-all duration-150 shadow-[2px_2px_0px_#000]',
                      isWarning
                        ? 'bg-bb-coral/10 border-bb-coral/50'
                        : isCelebration
                        ? 'bg-bb-lime/10 border-bb-lime/40'
                        : 'bg-bb-violet/10 border-bb-violet/40',
                    ].join(' ')}
                  >
                    <div className="flex-1 space-y-1.5 min-w-0 pr-5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge variant={isWarning ? 'coral' : isCelebration ? 'lime' : 'violet'} size="sm">
                          <Sparkles size={9} /> AI Bro
                        </Badge>
                        <h4 className="text-xs font-display font-extrabold tracking-wide text-bb-text-primary break-words leading-snug">
                          {alert.emoji ? `${alert.emoji} ` : ''}{alert.title}
                        </h4>
                      </div>
                      <p className="text-[11px] leading-normal font-sans font-semibold text-bb-text-secondary break-words">
                        {alert.message}
                      </p>
                      {alert.createdAt && (
                        <span className="text-[9px] font-mono block pt-0.5 text-bb-text-muted">
                          {new Date(alert.createdAt).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </span>
                      )}
                    </div>
                    <div className="absolute top-2 right-2">
                      <button
                        onClick={() => handleDismissAlert(alert.id)}
                        aria-label="Dismiss AI alert"
                        className="p-1 rounded-bb-xs text-bb-text-muted hover:text-bb-coral hover:bg-bb-bg transition-colors"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Existing Local Notifications */}
              {notifications.map((notif) => (
                <div
                  key={notif.id}
                  onClick={() => handleMarkAsRead(notif.id)}
                  className={[
                    'p-3.5 rounded-bb-sm flex gap-3 cursor-pointer relative',
                    'border-2 transition-all duration-150',
                    notif.read
                      ? 'bg-bb-lime/5 border-bb-lime/10 opacity-60 hover:opacity-95 hover:bg-bb-lime/10'
                      : 'bg-bb-lime/10 border-bb-lime/25 hover:border-bb-lime shadow-[2px_2px_0px_#000]',
                  ].join(' ')}
                >
                  <div className="flex-1 space-y-1 min-w-0 pr-4">
                    <h4 className="text-xs font-display font-extrabold tracking-wide flex items-center justify-between gap-2">
                      <span className="truncate text-bb-lime">{notif.title}</span>
                    </h4>
                    <p className="text-[11px] leading-normal font-sans font-semibold text-bb-violet">
                      {notif.message}
                    </p>
                    <span className="text-[9px] font-mono block pt-1 text-white">
                      {notif.time}
                    </span>
                  </div>
                  <div className="absolute top-2 right-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDismiss(notif.id);
                      }}
                      aria-label="Dismiss notification"
                      className="p-1 rounded-bb-xs text-bb-text-muted hover:text-bb-coral hover:bg-bb-bg transition-colors"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Drawer>
    </header>
  );
}
