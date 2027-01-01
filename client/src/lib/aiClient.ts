import { getToken, clearAuth } from './auth';

export type Personality = 'bestie' | 'professional' | 'coach' | 'calm';

export type AmbientSlot =
  | 'dashboard_greeting'
  | 'companion_insight'
  | 'daily_motivation'
  | 'money_story'
  | 'financial_health_tip'
  | 'safe_spend_nudge'
  | 'daily_brief'
  | 'budget_status'
  | 'financial_intelligence'
  | 'chat_welcome'
  | 'goal_coach';

export type RiskLevel = 'read' | 'low' | 'medium' | 'high';

export interface MutationHint {
  keys: string[];
  userProfileChanged: boolean;
  summaryChanged: boolean;
}

export interface AiUserSettings {
  userId?: number;
  consentAccepted: boolean;
  consentVersion: string;
  consentAcceptedAt: string | null;
  memoryEnabled: boolean;
  ambientEnabled: boolean;
  voiceEnabled: boolean;
  retentionDays: number;
  preferredVoice: string | null;
  updatedAt?: string;
}

export interface AiQuotaInfo {
  requestsToday: number;
  maxRequestsPerDay: number;
  tokensToday: number;
  maxTokensPerDay: number;
}

export interface AiStatusResponse {
  tone?: Personality;
  cached?: AmbientResponse;
  metrics?: {score:number; trend:number; previous:number; allowance:number; spent:number;
    remaining:number; days:number; safeSpend:number; used:number; count:number};
  enabled: boolean;
  configured: boolean;
  tier: 'free' | 'paid';
  voiceEnabled: boolean;
  models: {
    fast: string;
    reasoning: string;
    live: string;
  };
  consentRequired: boolean;
  settings: AiUserSettings;
  quota: AiQuotaInfo;
}

export interface AiConversation {
  id: string;
  userId?: number;
  title: string;
  personality: Personality;
  mode: string;
  rollingSummary?: string;
  messageCount: number;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  personality?: Personality | null;
  intent?: string | null;
  route?: string | null;
  toolCalls?: unknown[];
  pendingActionId?: string | null;
  inputMode?: 'text' | 'voice_note' | 'live_voice' | string;
  createdAt: string;
}

