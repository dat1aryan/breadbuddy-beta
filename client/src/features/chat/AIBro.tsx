import { progressionEngine } from '../../engines/progressionEngine';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Send,
  Bot,
  Sparkles,
  MessageSquare,
  TrendingUp,
  AlertCircle,
  HelpCircle,
  ArrowRight,
  User as UserIcon,
  Mic,
  PhoneCall,
  Square,
  X,
  Plus,
  Loader2,
  Wrench,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { User } from '../../lib/types';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { StatBlock } from '../../components/ui/StatBlock';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { EmptyState } from '../../components/feedback/EmptyState';
import { useToast } from '../../hooks/useToast';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import { financeEngine } from '../../lib/financeEngine';
import { preferencesEngine } from '../../lib/preferencesEngine';
import {
  aiClient,
  AiApiError,
  AiMessage,
  AiPendingAction,
  MutationHint,
  Personality,
} from '../../lib/aiClient';
import {
  AI_MUTATED_EVENT,
  extractBudgetStatusSlot,
  extractChatWelcomeSlot,
  extractFinancialIntelSlot,
  useAmbientInsights,
} from '../../hooks/useAmbientInsights';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { ActionConfirmCard } from './components/ActionConfirmCard';
import { LiveVoiceModal } from './components/LiveVoiceModal';
import { AiPulseIndicator, LiveStatus } from '../../components/ui/AiPulseIndicator';

interface AIBroProps {
  user: User;
}

interface UiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  streaming?: boolean;
  error?: boolean;
}

interface ActiveToolPill {
  tool: string;
  label: string;
  status: 'running' | 'done' | 'error';
}

const TOOL_DISPLAY_LABELS: Record<string, string> = {
  get_financial_summary: 'Checking financial summary…',
  list_transactions: 'Checking transactions…',
  get_spending_analytics: 'Analyzing spending habits…',
  list_goals: 'Checking goals…',
  list_subscriptions: 'Checking subscriptions…',
  get_profile_and_progress: 'Checking your progress…',
  check_affordability: 'Calculating affordability…',
  generate_report: 'Generating report…',
  export_data_snapshot: 'Preparing snapshot…',
  list_ai_memories: 'Checking saved preferences…',
  add_transaction: 'Preparing transaction…',
  update_transaction: 'Preparing transaction edit…',
  delete_transaction: 'Preparing transaction delete…',
  update_allowance: 'Preparing allowance update…',
  start_new_budget_cycle: 'Preparing new budget cycle…',
  create_goal: 'Preparing new goal…',
  fund_goal: 'Preparing goal deposit…',
  update_goal: 'Preparing goal update…',
  delete_goal: 'Preparing goal delete…',
  create_subscription: 'Preparing subscription…',
  update_subscription: 'Preparing subscription update…',
  delete_subscription: 'Preparing subscription delete…',
  update_ai_personality: 'Preparing personality switch…',
};

const DEFAULT_PROMPTS = [
  'Log ₹180 for coffee under food.',
  'Change my saving goal target.',
  'Remove my latest transaction.',
  'Update my monthly allowance.',
  'Roast my top spending category.',
  'Can I afford a ₹500 treat today?',
];

function flushLocalSyncBeforeAction(): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    window.dispatchEvent(new CustomEvent('breadbuddy-sync-flush-request', { detail: { resolve: finish } }));
    window.setTimeout(finish, 1800);
  });
}

