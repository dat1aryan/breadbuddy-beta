import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  aiClient,
  AiApiError,
  AiStatusResponse,
  AmbientSlot,
  AmbientSlotEntry,
  Personality,
  ProactiveAlert,
} from '../lib/aiClient';
import { preferencesEngine } from '../lib/preferencesEngine';

export const PERSONALITY_CHANGED_EVENT = 'breadbuddy-personality-changed';
export const AI_MUTATED_EVENT = 'breadbuddy-ai-mutated';

export interface StoryPoint {
  emoji: string;
  text: string;
}

export interface DailyBriefPayload {
  tagline?: string;
  forecastDesc?: string;
  reflection?: string;
  signOff?: string;
}

export interface FinancialIntelCard {
  title: string;
  description: string;
  emoji: string;
}

export interface GreetingPayload {
  title?: string;
  subtitle?: string;
}

export interface ChatWelcomePayload {
  greeting?: string;
  suggestedPrompts?: string[];
}

export interface BudgetStatusPayload {
  headline?: string;
  text?: string;
  tone?: 'good' | 'caution' | 'critical' | string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractTextSlot(entry?: AmbientSlotEntry): string | null {
  if (!entry || entry.fallbackUsed) return null;
  const p = entry.payload;
  if (typeof p === 'string' && p.trim()) return p.trim();
  const obj = asRecord(p);
  if (!obj) return null;
  for (const key of [
    'text',
    'quote',
    'nudge',
    'description',
    'tip',
    'detail',
    'message',
    'insight',
    'motivation',
    'advice',
    'summary',
    'subline',
    'subtitle',
  ]) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

// Use a different model-supplied field when two sections repeat the same sentence.
export function distinctDashboardCopy(slots: Partial<Record<AmbientSlot, AmbientSlotEntry>>) {
  const result = { ...slots };
  const seen = new Set<string>();
  const fields = {
    dashboard_greeting: ['subline'],
    financial_health_tip: ['description', 'focusAction'],
    safe_spend_nudge: ['nudge'],
    daily_motivation: ['quote'],
    companion_insight: ['text'],
  } as const;
  for (const [key, options] of Object.entries(fields)) {
    const slot = key as AmbientSlot;
    const entry = result[slot];
    const payload = asRecord(entry?.payload);
    if (!entry || !payload || entry.fallbackUsed) continue;
    let chosen = '';
    for (const field of options) {
      const text = payload[field];
      if (typeof text !== 'string') continue;
      const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      chosen = text;
      break;
    }
    if (chosen) result[slot] = {...entry, payload:{...payload, [options[0]]:chosen}};
    else delete result[slot];
  }
  return result;
}

export function extractGreetingSlot(entry?: AmbientSlotEntry): GreetingPayload | null {
  if (!entry || entry.fallbackUsed) return null;
  const p = entry.payload;
  if (typeof p === 'string' && p.trim()) return { subtitle: p.trim() };
  const obj = asRecord(p);
  if (!obj) return null;
  const title =
    (typeof obj.greeting === 'string' && obj.greeting.trim() ? obj.greeting.trim() : undefined) ||
    (typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined);
  const subtitle =
    (typeof obj.subline === 'string' && obj.subline.trim() ? obj.subline.trim() : undefined) ||
    (typeof obj.subtitle === 'string' && obj.subtitle.trim() ? obj.subtitle.trim() : undefined) ||
    (typeof obj.text === 'string' && obj.text.trim() ? obj.text.trim() : undefined) ||
    (typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : undefined);
  if (!title && !subtitle) return null;
  return { title, subtitle };
}

export function extractMoneyStorySlot(entry?: AmbientSlotEntry): StoryPoint[] | null {
  if (!entry || entry.fallbackUsed) return null;
  const p = entry.payload;
  const rawArr = Array.isArray(p)
    ? p
    : asRecord(p)?.points || asRecord(p)?.bullets || asRecord(p)?.items || asRecord(p)?.story;
  if (!Array.isArray(rawArr) || rawArr.length === 0) return null;

  const parsed: StoryPoint[] = [];
  for (const item of rawArr) {
    if (typeof item === 'string' && item.trim()) {
      parsed.push({ emoji: '✨', text: item.trim() });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const text =
      (typeof rec.text === 'string' && rec.text.trim()) ||
      (typeof rec.description === 'string' && rec.description.trim()) ||
      (typeof rec.summary === 'string' && rec.summary.trim()) ||
      '';
    if (!text) continue;
    const emoji = typeof rec.emoji === 'string' && rec.emoji.trim() ? rec.emoji.trim() : '✨';
    parsed.push({ emoji, text });
  }
  return parsed.length > 0 ? parsed : null;
}

export function extractDailyBriefSlot(entry?: AmbientSlotEntry): DailyBriefPayload | null {
  if (!entry || entry.fallbackUsed) return null;
  const obj = asRecord(entry.payload);
  if (!obj) return null;
  const out: DailyBriefPayload = {};
  if (typeof obj.tagline === 'string' && obj.tagline.trim()) out.tagline = obj.tagline.trim();
  if (typeof obj.forecastDesc === 'string' && obj.forecastDesc.trim()) out.forecastDesc = obj.forecastDesc.trim();
  if (typeof obj.reflection === 'string' && obj.reflection.trim()) out.reflection = obj.reflection.trim();
  if (typeof obj.signOff === 'string' && obj.signOff.trim()) out.signOff = obj.signOff.trim();
  return Object.keys(out).length > 0 ? out : null;
}

export function extractBudgetStatusSlot(entry?: AmbientSlotEntry): BudgetStatusPayload | null {
  if (!entry || entry.fallbackUsed) return null;
  const p = entry.payload;
  if (typeof p === 'string' && p.trim()) return { text: p.trim() };
  const obj = asRecord(p);
  if (!obj) return null;
  const headline = typeof obj.headline === 'string' && obj.headline.trim() ? obj.headline.trim() : undefined;
  const detail =
    (typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim() : undefined) ||
    (typeof obj.text === 'string' && obj.text.trim() ? obj.text.trim() : undefined) ||
    (typeof obj.commentary === 'string' && obj.commentary.trim() ? obj.commentary.trim() : undefined) ||
    (typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : undefined);
  const tone =
    (typeof obj.status === 'string' ? obj.status : undefined) ||
    (typeof obj.tone === 'string' ? obj.tone : undefined);
  const oneLiner = [headline, detail].find(line => line && line.length <= 56 && !/…|\.\.\./.test(line));
  if (!oneLiner) return null;
  return { headline, text: oneLiner, tone };
}

export function extractFinancialIntelSlot(entry?: AmbientSlotEntry): FinancialIntelCard[] | null {
  if (!entry || entry.fallbackUsed) return null;
  const p = entry.payload;
  const recRoot = asRecord(p);
  const rawArr = Array.isArray(p)
    ? p
    : recRoot?.insights || recRoot?.cards || recRoot?.items;

  const cards: FinancialIntelCard[] = [];
  if (Array.isArray(rawArr)) {
    for (const item of rawArr) {
      const rec = asRecord(item);
      if (!rec) continue;
      const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : '';
      const description =
        (typeof rec.detail === 'string' && rec.detail.trim()) ||
        (typeof rec.description === 'string' && rec.description.trim()) ||
        (typeof rec.text === 'string' && rec.text.trim()) ||
        '';
      if (!title && !description) continue;
      const emoji = typeof rec.emoji === 'string' && rec.emoji.trim() ? rec.emoji.trim() : '✨';
      cards.push({ title: title || 'AI Insight', description, emoji });
    }
  }

  // Also include behavioral patterns returned alongside insights
  if (recRoot && Array.isArray(recRoot.patterns)) {
    for (const pat of recRoot.patterns) {
      if (cards.length >= 3) break;
      const rec = asRecord(pat);
      if (!rec) continue;
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : '';
      const detail = typeof rec.detail === 'string' && rec.detail.trim() ? rec.detail.trim() : '';
      if (!label && !detail) continue;
      cards.push({ title: label || 'Spending Pattern', description: detail, emoji: '📊' });
    }
  }

  return cards.length > 0 ? cards.filter((card, i) => cards.findIndex(other => other.title.toLowerCase() === card.title.toLowerCase() || other.description === card.description) === i).slice(0, 3) : null;
}

export function extractChatWelcomeSlot(entry?: AmbientSlotEntry): ChatWelcomePayload | null {
  if (!entry || entry.fallbackUsed) return null;
  const obj = asRecord(entry.payload);
  if (!obj) {
    if (typeof entry.payload === 'string' && entry.payload.trim()) {
      return { greeting: entry.payload.trim() };
    }
    return null;
  }
  const greeting =
    (typeof obj.welcomeMessage === 'string' && obj.welcomeMessage.trim()) ||
    (typeof obj.greeting === 'string' && obj.greeting.trim()) ||
    (typeof obj.welcome === 'string' && obj.welcome.trim()) ||
    (typeof obj.message === 'string' && obj.message.trim()) ||
    (typeof obj.text === 'string' && obj.text.trim()) ||
    undefined;
  const rawPrompts = obj.suggestedPrompts || obj.prompts || obj.suggestions;
  const suggestedPrompts = Array.isArray(rawPrompts)
    ? rawPrompts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : undefined;
  if (!greeting && (!suggestedPrompts || suggestedPrompts.length === 0)) return null;
  return { greeting, suggestedPrompts };
}

export interface AmbientAIContextValue {
  userId: number;
  status: AiStatusResponse | null;
  statusLoading: boolean;
  isLiveAvailable: boolean;
  consentRequired: boolean;
  ambientDisabledByUser: boolean;
  unavailableReason: string | null;
  personality: Personality;
  setPersonality: (next: Personality) => void;
  slots: Partial<Record<AmbientSlot, AmbientSlotEntry>>;
  alerts: ProactiveAlert[];
  loadingSlots: boolean;
  pending: AmbientSlot[];
  requestSlots: (slotList: AmbientSlot[], force?: boolean) => () => void;
  refreshAmbient: (force?: boolean) => Promise<void>;
  refreshStatus: () => Promise<AiStatusResponse | null>;
  dismissAlert: (alertId: string) => Promise<void>;
  isConsentModalOpen: boolean;
  openConsentModal: () => void;
  closeConsentModal: () => void;
  acceptConsent: () => Promise<boolean>;
}

const AmbientAIContext = createContext<AmbientAIContextValue | null>(null);

interface CacheBucket {
  slots: Partial<Record<AmbientSlot, AmbientSlotEntry>>;
  alerts: ProactiveAlert[];
}

export interface AmbientAIProviderProps {
  userId: number;
  children: React.ReactNode;
}

export function AmbientAIProvider({ userId, children }: AmbientAIProviderProps) {
  const [personality, setPersonalityState] = useState<Personality>(() => {
    const p = preferencesEngine.getPreferences(userId).aiBroPersonality;
    if (p === 'professional' || p === 'coach' || p === 'calm' || p === 'bestie') return p;
    return 'bestie';
  });

  const [status, setStatus] = useState<AiStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [slots, setSlots] = useState<Partial<Record<AmbientSlot, AmbientSlotEntry>>>({});
  const [alerts, setAlerts] = useState<ProactiveAlert[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [isConsentModalOpen, setIsConsentModalOpen] = useState(false);

  const cacheRef = useRef<Map<string, CacheBucket>>(new Map());
  const activeSlotsRef = useRef(new Map<AmbientSlot,number>());
  const generation = useRef(0);
  const [pending, setPending] = useState<AmbientSlot[]>([]);
  const queuedSlotsRef = useRef<Set<AmbientSlot>>(new Set());
  const forceQueuedRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(new Map<string,AmbientSlot[]>());
  const statusRef = useRef<AiStatusResponse | null>(null);
  const personalityRef = useRef<Personality>(personality);
  personalityRef.current = personality;

  const cacheKey = `${userId}:${personality}`;

  // Sync personality state if userId changes
  useEffect(() => {
    const p = preferencesEngine.getPreferences(userId).aiBroPersonality;
    const valid: Personality =
      p === 'professional' || p === 'coach' || p === 'calm' || p === 'bestie' ? p : 'bestie';
    setPersonalityState(valid);
  }, [userId]);

  const setPersonality = useCallback(
    (next: Personality) => {
      setPersonalityState(next);
      preferencesEngine.savePreferences(userId, { aiBroPersonality: next });
      window.dispatchEvent(new CustomEvent(PERSONALITY_CHANGED_EVENT, { detail: { personality: next } }));
    },
    [userId]
  );

  const refreshStatus = useCallback(async (): Promise<AiStatusResponse | null> => {
    const version = ++generation.current;
    const tone = personalityRef.current;
    const key = userId + ':' + tone;
    setStatusLoading(true);
    try {
      const nextStatus = await aiClient.getStatus(tone);
      if (version !== generation.current || tone !== personalityRef.current) return null;
      if (nextStatus.cached) {
        cacheRef.current.set(key, nextStatus.cached);
        setSlots(nextStatus.cached.slots);
        setAlerts(nextStatus.cached.alerts);
      }
      statusRef.current = nextStatus;
      setStatus(nextStatus);
      if (!nextStatus.settings.consentAccepted || !nextStatus.settings.ambientEnabled) {
        if (flushTimerRef.current !== null) {
          window.clearTimeout(flushTimerRef.current);
          flushTimerRef.current = null;
        }
        queuedSlotsRef.current.clear();
        setSlots({});
        setAlerts([]);
        for (const k of Array.from(cacheRef.current.keys())) {
          if (k.startsWith(`${userId}:`)) {
            cacheRef.current.delete(k);
          }
        }
      }
      if (!nextStatus.configured || !nextStatus.enabled) {
        setUnavailableReason('AI Bro is temporarily unavailable right now. Try again shortly.');
      } else {
        setUnavailableReason(null);
      }
      return nextStatus;
    } catch (err) {
      if (version !== generation.current) return null;
      const msg =
        err instanceof AiApiError
          ? err.message
          : 'AI Bro is temporarily unavailable right now. Try again shortly.';
      setUnavailableReason(msg);
      return null;
    } finally {
      if (version === generation.current) setStatusLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refreshStatus();
  }, [userId, personality, refreshStatus]);

  // Restore cached bucket when personality or user changes
  useEffect(() => {
    const existing = cacheRef.current.get(cacheKey);
    if (existing) {
      setSlots(existing.slots);
      setAlerts(existing.alerts);
    } else {
      setSlots({});
    }
  }, [cacheKey]);

  const fetchBatch = useCallback(
    async (batch: AmbientSlot[], force: boolean, targetPersonality: Personality) => {
      const curStatus = statusRef.current;
      if (!curStatus || curStatus.tone !== targetPersonality) return;
      if (!curStatus.configured || !curStatus.enabled) return;
      if (curStatus.consentRequired || !curStatus.settings.consentAccepted) return;
      if (!curStatus.settings.ambientEnabled) return;

      const key = `${userId}:${targetPersonality}`;
      const bucket = cacheRef.current.get(key) || { slots: {}, alerts: [] };
      const prefix = generation.current + ':' + key + ':';
      const running = [...inFlightRef.current].filter(([k]) => k.startsWith(prefix)).flatMap(([,slots])=>slots);
      const needed = batch.filter(slot => !running.includes(slot) && (force || !bucket.slots[slot]));
      if (needed.length === 0) return;

      const version = generation.current;
      const dedupKey = `${version}:${key}:${needed.slice().sort().join(',')}:${force ? '1' : '0'}`;
      if (inFlightRef.current.has(dedupKey)) return;
      inFlightRef.current.set(dedupKey,needed);
      setPending(prev => [...new Set([...prev,...needed])]);
      setLoadingSlots(true);

      try {
        const res = await aiClient.getAmbient(needed, targetPersonality, force);
        if (version !== generation.current || targetPersonality !== personalityRef.current) return;
        const latestBucket = cacheRef.current.get(key) || { slots: {}, alerts: [] };
        const mergedSlots = { ...latestBucket.slots, ...res.slots };
        const nextAlerts = Array.isArray(res.alerts) ? res.alerts : latestBucket.alerts;
        cacheRef.current.set(key, { slots: mergedSlots, alerts: nextAlerts });

        if (personalityRef.current === targetPersonality) {
          setSlots(mergedSlots);
          setAlerts(nextAlerts);
          setUnavailableReason(needed.some(s => !mergedSlots[s] || mergedSlots[s]?.fallbackUsed)
            ? 'Some insights are unavailable.' : null);
        }
      } catch (err) {
        if (version !== generation.current) return;
        setUnavailableReason('Could not load insights.');
        if (err instanceof AiApiError) {
          if (err.status === 429) {
            setUnavailableReason('AI Bro hit a temporary rate limit — try again in a moment.');
          } else if (err.status === 403 && err.code === 'CONSENT_REQUIRED') {
            void refreshStatus();
          } else if (err.status === 0 || err.status >= 500) {
            setUnavailableReason('AI Bro is temporarily unavailable right now. Try again shortly.');
          }
        }
      } finally {
        inFlightRef.current.delete(dedupKey);
        setPending([...inFlightRef.current.values()].flat());
        if (inFlightRef.current.size === 0) {
          setLoadingSlots(false);
        }
      }
    },
    [userId, refreshStatus]
  );

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
    }
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      const toFetch = Array.from(queuedSlotsRef.current).filter(s => activeSlotsRef.current.has(s));
      const force = forceQueuedRef.current;
      queuedSlotsRef.current.clear();
      forceQueuedRef.current = false;
      if (toFetch.length > 0) {
        void fetchBatch(toFetch, force, personalityRef.current);
      }
    }, 30);
  }, [fetchBatch]);

