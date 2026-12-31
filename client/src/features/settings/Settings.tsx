import { restoreProgress } from '../../engines/levelEngine';
import { saveBatch } from '../../repositories/sync';
import { useCallback, useEffect, useState } from 'react';
import {
  Database,
  Info,
  Sparkles,
  Award,
  Lock,
  ExternalLink,
  Github,
  ShieldCheck,
  Brain,
  Trash2,
  Loader2,
  Mic,
  Eye,
  MessageSquare,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../hooks/useToast';
import { settingsEngine } from '../../lib/settingsEngine';
import { preferencesEngine } from '../../lib/preferencesEngine';
import { profileEngine } from '../../lib/profileEngine';
import { setAuth, clearAuth } from '../../lib/auth';
import { User as UserType } from '../../lib/types';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import { notificationEngine } from '../../lib/notificationEngine';
import { api } from '../../lib/api';
import { onboardingEngine } from '../../lib/onboardingEngine';
import { exportSpendingHistoryToExcel } from '../../utils/excelExport';
import { aiClient, AiApiError, AiMemory, AiUserSettings } from '../../lib/aiClient';
import { useAmbientAI } from '../../hooks/useAmbientInsights';

interface SettingsProps {
  user: UserType;
  onUpdateUser: (updated: UserType) => void;
}

function formatMemoryCategory(category: string): string {
  return category.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function Settings({ user }: SettingsProps) {
  const toast = useToast();
  const ambient = useAmbientAI();
  const [activeSection, setActiveSection] = useState<'data' | 'ai' | 'about'>('data');

  const [isImportConfirmOpen, setIsImportConfirmOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [isNewCycleConfirmOpen, setIsNewCycleConfirmOpen] = useState(false);
  const [isDeleteLocalConfirmOpen, setIsDeleteLocalConfirmOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  // AI Bro & Privacy state
  const [aiSettings, setAiSettings] = useState<AiUserSettings | null>(null);
  const [memories, setMemories] = useState<AiMemory[]>([]);
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [savingAiPatch, setSavingAiPatch] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [isClearMemoriesConfirmOpen, setIsClearMemoriesConfirmOpen] = useState(false);
  const [isClearChatConfirmOpen, setIsClearChatConfirmOpen] = useState(false);

  const loadAiPanelData = useCallback(async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const [settingsRes, memRes] = await Promise.all([
        aiClient.getSettings(),
        aiClient.listMemories().catch(() => ({ memories: [] as AiMemory[] })),
      ]);
      setAiSettings(settingsRes.settings);
      setMemories(memRes.memories || []);
    } catch (err) {
      setAiError(
        err instanceof AiApiError
          ? err.message
          : 'Could not load AI Bro settings right now.'
      );
    } finally {
      setAiLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSection === 'ai') {
      void loadAiPanelData();
    }
  }, [activeSection, loadAiPanelData]);

  const handleUpdateAiSetting = async (
    patch: Partial<{
      consentAccepted: boolean;
      memoryEnabled: boolean;
      ambientEnabled: boolean;
      voiceEnabled: boolean;
    }>
  ) => {
    setSavingAiPatch(true);
    try {
      const res = await aiClient.updateSettings(patch);
      setAiSettings(res.settings);
      await ambient?.refreshStatus();
      toast.success('Privacy settings saved.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Could not save settings.');
    } finally {
      setSavingAiPatch(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setDeletingMemoryId(id);
    try {
      await aiClient.deleteMemory(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
      toast.success('Memory deleted.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Failed to delete memory.');
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const executeClearAllMemories = async () => {
    try {
      await aiClient.clearMemories();
      setMemories([]);
      toast.success('All AI Bro memories wiped.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Failed to clear memories.');
    } finally {
      setIsClearMemoriesConfirmOpen(false);
    }
  };

  const executeClearChatHistory = async () => {
    try {
      await aiClient.clearConversations();
      toast.success('All AI Bro chat history cleared.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Failed to clear chat history.');
    } finally {
      setIsClearChatConfirmOpen(false);
    }
  };

  // Data management helpers
  const handleExportJSON = () => {
    try {
      const backup = {
        version: '1.4.0',
        level: Number(localStorage.getItem(`breadbuddy_level_${user.id}`) || 1),
        subscriptions: JSON.parse(localStorage.getItem(`breadbuddy_subscriptions_${user.id}`) || '[]'),
        userId: user.id,
        profile: {
          name: user.name,
          monthlyAllowance: user.monthlyAllowance,
          avatar: profileEngine.getAvatar(user.id),
          joinDate: profileEngine.getJoinDate(user.id),
        },
        preferences: preferencesEngine.getPreferences(user.id),
        settings: settingsEngine.getSettings(user.id),
        ledger: localStorage.getItem(`breadbuddy_transactions_${user.id}`)
          ? JSON.parse(localStorage.getItem(`breadbuddy_transactions_${user.id}`)!)
          : [],
        goals: localStorage.getItem(`breadbuddy_goals_${user.id}`)
          ? JSON.parse(localStorage.getItem(`breadbuddy_goals_${user.id}`)!)
          : [],
        xp: localStorage.getItem(`breadbuddy_xp_${user.id}`)
          ? JSON.parse(localStorage.getItem(`breadbuddy_xp_${user.id}`)!)
          : {},
        achievements: localStorage.getItem(`breadbuddy_achievements_${user.id}`)
          ? JSON.parse(localStorage.getItem(`breadbuddy_achievements_${user.id}`)!)
          : [],
        streaks: localStorage.getItem(`breadbuddy_streak_${user.id}`)
          ? JSON.parse(localStorage.getItem(`breadbuddy_streak_${user.id}`)!)
          : {},
      };

      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(backup, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', dataStr);
      downloadAnchor.setAttribute('download', `breadbuddy_backup_${user.name || 'user'}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      toast.success('Your wallet is safely backed up 💜');
    } catch {
      toast.error('Failed to export data.');
    }
  };

  const handleExportSpendingHistory = () => {
    try {
      const rawTransactions = localStorage.getItem(`breadbuddy_transactions_${user.id}`);
      const transactions = rawTransactions ? JSON.parse(rawTransactions) : [];
      if (transactions.length === 0) {
        toast.error('No transactions to export!');
        return;
      }

      exportSpendingHistoryToExcel({
        transactions,
        userName: user.name || 'User',
        currency: user.currency || '₹',
        monthlyAllowance: user.monthlyAllowance || 0,
      });

      toast.success('Spending history exported! 📊');
    } catch {
      toast.error('Failed to export Excel.');
    }
  };

  const handleImportJSON = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingFile(file);
    setIsImportConfirmOpen(true);
    e.target.value = '';
  };

  const executeImportJSON = () => {
    if (!pendingFile) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const backup = JSON.parse(event.target?.result as string);
        if (
          !backup.version ||
          !backup.profile ||
          !backup.settings ||
          !Array.isArray(backup.ledger) ||
          !Array.isArray(backup.goals) ||
          !backup.ledger.every(
            (t: Record<string, unknown>) =>
              t &&
              typeof t.amount === 'number' &&
              t.amount > 0 &&
              typeof t.date === 'string' &&
              typeof t.created_at === 'string' &&
              (t.type === 'income' || t.type === 'expense')
          )
        ) {
          toast.error('Vibe Check: Invalid backup format or missing fields!');
          return;
        }

        const progress = restoreProgress(backup.xp, backup.level);
        const updatedUser: UserType = {
          ...user,
          name: backup.profile.name,
          monthlyAllowance: backup.profile.monthlyAllowance,
        };
        const token = localStorage.getItem('breadbuddy_token') || '';
        await api.validateBackup(backup.ledger, backup.goals, backup.subscriptions);
        await api.updateProfile({ name: updatedUser.name, monthlyAllowance: updatedUser.monthlyAllowance });
        setAuth(token, updatedUser);
        profileEngine.setAvatar(user.id, backup.profile.avatar);
        if (backup.profile.joinDate) {
          saveBatch({ [`breadbuddy_join_date_${user.id}`]: backup.profile.joinDate });
        }
        if (backup.preferences) {
          preferencesEngine.savePreferences(user.id, backup.preferences);
        }
        if (backup.settings) {
          settingsEngine.saveSettings(user.id, backup.settings);
        }
        saveBatch({
          [`breadbuddy_transactions_${user.id}`]: JSON.stringify(backup.ledger),
          [`breadbuddy_goals_${user.id}`]: JSON.stringify(backup.goals),
          ...(backup.subscriptions
            ? { [`breadbuddy_subscriptions_${user.id}`]: JSON.stringify(backup.subscriptions) }
            : {}),
          [`breadbuddy_xp_${user.id}`]: JSON.stringify(progress.xp),
          [`breadbuddy_level_${user.id}`]: String(progress.level),
          [`breadbuddy_achievements_${user.id}`]: JSON.stringify(backup.achievements || []),
          [`breadbuddy_streak_${user.id}`]: JSON.stringify(backup.streaks || {}),
        });

        notificationEngine.addNotification(user.id, {
          title: 'Data Imported 📥',
          message: 'Your backup data was successfully loaded.',
          emoji: '📥',
        });

        toast.success("Welcome back! Everything's right where you left it.");
        setTimeout(() => window.location.reload(), 1500);
      } catch {
        toast.error('Import failed. Check your backup file and connection, then try again.');
      } finally {
        setIsImportConfirmOpen(false);
        setPendingFile(null);
      }
    };
    reader.readAsText(pendingFile);
  };

  const handleNewBudgetCycle = () => {
    setIsNewCycleConfirmOpen(true);
  };

  const executeNewBudgetCycle = () => {
    try {
      saveBatch({ [`breadbuddy_cycle_start_${user.id}`]: new Date().toISOString() });
    } catch {
      toast.error('Could not start a new cycle. Check device storage.');
      return;
    }
    toast.success('New 30-day budget cycle started! Your spending history is preserved.');

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('finance-updated'));
      window.dispatchEvent(new CustomEvent('breadbuddy-settings-updated'));
    }
    setIsNewCycleConfirmOpen(false);
  };

  const handleDeleteLocalData = () => {
    setIsDeleteLocalConfirmOpen(true);
  };

  const executeDeleteLocalData = async () => {
    if (isDeletingAccount) return;
    const userId = user.id;
    setIsDeletingAccount(true);
    try {
      await api.deleteAccount();
      onboardingEngine.clearUserData(userId);
      clearAuth();
      toast.success('Account deleted successfully!');
      window.location.href = '/';
    } catch (e) {
      console.error('Failed to delete account on server:', e);
      toast.error('Could not delete account from server. Please check your connection and try again.');
      setIsDeletingAccount(false);
      setIsDeleteLocalConfirmOpen(false);
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-4 gap-6 items-start max-w-4xl mx-auto pb-16">
      {/* Sidebar Sections Selection */}
      <Card accent="none" glassy className="p-4 md:col-span-1 space-y-1">
        {(
          [
            { id: 'data', label: 'Your Data', icon: <Database size={14} /> },
            { id: 'ai', label: 'AI Bro & Privacy', icon: <Sparkles size={14} /> },
            { id: 'about', label: 'About', icon: <Info size={14} /> },
          ] as const
        ).map((sec) => {
          const isActive = activeSection === sec.id;
          return (
            <button
              key={sec.id}
              onClick={() => setActiveSection(sec.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-bb-xs text-xs font-bold transition-none border-2 text-left ${
                isActive
                  ? 'bg-bb-violet text-bb-violet-fg border-black'
                  : 'text-bb-text-muted hover:bg-bb-bg hover:text-bb-text-primary border-transparent'
              }`}
            >
              {sec.icon}
              <span className="truncate">{sec.label}</span>
            </button>
          );
        })}
      </Card>

      {/* Settings Render Panel */}
      <Card accent="none" glassy className="p-5 sm:p-6 md:col-span-3 space-y-6 min-h-[400px]">
        {activeSection === 'data' && (
          <div className="space-y-6 animate-fade-in font-sans">
            <div>
              <h3 className="text-sm font-black text-bb-text-primary uppercase tracking-wider font-mono">
                Your Data
              </h3>
              <p className="text-[10px] text-bb-text-muted mt-1">
                Export your records or restore a backup whenever you want.
              </p>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  onClick={handleExportJSON}
                  className="flex flex-col items-center justify-center p-6 h-auto bg-bb-surface border-2 border-bb-border hover:border-bb-violet text-center rounded-bb-sm space-y-2 transition-none"
                >
                  <span className="text-lg">📁</span>
                  <span className="text-xs font-bold text-bb-text-primary">Backup Everything</span>
                  <span className="text-[9px] text-bb-text-muted leading-normal font-semibold">
                    Generates full system recovery file
                  </span>
                </button>
                <button
                  onClick={handleExportSpendingHistory}
                  className="flex flex-col items-center justify-center p-6 h-auto bg-bb-surface border-2 border-bb-border hover:border-bb-violet text-center rounded-bb-sm space-y-2 transition-none"
                >
                  <span className="text-lg">📊</span>
                  <span className="text-xs font-bold text-bb-text-primary">Download Spending History</span>
                  <span className="text-[9px] text-bb-text-muted leading-normal font-semibold">
                    Export styled spreadsheet for Excel
                  </span>
                </button>
              </div>

              <div className="p-4 rounded-bb-sm bg-bb-bg border-2 border-bb-border space-y-3">
                <div>
                  <span className="text-[10px] font-bold font-mono tracking-widest text-bb-text-muted uppercase block">
                    Restore Backup
                  </span>
                  <p className="text-[10px] text-bb-text-muted leading-relaxed mt-1">
                    Upload a valid breadbuddy_backup.json to restore your account.
                  </p>
                </div>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleImportJSON}
                  className="w-full text-xs text-bb-text-muted file:mr-4 file:py-2 file:px-4 file:rounded-bb-xs file:border-2 file:border-black file:text-xs file:font-bold file:bg-bb-violet file:text-bb-violet-fg hover:file:bg-bb-text-muted file:cursor-pointer cursor-pointer"
                />
              </div>

              <div className="pt-4 border-t-2 border-bb-border select-none flex flex-wrap gap-3">
                <Button variant="danger" onClick={handleNewBudgetCycle} className="text-xs font-bold">
                  New budget cycle
                </Button>
                <Button variant="danger" onClick={handleDeleteLocalData} className="text-xs font-bold">
                  Delete My Account
                </Button>
              </div>
            </div>
          </div>
        )}

        {activeSection === 'ai' && (
          <div className="space-y-5 animate-fade-in font-sans">
            <div className="pb-3 border-b border-bb-border/70">
              <h3 className="text-sm font-black text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
                <ShieldCheck size={16} className="text-bb-violet" />
                AI Bro &amp; Privacy
              </h3>
              <p className="text-xs text-bb-text-secondary mt-1">
                Manage AI Bro access, privacy controls, and saved data.
              </p>
            </div>

            {aiLoading && !aiSettings ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-bb-text-secondary">
                <Loader2 size={15} className="animate-spin text-bb-violet" />
                <span>Loading settings…</span>
              </div>
            ) : aiError ? (
              <div className="p-4 rounded-bb-sm bg-bb-coral/10 border border-bb-coral/40 text-xs text-bb-coral flex flex-wrap items-center justify-between gap-3">
                <span>{aiError}</span>
                <Button size="sm" variant="secondary" onClick={() => void loadAiPanelData()}>
                  Retry
                </Button>
              </div>
            ) : (
              aiSettings && (
                <div className="space-y-4">
                  {/* Master AI Bro Toggle */}
                  <div className="p-4 rounded-bb-sm bg-bb-bg border border-bb-border flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-bb-text-primary">AI Bro</p>
                      <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">
                        Enable personalized chat, voice, and spending insights across BreadBuddy.
                      </p>
                    </div>
                    <SwitchControl
                      label="Enable AI Bro"
                      checked={aiSettings.consentAccepted}
                      disabled={savingAiPatch}
                      onToggle={() =>
                        void handleUpdateAiSetting({
                          consentAccepted: !aiSettings.consentAccepted,
                        })
                      }
                    />
                  </div>

                  {/* Grouped Feature Controls */}
                  <div
                    className={`rounded-bb-sm bg-bb-bg border border-bb-border divide-y divide-bb-border/60 transition-opacity ${
                      aiSettings.consentAccepted ? 'opacity-100' : 'opacity-60'
                    }`}
                  >
                    <ToggleRow
                      icon={<Brain size={15} className="text-bb-violet" />}
                      title="Persistent Memory"
                      description="Remember your spending habits, preferences, and goals across sessions."
                      checked={aiSettings.memoryEnabled}
                      disabled={savingAiPatch || !aiSettings.consentAccepted}
                      onToggle={() =>
                        void handleUpdateAiSetting({ memoryEnabled: !aiSettings.memoryEnabled })
                      }
                    />

                    <ToggleRow
                      icon={<Eye size={15} className="text-bb-lime" />}
                      title="Ambient Insights"
                      description="Power Money Story, spending insights, daily tips, and proactive alerts."
                      checked={aiSettings.ambientEnabled}
                      disabled={savingAiPatch || !aiSettings.consentAccepted}
                      onToggle={() =>
                        void handleUpdateAiSetting({ ambientEnabled: !aiSettings.ambientEnabled })
                      }
                    />

                    <ToggleRow
                      icon={<Mic size={15} className="text-bb-coral" />}
                      title="Voice Dictation & Live Voice"
                      description="Use microphone dictation and real-time voice conversations with AI Bro."
                      checked={aiSettings.voiceEnabled}
                      disabled={savingAiPatch || !aiSettings.consentAccepted}
                      onToggle={() =>
                        void handleUpdateAiSetting({ voiceEnabled: !aiSettings.voiceEnabled })
                      }
                    />
                  </div>

                  {/* Fixed Data Retention Policy */}
                  <div className="px-4 py-3.5 rounded-bb-sm bg-bb-bg/70 border border-bb-border/80">
                    <p className="text-xs font-bold text-bb-text-primary">AI Data Retention</p>
                    <p className="text-xs text-bb-text-secondary mt-1 leading-relaxed">
                      AI conversations and memories are automatically deleted after{' '}
                      {aiSettings.retentionDays || 30} days. Your financial records remain unaffected.
                    </p>
                  </div>

                  {/* Collapsible Manage AI Memories */}
                  <div className="rounded-bb-sm bg-bb-bg border border-bb-border overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={memoriesOpen}
                      onClick={() => setMemoriesOpen((prev) => !prev)}
                      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-bb-surface/50 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Brain size={15} className="text-bb-violet shrink-0" />
                        <span className="text-xs font-bold text-bb-text-primary truncate">
                          Manage AI Memories
                        </span>
                        <span className="px-1.5 py-0.5 rounded-bb-xs bg-bb-surface border border-bb-border text-[10px] font-mono font-bold text-bb-text-secondary">
                          {memories.length}
                        </span>
                      </div>
                      {memoriesOpen ? (
                        <ChevronUp size={15} className="text-bb-text-secondary shrink-0" />
                      ) : (
                        <ChevronDown size={15} className="text-bb-text-secondary shrink-0" />
                      )}
                    </button>

                    {memoriesOpen && (
                      <div className="border-t border-bb-border">
                        {memories.length === 0 ? (
                          <p className="px-4 py-5 text-center text-xs text-bb-text-secondary">
                            No saved memories yet.
                          </p>
                        ) : (
                          <div className="divide-y divide-bb-border/60 max-h-60 overflow-y-auto">
                            {memories.map((mem) => (
                              <div
                                key={mem.id}
                                className="px-4 py-3 flex items-start justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <p className="text-xs text-bb-text-primary leading-relaxed">
                                    {mem.summary}
                                  </p>
                                  <span className="inline-block text-[10px] font-mono text-bb-text-muted">
                                    {formatMemoryCategory(mem.category)}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={deletingMemoryId === mem.id}
                                  onClick={() => void handleDeleteMemory(mem.id)}
                                  aria-label={`Delete memory: ${mem.summary}`}
                                  className="p-1.5 rounded-bb-xs text-bb-text-muted hover:text-bb-coral hover:bg-bb-coral/10 shrink-0 transition-colors cursor-pointer"
                                >
                                  {deletingMemoryId === mem.id ? (
                                    <Loader2 size={13} className="animate-spin" />
                                  ) : (
                                    <Trash2 size={13} />
                                  )}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Compact Destructive Actions */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => setIsClearMemoriesConfirmOpen(true)}
                      disabled={memories.length === 0}
                      leftIcon={<Trash2 size={12} />}
                    >
                      Clear All Memories
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => setIsClearChatConfirmOpen(true)}
                      leftIcon={<MessageSquare size={12} />}
                    >
                      Clear Chat History
                    </Button>
                  </div>
                </div>
              )
            )}
          </div>
        )}

        {activeSection === 'about' && (
          <div className="space-y-6 animate-fade-in font-sans select-none">
            <div className="p-6 rounded-bb-sm bg-bb-surface/60 border-2 border-bb-border relative overflow-hidden flex flex-col md:flex-row justify-between items-start md:items-center gap-4 shadow-[4px_4px_0px_0px_#000]">
              <div className="space-y-2 max-w-lg">
                <div className="flex items-center gap-2">
                  <span className="text-3xl select-none">🍞</span>
                  <h3 className="text-2xl sm:text-3xl font-display font-black tracking-tight gradient-text leading-none">
                    BreadBuddy
                  </h3>
                  <span className="px-2 py-0.5 rounded-bb-xs bg-bb-lime text-black border border-black font-mono text-[9px] font-black uppercase shadow-[1px_1px_0px_0px_#000]">
                    v1.0
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-bb-text-secondary leading-relaxed font-medium">
                  Stop spending like you&apos;re doing side quests. BreadBuddy is the student-first, goal-driven money tracker and AI financial companion.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <span className="px-2.5 py-1 rounded-bb-xs bg-bb-surface border-2 border-bb-border text-[10px] font-mono font-bold text-bb-text-primary flex items-center gap-1.5 shadow-[2px_2px_0px_0px_#000]">
                    <Lock size={12} className="text-bb-lime" /> Private &amp; Synced
                  </span>
                  <span className="px-2.5 py-1 rounded-bb-xs bg-bb-surface border-2 border-bb-border text-[10px] font-mono font-bold text-bb-text-primary flex items-center gap-1.5 shadow-[2px_2px_0px_0px_#000]">
                    <Sparkles size={12} className="text-bb-violet" /> AI Bro Powered
                  </span>
                  <span className="px-2.5 py-1 rounded-bb-xs bg-bb-surface border-2 border-bb-border text-[10px] font-mono font-bold text-bb-text-primary flex items-center gap-1.5 shadow-[2px_2px_0px_0px_#000]">
                    <Award size={12} className="text-amber-400" /> Gamified Ranks
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-5 rounded-bb-sm bg-bb-surface/40 border-2 border-bb-border hover:border-bb-lime transition-all flex flex-col justify-between space-y-3 shadow-[3px_3px_0px_0px_#000]">
                <div className="flex items-center gap-3 border-b-2 border-bb-border/50 pb-3">
                  <div className="w-10 h-10 rounded-bb-xs bg-bb-lime/20 border-2 border-black flex items-center justify-center text-xl shrink-0 shadow-[2px_2px_0px_0px_#000]">
                    💳
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-bb-text-primary uppercase tracking-wider font-mono">
                      Allowance &amp; Safe Spend
                    </h4>
                    <span className="text-[10px] text-bb-lime font-mono font-bold">Pacing &amp; Budget Control</span>
                  </div>
                </div>
                <p className="text-xs text-bb-text-secondary leading-relaxed font-sans">
                  Auto-calculates your daily safe spend limit based on your allowance cycle, ensuring your pocket cash stays healthy without running out before month-end.
                </p>
              </div>

              <div className="p-5 rounded-bb-sm bg-bb-surface/40 border-2 border-bb-border hover:border-bb-violet transition-all flex flex-col justify-between space-y-3 shadow-[3px_3px_0px_0px_#000]">
                <div className="flex items-center gap-3 border-b-2 border-bb-border/50 pb-3">
                  <div className="w-10 h-10 rounded-bb-xs bg-bb-violet/20 border-2 border-black flex items-center justify-center text-xl shrink-0 shadow-[2px_2px_0px_0px_#000]">
                    🤖
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-bb-text-primary uppercase tracking-wider font-mono">
                      AI Bro Companion
                    </h4>
                    <span className="text-[10px] text-bb-violet font-mono font-bold">AI Chat &amp; Live Voice</span>
                  </div>
                </div>
                <p className="text-xs text-bb-text-secondary leading-relaxed font-sans">
                  Instant, personalized financial guidance. Chat by text, dictate by voice, or talk live in 4 distinct personalities.
                </p>
              </div>

              <div className="p-5 rounded-bb-sm bg-bb-surface/40 border-2 border-bb-border hover:border-bb-coral transition-all flex flex-col justify-between space-y-3 shadow-[3px_3px_0px_0px_#000]">
                <div className="flex items-center gap-3 border-b-2 border-bb-border/50 pb-3">
                  <div className="w-10 h-10 rounded-bb-xs bg-bb-coral/20 border-2 border-black flex items-center justify-center text-xl shrink-0 shadow-[2px_2px_0px_0px_#000]">
                    🎯
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-bb-text-primary uppercase tracking-wider font-mono">
                      Saving Goals &amp; Manifesting
                    </h4>
                    <span className="text-[10px] text-bb-coral font-mono font-bold">Targeted Deposits</span>
                  </div>
                </div>
                <p className="text-xs text-bb-text-secondary leading-relaxed font-sans">
                  Manifest your dream purchases with dedicated saving goals, quick-deposit shortcuts, progress bars, and completion milestones.
                </p>
              </div>

              <div className="p-5 rounded-bb-sm bg-bb-surface/40 border-2 border-bb-border hover:border-amber-400 transition-all flex flex-col justify-between space-y-3 shadow-[3px_3px_0px_0px_#000]">
                <div className="flex items-center gap-3 border-b-2 border-bb-border/50 pb-3">
                  <div className="w-10 h-10 rounded-bb-xs bg-amber-400/20 border-2 border-black flex items-center justify-center text-xl shrink-0 shadow-[2px_2px_0px_0px_#000]">
                    🏆
                  </div>
                  <div>
                    <h4 className="text-xs font-black text-bb-text-primary uppercase tracking-wider font-mono">
                      Gamified Level Mastery
                    </h4>
                    <span className="text-[10px] text-amber-400 font-mono font-bold">Ranks, Streaks &amp; Trophies</span>
                  </div>
                </div>
                <p className="text-xs text-bb-text-secondary leading-relaxed font-sans">
                  Earn XP for logging transactions, level up across 6 rank tiers from Bread Beginner to Bread Legend, build login streak flame leagues, and unlock trophy badges.
                </p>
              </div>
            </div>

            <div className="p-5 rounded-bb-sm bg-bb-surface/60 border-2 border-bb-border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-[3px_3px_0px_0px_#000]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-bb-xs bg-bb-surface border-2 border-black flex items-center justify-center text-xl shrink-0 shadow-[2px_2px_0px_0px_#000]">
                  🔒
                </div>
                <div>
                  <h4 className="text-xs font-black text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
                    Private by Design, Synced Everywhere
                  </h4>
                  <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed font-sans">
                    Your budget stays synced to your BreadBuddy account with zero bank logins, zero ad tracking, and one-click JSON or Excel export anytime.
                  </p>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t-2 border-bb-border flex flex-col sm:flex-row justify-between items-center gap-3 text-xs font-mono select-none">
              <div className="flex items-center gap-3 text-bb-text-muted">
                <span>RELEASE: BETA</span>
                <span>•</span>
                <span>VERSION: v1.0</span>
              </div>
              <a
                href="https://github.com/dat1aryan/breadbuddy-beta"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-3 py-1 rounded-bb-xs bg-bb-surface border-2 border-black text-bb-text-primary text-xs font-bold font-mono hover:bg-bb-bg transition-colors shadow-[2px_2px_0px_0px_#000]"
              >
                <Github size={14} /> GitHub Repository <ExternalLink size={12} />
              </a>
            </div>
          </div>
        )}
      </Card>

      <ConfirmModal
        isOpen={isImportConfirmOpen}
        onClose={() => {
          setIsImportConfirmOpen(false);
          setPendingFile(null);
        }}
        onConfirm={executeImportJSON}
        title="Restore Backup"
        message="Are you sure you want to overwrite your account data with this backup? This cannot be undone."
        confirmText="Yes, import it"
        cancelText="Cancel"
      />

      <ConfirmModal
        isOpen={isNewCycleConfirmOpen}
        onClose={() => setIsNewCycleConfirmOpen(false)}
        onConfirm={executeNewBudgetCycle}
        title="Start New Budget Cycle?"
        message="This starts a fresh 30-day spending cycle from today. Your daily safe spend will reset, but all your transaction history and analytics are safely preserved."
        confirmText="Yes, start new cycle"
        cancelText="Cancel"
      />

      <ConfirmModal
        isOpen={isDeleteLocalConfirmOpen}
        onClose={() => {
          if (!isDeletingAccount) setIsDeleteLocalConfirmOpen(false);
        }}
        onConfirm={executeDeleteLocalData}
        title="Delete My Account"
        message={
          isDeletingAccount
            ? 'Deleting your account…'
            : 'This permanently deletes your account and all saved data (transactions, goals, streaks, and AI history). This cannot be undone.'
        }
        confirmText={isDeletingAccount ? 'Deleting…' : 'Yes, delete forever'}
        cancelText="Cancel"
      />

      <ConfirmModal
        isOpen={isClearMemoriesConfirmOpen}
        onClose={() => setIsClearMemoriesConfirmOpen(false)}
        onConfirm={executeClearAllMemories}
        title="Clear All AI Memories?"
        message="This permanently removes every remembered habit and preference AI Bro has saved for your account."
        confirmText="Yes, clear memories"
        cancelText="Cancel"
      />

      <ConfirmModal
        isOpen={isClearChatConfirmOpen}
        onClose={() => setIsClearChatConfirmOpen(false)}
        onConfirm={executeClearChatHistory}
        title="Clear AI Chat History?"
        message="This permanently deletes all AI Bro text and voice conversation transcripts from the server."
        confirmText="Yes, clear chats"
        cancelText="Cancel"
      />
    </div>
  );
}

interface SwitchControlProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

function SwitchControl({ label, checked, disabled, onToggle }: SwitchControlProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-black/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet focus-visible:ring-offset-2 focus-visible:ring-offset-bb-bg ${
        checked ? 'bg-bb-lime' : 'bg-bb-surface border-bb-border'
      } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 rounded-full transition-transform ${
          checked ? 'translate-x-5 bg-black' : 'translate-x-1 bg-bb-text-muted'
        }`}
      />
    </button>
  );
}

interface ToggleRowProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

function ToggleRow({ icon, title, description, checked, disabled, onToggle }: ToggleRowProps) {
  return (
    <div className="px-4 py-3.5 flex items-center justify-between gap-4">
      <div className="flex items-start gap-3 min-w-0">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="text-xs font-bold text-bb-text-primary">{title}</p>
          <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">{description}</p>
        </div>
      </div>
      <SwitchControl
        label={title}
        checked={checked}
        disabled={disabled}
        onToggle={onToggle}
      />
    </div>
  );
}