export interface AiPendingAction {
  id: string;
  conversationId?: string | null;
  operation: string;
  args: Record<string, unknown>;
  argsHash: string;
  riskLevel: RiskLevel;
  summary: string;
  preview: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed';
  result?: Record<string, unknown> | null;
  expiresAt: string;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface AiMemory {
  id: string;
  category: 'habit' | 'goal_context' | 'preference' | 'pattern' | 'trigger' | 'fact' | string;
  key: string;
  summary: string;
  confidence: number;
  source: string;
  lastReinforcedAt?: string;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProactiveAlert {
  id: string;
  title: string;
  message: string;
  severity?: 'info' | 'warning' | 'critical' | string;
  emoji?: string;
  slot?: string;
  createdAt?: string;
}

export interface AmbientSlotEntry {
  payload: unknown;
  cached: boolean;
  generatedAt: string;
  expiresAt: string;
  fallbackUsed: boolean;
}

export interface AmbientResponse {
  slots: Partial<Record<AmbientSlot, AmbientSlotEntry>>;
  alerts: ProactiveAlert[];
}

export interface ChatRequest {
  conversationId?: string;
  message: string;
  personality?: Personality;
  inputMode?: 'text' | 'voice_note';
}

export interface ChatResponse {
  conversationId: string;
  message: AiMessage;
  pendingActions: AiPendingAction[];
  suggestedPrompts: string[];
  fallbackUsed: boolean;
}

export interface ConfirmActionResponse {
  ok: boolean;
  action: AiPendingAction;
  result: Record<string, unknown>;
  mutated: MutationHint;
  assistantMessage?: AiMessage;
}

export interface CancelActionResponse {
  ok: boolean;
  action: AiPendingAction;
  assistantMessage?: AiMessage;
}

export interface TranscribeRequest {
  audioBase64: string;
  mimeType: 'audio/webm' | 'audio/mp4' | 'audio/ogg' | 'audio/wav';
  conversationId?: string;
  personality?: Personality;
  autoSend?: boolean;
}

export interface TranscribeResponse {
  transcript: string;
  chatResponse?: ChatResponse;
}

export interface ChatStreamCallbacks {
  onMeta?: (data: { conversationId: string; route?: string; model?: string }) => void;
  onToolStart?: (data: { tool: string; label?: string }) => void;
  onToolResult?: (data: { tool: string; ok: boolean }) => void;
  onDelta?: (data: { text: string }) => void;
  onActionProposed?: (data: { action: AiPendingAction }) => void;
  onDone?: (data: ChatResponse) => void;
  onError?: (data: { error: string; code?: string }) => void;
}

export class AiApiError extends Error {
  status: number;
  code?: string;
  action?: AiPendingAction;

  constructor(message: string, status: number, code?: string, action?: AiPendingAction) {
    super(message);
    this.name = 'AiApiError';
    this.status = status;
    this.code = code;
    this.action = action;
  }
}

const API_BASE = import.meta.env.VITE_API_URL || '/api';

async function aiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE}${path}`;
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(url, { ...options, headers });
  } catch {
    throw new AiApiError(
      'Unable to reach BreadBuddy AI server. Check your connection or try again shortly.',
      0,
      'NETWORK_ERROR'
    );
  }

  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = null;
    }
  }

  const errorMessage = data && typeof data.error === 'string' ? data.error : null;
  const errorCode = data && typeof data.code === 'string' ? data.code : undefined;
  const errorAction =
    data && data.action && typeof data.action === 'object'
      ? (data.action as AiPendingAction)
      : undefined;

  if (res.status === 401 && token && token === getToken()) {
    clearAuth();
    window.location.href = '/';
    throw new AiApiError(errorMessage || 'Session expired. Please sign in again.', 401, errorCode, errorAction);
  }
  if (token && token !== getToken()) {
    throw new AiApiError('Account changed.', 409, 'ACCOUNT_CHANGED');
  }
  if (!res.ok) {
    throw new AiApiError(
      errorMessage ||
        (res.status === 429
          ? 'AI Bro is taking a short breather (rate limit reached). Try again shortly.'
          : res.status >= 500
          ? 'AI Bro server is currently unavailable. Please try again shortly.'
          : `AI request failed (${res.status})`),
      res.status,
      errorCode,
      errorAction
    );
  }
  if (data === null) {
    throw new AiApiError('Unexpected empty response from AI server.', res.status, 'EMPTY_RESPONSE');
  }
  return data as T;
}

export function getLiveVoiceWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:4000/api/ai/voice/live';
  const envApi = import.meta.env.VITE_API_URL as string | undefined;
  if (envApi && (envApi.startsWith('http://') || envApi.startsWith('https://'))) {
    const u = new URL(envApi);
    const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = u.pathname.replace(/\/+$/, '');
    return `${proto}//${u.host}${basePath}/ai/voice/live`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/ai/voice/live`;
}