function formatSeconds(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function AIBro({ user }: AIBroProps) {
  const toast = useToast();
  const userId = user.id;
  const currency = user.currency || '₹';

  const ambient = useAmbientInsights(['chat_welcome', 'budget_status', 'financial_intelligence']);

  const [activePersonality, setActivePersonality] = useState<Personality>(() => {
    const p = preferencesEngine.getPreferences(userId).aiBroPersonality;
    return p === 'professional' || p === 'coach' || p === 'calm' || p === 'bestie' ? p : 'bestie';
  });

  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [pendingActions, setPendingActions] = useState<AiPendingAction[]>([]);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [toolPills, setToolPills] = useState<ActiveToolPill[]>([]);
  const [suggestedPrompts, setSuggestedPrompts] = useState<string[]>(DEFAULT_PROMPTS);
  const [chatBannerError, setChatBannerError] = useState<string | null>(null);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
  const [isLiveVoiceOpen, setIsLiveVoiceOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const lastInputModeRef = useRef<'text' | 'voice_note'>('text');

  // Keep local personality synchronized with ambient context
  useEffect(() => {
    if (ambient?.personality && ambient.personality !== activePersonality) {
      setActivePersonality(ambient.personality);
    }
  }, [ambient?.personality, activePersonality]);

  const isConsentNeeded = Boolean(ambient?.consentRequired);
  const isAiOffline = Boolean(
    ambient && !ambient.statusLoading && (!ambient.status || !ambient.status.configured || !ambient.status.enabled)
  );
  const isVoiceAllowedBySettings = Boolean(
    ambient?.status?.voiceEnabled && ambient?.status?.settings?.voiceEnabled
  );

  // Load latest conversation from SQLite on mount / userId change
  const loadLatestConversation = useCallback(async () => {
    setLoadingHistory(true);
    setChatBannerError(null);
    try {
      const { conversations } = await aiClient.listConversations();
      if (conversations && conversations.length > 0) {
        const latest = conversations[0];
        setConversationId(latest.id);
        const detail = await aiClient.getConversationMessages(latest.id);
        const mapped: UiChatMessage[] = (detail.messages || [])
          .filter((m: AiMessage) => m.role === 'user' || m.role === 'assistant')
          .map((m: AiMessage) => ({
            id: m.id,
            role: m.role === 'user' ? 'user' : 'assistant',
            content: m.content,
            createdAt: m.createdAt,
          }));
        setMessages(mapped);
        setPendingActions(detail.pendingActions || []);
      } else {
        setConversationId(undefined);
        setMessages([]);
        setPendingActions([]);
      }
    } catch (err) {
      if (err instanceof AiApiError && (err.status === 403 || err.code === 'CONSENT_REQUIRED')) {
        setMessages([]);
        setPendingActions([]);
      } else if (err instanceof AiApiError) {
        setChatBannerError(err.message);
      }
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadLatestConversation();
  }, [userId, loadLatestConversation]);

  // Reload conversation after consent is accepted
  useEffect(() => {
    if (ambient?.status?.settings?.consentAccepted && messages.length === 0 && !loadingHistory) {
      void loadLatestConversation();
    }
  }, [ambient?.status?.settings?.consentAccepted]);

  // Scroll chat smoothly on new messages or streaming deltas
  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [messages, loading, toolPills, pendingActions]);

  // Abort in-flight SSE stream on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Voice-to-text dictation hook -> inserts transcript into editable composer input
  const dictation = useVoiceDictation({
    personality: activePersonality,
    conversationId,
    onTranscript: (transcript) => {
      lastInputModeRef.current = 'voice_note';
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
      toast.success('Voice transcribed — review and send!');
      window.setTimeout(() => inputRef.current?.focus(), 40);
    },
    onError: (msg) => {
      toast.error(msg);
    },
  });

  // Pull ambient welcome & prompts when Gemini returns them
  const chatWelcome = extractChatWelcomeSlot(ambient?.slots.chat_welcome);
  const activePrompts =
    chatWelcome?.suggestedPrompts && chatWelcome.suggestedPrompts.length > 0
      ? chatWelcome.suggestedPrompts
      : suggestedPrompts;

  const handlePersonalitySwitch = (p: Personality) => {
    setActivePersonality(p);
    if (ambient) {
      ambient.setPersonality(p);
    } else {
      preferencesEngine.savePreferences(userId, { aiBroPersonality: p });
    }
  };

  const handleNewChat = async () => {
    abortRef.current?.abort();
    setLoading(false);
    setToolPills([]);
    setChatBannerError(null);
    setPendingActions([]);
    setMessages([]);
    setConversationId(undefined);
    setSuggestedPrompts(DEFAULT_PROMPTS);
    try {
      if (!isConsentNeeded && !isAiOffline) {
        const res = await aiClient.createConversation({ personality: activePersonality });
        if (res.conversation?.id) {
          setConversationId(res.conversation.id);
        }
      }
    } catch {
      // Conversation will be created automatically on first message
    }
  };

  const clearHistoryConfirm = async () => {
    abortRef.current?.abort();
    setLoading(false);
    setToolPills([]);
    try {
      await aiClient.clearConversations();
      setConversationId(undefined);
      setMessages([]);
      setPendingActions([]);
      setSuggestedPrompts(DEFAULT_PROMPTS);
      toast.success('Chat history cleared.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Could not clear chat history.');
    } finally {
      setIsClearConfirmOpen(false);
    }
  };

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || loading) return;

    if (isConsentNeeded) {
      ambient?.openConsentModal();
      return;
    }

    if (isAiOffline) {
      setChatBannerError('AI Bro is temporarily unavailable right now. Try again shortly.');
      return;
    }

    const inputMode = lastInputModeRef.current;
    lastInputModeRef.current = 'text';

    setChatBannerError(null);
    setInput('');
    setLoading(true);
    setToolPills([]);

    const userMsgId = `u-${Date.now()}`;
    const assistantMsgId = `a-${Date.now() + 1}`;
    const nowIso = new Date().toISOString();

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: text, createdAt: nowIso },
      { id: assistantMsgId, role: 'assistant', content: '', createdAt: nowIso, streaming: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    let receivedDone = false;
    let accumulated = '';

    try {
      await aiClient.streamChat(
        {
          conversationId,
          message: text,
          personality: activePersonality,
          inputMode,
        },
        {
          onMeta: (meta) => {
            if (meta.conversationId) {
              setConversationId(meta.conversationId);
            }
          },
          onToolStart: ({ tool, label }) => {
            const display = label || TOOL_DISPLAY_LABELS[tool] || `Checking ${tool.replace(/_/g, ' ')}…`;
            setToolPills((prev) => [
              ...prev.filter((p) => p.tool !== tool),
              { tool, label: display, status: 'running' },
            ]);
          },
          onToolResult: ({ tool, ok }) => {
            setToolPills((prev) =>
              prev.map((p) => (p.tool === tool ? { ...p, status: ok ? 'done' : 'error' } : p))
            );
          },
          onDelta: ({ text: chunk }) => {
            if (!chunk) return;
            accumulated += chunk;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: accumulated, streaming: true } : m
              )
            );
          },
          onActionProposed: ({ action }) => {
            setPendingActions((prev) => {
              const filtered = prev.filter((a) => a.id !== action.id);
              return [...filtered, action];
            });
          },
          onDone: (res) => {
            receivedDone = true;
            if (res.conversationId) setConversationId(res.conversationId);
            const finalContent = res.message?.content || accumulated;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      id: res.message?.id || assistantMsgId,
                      role: 'assistant',
                      content: finalContent,
                      createdAt: res.message?.createdAt || nowIso,
                      streaming: false,
                    }
                  : m
              )
            );
            if (Array.isArray(res.pendingActions) && res.pendingActions.length > 0) {
              setPendingActions((prev) => {
                const map = new Map(prev.map((a) => [a.id, a]));
                for (const act of res.pendingActions) map.set(act.id, act);
                return Array.from(map.values());
              });
            }
            if (Array.isArray(res.suggestedPrompts) && res.suggestedPrompts.length > 0) {
              setSuggestedPrompts(res.suggestedPrompts);
            }
            try {
              progressionEngine.record(userId, 'chat_with_bro');
            } catch {
              // ignore gamification errors
            }
          },
          onError: ({ error: errMsg, code }) => {
            if (code === 'CONSENT_REQUIRED') {
              ambient?.openConsentModal();
            }
            setChatBannerError(errMsg || 'AI Bro encountered an error responding.');
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content:
                        accumulated ||
                        errMsg ||
                        'AI Bro is temporarily unavailable right now. Try again shortly.',
                      streaming: false,
                      error: !accumulated,
                    }
                  : m
              )
            );
          },
        },
        controller.signal
      );

      if (!receivedDone && !controller.signal.aborted) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content:
                    accumulated ||
                    'AI Bro could not finish that response right now. Please try again shortly.',
                  streaming: false,
                  error: !accumulated,
                }
              : m
          )
        );
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof AiApiError && (err.status === 403 || err.code === 'CONSENT_REQUIRED')) {
        ambient?.openConsentModal();
        setMessages((prev) => prev.filter((m) => m.id !== assistantMsgId));
      } else {
        const msg =
          err instanceof AiApiError
            ? err.message
            : 'AI Bro is temporarily unavailable right now. Try again shortly.';
        setChatBannerError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: msg, streaming: false, error: true }
              : m
          )
        );
      }
    } finally {
      setLoading(false);
      setToolPills([]);
      abortRef.current = null;
    }
  };

  const handleConfirmAction = async (action: AiPendingAction) => {
    if (busyActionId) return;
    setBusyActionId(action.id);
    try {
      await flushLocalSyncBeforeAction();
      const res = await aiClient.confirmAction(action.id, action.argsHash);
      setPendingActions((prev) =>
        prev.map((a) => (a.id === action.id ? { ...a, ...res.action, status: 'confirmed' } : a))
      );
      if (res.assistantMessage) {
        const am = res.assistantMessage;
        setMessages((prev) => [
          ...prev,
          { id: am.id, role: 'assistant', content: am.content, createdAt: am.createdAt },
        ]);
      }
      if (res.mutated) {
        window.dispatchEvent(new CustomEvent<MutationHint>(AI_MUTATED_EVENT, { detail: res.mutated }));
      }
      toast.success('Action applied and synced!');
    } catch (err) {
      const msg = err instanceof AiApiError ? err.message : 'Failed to apply action.';
      toast.error(msg);
      if (err instanceof AiApiError && err.status === 409) {
        setPendingActions((prev) =>
          prev.map((a) => (a.id === action.id ? { ...a, status: 'expired' } : a))
        );
      }
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCancelAction = async (action: AiPendingAction) => {
    if (busyActionId) return;
    setBusyActionId(action.id);
    try {
      const res = await aiClient.cancelAction(action.id);
      setPendingActions((prev) =>
        prev.map((a) => (a.id === action.id ? { ...a, ...res.action, status: 'cancelled' } : a))
      );
      if (res.assistantMessage) {
        const am = res.assistantMessage;
        setMessages((prev) => [
          ...prev,
          { id: am.id, role: 'assistant', content: am.content, createdAt: am.createdAt },
        ]);
      }
      toast.success('Action cancelled.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Could not cancel action.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const handleOpenLiveVoice = () => {
    if (isConsentNeeded) {
      ambient?.openConsentModal();
      return;
    }
    if (isAiOffline) {
      toast.error('Live Voice is temporarily unavailable right now. Try again shortly.');
      return;
    }
    if (ambient?.status && !isVoiceAllowedBySettings) {
      toast.error('Voice features are disabled in Settings → AI Bro & Privacy.');
      return;
    }
    setIsLiveVoiceOpen(true);
  };

  const handleToggleDictation = () => {
    if (isConsentNeeded) {
      ambient?.openConsentModal();
      return;
    }
    if (isAiOffline) {
      toast.error('Voice dictation is temporarily unavailable right now. Try again shortly.');
      return;
    }
    if (ambient?.status && !isVoiceAllowedBySettings) {
      toast.error('Voice features are disabled in Settings → AI Bro & Privacy.');
      return;
    }
    if (dictation.state === 'recording') {
      dictation.stopAndTranscribe();
    } else {
      void dictation.startRecording();
    }
  };

  // Deterministic calculations for Right Sidebar Budget Status (ALWAYS accurate)
  const summary = financeEngine.getSummary(userId, user.monthlyAllowance || 0, currency);
  const spent = summary.spent;
  const allowance = summary.allowance;
  const remaining = summary.remaining;
  const pct = allowance > 0 ? Math.round((spent / allowance) * 100) : 0;
  const healthScore = Math.max(0, Math.min(100, Math.round(100 - pct)));
  const isCritical = pct >= 80 || healthScore <= 20;

  let statusText = '';
  let statusColor = '';
  let statusDotClass = '';
  if (isCritical) {
    statusText = 'Allowance almost exhausted! Slow down!';
    statusColor = 'text-bb-coral border-bb-coral/40 bg-bb-coral/10';
    statusDotClass =
      'w-3 h-3 rounded-full bg-gradient-to-b from-[#FCA5A5] via-[#EF4444] to-[#B91C1C] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  } else if (pct > 50) {
    statusText = 'Watch your spending this week.';
    statusColor = 'text-amber-400 border-amber-400/40 bg-amber-400/10';
    statusDotClass =
      'w-3 h-3 rounded-full bg-gradient-to-b from-[#FDE047] via-[#EAB308] to-[#CA8A04] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  } else {
    statusText = "You're comfortably within budget.";
    statusColor = 'text-bb-lime border-bb-lime/30 bg-bb-lime/10';
    statusDotClass =
      'w-3 h-3 rounded-full bg-gradient-to-b from-[#6EE7B7] via-[#34D399] to-[#047857] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  }

  // Live Ambient Slots for Right Panel
  const liveBudgetStatus = extractBudgetStatusSlot(ambient?.slots.budget_status);
  const liveIntelCards = extractFinancialIntelSlot(ambient?.slots.financial_intelligence);
  const txCount = financeEngine.getTransactionsForCycle(userId).length;

  return (
    <div className="space-y-6">
      {/* 1. Hero Banner */}
      <Card accent="violet" glassy className="p-5 md:p-7 select-none">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl md:text-2xl font-display font-black tracking-tight text-bb-text-primary flex items-center gap-2 flex-wrap">
              <span className="w-8 h-8 rounded-lg bg-bb-violet/20 border border-bb-violet/30 flex items-center justify-center flex-shrink-0">
                <MessageSquare size={18} className="text-bb-violet" aria-hidden="true" />
              </span>
              <span>AI Bro</span>
              {ambient?.isLiveAvailable ? (
                <AiPulseIndicator
                  size="sm"
                  pulse={false}
                  isUpdating={Boolean(loading || ambient?.loadingSlots)}
                  tooltip="AI Bro is live and connected"
                />
              ) : isConsentNeeded ? (
                <Badge variant="violet" size="sm">Opt-In Required</Badge>
              ) : isAiOffline ? (
                <Badge variant="coral" size="sm">
                  <WifiOff size={9} /> Offline
                </Badge>
              ) : null}
            </h1>
            <p className="text-xs md:text-sm text-bb-text-secondary mt-1.5 max-w-xl font-semibold leading-relaxed">
              Your personal AI money companion. Chat, dictate, talk live, and confirm smart financial actions.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap self-start md:self-center">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleNewChat}
              leftIcon={<Plus size={12} />}
              className="font-mono"
            >
              new chat
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setIsClearConfirmOpen(true)}
              className="font-mono"
            >
              clear history
            </Button>
          </div>
        </div>
      </Card>

      {/* Consent / Offline Honest Status Banners */}
      {isConsentNeeded && (
        <div className="p-4 rounded-bb-sm bg-bb-surface border-2 border-bb-violet shadow-[4px_4px_0px_0px_#000] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck size={18} className="text-bb-violet shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-black uppercase tracking-wider font-mono text-bb-text-primary">
                Enable AI Bro
              </p>
              <p className="text-xs text-bb-text-secondary leading-relaxed">
                Turn on AI Bro to start chatting, use voice dictation or live voice calls, and get personalized budget insights.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={() => ambient?.openConsentModal()}
            className="shrink-0"
          >
            Enable AI Bro
          </Button>
        </div>
      )}

      {!isConsentNeeded && isAiOffline && (
        <div className="p-4 rounded-bb-sm bg-bb-coral/10 border-2 border-bb-coral/50 flex items-start gap-3">
          <WifiOff size={17} className="text-bb-coral shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="text-xs font-black uppercase tracking-wider font-mono text-bb-coral">
              AI Bro is offline right now
            </p>
            <p className="text-xs text-bb-text-secondary leading-relaxed">
              {ambient?.unavailableReason ||
                'AI Bro is temporarily unavailable right now. All your budget numbers and tools remain 100% available.'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full items-start">
        {/* LEFT: AI Chat Interface */}
        <Card accent="none" glassy className="lg:col-span-7 p-4 sm:p-6 flex flex-col h-[580px] sm:h-[600px]">
          {/* Header */}
          <div className="flex items-center justify-between border-b-2 border-bb-border pb-3 mb-3 select-none gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bot size={18} className="text-bb-violet shrink-0" />
              <h2 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono truncate">
                Chat Room
              </h2>
            </div>
            {ambient?.status?.models?.fast && ambient.isLiveAvailable && (
              <span className="text-[9px] font-mono text-bb-text-muted uppercase truncate">
                {ambient.status.models.fast}
              </span>
            )}
          </div>

          {/* 4-Personality Switcher */}
          <div className="flex gap-1.5 mb-3 flex-shrink-0 flex-wrap">
            {(['bestie', 'professional', 'coach', 'calm'] as const).map((p) => {
              const labels: Record<Personality, string> = {
                bestie: '💅',
                professional: '💼',
                coach: '🚀',
                calm: '🧘',
              };
              return (
                <Button
                  key={p}
                  variant={activePersonality === p ? 'danger' : 'secondary'}
                  size="sm"
                  className="text-[9px] px-2.5 py-1"
                  onClick={() => handlePersonalitySwitch(p)}
                >
                  {labels[p]} {p}
                </Button>
              );
            })}
          </div>

          {/* Suggested Questions when starting a conversation */}
          {messages.length === 0 && !loadingHistory && !isConsentNeeded && !isAiOffline && (
            <div className="mb-3 flex-shrink-0">
              <p className="text-[9px] text-bb-text-muted font-bold uppercase tracking-wider mb-2 font-mono select-none">
                Suggested Questions
              </p>
              <div className="flex flex-wrap gap-1.5">
                {activePrompts.slice(0, 6).map((q, i) => (
                  <Button
                    key={i}
                    variant="secondary"
                    size="sm"
                    onClick={() => void sendMessage(q)}
                    className="text-[10px] py-1.5 px-2.5"
                    rightIcon={<ArrowRight size={10} />}
                  >
                    {q}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* Conversation History */}
          <div ref={chatContainerRef} className="flex-1 min-h-0 overflow-y-auto space-y-3.5 pr-1 mb-3 scrollbar-thin">
            {loadingHistory ? (
              <div className="h-full flex items-center justify-center text-bb-text-muted text-xs font-mono gap-2">
                <Loader2 size={14} className="animate-spin text-bb-violet" />
                <span>Loading chat history…</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex gap-3 animate-bb-slide-up">
                <div className="flex-shrink-0 flex items-center justify-center w-8 h-8 rounded-full border-2 border-bb-border bg-bb-lime text-bb-lime-fg text-xs font-black select-none">
                  🍞
                </div>
                <div className="max-w-[82%] px-4 py-3 rounded-bb-sm rounded-tl-none text-xs font-semibold tracking-wide leading-relaxed border-2 bg-bb-surface border-bb-border text-bb-text-primary">
                  {isConsentNeeded ? (
                    <span>
                      Enable AI Bro above to unlock AI chat, voice dictation, and real-time voice calls tailored to your{' '}
                      <span className="uppercase font-mono text-bb-violet">{activePersonality}</span> vibe.
                    </span>
                  ) : isAiOffline ? (
                    <span>
                      AI Bro is temporarily unavailable right now. Try again shortly.
                    </span>
                  ) : chatWelcome?.greeting ? (
                    <span>{chatWelcome.greeting}</span>
                  ) : (
                    <span className="text-bb-text-secondary">
                      Start a conversation with AI Bro ({activePersonality}) — ask about your spending, affordability, goals, or dictate with the mic below.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex gap-2.5 sm:gap-3 animate-bb-slide-up ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}
                >
                  <div
                    className={`flex-shrink-0 flex items-center justify-center w-8 h-8 rounded-full border-2 border-bb-border text-xs font-black select-none ${
                      msg.role === 'user'
                        ? 'bg-bb-violet text-bb-violet-fg'
                        : 'bg-bb-lime text-bb-lime-fg'
                    }`}
                  >
                    {msg.role === 'user' ? <UserIcon size={12} /> : '🍞'}
                  </div>
                  <div
                    className={`max-w-[80%] px-3.5 py-2.5 rounded-bb-sm text-xs font-semibold tracking-wide leading-relaxed border-2 whitespace-pre-wrap break-words ${
                      msg.role === 'user'
                        ? 'bg-bb-surface border-bb-violet text-bb-text-primary rounded-tr-none'
                        : msg.error
                        ? 'bg-bb-coral/10 border-bb-coral/50 text-bb-coral rounded-tl-none'
                        : 'bg-bb-surface border-bb-border text-bb-text-primary rounded-tl-none'
                    }`}
                  >
                    {msg.content || (msg.streaming ? '…' : '')}
                    {msg.streaming && (
                      <span className="inline-block w-1.5 h-3.5 ml-1 bg-bb-violet align-middle animate-pulse" />
                    )}
                  </div>
                </div>
              ))
            )}

            {/* Live tool execution pills */}
            {toolPills.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pl-10">
                {toolPills.map((pill) => (
                  <span
                    key={pill.tool}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-bb-xs border text-[10px] font-mono font-bold ${
                      pill.status === 'running'
                        ? 'bg-bb-violet/15 border-bb-violet/50 text-bb-violet'
                        : pill.status === 'done'
                        ? 'bg-bb-lime/10 border-bb-lime/40 text-bb-lime'
                        : 'bg-bb-coral/10 border-bb-coral/40 text-bb-coral'
                    }`}
                  >
                    {pill.status === 'running' ? (
                      <Wrench size={10} className="animate-spin" />
                    ) : (
                      <Sparkles size={10} />
                    )}
                    <span>{pill.label}</span>
                  </span>
                ))}
              </div>
            )}

            {/* Inline Pending / Resolved Action Confirmation Cards */}
            {pendingActions.length > 0 && (
              <div className="space-y-2.5 pl-0 sm:pl-10">
                {pendingActions.map((action) => (
                  <ActionConfirmCard
                    key={action.id}
                    action={action}
                    busy={busyActionId === action.id}
                    onConfirm={handleConfirmAction}
                    onCancel={handleCancelAction}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Inline Error Strip */}
          {chatBannerError && (
            <div className="mb-2 px-3 py-2 rounded-bb-xs bg-bb-coral/10 border border-bb-coral/40 text-[11px] text-bb-coral font-semibold flex items-center justify-between gap-2">
              <span className="truncate">{chatBannerError}</span>
              <button
                type="button"
                onClick={() => setChatBannerError(null)}
                aria-label="Dismiss error"
                className="text-bb-coral hover:text-white shrink-0"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* Voice Dictation Recording / Transcribing Strip */}
          {(dictation.state === 'recording' || dictation.state === 'transcribing') && (
            <div className="mb-2.5 px-3 py-2 rounded-bb-sm bg-bb-bg border-2 border-bb-coral flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-bb-text-primary">
                {dictation.state === 'recording' ? (
                  <>
                    <span className="w-2.5 h-2.5 rounded-full bg-bb-coral animate-pulse" />
                    <span>Recording… {formatSeconds(dictation.durationMs)}</span>
                  </>
                ) : (
                  <>
                    <Loader2 size={14} className="animate-spin text-bb-violet" />
                    <span>Transcribing voice note…</span>
                  </>
                )}
              </div>
              {dictation.state === 'recording' && (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={dictation.cancelRecording}
                    className="text-[10px] py-1 px-2.5"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={dictation.stopAndTranscribe}
                    leftIcon={<Square size={10} />}
                    className="text-[10px] py-1 px-2.5"
                  >
                    Stop &amp; Transcribe
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Composer Bar: Text Input + Dedicated Mic Dictation + Dedicated Live Voice Call + Send */}
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5 sm:gap-2 border-t-2 border-bb-border pt-3 flex-shrink-0">
            <Input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                dictation.state === 'recording'
                  ? 'Listening to your voice…'
                  : isConsentNeeded
                  ? 'Enable AI Bro to start chatting…'
                  : 'Ask AI Bro anything or tap the mic…'
              }
              disabled={loading || dictation.state === 'transcribing'}
              className="flex-1 min-w-0"
            />

            {/* Voice-to-Text Dictation Button */}
            <Button
              type="button"
              variant={dictation.state === 'recording' ? 'danger' : 'secondary'}
              onClick={handleToggleDictation}
              disabled={loading || dictation.state === 'transcribing' || !dictation.isSupported}
              aria-label={dictation.state === 'recording' ? 'Stop and transcribe voice' : 'Voice to text dictation'}
              title={dictation.state === 'recording' ? 'Stop & Transcribe' : 'Dictate message (Voice-to-Text)'}
              className="px-2.5 sm:px-3 min-h-[40px] shrink-0"
            >
              {dictation.state === 'transcribing' ? (
                <Loader2 size={14} className="animate-spin" />
              ) : dictation.state === 'recording' ? (
                <Square size={14} />
              ) : (
                <Mic size={14} />
              )}
            </Button>

            {/* Live Voice Call Button */}
            <Button
              type="button"
              variant="violet"
              onClick={handleOpenLiveVoice}
              disabled={loading || dictation.state === 'recording'}
              aria-label="Start Live Voice Call with AI Bro"
              title="Start Live Voice Call with AI Bro"
              className="px-2.5 sm:px-3 min-h-[40px] shrink-0"
            >
              <PhoneCall size={14} />
            </Button>

            {/* Send Button */}
            <Button
              type="submit"
              disabled={loading || !input.trim() || dictation.state === 'recording'}
              variant="primary"
              aria-label="Send message"
              className="px-3 sm:px-4 min-h-[40px] shrink-0"
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            </Button>
          </form>
        </Card>

        {/* RIGHT: Budget Status (deterministic numbers + AI commentary) & Live Financial Intelligence */}
        <div className="lg:col-span-5 flex flex-col gap-6 lg:h-[600px]">
          <Card accent="none" glassy className="p-5 sm:p-6 flex-shrink-0">
            <h3 className="text-label text-bb-text-muted mb-4 flex items-center gap-1.5 select-none">
              <TrendingUp size={14} className="text-bb-violet" />
              Budget Status
            </h3>
            {allowance === 0 ? (
              <div className="p-4 rounded-bb-sm bg-bb-surface border-2 border-bb-border text-center select-none">
                <AlertCircle className="mx-auto mb-2 text-bb-violet" size={20} />
                <p className="text-xs font-semibold text-bb-text-primary">Allowance not set</p>
                <p className="text-[10px] text-bb-text-muted mt-1">
                  Configure your allowance on the Dashboard to activate tracker.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Status Indicator Banner — concise single-line AI note with deterministic fallback */}
                <div
                  className={`p-3 rounded-bb-sm border-2 text-[11px] font-bold flex items-center gap-2.5 select-none ${statusColor}`}
                >
                  <span className={statusDotClass} />
                  <span className="leading-snug truncate" title={liveBudgetStatus?.text || statusText}>
                    {liveBudgetStatus?.text || statusText}
                  </span>
                </div>

                {/* Deterministic Budget Numbers */}
                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  <StatBlock
                    label="Allowance Used"
                    value={`${pct}%`}
                    sub={`${currency}${spent.toLocaleString('en-IN')} spent`}
                    accent="violet"
                    size="sm"
                  />
                  <StatBlock
                    label="Remaining Budget"
                    value={`${currency}${remaining.toLocaleString('en-IN')}`}
                    sub={`of ${currency}${allowance.toLocaleString('en-IN')}`}
                    accent={remaining < 0 ? 'coral' : 'lime'}
                    size="sm"
                  />
                </div>

                <ProgressBar
                  percentage={pct}
                  color={pct >= 80 ? 'coral' : pct >= 50 ? 'violet' : 'lime'}
                  height={12}
                  showLabel={false}
                />
              </div>
            )}
          </Card>

          {/* Financial Intelligence — powered by live ambient slot `financial_intelligence` */}
          <Card accent="none" glassy className="p-5 sm:p-6 flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between mb-4 flex-shrink-0 select-none">
              <h3 className="text-label text-bb-text-muted flex items-center gap-1.5">
                <Sparkles size={14} className="text-bb-violet" />
                Financial Intelligence
              </h3>
              {liveIntelCards && (
                <LiveStatus isUpdating={Boolean(ambient?.loadingSlots)} />
              )}
            </div>

            {isConsentNeeded ? (
              <EmptyState
                accent="violet"
                title="AI Insights are paused"
                description="Enable AI Bro to generate personalized spending intelligence from your budget."
                icon={<Sparkles size={24} className="text-bb-violet" />}
                action={
                  <Button size="sm" variant="primary" onClick={() => ambient?.openConsentModal()}>
                    Enable AI Bro
                  </Button>
                }
                className="flex-1 min-h-0"
              />
            ) : isAiOffline ? (
              <EmptyState
                accent="neutral"
                title="AI Bro is unavailable"
                description="AI Bro is temporarily unavailable right now. Try again shortly."
                icon={<WifiOff size={24} className="text-bb-text-muted" />}
                className="flex-1 min-h-0"
              />
            ) : ambient?.ambientDisabledByUser ? (
              <EmptyState
                accent="neutral"
                title="Ambient Insights disabled"
                description="Turn on Ambient Insights in Settings → AI Bro & Privacy to populate live intelligence cards."
                icon={<Sparkles size={24} className="text-bb-text-muted" />}
                className="flex-1 min-h-0"
              />
            ) : liveIntelCards && liveIntelCards.length > 0 ? (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
                {liveIntelCards.map((item, idx) => (
                  <InsightItem key={idx} item={item} />
                ))}
              </div>
            ) : ambient?.loadingSlots ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-bb-text-muted text-xs font-mono">
                <Loader2 size={18} className="animate-spin text-bb-violet" />
                <span>Generating live insights…</span>
              </div>
            ) : txCount < 3 ? (
              <EmptyState
                accent="neutral"
                title="Log transactions to activate insights"
                description="Log at least 3 transactions so AI Bro can surface spending patterns and spikes."
                icon={<Sparkles size={24} className="text-bb-lime" />}
                className="flex-1 min-h-0"
              />
            ) : (
              <EmptyState
                accent="neutral"
                title="No fresh insights yet"
                description="Add a transaction or refresh AI Bro to analyze your latest spending cycle."
                icon={<HelpCircle size={28} className="text-bb-text-muted" />}
                className="flex-1 min-h-0"
              />
            )}
          </Card>
        </div>
      </div>

      {/* Live Voice Call Modal */}
      <LiveVoiceModal
        isOpen={isLiveVoiceOpen}
        onClose={() => setIsLiveVoiceOpen(false)}
        personality={activePersonality}
        conversationId={conversationId}
        onSwitchToText={() => {
          setIsLiveVoiceOpen(false);
          window.setTimeout(() => inputRef.current?.focus(), 60);
        }}
        onConversationIdChange={(cid) => {
          if (cid && cid !== conversationId) {
            setConversationId(cid);
            void loadLatestConversation();
          }
        }}
      />

      <ConfirmModal
        isOpen={isClearConfirmOpen}
        onClose={() => setIsClearConfirmOpen(false)}
        onConfirm={clearHistoryConfirm}
        title="Clear Chat History"
        message="Are you sure you want to delete all AI Bro chat conversations? Your saved AI memories can be managed separately in Settings."
        confirmText="Yes, clear history"
        cancelText="Cancel"
      />
    </div>
  );
}

const GENERIC_INSIGHT_TITLES = new Set(['ai insight', 'spending pattern', 'insight']);

function mergeInsightCopy(title: string, description: string): string {
  const t = title.trim();
  const d = description.trim();
  if (!d) return t;
  if (!t || GENERIC_INSIGHT_TITLES.has(t.toLowerCase())) return d;

  const dLower = d.toLowerCase();
  const titleWords = t
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  const sharesContext = titleWords.some((w) => dLower.includes(w));
  const selfContained =
    d.length >= 45 &&
    /^(you|your|just|bills|food|transport|shopping|entertainment|rent|coffee|only|this|last|most|total)\b/i.test(
      d
    );

  if (sharesContext || selfContained) {
    return d;
  }
  return `${t}: ${d}`;
}

function InsightItem({ item }: { item: { title: string; description: string; emoji: string } }) {
  const text = mergeInsightCopy(item.title, item.description);
  return (
    <div className="flex items-start gap-3 p-3 rounded-bb-sm bg-bb-bg border-2 border-bb-border">
      <span className="text-xl select-none flex-shrink-0 leading-none mt-0.5" aria-hidden="true">
        {item.emoji}
      </span>
      <p className="text-xs text-bb-text-secondary leading-relaxed font-sans font-medium min-w-0 break-words">
        {text}
      </p>
    </div>
  );
}
