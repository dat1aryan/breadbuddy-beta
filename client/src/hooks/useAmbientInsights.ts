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
  const oneLiner =
    detail && detail.length <= 80
      ? detail
      : headline && headline.length <= 80
        ? headline
        : (detail || headline || '').split(/(?<=[.!?])\s+/)[0].slice(0, 80);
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
      if (cards.length >= 4) break;
      const rec = asRecord(pat);
      if (!rec) continue;
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : '';
      const detail = typeof rec.detail === 'string' && rec.detail.trim() ? rec.detail.trim() : '';
      if (!label && !detail) continue;
      cards.push({ title: label || 'Spending Pattern', description: detail, emoji: '📊' });
    }
  }

  return cards.length > 0 ? cards.slice(0, 4) : null;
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
  requestSlots: (slotList: AmbientSlot[], force?: boolean) => void;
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
  const activeSlotsRef = useRef<Set<AmbientSlot>>(new Set());
  const queuedSlotsRef = useRef<Set<AmbientSlot>>(new Set());
  const forceQueuedRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());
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
    setStatusLoading(true);
    try {
      const nextStatus = await aiClient.getStatus();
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
      const msg =
        err instanceof AiApiError
          ? err.message
          : 'AI Bro is temporarily unavailable right now. Try again shortly.';
      setUnavailableReason(msg);
      return null;
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [userId, refreshStatus]);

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
      if (!curStatus) return;
      if (!curStatus.configured || !curStatus.enabled) return;
      if (curStatus.consentRequired || !curStatus.settings.consentAccepted) return;
      if (!curStatus.settings.ambientEnabled) return;

      const key = `${userId}:${targetPersonality}`;
      const bucket = cacheRef.current.get(key) || { slots: {}, alerts: [] };
      const now = Date.now();

      const needed = force
        ? batch
        : batch.filter((s) => {
            const existing = bucket.slots[s];
            if (!existing) return true;
            const exp = Date.parse(existing.expiresAt);
            return Number.isNaN(exp) || exp <= now;
          });

      if (needed.length === 0) return;

      const dedupKey = `${key}:${needed.slice().sort().join(',')}:${force ? '1' : '0'}`;
      if (inFlightRef.current.has(dedupKey)) return;
      inFlightRef.current.add(dedupKey);
      setLoadingSlots(true);

      try {
        const res = await aiClient.getAmbient(needed, targetPersonality, force);
        const latestBucket = cacheRef.current.get(key) || { slots: {}, alerts: [] };
        const mergedSlots = { ...latestBucket.slots, ...res.slots };
        const nextAlerts = Array.isArray(res.alerts) ? res.alerts : latestBucket.alerts;
        cacheRef.current.set(key, { slots: mergedSlots, alerts: nextAlerts });

        if (personalityRef.current === targetPersonality) {
          setSlots(mergedSlots);
          setAlerts(nextAlerts);
          setUnavailableReason(null);
        }
      } catch (err) {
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
      const toFetch = Array.from(queuedSlotsRef.current);
      const force = forceQueuedRef.current;
      queuedSlotsRef.current.clear();
      forceQueuedRef.current = false;
      if (toFetch.length > 0) {
        void fetchBatch(toFetch, force, personalityRef.current);
      }
    }, 200);
  }, [fetchBatch]);

  const requestSlots = useCallback(
    (slotList: AmbientSlot[], force = false) => {
      for (const s of slotList) {
        activeSlotsRef.current.add(s);
        queuedSlotsRef.current.add(s);
      }
      if (force) forceQueuedRef.current = true;
      scheduleFlush();
    },
    [scheduleFlush]
  );

  // Trigger fetch of all active slots whenever status becomes ready or personality switches
  useEffect(() => {
    if (!status) return;
    if (!status.configured || !status.enabled || status.consentRequired || !status.settings.consentAccepted || !status.settings.ambientEnabled) {
      return;
    }
    const active = Array.from(activeSlotsRef.current);
    if (active.length > 0) {
      requestSlots(active, false);
    }
  }, [status, personality, requestSlots]);

  const refreshAmbient = useCallback(
    async (force = true) => {
      const active = Array.from(activeSlotsRef.current);
      if (active.length === 0) return;
      if (force) {
        cacheRef.current.delete(`${userId}:${personalityRef.current}`);
      }
      await fetchBatch(active, force, personalityRef.current);
    },
    [userId, fetchBatch]
  );

  // Listen for financial updates, AI mutations, and external personality changes
  useEffect(() => {
    let debounceTimer: number | null = null;
    const scheduleRefresh = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void refreshAmbient(false);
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

    window.addEventListener(AI_MUTATED_EVENT, scheduleRefresh);
    window.addEventListener('finance-updated', scheduleRefresh);
    window.addEventListener(PERSONALITY_CHANGED_EVENT, handlePersonalityEvent);
    window.addEventListener('breadbuddy-settings-updated', handleSettingsUpdated);

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      window.removeEventListener(AI_MUTATED_EVENT, scheduleRefresh);
      window.removeEventListener('finance-updated', scheduleRefresh);
      window.removeEventListener(PERSONALITY_CHANGED_EVENT, handlePersonalityEvent);
      window.removeEventListener('breadbuddy-settings-updated', handleSettingsUpdated);
    };
  }, [userId, refreshAmbient]);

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
      const next = await refreshStatus();
      setIsConsentModalOpen(false);
      if (next && next.configured && next.enabled && next.settings.ambientEnabled) {
        const active = Array.from(activeSlotsRef.current);
        if (active.length > 0) {
          void fetchBatch(active, true, personalityRef.current);
        }
      }
      return true;
    } catch {
      return false;
    }
  }, [refreshStatus, fetchBatch]);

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
      slots,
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
  const slotKey = requestedSlots ? requestedSlots.join(',') : '';

  useEffect(() => {
    if (!ctx || !slotKey) return;
    const list = slotKey.split(',').filter(Boolean) as AmbientSlot[];
    if (list.length > 0) {
      ctx.requestSlots(list, false);
    }
  }, [ctx, slotKey]);

  return ctx;
}
