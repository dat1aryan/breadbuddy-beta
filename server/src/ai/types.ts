export type Personality = 'bestie' | 'professional' | 'coach' | 'calm';

export const PERSONALITIES: readonly Personality[] = [
  'bestie',
  'professional',
  'coach',
  'calm',
] as const;

export type AmbientSlot =
  | 'companion_insight'
  | 'daily_motivation'
  | 'dashboard_greeting'
  | 'money_story'
  | 'financial_health_tip'
  | 'safe_spend_nudge'
  | 'daily_brief'
  | 'budget_status'
  | 'financial_intelligence'
  | 'chat_welcome'
  | 'goal_coach';

export const ALL_AMBIENT_SLOTS: readonly AmbientSlot[] = [
  'companion_insight',
  'daily_motivation',
  'dashboard_greeting',
  'money_story',
  'financial_health_tip',
  'safe_spend_nudge',
  'daily_brief',
  'budget_status',
  'financial_intelligence',
  'chat_welcome',
  'goal_coach',
] as const;

export type RiskLevel = 'read' | 'low' | 'medium' | 'high';

export interface MutationHint {
  keys: string[];
  userProfileChanged: boolean;
  summaryChanged: boolean;
}

export interface AiUserSettings {
  userId: number;
  consentAccepted: boolean;
  consentVersion: string;
  consentAcceptedAt: string | null;
  memoryEnabled: boolean;
  ambientEnabled: boolean;
  voiceEnabled: boolean;
  retentionDays: number;
  preferredVoice: string | null;
  updatedAt: string;
}

export interface AiUserSettingsPatch {
  consentAccepted?: boolean;
  memoryEnabled?: boolean;
  ambientEnabled?: boolean;
  voiceEnabled?: boolean;
  preferredVoice?: string | null;
}