  const requestSlots = useCallback(
    (slotList: AmbientSlot[], force = false) => {
      for (const s of slotList) {
        activeSlotsRef.current.set(s,(activeSlotsRef.current.get(s) ?? 0)+1);
        queuedSlotsRef.current.add(s);
      }
      if (force) forceQueuedRef.current = true;
      scheduleFlush();
      return () => {
        for (const s of slotList) {
          const count = activeSlotsRef.current.get(s) ?? 0;
          if (count <= 1) activeSlotsRef.current.delete(s);
          else activeSlotsRef.current.set(s,count-1);
        }
      };
    },
    [scheduleFlush]
  );

  // Trigger fetch of all active slots whenever status becomes ready or personality switches
  useEffect(() => {
    if (!status) return;
    if (!status.configured || !status.enabled || status.consentRequired || !status.settings.consentAccepted || !status.settings.ambientEnabled) {
      return;
    }
    for (const s of activeSlotsRef.current.keys()) queuedSlotsRef.current.add(s);
    scheduleFlush();
  }, [status, personality, scheduleFlush]);

  const refreshAmbient = useCallback(
    async (force = true) => {
      const active = Array.from(activeSlotsRef.current.keys());
      if (!statusRef.current || !force) { await refreshStatus(); return; }
      const failed = active.filter(s => !slots[s] || slots[s]?.fallbackUsed);
      if (failed.length) await fetchBatch(failed, true, personalityRef.current);
    },
    [slots, refreshStatus, fetchBatch]
  );