export const aiClient = {
  getStatus: (tone?: Personality) => aiRequest<AiStatusResponse>('/ai/status' + (tone ? '?personality='+tone : '')),

  getSettings: () => aiRequest<{ settings: AiUserSettings }>('/ai/settings'),

  updateSettings: (
    patch: Partial<{
      consentAccepted: boolean;
      memoryEnabled: boolean;
      ambientEnabled: boolean;
      voiceEnabled: boolean;
      preferredVoice: string | null;
    }>
  ) =>
    aiRequest<{ settings: AiUserSettings }>('/ai/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listConversations: () => aiRequest<{ conversations: AiConversation[] }>('/ai/conversations'),

  createConversation: (opts?: { personality?: Personality; title?: string }) =>
    aiRequest<{ conversation: AiConversation }>('/ai/conversations', {
      method: 'POST',
      body: JSON.stringify(opts || {}),
    }),

  getConversationMessages: (conversationId: string) =>
    aiRequest<{
      conversation: AiConversation;
      messages: AiMessage[];
      pendingActions: AiPendingAction[];
    }>(`/ai/conversations/${encodeURIComponent(conversationId)}/messages`),

  deleteConversation: (conversationId: string) =>
    aiRequest<{ ok: boolean }>(`/ai/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
    }),

  clearConversations: () =>
    aiRequest<{ ok: boolean; deletedCount: number }>('/ai/conversations', {
      method: 'DELETE',
    }),

  sendChat: (req: ChatRequest) =>
    aiRequest<ChatResponse>('/ai/chat', {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  streamChat: async (
    req: ChatRequest,
    callbacks: ChatStreamCallbacks,
    signal?: AbortSignal
  ): Promise<void> => {
    const url = `${API_BASE}/ai/chat/stream`;
    const token = getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(req),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) return;
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Request cancelled.'
          : 'Unable to connect to AI Bro right now. Check your connection and try again.';
      throw new AiApiError(msg, 0, 'NETWORK_ERROR');
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      const errMsg =
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        (res.status === 429
          ? 'AI Bro hit a temporary rate limit. Try again in a moment.'
          : `Chat stream failed (${res.status})`);
      const errCode = parsed && typeof parsed.code === 'string' ? parsed.code : undefined;

      if (res.status === 401 && token && token === getToken()) {
        clearAuth();
        window.location.href = '/';
      }
      throw new AiApiError(errMsg, res.status, errCode);
    }

    if (!res.body) {
      throw new AiApiError('Streaming body unavailable.', 500, 'NO_STREAM');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const processEventBlock = (block: string) => {
      const trimmed = block.trim();
      if (!trimmed) return;

      let eventType = 'message';
      const dataLines: string[] = [];

      for (const line of trimmed.split(/\r?\n/)) {
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }

      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      let payload: unknown;
      try {
        payload = JSON.parse(rawData);
      } catch {
        payload = { text: rawData };
      }

      switch (eventType) {
        case 'meta':
          callbacks.onMeta?.(payload as { conversationId: string; route?: string; model?: string });
          break;
        case 'tool_start':
          callbacks.onToolStart?.(payload as { tool: string; label?: string });
          break;
        case 'tool_result':
          callbacks.onToolResult?.(payload as { tool: string; ok: boolean });
          break;
        case 'delta':
          callbacks.onDelta?.(payload as { text: string });
          break;
        case 'action_proposed':
          callbacks.onActionProposed?.(payload as { action: AiPendingAction });
          break;
        case 'done':
          callbacks.onDone?.(payload as ChatResponse);
          break;
        case 'error':
          callbacks.onError?.(payload as { error: string; code?: string });
          break;
        default:
          break;
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const part of parts) {
          processEventBlock(part);
        }
      }
      if (buffer.trim()) {
        processEventBlock(buffer);
      }
    } catch (err) {
      if (signal?.aborted) return;
      throw err;
    } finally {
      reader.releaseLock();
    }
  },

  listPendingActions: () => aiRequest<{ actions: AiPendingAction[] }>('/ai/actions/pending'),

  confirmAction: (actionId: string, argsHash: string) =>
    aiRequest<ConfirmActionResponse>(`/ai/actions/${encodeURIComponent(actionId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ argsHash }),
    }),

  cancelAction: (actionId: string) =>
    aiRequest<CancelActionResponse>(`/ai/actions/${encodeURIComponent(actionId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getAmbient: (slots: AmbientSlot[], personality: Personality, force = false) => {
    const params = new URLSearchParams({
      slots: slots.join(','),
      personality,
      force: String(force),
    });
    return aiRequest<AmbientResponse>(`/ai/ambient?${params.toString()}`);
  },

  dismissAlert: (alertId: string) =>
    aiRequest<{ ok: boolean }>(`/ai/ambient/alerts/${encodeURIComponent(alertId)}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  listMemories: () => aiRequest<{ memories: AiMemory[] }>('/ai/memories'),

  deleteMemory: (id: string) =>
    aiRequest<{ ok: boolean }>(`/ai/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearMemories: () =>
    aiRequest<{ ok: boolean }>('/ai/memories', {
      method: 'DELETE',
    }),

  transcribeAudio: (body: TranscribeRequest) =>
    aiRequest<TranscribeResponse>('/ai/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getLiveVoiceWsUrl,
};
