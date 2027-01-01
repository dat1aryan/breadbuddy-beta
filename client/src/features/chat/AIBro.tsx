import { InsightState } from '../../components/ui/AiPulseIndicator';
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
  Mic,
  PhoneCall,
  Square,
  X,
  Plus,
  History,
  Trash2,
  Loader2,
  Wrench,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { User } from '../../lib/types';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Drawer } from '../../components/ui/Drawer';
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
import { buildConversationTimeline, TimelineMessage } from './timeline';

interface AIBroProps {
  user: User;
}

import { ChatMarkdown } from './components/ChatMarkdown';

type UiChatMessage = TimelineMessage;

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
  const [chatBannerError, setChatBannerError] = useState<string | null>(null);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isLiveVoiceOpen, setIsLiveVoiceOpen] = useState(false);
  const [threadToDelete, setThreadToDelete] = useState<{ id: string; title: string } | null>(null);
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const lastInputModeRef = useRef<'text' | 'voice_note'>('text');
  const voiceReloadTimerRef = useRef<number | null>(null);

  const resolveCategoryEmoji = useCallback(
    (category: string): string | undefined => {
      const key = category.trim().toLowerCase();
      if (!key) return undefined;
      const cats = financeEngine.getCategories(userId);
      const matched = cats.find(
        (c) => c.value.toLowerCase() === key || c.label.toLowerCase() === key
      );
      return matched?.emoji || undefined;
    },
    [userId]
  );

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
  const [threads, setThreads] = useState<{id:string; title:string}[]>([]);
  const historyRequest = useRef(0);
  const loadLatestConversation = useCallback(async (id?: string) => {
    const request = ++historyRequest.current;
    setLoadingHistory(true);
    setChatBannerError(null);
    try {
      const { conversations } = await aiClient.listConversations();
      if (request !== historyRequest.current) return;
      setThreads(conversations);
      if (conversations && conversations.length > 0) {
        const latest = conversations.find(t => t.id === id) ?? conversations[0];
        const detail = await aiClient.getConversationMessages(latest.id);
        if (request !== historyRequest.current) return;
        setConversationId(latest.id);
        setInput('');
        const mapped: UiChatMessage[] = (detail.messages || [])
          .filter((m: AiMessage) => m.role === 'user' || m.role === 'assistant')
          .map((m: AiMessage) => ({
            id: m.id,
            actionIds: [m.pendingActionId, ...(m.toolCalls ?? []).map(call =>
              (call as {pendingActionId?: string} | null)?.pendingActionId
            )].filter((id): id is string => !!id),
            role: m.role === 'user' ? 'user' : 'assistant',
            content: m.content,
            createdAt: m.createdAt,
            intent: m.intent,
            route: m.route,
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
      if (request === historyRequest.current) setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    setMessages([]);
    setPendingActions([]);
    setThreads([]);
    setConversationId(undefined);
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

  // Abort in-flight SSE stream & clear timers on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (voiceReloadTimerRef.current !== null) {
        window.clearTimeout(voiceReloadTimerRef.current);
      }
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

  // Pull ambient welcome when available
  const chatWelcome = extractChatWelcomeSlot(ambient?.slots.chat_welcome);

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
    setInput('');
    setIsHistoryOpen(false);
  };

  const clearHistoryConfirm = async () => {
    abortRef.current?.abort();
    setLoading(false);
    setToolPills([]);
    try {
      await aiClient.clearConversations();
      setThreads([]);
      setConversationId(undefined);
      setMessages([]);
      setPendingActions([]);
      toast.success('Chat history cleared.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Could not clear chat history.');
    } finally {
      setIsClearConfirmOpen(false);
    }
  };

  const deleteThreadConfirm = async () => {
    const target = threadToDelete;
    if (!target || deletingThreadId) return;
    setDeletingThreadId(target.id);
    try {
      await aiClient.deleteConversation(target.id);
      setThreads((prev) => prev.filter((t) => t.id !== target.id));
      if (target.id === conversationId) {
        abortRef.current?.abort();
        setLoading(false);
        setToolPills([]);
        setChatBannerError(null);
        setPendingActions([]);
        setMessages([]);
        setConversationId(undefined);
        setInput('');
      }
      toast.success('Conversation deleted.');
    } catch (err) {
      toast.error(err instanceof AiApiError ? err.message : 'Could not delete conversation.');
    } finally {
      setDeletingThreadId(null);
      setThreadToDelete(null);
    }
  };

  const sendMessage = async (rawText: string) => {
    if (loadingHistory) return;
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
              setThreads(prev => [{id:meta.conversationId, title:prev.find(t=>t.id===meta.conversationId)?.title || text.slice(0,60)}, ...prev.filter(t=>t.id!==meta.conversationId)]);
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
              const idx = prev.findIndex((a) => a.id === action.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = { ...prev[idx], ...action, createdAt: prev[idx].createdAt || action.createdAt };
                return next;
              }
              return [...prev, action];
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
                      actionIds: res.pendingActions?.map((a) => a.id),
                      content: finalContent,
                      createdAt: res.message?.createdAt || nowIso,
                      intent: res.message?.intent,
                      route: res.message?.route,
                      streaming: false,
                    }
                  : m
              )
            );
            if (Array.isArray(res.pendingActions) && res.pendingActions.length > 0) {
              setPendingActions((prev) => {
                const next = [...prev];
                for (const act of res.pendingActions) {
                  const idx = next.findIndex((a) => a.id === act.id);
                  if (idx >= 0) {
                    next[idx] = { ...next[idx], ...act, createdAt: next[idx].createdAt || act.createdAt };
                  } else {
                    next.push(act);
                  }
                }
                return next;
              });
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
        prev.map((a) =>
          a.id === action.id
            ? { ...a, ...res.action, createdAt: a.createdAt || res.action.createdAt, status: 'confirmed' }
            : a
        )
      );
      if (res.assistantMessage) {
        const am = res.assistantMessage;
        setMessages((prev) => [
          ...prev,
          {
            id: am.id,
            role: 'assistant',
            content: am.content,
            createdAt: am.createdAt,
            intent: am.intent,
            route: am.route ?? 'action_resolution',
          },
        ]);
      }
      if (res.mutated) {
        window.dispatchEvent(new CustomEvent<MutationHint>(AI_MUTATED_EVENT, { detail: res.mutated }));
      }
      toast.success('Action applied and synced!');
    } catch (err) {
      const msg = err instanceof AiApiError ? err.message : 'Failed to apply action.';
      toast.error(msg);
      if (err instanceof AiApiError) {
        if (err.action) {
          const updated = err.action;
          setPendingActions((prev) =>
            prev.map((a) =>
              a.id === action.id
                ? { ...a, ...updated, createdAt: a.createdAt || updated.createdAt }
                : a
            )
          );
        } else if (err.status === 409) {
          setPendingActions((prev) =>
            prev.map((a) => (a.id === action.id ? { ...a, status: 'expired' } : a))
          );
        } else if (err.status === 422) {
          setPendingActions((prev) =>
            prev.map((a) =>
              a.id === action.id
                ? { ...a, status: 'failed', result: { ...(a.result || {}), error: msg } }
                : a
            )
          );
        }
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
        prev.map((a) =>
          a.id === action.id
            ? { ...a, ...res.action, createdAt: a.createdAt || res.action.createdAt, status: 'cancelled' }
            : a
        )
      );
      if (res.assistantMessage) {
        const am = res.assistantMessage;
        setMessages((prev) => [
          ...prev,
          {
            id: am.id,
            role: 'assistant',
            content: am.content,
            createdAt: am.createdAt,
            intent: am.intent,
            route: am.route ?? 'action_resolution',
          },
        ]);
      }
      toast.success('Action cancelled.');
    } catch (err) {
      const msg = err instanceof AiApiError ? err.message : 'Could not cancel action.';
      toast.error(msg);
      if (err instanceof AiApiError && err.action) {
        const updated = err.action;
        setPendingActions((prev) =>
          prev.map((a) =>
            a.id === action.id
              ? { ...a, ...updated, createdAt: a.createdAt || updated.createdAt }
              : a
          )
        );
      }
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
      toast.error('Voice features are disabled in Settings → AI Controls.');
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
      toast.error('Voice features are disabled in Settings → AI Controls.');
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
  const metrics = ambient?.status?.metrics;
  const {spent, allowance, remaining} = metrics ?? summary;
  const pct = allowance > 0 ? Math.round((spent / allowance) * 100) : 0;
  const healthScore = metrics?.score ?? 100 - pct;
  const isCritical = pct >= 80 || healthScore <= 20;

  let statusDotClass = '';
  let statusTextClass = '';
  if (isCritical) {
    statusTextClass = 'text-bb-coral';
    statusDotClass =
      'w-2.5 h-2.5 rounded-full bg-gradient-to-b from-[#FCA5A5] via-[#EF4444] to-[#B91C1C] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  } else if (pct > 50) {
    statusTextClass = 'text-amber-400';
    statusDotClass =
      'w-2.5 h-2.5 rounded-full bg-gradient-to-b from-[#FDE047] via-[#EAB308] to-[#CA8A04] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  } else {
    statusTextClass = 'text-bb-lime';
    statusDotClass =
      'w-2.5 h-2.5 rounded-full bg-gradient-to-b from-[#6EE7B7] via-[#34D399] to-[#047857] shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)] flex-shrink-0';
  }

  // Live Ambient Slots for Right Panel
  const liveBudgetStatus = extractBudgetStatusSlot(ambient?.slots.budget_status);
  const liveIntelCards = extractFinancialIntelSlot(ambient?.slots.financial_intelligence);
  const firstName = (user.name || 'bestie').trim().split(/\s+/)[0] || 'bestie';
  const timeline = buildConversationTimeline(messages, pendingActions);

  const txCount = financeEngine.getTransactionsForCycle(userId).length;
  const controlsDisabled = loading || loadingHistory || !!busyActionId;

  return (
    <div className="space-y-5">
      {/* 1. Minimal Header */}
      <div className="rounded-2xl bg-[#16141F]/90 border border-white/[0.08] px-5 py-4 sm:px-6 sm:py-5 select-none">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl md:text-2xl font-display font-black tracking-tight text-bb-text-primary flex items-center gap-2 flex-wrap">
              <span className="w-8 h-8 rounded-xl bg-bb-violet/15 border border-bb-violet/30 flex items-center justify-center flex-shrink-0">
                <MessageSquare size={17} className="text-bb-violet" aria-hidden="true" />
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
            <p className="text-xs sm:text-[13px] text-bb-text-secondary mt-1 max-w-xl leading-relaxed">
              Your money, your rules. Just ask AI Bro to manage, modify, and make sense of your finances.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={handleNewChat}
              className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold bg-white/[0.05] border border-white/[0.1] text-bb-text-primary hover:bg-white/[0.1] transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
            >
              <Plus size={14} />
              <span>New Chat</span>
            </button>
            <button
              type="button"
              aria-label="Chat history"
              disabled={controlsDisabled}
              onClick={() => setIsHistoryOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold bg-white/[0.05] border border-white/[0.1] text-bb-text-primary hover:bg-white/[0.1] transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
            >
              <History size={14} />
              <span>History</span>
            </button>
          </div>
        </div>
      </div>

      {/* Consent / Offline Honest Status Banners */}
      {isConsentNeeded && (
        <div className="p-4 rounded-2xl bg-[#16141F]/90 border border-bb-violet/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck size={18} className="text-bb-violet shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-bold text-bb-text-primary">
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
        <div className="p-4 rounded-2xl bg-bb-coral/10 border border-bb-coral/40 flex items-start gap-3">
          <WifiOff size={17} className="text-bb-coral shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="text-xs font-bold text-bb-coral">
              AI Bro is offline right now
            </p>
            <p className="text-xs text-bb-text-secondary leading-relaxed">
              {ambient?.unavailableReason ||
                'AI Bro is temporarily unavailable right now. All your budget numbers and tools remain 100% available.'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 w-full items-start">
        {/* LEFT: Clean Minimal Chat Interface */}
        <section className="lg:col-span-7 rounded-2xl bg-[#16141F]/90 border border-white/[0.08] p-4 sm:p-6 flex flex-col h-[580px] sm:h-[620px]">
          {/* Header & Personality Pills */}
          <div className="border-b border-white/[0.06] pb-3.5 mb-3 space-y-3 select-none flex-shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Bot size={16} className="text-bb-violet shrink-0" />
                <h2 className="text-xs font-semibold text-bb-text-primary uppercase tracking-wider font-mono truncate">
                  Chat Room
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {(['bestie', 'professional', 'coach', 'calm'] as const).map((p) => {
                const labels: Record<Personality, string> = {
                  bestie: '💅',
                  professional: '💼',
                  coach: '🚀',
                  calm: '🧘',
                };
                const isActive = activePersonality === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => handlePersonalitySwitch(p)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold capitalize transition-colors border cursor-pointer ${
                      isActive
                        ? 'bg-bb-violet/20 border-bb-violet/50 text-bb-text-primary'
                        : 'bg-white/[0.03] border-white/[0.07] text-bb-text-secondary hover:bg-white/[0.07] hover:text-bb-text-primary'
                    }`}
                  >
                    <span aria-hidden="true">{labels[p]}</span>
                    <span>{p}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conversation Canvas */}
          <div ref={chatContainerRef} className="flex-1 min-h-0 overflow-y-auto space-y-5 pr-1 mb-3 scrollbar-thin">
            {loadingHistory ? (
              <div className="h-full flex items-center justify-center text-bb-text-muted text-xs font-mono gap-2">
                <Loader2 size={14} className="animate-spin text-bb-violet" />
                <span>Loading chat history…</span>
              </div>
            ) : timeline.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8 gap-3">
                <div className="w-11 h-11 rounded-2xl bg-bb-violet/15 border border-bb-violet/30 flex items-center justify-center text-bb-violet">
                  <Bot size={20} aria-hidden="true" />
                </div>
                <h3 className="text-lg sm:text-xl font-display font-extrabold tracking-tight text-bb-text-primary">
                  Hey <span className="text-bb-lime">{firstName}</span>
                </h3>
                <div className="text-xs sm:text-sm text-bb-text-secondary max-w-md leading-relaxed break-words">
                  {isConsentNeeded ? (
                    <span>
                      Enable AI Bro above to unlock chat, voice dictation, and live calls tailored to your{' '}
                      <span className="capitalize font-semibold text-bb-violet">{activePersonality}</span> vibe.
                    </span>
                  ) : isAiOffline ? (
                    <span>AI Bro is temporarily unavailable right now. Try again shortly.</span>
                  ) : !chatWelcome && (ambient?.loadingSlots || ambient?.unavailableReason) ? (
                    <div className="flex justify-center pt-1">
                      <InsightState slot="chat_welcome" variant="dots" />
                    </div>
                  ) : chatWelcome?.greeting ? (
                    <span>{chatWelcome.greeting}</span>
                  ) : (
                    <span>
                      Ask about your spending, goals, or upcoming bills whenever you&apos;re ready.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              timeline.map((entry) => {
                if (entry.kind === 'action') {
                  return (
                    <div key={entry.id} className="pl-0 sm:pl-10">
                      <ActionConfirmCard
                        action={entry.action}
                        busy={busyActionId === entry.action.id}
                        resolveCategoryEmoji={resolveCategoryEmoji}
                        onConfirm={handleConfirmAction}
                        onCancel={handleCancelAction}
                      />
                    </div>
                  );
                }
                const msg = entry.message;
                return msg.role === 'user' ? (
                  <div key={entry.id} className="flex justify-end animate-bb-slide-up">
                    <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-bb-violet/15 border border-bb-violet/25 px-4 py-2.5 text-[13px] leading-relaxed text-bb-text-primary whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  </div>
                ) : (
                  <div key={entry.id} className="flex items-start gap-3 animate-bb-slide-up">
                    <div className="w-7 h-7 rounded-full bg-bb-violet/15 border border-bb-violet/30 flex items-center justify-center shrink-0 mt-0.5 text-bb-violet">
                      <Bot size={14} aria-hidden="true" />
                    </div>
                    <div
                      className={`min-w-0 flex-1 text-[13px] leading-relaxed break-words ${
                        msg.error
                          ? 'rounded-2xl bg-bb-coral/10 border border-bb-coral/40 px-4 py-2.5 text-bb-coral'
                          : 'text-bb-text-primary/95 pt-0.5'
                      }`}
                    >
                      {msg.content ? (
                        <ChatMarkdown content={msg.content} />
                      ) : msg.streaming ? (
                        '…'
                      ) : (
                        ''
                      )}
                      {msg.streaming && (
                        <span className="inline-block w-1.5 h-3.5 ml-1 bg-bb-violet align-middle animate-pulse" />
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {/* Live tool execution pills */}
            {toolPills.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pl-10">
                {toolPills.map((pill) => (
                  <span
                    key={pill.tool}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-mono font-semibold ${
                      pill.status === 'running'
                        ? 'bg-bb-violet/15 border-bb-violet/40 text-bb-violet'
                        : pill.status === 'done'
                        ? 'bg-bb-lime/10 border-bb-lime/35 text-bb-lime'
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
          </div>

          {/* Inline Error Strip */}
          {chatBannerError && (
            <div className="mb-2 px-3 py-2 rounded-xl bg-bb-coral/10 border border-bb-coral/35 text-[11px] text-bb-coral font-medium flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{chatBannerError}</span>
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
            <div className="mb-2.5 px-3.5 py-2 rounded-xl bg-bb-bg/90 border border-bb-coral/50 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono font-semibold text-bb-text-primary">
                {dictation.state === 'recording' ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-bb-coral animate-pulse" />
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
                  <button
                    type="button"
                    onClick={dictation.cancelRecording}
                    className="rounded-full px-3 py-1 text-[11px] font-semibold bg-white/[0.06] hover:bg-white/[0.12] text-bb-text-primary transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={dictation.stopAndTranscribe}
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold bg-bb-lime text-bb-lime-fg hover:brightness-105 transition-all cursor-pointer"
                  >
                    <Square size={10} />
                    <span>Stop &amp; Transcribe</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Integrated Rounded Message Composer */}
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl bg-bb-bg/90 border border-white/[0.12] focus-within:border-bb-violet/60 px-3 py-2 min-h-[54px] flex items-center gap-2 transition-colors flex-shrink-0"
          >
            <input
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
              className="flex-1 min-w-0 bg-transparent px-2 py-2.5 text-sm leading-normal text-bb-text-primary placeholder:text-bb-text-secondary/80 outline-none disabled:opacity-50"
            />

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Voice-to-Text Dictation Button */}
              <button
                type="button"
                onClick={handleToggleDictation}
                disabled={loading || dictation.state === 'transcribing' || !dictation.isSupported}
                aria-label={dictation.state === 'recording' ? 'Stop and transcribe voice' : 'Voice to text dictation'}
                title={dictation.state === 'recording' ? 'Stop & Transcribe' : 'Dictate message (Voice-to-Text)'}
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors disabled:opacity-35 disabled:pointer-events-none cursor-pointer ${
                  dictation.state === 'recording'
                    ? 'bg-bb-coral text-bb-coral-fg'
                    : 'text-bb-text-secondary hover:bg-white/[0.08] hover:text-bb-text-primary'
                }`}
              >
                {dictation.state === 'transcribing' ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : dictation.state === 'recording' ? (
                  <Square size={14} />
                ) : (
                  <Mic size={16} />
                )}
              </button>

              {/* Live Voice Call Button */}
              <button
                type="button"
                onClick={handleOpenLiveVoice}
                disabled={loading || dictation.state === 'recording'}
                aria-label="Start Live Voice Call with AI Bro"
                title="Start Live Voice Call with AI Bro"
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-bb-violet bg-bb-violet/10 hover:bg-bb-violet/20 transition-colors disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                <PhoneCall size={16} />
              </button>

              {/* Send Button */}
              <button
                type="submit"
                disabled={loading || !input.trim() || dictation.state === 'recording'}
                aria-label="Send message"
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 bg-bb-lime text-bb-lime-fg hover:brightness-105 transition-all disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </div>
          </form>
        </section>

        {/* RIGHT: Simplified Budget Status & Clean Financial Intelligence */}
        <div className="lg:col-span-5 flex flex-col gap-5 lg:min-h-[620px]">
          <section className="rounded-2xl bg-[#16141F]/90 border border-white/[0.08] p-5 sm:p-6 flex-shrink-0">
            <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono mb-4 flex items-center gap-1.5 select-none">
              <TrendingUp size={14} className="text-bb-violet" />
              Budget Status
            </h3>
            {allowance === 0 ? (
              <div className="py-4 text-center select-none space-y-1.5">
                <AlertCircle className="mx-auto text-bb-violet" size={20} />
                <p className="text-xs font-semibold text-bb-text-primary">Allowance not set</p>
                <p className="text-[11px] text-bb-text-muted">
                  Configure your allowance on the Dashboard to activate tracker.
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div>
                  <p className="text-[11px] font-medium text-bb-text-muted">Remaining Balance</p>
                  <div className="mt-1 flex items-baseline gap-2 flex-wrap">
                    <span
                      className={`text-2xl sm:text-3xl font-display font-black tracking-tight ${
                        remaining < 0 ? 'text-bb-coral' : 'text-bb-lime'
                      }`}
                    >
                      {currency}{remaining.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                {/* Single-line status message */}
                <div className={`text-xs font-medium flex items-center gap-2 select-none ${statusTextClass}`}>
                  <span className={statusDotClass} />
                  <span className="leading-snug min-w-0 [overflow-wrap:anywhere]" data-testid="budget-headline">
                    {liveBudgetStatus?.text ??
                      (ambient?.loadingSlots ? (
                        <span className="block w-32 h-3 animate-pulse rounded bg-current opacity-20" />
                      ) : (
                        `${currency}${remaining.toLocaleString()} remaining`
                      ))}
                  </span>
                </div>

                <ProgressBar
                  percentage={pct}
                  color="violet"
                  height={14}
                  showLabel={false}
                />

                {/* Compact unboxed metrics */}
                <div className="flex items-center justify-between gap-2 text-xs text-bb-text-secondary font-mono">
                  <span>{currency}{spent.toLocaleString('en-IN')} spent</span>
                  <span>{pct}% used</span>
                </div>
              </div>
            )}
          </section>

          {/* Financial Intelligence — clean emoji-led rows with subtle dividers */}
          <section className="rounded-2xl bg-[#16141F]/90 border border-white/[0.08] p-5 sm:p-6 flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between mb-4 flex-shrink-0 select-none">
              <h3 className="text-xs font-bold text-bb-text-primary uppercase tracking-wider font-mono flex items-center gap-1.5">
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
                description="Turn on Ambient Insights in Settings → AI Controls to populate live intelligence insights."
                icon={<Sparkles size={24} className="text-bb-text-muted" />}
                className="flex-1 min-h-0"
              />
            ) : liveIntelCards && liveIntelCards.length > 0 ? (
              <div className="flex-1 min-h-0 flex flex-col justify-center py-1">
                <div data-testid="financial-insights" className="divide-y divide-white/[0.07]">
                  {liveIntelCards.map((item, idx) => (
                    <InsightItem key={idx} item={item} />
                  ))}
                </div>
              </div>
            ) : ambient?.slots.financial_intelligence?.fallbackUsed || ambient?.unavailableReason ? (
              <InsightState slot="financial_intelligence" />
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
          </section>
        </div>
      </div>

      {/* Overlay Chat History Drawer */}
      <Drawer isOpen={isHistoryOpen} onClose={() => setIsHistoryOpen(false)} title="Chat History">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={handleNewChat}
              className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold bg-white/[0.06] border border-white/[0.1] text-bb-text-primary hover:bg-white/[0.1] transition-colors disabled:opacity-40 cursor-pointer"
            >
              <Plus size={13} />
              <span>New Chat</span>
            </button>
            {threads.length > 0 && (
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => {
                  setIsHistoryOpen(false);
                  setIsClearConfirmOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-bb-coral hover:bg-bb-coral/10 transition-colors disabled:opacity-40 cursor-pointer"
              >
                <Trash2 size={13} />
                <span>Clear History</span>
              </button>
            )}
          </div>

          {threads.length === 0 ? (
            <div className="py-12 text-center space-y-2 select-none">
              <History size={24} className="mx-auto text-bb-text-muted" />
              <p className="text-sm font-semibold text-bb-text-primary">No conversations yet</p>
              <p className="text-xs text-bb-text-secondary">
                Your chats with AI Bro will show up here.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {threads.map((t) => {
                const isActive = t.id === conversationId;
                const isDeleting = deletingThreadId === t.id;
                return (
                  <div
                    key={t.id}
                    className={`flex items-center gap-1 rounded-xl border transition-colors ${
                      isActive
                        ? 'bg-bb-violet/15 border-bb-violet/40 text-bb-text-primary'
                        : 'bg-white/[0.02] border-transparent hover:bg-white/[0.06] text-bb-text-secondary hover:text-bb-text-primary'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid="history-thread"
                      onClick={() => {
                        void loadLatestConversation(t.id);
                        setIsHistoryOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left px-3.5 py-2.5 text-xs font-medium break-words cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-violet/60 rounded-xl"
                    >
                      {t.title}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting || Boolean(deletingThreadId)}
                      onClick={() => {
                        setIsHistoryOpen(false);
                        setThreadToDelete(t);
                      }}
                      aria-label={`Delete conversation ${t.title}`}
                      title="Delete conversation"
                      className="p-1.5 mr-1.5 rounded-bb-xs text-bb-text-muted hover:text-bb-coral hover:bg-bb-coral/10 shrink-0 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bb-coral/60"
                    >
                      {isDeleting ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Trash2 size={13} />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Drawer>

      {/* Live Voice Call Modal */}
      <LiveVoiceModal
        isOpen={isLiveVoiceOpen}
        onClose={(activeCid) => {
          setIsLiveVoiceOpen(false);
          const targetId = activeCid || conversationId;
          if (targetId) {
            if (voiceReloadTimerRef.current !== null) {
              window.clearTimeout(voiceReloadTimerRef.current);
            }
            voiceReloadTimerRef.current = window.setTimeout(() => {
              voiceReloadTimerRef.current = null;
              void loadLatestConversation(targetId);
            }, 140);
          }
        }}
        personality={activePersonality}
        conversationId={conversationId}
        initialMessages={messages}
        initialActions={pendingActions}
        resolveCategoryEmoji={resolveCategoryEmoji}
        onSwitchToText={(activeCid) => {
          setIsLiveVoiceOpen(false);
          const targetId = activeCid || conversationId;
          if (targetId) {
            if (voiceReloadTimerRef.current !== null) {
              window.clearTimeout(voiceReloadTimerRef.current);
            }
            voiceReloadTimerRef.current = window.setTimeout(() => {
              voiceReloadTimerRef.current = null;
              void loadLatestConversation(targetId);
            }, 140);
          }
          window.setTimeout(() => inputRef.current?.focus(), 60);
        }}
        onConversationIdChange={(cid) => {
          if (cid && cid !== conversationId) {
            setConversationId(cid);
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

      <ConfirmModal
        isOpen={Boolean(threadToDelete)}
        onClose={() => {
          if (!deletingThreadId) setThreadToDelete(null);
        }}
        onConfirm={() => void deleteThreadConfirm()}
        title="Delete Conversation"
        message={
          threadToDelete
            ? `Delete "${threadToDelete.title}"? Other conversations, financial records, and saved AI memories will remain unaffected.`
            : 'Delete this conversation? Other conversations, financial records, and saved AI memories will remain unaffected.'
        }
        confirmText="Delete"
        cancelText="Cancel"
        variant="danger"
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
    <div className="py-3.5 first:pt-1 last:pb-1 flex items-start gap-3">
      <span
        className="w-6 flex items-center justify-center text-base select-none flex-shrink-0 leading-snug pt-0.5"
        aria-hidden="true"
      >
        {item.emoji}
      </span>
      <p className="text-[13px] text-bb-text-secondary leading-relaxed font-sans min-w-0 break-words text-left">
        {text}
      </p>
    </div>
  );
}
