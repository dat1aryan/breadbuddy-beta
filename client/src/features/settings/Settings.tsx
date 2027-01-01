import { restoreProgress } from '../../engines/levelEngine';
import { saveBatch } from '../../repositories/sync';
import { useCallback, useEffect, useState } from 'react';
import {
  Settings as SettingsIcon,
  Bot,
  MessageSquare,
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
  MessageCircle,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  FolderDown,
  Table,
  Download,
  Upload,
  FileUp,
  Clock,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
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
  const [isDeleteLocalConfirmOpen, setIsDeleteLocalConfirmOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  // AI Controls state
  const [aiSettings, setAiSettings] = useState<AiUserSettings | null>(null);
  const [memories, setMemories] = useState<AiMemory[]>([]);
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [savingAiPatch, setSavingAiPatch] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [isClearMemoriesConfirmOpen, setIsClearMemoriesConfirmOpen] = useState(false);
  const [isClearChatConfirmOpen, setIsClearChatConfirmOpen] = useState(false);

  // Privacy Policy & consent withdrawal under About
  const [isPrivacyModalOpen, setIsPrivacyModalOpen] = useState(false);
  const [isWithdrawConsentConfirmOpen, setIsWithdrawConsentConfirmOpen] = useState(false);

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

  // Lazily fetch settings only when Privacy Policy modal is opened without loaded state
  useEffect(() => {
    if (isPrivacyModalOpen && !aiSettings && !aiLoading) {
      aiClient
        .getSettings()
        .then((res) => setAiSettings(res.settings))
        .catch(() => {
          // Leave null if offline
        });
    }
  }, [isPrivacyModalOpen, aiSettings, aiLoading]);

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
      toast.success(
        patch.consentAccepted !== undefined ? 'AI consent updated.' : 'AI settings saved.'
      );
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

  const executeWithdrawConsent = async () => {
    await handleUpdateAiSetting({ consentAccepted: false });
    setIsWithdrawConsentConfirmOpen(false);
    setIsPrivacyModalOpen(false);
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

  const handleExportSpendingHistory = async () => {
    try {
      const rawTransactions = localStorage.getItem(`breadbuddy_transactions_${user.id}`);
      const transactions = rawTransactions ? JSON.parse(rawTransactions) : [];
      if (transactions.length === 0) {
        toast.error('No transactions to export!');
        return;
      }

      const { exportSpendingHistoryToExcel } = await import('../../utils/excelExport');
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
    <div className="max-w-4xl mx-auto pb-16 space-y-5">
      {/* Minimal Settings Page Heading */}
      <div className="flex items-center gap-2.5 select-none px-0.5">
        <SettingsIcon size={20} className="text-bb-violet shrink-0" aria-hidden="true" />
        <h1 className="text-xl sm:text-2xl font-display font-black tracking-tight text-bb-text-primary">
          Settings
        </h1>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
        {/* Sidebar Sections Selection */}
        <nav
          aria-label="Settings sections"
          className="md:col-span-3 flex flex-wrap md:flex-col gap-2"
        >
          {(
            [
              { id: 'data', label: 'Your Data', icon: <Database size={15} /> },
              { id: 'ai', label: 'AI Controls', icon: <MessageSquare size={15} /> },
              { id: 'about', label: 'About', icon: <Info size={15} /> },
            ] as const
          ).map((sec) => {
            const isActive = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveSection(sec.id)}
                className={`flex-auto md:flex-none whitespace-nowrap flex items-center justify-center md:justify-start gap-1.5 md:gap-2.5 px-2.5 sm:px-3.5 py-2.5 rounded-xl text-xs sm:text-[13px] font-semibold transition-colors cursor-pointer border ${
                  isActive
                    ? 'bg-bb-violet text-bb-violet-fg border-bb-violet'
                    : 'bg-white/[0.03] border-white/[0.06] text-bb-text-secondary hover:bg-white/[0.07] hover:text-bb-text-primary'
                }`}
              >
                <span className="shrink-0" aria-hidden="true">{sec.icon}</span>
                <span>{sec.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Main Content Panel */}
        <div className="md:col-span-9 rounded-2xl bg-[#16141F]/90 border border-white/[0.08] p-5 sm:p-6 min-h-[420px]">
          {activeSection === 'data' && (
            <div className="space-y-6 animate-fade-in font-sans">
              <div>
                <h2 className="text-sm font-black text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
                  <Database size={16} className="text-bb-violet shrink-0" aria-hidden="true" />
                  <span>YOUR DATA</span>
                </h2>
                <p className="text-xs text-bb-text-secondary mt-1.5">
                  Manage, export and protect your financial data.
                </p>
              </div>

              {/* Two equally sized, aligned export cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-stretch">
                <div
                  onClick={handleExportJSON}
                  className="flex flex-col items-center justify-between p-5 sm:p-6 rounded-2xl bg-bb-bg/60 border border-white/[0.08] hover:border-white/[0.15] text-center transition-colors cursor-pointer"
                >
                  <div className="flex flex-col items-center">
                    <FolderDown size={30} className="text-amber-400 mb-3" aria-hidden="true" />
                    <span className="text-sm font-bold text-bb-text-primary">
                      Backup Everything
                    </span>
                    <span className="text-xs text-bb-text-secondary mt-1.5 leading-relaxed max-w-[220px]">
                      Download a complete system recovery file.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleExportJSON();
                    }}
                    className="mt-5 w-full rounded-xl bg-bb-violet text-bb-violet-fg hover:brightness-105 px-4 py-2.5 text-xs font-bold inline-flex items-center justify-center gap-2 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-lime"
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Export Backup</span>
                  </button>
                </div>

                <div
                  onClick={() => void handleExportSpendingHistory()}
                  className="flex flex-col items-center justify-between p-5 sm:p-6 rounded-2xl bg-bb-bg/60 border border-white/[0.08] hover:border-white/[0.15] text-center transition-colors cursor-pointer"
                >
                  <div className="flex flex-col items-center">
                    <Table size={30} className="text-bb-lime mb-3" aria-hidden="true" />
                    <span className="text-sm font-bold text-bb-text-primary">
                      Download Spending History
                    </span>
                    <span className="text-xs text-bb-text-secondary mt-1.5 leading-relaxed max-w-[220px]">
                      Export your transactions in Excel format (.xlsx).
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleExportSpendingHistory();
                    }}
                    className="mt-5 w-full rounded-xl bg-white/[0.04] border border-white/[0.14] text-bb-text-primary hover:bg-white/[0.08] px-4 py-2.5 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet/60"
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Export to Excel</span>
                  </button>
                </div>
              </div>

              {/* Restore Backup */}
              <div className="rounded-2xl bg-bb-bg/60 border border-white/[0.08] p-5 space-y-3.5">
                <div>
                  <h3 className="text-sm font-bold text-bb-text-primary flex items-center gap-2">
                    <Upload size={16} className="text-bb-lime shrink-0" aria-hidden="true" />
                    <span>Restore Backup</span>
                  </h3>
                  <p className="text-xs text-bb-text-secondary mt-1">
                    Restore your data from an existing BreadBuddy backup file.
                  </p>
                </div>

                <label className="flex flex-col items-center justify-center gap-1.5 py-6 px-4 rounded-xl bg-bb-bg/70 border border-white/[0.1] hover:border-bb-violet/50 hover:bg-white/[0.03] transition-colors cursor-pointer text-center focus-within:ring-2 focus-within:ring-bb-violet/60">
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleImportJSON}
                    className="sr-only"
                  />
                  <FileUp size={20} className="text-bb-violet mb-1" aria-hidden="true" />
                  <span className="text-xs font-bold text-bb-text-primary">
                    Choose Backup File
                  </span>
                  <span className="text-xs text-bb-text-muted break-all">
                    {pendingFile ? pendingFile.name : 'No file selected'}
                  </span>
                </label>
              </div>

              {/* Account Section */}
              <div className="border-t border-white/[0.07] pt-5 space-y-2">
                <h3 className="text-[11px] font-mono font-bold uppercase tracking-wider text-bb-text-secondary px-1">
                  Account
                </h3>
                <button
                  type="button"
                  onClick={handleDeleteLocalData}
                  className="w-full flex items-center justify-between gap-3 py-3 px-2 rounded-xl hover:bg-bb-coral/[0.07] transition-colors text-left cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral/60"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Trash2 size={16} className="text-bb-coral shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-bb-coral">Delete Account</p>
                      <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">
                        Permanently delete your account and associated data.
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    size={16}
                    className="text-bb-coral/80 group-hover:translate-x-0.5 transition-transform shrink-0"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          )}

          {activeSection === 'ai' && (
            <div className="space-y-1 animate-fade-in font-sans">
              <div className="pb-4">
                <h2 className="text-sm font-black text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-2">
                  <MessageSquare size={16} className="text-bb-violet shrink-0" aria-hidden="true" />
                  <span>AI CONTROLS</span>
                </h2>
                <p className="text-xs text-bb-text-secondary mt-1.5">
                  Personalize your AI Bro experience.
                </p>
              </div>

              {aiLoading && !aiSettings ? (
                <div className="py-14 flex items-center justify-center gap-2 text-xs text-bb-text-secondary">
                  <Loader2 size={15} className="animate-spin text-bb-violet" />
                  <span>Loading AI controls…</span>
                </div>
              ) : aiError ? (
                <div className="p-4 rounded-xl bg-bb-coral/10 border border-bb-coral/40 text-xs text-bb-coral flex flex-wrap items-center justify-between gap-3">
                  <span>{aiError}</span>
                  <Button size="sm" variant="secondary" onClick={() => void loadAiPanelData()}>
                    Retry
                  </Button>
                </div>
              ) : (
                aiSettings && (
                  <div className="divide-y divide-white/[0.07]">
                    {/* Feature Toggles */}
                    <ToggleRow
                      icon={<Brain size={16} className="text-bb-violet" aria-hidden="true" />}
                      title="Persistent Memory"
                      description="Remember your preferences, habits and goals."
                      checked={aiSettings.memoryEnabled}
                      disabled={savingAiPatch}
                      onToggle={() =>
                        void handleUpdateAiSetting({ memoryEnabled: !aiSettings.memoryEnabled })
                      }
                    />

                    <ToggleRow
                      icon={<Bot size={16} className="text-bb-violet" aria-hidden="true" />}
                      title="Ambient Insights"
                      description="Receive personalized insights and proactive alerts."
                      checked={aiSettings.ambientEnabled}
                      disabled={savingAiPatch}
                      onToggle={() =>
                        void handleUpdateAiSetting({ ambientEnabled: !aiSettings.ambientEnabled })
                      }
                    />

                    <ToggleRow
                      icon={<Mic size={16} className="text-bb-violet" aria-hidden="true" />}
                      title="Voice Dictation & Live Voice"
                      description="Speak naturally and interact with AI Bro."
                      checked={aiSettings.voiceEnabled}
                      disabled={savingAiPatch}
                      onToggle={() =>
                        void handleUpdateAiSetting({ voiceEnabled: !aiSettings.voiceEnabled })
                      }
                    />

                    {/* Fixed AI Data Retention Notice */}
                    <div className="py-4 flex items-start gap-3">
                      <Clock size={16} className="text-bb-text-secondary shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-bb-text-primary">AI Data Retention</p>
                        <p className="text-xs text-bb-text-secondary mt-1 leading-relaxed">
                          AI conversations and memories are automatically deleted after{' '}
                          {aiSettings.retentionDays || 30} days. Your financial records remain unaffected.
                        </p>
                      </div>
                    </div>

                    {/* Collapsible Manage AI Memories */}
                    <div>
                      <button
                        type="button"
                        aria-expanded={memoriesOpen}
                        onClick={() => setMemoriesOpen((prev) => !prev)}
                        className="w-full py-4 flex items-center justify-between gap-3 text-left cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet/60 rounded-xl"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <Brain size={16} className="text-bb-text-secondary shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-bb-text-primary">
                              Manage AI Memories
                            </p>
                            <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">
                              View and manage what AI Bro remembers.
                            </p>
                          </div>
                        </div>
                        {memoriesOpen ? (
                          <ChevronUp size={16} className="text-bb-text-secondary shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDown size={16} className="text-bb-text-secondary shrink-0" aria-hidden="true" />
                        )}
                      </button>

                      {memoriesOpen && (
                        <div className="mb-4 rounded-xl bg-bb-bg/60 border border-white/[0.08] overflow-hidden">
                          {memories.length === 0 ? (
                            <p className="px-4 py-5 text-center text-xs text-bb-text-secondary">
                              No saved memories yet.
                            </p>
                          ) : (
                            <div className="divide-y divide-white/[0.07] max-h-60 overflow-y-auto scrollbar-thin">
                              {memories.map((mem) => (
                                <div
                                  key={mem.id}
                                  className="px-4 py-3 flex items-start justify-between gap-3"
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <p className="text-xs text-bb-text-primary leading-relaxed break-words">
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
                                    className="p-1.5 rounded-bb-xs text-bb-text-muted hover:text-bb-coral hover:bg-bb-coral/10 shrink-0 transition-colors cursor-pointer disabled:opacity-40"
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

                    {/* Minimal Red-Accented Destructive Action Rows */}
                    <div className="pt-3 space-y-1">
                      <button
                        type="button"
                        onClick={() => setIsClearMemoriesConfirmOpen(true)}
                        disabled={memories.length === 0}
                        className="w-full flex items-center justify-between gap-3 py-3 px-2 rounded-xl hover:bg-bb-coral/[0.07] transition-colors text-left cursor-pointer group disabled:opacity-45 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral/60"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <Trash2 size={16} className="text-bb-coral shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-bb-coral">
                              Clear All Memories
                            </p>
                            <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">
                              Remove all information remembered by AI Bro.
                            </p>
                          </div>
                        </div>
                        <ChevronRight
                          size={16}
                          className="text-bb-coral/80 group-hover:translate-x-0.5 transition-transform shrink-0"
                          aria-hidden="true"
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsClearChatConfirmOpen(true)}
                        className="w-full flex items-center justify-between gap-3 py-3 px-2 rounded-xl hover:bg-bb-coral/[0.07] transition-colors text-left cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral/60"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <MessageCircle size={16} className="text-bb-coral shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-bb-coral">
                              Clear Chat History
                            </p>
                            <p className="text-xs text-bb-text-secondary mt-0.5 leading-relaxed">
                              Delete all saved AI conversations.
                            </p>
                          </div>
                        </div>
                        <ChevronRight
                          size={16}
                          className="text-bb-coral/80 group-hover:translate-x-0.5 transition-transform shrink-0"
                          aria-hidden="true"
                        />
                      </button>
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
                <button
                  type="button"
                  onClick={() => setIsPrivacyModalOpen(true)}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/[0.12] hover:bg-white/[0.1] text-xs font-semibold text-bb-text-primary transition-colors cursor-pointer"
                >
                  <ShieldCheck size={14} className="text-bb-violet" aria-hidden="true" />
                  <span>Privacy Policy</span>
                </button>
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
        </div>
      </div>

      {/* Privacy Policy Modal (houses AI consent withdrawal) */}
      <Modal
        isOpen={isPrivacyModalOpen}
        onClose={() => setIsPrivacyModalOpen(false)}
        title="Privacy Policy"
        className="max-w-lg"
      >
        <div className="space-y-4 text-xs text-bb-text-secondary leading-relaxed font-sans">
          <p>
            BreadBuddy keeps your budgeting private with zero bank logins and zero ad tracking. Your transactions, saving goals, and subscriptions stay tied to your account.
          </p>
          <p>
            When AI Bro is enabled via onboarding consent, anonymized summaries of your financial data are processed to power chat, voice, and tailored insights. Personal identifiers such as your email and full name are stripped before processing, and financial records are never changed without your explicit confirmation.
          </p>
          <p>
            AI conversations and memories are automatically deleted after{' '}
            {aiSettings?.retentionDays || 30} days. Your core financial records remain unaffected.
          </p>

          <div className="pt-3 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {aiSettings?.consentAccepted ? (
              <button
                type="button"
                disabled={savingAiPatch}
                onClick={() => setIsWithdrawConsentConfirmOpen(true)}
                className="text-xs font-semibold text-bb-coral hover:underline text-left cursor-pointer disabled:opacity-50"
              >
                Withdraw AI data consent
              </button>
            ) : (
              <button
                type="button"
                disabled={savingAiPatch}
                onClick={() => void handleUpdateAiSetting({ consentAccepted: true })}
                className="text-xs font-semibold text-bb-lime hover:underline text-left cursor-pointer disabled:opacity-50"
              >
                Enable AI data consent
              </button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setIsPrivacyModalOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={isWithdrawConsentConfirmOpen}
        onClose={() => setIsWithdrawConsentConfirmOpen(false)}
        onConfirm={() => void executeWithdrawConsent()}
        title="Withdraw AI Data Consent?"
        message="This turns off AI Bro chat, voice, and ambient insights for your account. Your financial records, transactions, and saving goals remain completely intact."
        confirmText="Withdraw consent"
        cancelText="Cancel"
        variant="danger"
      />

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
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet focus-visible:ring-offset-2 focus-visible:ring-offset-bb-bg ${
        checked ? 'bg-bb-lime border-bb-lime' : 'bg-white/[0.08] border-white/[0.15]'
      } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 rounded-full transition-transform ${
          checked ? 'translate-x-[22px] bg-[#16141F]' : 'translate-x-1 bg-bb-text-muted'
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
    <div className="py-4 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3.5 min-w-0">
        <span className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-bold text-bb-text-primary leading-snug">{title}</p>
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