  // Listen for financial updates, AI mutations, and external personality changes
  useEffect(() => {
    let debounceTimer: number | null = null;
    const scheduleRefresh = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refreshStatus();
      }, 350);
    };

    const handlePersonalityEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ personality?: Personality }>).detail;
      if (detail?.personality && detail.personality !== personalityRef.current) {
        setPersonalityState(detail.personality);
      }
    };

    const handleSettingsUpdated = () => {
      const p = preferencesEngine.getPreferences(userId).aiBroPersonality;
      if ((p === 'bestie' || p === 'professional' || p === 'coach' || p === 'calm') && p !== personalityRef.current) {
        setPersonalityState(p);
      }
    };

    window.addEventListener('budget-committed', scheduleRefresh);
    window.addEventListener('budget-day-changed', scheduleRefresh);
    window.addEventListener(AI_MUTATED_EVENT, scheduleRefresh);

    window.addEventListener(PERSONALITY_CHANGED_EVENT, handlePersonalityEvent);
    window.addEventListener('breadbuddy-settings-updated', handleSettingsUpdated);

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      window.removeEventListener('budget-committed', scheduleRefresh);
      window.removeEventListener('budget-day-changed', scheduleRefresh);
      window.removeEventListener(AI_MUTATED_EVENT, scheduleRefresh);

      window.removeEventListener(PERSONALITY_CHANGED_EVENT, handlePersonalityEvent);
      window.removeEventListener('breadbuddy-settings-updated', handleSettingsUpdated);
    };
  }, [userId, refreshStatus]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
    };
  }, []);

  const dismissAlert = useCallback(
    async (alertId: string) => {
      setAlerts((prev) => prev.filter((a) => a.id !== alertId));
      const bucket = cacheRef.current.get(cacheKey);
      if (bucket) {
        bucket.alerts = bucket.alerts.filter((a) => a.id !== alertId);
      }
      try {
        await aiClient.dismissAlert(alertId);
      } catch {
        // Already removed optimistically from current view
      }
    },
    [cacheKey]
  );

  const acceptConsent = useCallback(async (): Promise<boolean> => {
    try {
      await aiClient.updateSettings({ consentAccepted: true });
      await refreshStatus();
      setIsConsentModalOpen(false);
      return true;
    } catch {
      return false;
    }
  }, [refreshStatus]);

  const consentRequired = Boolean(status && (status.consentRequired || !status.settings.consentAccepted));
  const ambientDisabledByUser = Boolean(status && status.settings.consentAccepted && !status.settings.ambientEnabled);
  const isLiveAvailable = Boolean(
    status && status.enabled && status.configured && !consentRequired && status.settings.ambientEnabled
  );

  const value = useMemo<AmbientAIContextValue>(
    () => ({
      userId,
      status,
      statusLoading,
      isLiveAvailable,
      consentRequired,
      ambientDisabledByUser,
      unavailableReason,
      personality,
      setPersonality,
      pending,
      slots: distinctDashboardCopy(slots),
      alerts,
      loadingSlots,
      requestSlots,
      refreshAmbient,
      refreshStatus,
      dismissAlert,
      isConsentModalOpen,
      openConsentModal: () => setIsConsentModalOpen(true),
      closeConsentModal: () => setIsConsentModalOpen(false),
      acceptConsent,
    }),
    [
      userId,
      status,
      statusLoading,
      isLiveAvailable,
      consentRequired,
      ambientDisabledByUser,
      unavailableReason,
      personality,
      setPersonality,
      pending,
      slots,
      alerts,
      loadingSlots,
      requestSlots,
      refreshAmbient,
      refreshStatus,
      dismissAlert,
      isConsentModalOpen,
      acceptConsent,
    ]
  );

  return React.createElement(AmbientAIContext.Provider, { value }, children);
}

export function useAmbientAI(): AmbientAIContextValue | null {
  return useContext(AmbientAIContext);
}

export function useAmbientInsights(requestedSlots?: AmbientSlot[]) {
  const ctx = useContext(AmbientAIContext);
  const slotKey = requestedSlots?.join(',') ?? '';
  const subscribe = ctx?.requestSlots;
  useEffect(() => {
    if (subscribe && slotKey) return subscribe(slotKey.split(',') as AmbientSlot[]);
  }, [subscribe, slotKey]);
  if (ctx && requestedSlots) return {
    ...ctx,
    loadingSlots: requestedSlots.some(s => ctx.pending.includes(s)) || ctx.statusLoading,
  };
  return ctx;
}