export interface AiConversation {
  id: string;
  userId: number;
  title: string;
  personality: Personality;
  mode: 'chat' | 'voice';
  rollingSummary: string;
  messageCount: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiToolCallRecord {
  pendingActionId?: string;
  id?: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  kind?: 'read_result' | 'confirmation_required' | 'error';
}

export interface AiMessage {
  id: string;
  conversationId: string;
  userId: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  personality: Personality | null;
  intent: string | null;
  route: string | null;
  toolCalls: AiToolCallRecord[] | null;
  pendingActionId: string | null;
  inputMode: 'text' | 'voice_note' | 'live_voice';
  createdAt: string;
}

export type AiMemoryCategory =
  | 'habit'
  | 'goal_context'
  | 'preference'
  | 'pattern'
  | 'trigger'
  | 'fact';

export interface AiMemory {
  id: string;
  userId: number;
  category: AiMemoryCategory;
  key: string;
  summary: string;
  confidence: number;
  source: 'inferred' | 'explicit' | 'system';
  lastReinforcedAt: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AiPendingActionStatus =
  | 'pending'
  | 'confirmed'
  | 'cancelled'
  | 'expired'
  | 'failed';

export interface AiPendingAction {
  id: string;
  userId: number;
  conversationId: string | null;
  operation: string;
  args: Record<string, unknown>;
  argsHash: string;
  riskLevel: Exclude<RiskLevel, 'read'>;
  summary: string;
  preview: Record<string, unknown>;
  status: AiPendingActionStatus;
  result: Record<string, unknown> | null;
  expiresAt: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ProactiveAlert {
  id: string;
  slot: string;
  severity: 'info' | 'warning' | 'celebration';
  title: string;
  message: string;
  emoji: string;
  actionHint?: string;
  createdAt: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  isWrite: boolean;
  parameters: Record<string, unknown>;
}

export interface ToolExecutionResult {
  ok: boolean;
  kind: 'read_result' | 'confirmation_required' | 'error';
  result: Record<string, unknown>;
  pendingAction?: AiPendingAction;
  mutated?: MutationHint;
  error?: string;
}

export interface ActionConfirmResult {
  ok: boolean;
  code?: 'NOT_FOUND' | 'ALREADY_RESOLVED' | 'EXPIRED' | 'ARGS_MISMATCH' | 'EXECUTION_FAILED';
  error?: string;
  action?: AiPendingAction;
  result?: Record<string, unknown>;
  mutated?: MutationHint;
  assistantMessage?: AiMessage;
}

export interface ActionCancelResult {
  ok: boolean;
  code?: 'NOT_FOUND' | 'ALREADY_RESOLVED';
  error?: string;
  action?: AiPendingAction;
  assistantMessage?: AiMessage;
}

export interface ChatRequest {
  conversationId?: string;
  message: string;
  personality?: Personality;
  inputMode?: 'text' | 'voice_note';
  signal?: AbortSignal;
}

export interface ChatResponse {
  conversationId: string;
  message: AiMessage;
  pendingActions: AiPendingAction[];
  suggestedPrompts: string[];
  fallbackUsed: boolean;
  unavailableCode?: AiErrorCode;
}

export type StreamEmitter = (event: string, data: Record<string, unknown>) => void;

export interface AmbientSlotResult {
  payload: unknown;
  cached: boolean;
  generatedAt: string;
  expiresAt: string;
  fallbackUsed: boolean;
  unavailableCode?: AiErrorCode;
}

export interface AmbientResponse {
  slots: Partial<Record<AmbientSlot, AmbientSlotResult>>;
  alerts: ProactiveAlert[];
}

export type AiErrorCode =
  | 'UNCONFIGURED'
  | 'ALL_KEYS_INVALID'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'CIRCUIT_OPEN'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'MODEL_ERROR'
  | 'CONSENT_REQUIRED'
  | 'SAFETY_BLOCKED'
  | 'INVALID_RESPONSE';

export interface GeminiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface GeminiOk<T> {
  ok: true;
  data: T;
  model: string;
  usage: GeminiUsage;
  latencyMs: number;
  degradedModel: boolean;
}

export interface GeminiErr {
  ok: false;
  code: AiErrorCode;
  reason: string;
  retryAfterMs?: number;
  model?: string;
}

export type GeminiResult<T> = GeminiOk<T> | GeminiErr;

export interface AiStatusResponse {
  enabled: boolean;
  configured: boolean;
  tier: 'free' | 'paid';
  voiceEnabled: boolean;
  models: {
    fast: string;
    reasoning: string;
    live: string;
    liveFallback: string;
  };
  voices: Record<Personality, string>;
  consentRequired: boolean;
  settings: AiUserSettings;
  quota: {
    requestsToday: number;
    maxRequestsPerDay: number;
    tokensToday: number;
    maxTokensPerDay: number;
  };
  health: {
    totalKeys: number;
    activeKeys: number;
    invalidKeys: number;
    degradedKeys: number;
    circuitState: 'closed' | 'open' | 'half_open';
    cooldownUntil: string | null;
  };
}

export interface SafetyAssessment {
  allowed: boolean;
  risk: 'none' | 'low' | 'medium' | 'high';
  promptInjectionDetected: boolean;
  hardshipDetected: boolean;
  crisisDetected: boolean;
  outOfScope: boolean;
  sanitizedText: string;
  reasons: string[];
  refusalMessage?: string;
}

export interface BehavioralProfile {
  month: string;
  currency: string;
  allowance: number;
  spent: number;
  remaining: number;
  income: number;
  budgetPctUsed: number;
  remainingDays: number;
  safeSpendDaily: number;
  projectedMonthEndSpend: number;
  daysUntilZero: number | null;
  topCategories: Array<{ category: string; total: number; pct: number; count: number; emoji: string }>;
  weekendAvgSpend: number;
  weekdayAvgSpend: number;
  weekendSpikeRatio: number;
  recent7dSpend: number;
  prev7dSpend: number;
  spendTrendPct: number;
  activeSubscriptionsCount: number;
  monthlySubscriptionsTotal: number;
  upcomingRenewals: Array<{ name: string; amount: number; nextDueDate: string; daysUntil: number }>;
  activeGoalsCount: number;
  totalGoalSaved: number;
  totalGoalTarget: number;
  goalsSummary: Array<{
    id: number;
    title: string;
    current: number;
    target: number;
    pct: number;
    targetDate: string | null;
  }>;
  streakDays: number;
  longestStreak: number;
  level: number;
  totalXp: number;
  currentLevelXp?: number;
  achievementsUnlocked: number;
  transactionCount: number;
  financialHealthScore: number;
  hardshipSignals: boolean;
}

export interface UserFinancialContext {
  userId: number;
  firstName: string;
  personality: Personality;
  vibe: string;
  currency: string;
  profileSummary: {
    primaryGoal?: string;
    favoriteGoal?: string;
    country?: string;
  };
  behavior: BehavioralProfile;
  recentTransactions: Array<{
    id: number;
    type: 'income' | 'expense';
    amount: number;
    category: string;
    title: string;
    date: string;
  }>;
  activeSubscriptions?: Array<{
    id: number;
    name: string;
    amount: number;
    frequency: string;
    status: string;
    nextDueDate: string;
  }>;
  memories: AiMemory[];
  domains: Record<'budget'|'ledger'|'goals'|'bills'|'profile',string>;
  dataFingerprint: string;
}

export type IntentRoute =
  | 'simple_chat'
  | 'financial_qa'
  | 'analytics_insight'
  | 'action_request'
  | 'goal_coaching'
  | 'emotional_support'
  | 'out_of_scope';

export interface IntentClassification {
  route: IntentRoute;
  needsTools: boolean;
  needsInsightAgent: boolean;
  needsDeepModel: boolean;
  needsMemoryContext: boolean;
  confidence: number;
}
