import { randomUUID } from 'node:crypto';
import { createPartFromFunctionResponse, type Content } from '@google/genai';
import { db } from '../../db/database';
import { generateText, generateWithTools, streamWithTools } from '../geminiClient';
import { normalizePersonality } from '../personalities';
import type {
  AiConversation,
  AiMessage,
  AiPendingAction,
  AiToolCallRecord,
  ChatRequest,
  ChatResponse,
  IntentClassification,
  Personality,
  StreamEmitter,
} from '../types';
import { expireStaleActions } from '../actionService';
import {
  getGeminiFunctionDeclarations,
  handleModelToolCall,
} from './actionAgent';
import {
  buildUserFinancialContext,
  extractAndUpsertMemories,
  getAiUserSettings,
} from './contextAgent';
import { buildInsightBriefForOrchestrator } from './insightAgent';
import {
  buildActionConfirmationFollowup,
  buildChatSystemPrompt,
  buildUnavailableFallback,
} from './personalityAgent';
import { evaluateUserInput, guardAssistantOutput } from './safetyAgent';

const MAX_TOOL_ROUNDS = 4;

// ---------------------------------------------------------------------------
// Conversation & Message Persistence (SQLite)
// ---------------------------------------------------------------------------

interface ConversationRow {
  id: string;
  user_id: number;
  title: string;
  personality: string;
  mode: 'chat' | 'voice';
  rolling_summary: string;
  message_count: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  personality: string | null;
  intent: string | null;
  route: string | null;
  tool_calls_json: string | null;
  pending_action_id: string | null;
  input_mode: 'text' | 'voice_note' | 'live_voice';
  created_at: string;
}

interface PendingActionRow {
  id: string;
  user_id: number;
  conversation_id: string | null;
  operation: string;
  args_json: string;
  args_hash: string;
  risk_level: 'low' | 'medium' | 'high';
  summary: string;
  preview_json: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed';
  result_json: string | null;
  expires_at: string;
  created_at: string;
  resolved_at: string | null;
}

function mapConversation(row: ConversationRow): AiConversation {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    personality: normalizePersonality(row.personality),
    mode: row.mode === 'voice' ? 'voice' : 'chat',
    rollingSummary: row.rolling_summary || '',
    messageCount: row.message_count,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: MessageRow): AiMessage {
  let toolCalls: AiToolCallRecord[] | null = null;
  if (row.tool_calls_json) {
    try {
      toolCalls = JSON.parse(row.tool_calls_json) as AiToolCallRecord[];
    } catch {
      toolCalls = null;
    }
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    userId: row.user_id,
    role: row.role,
    content: row.content,
    personality: row.personality ? normalizePersonality(row.personality) : null,
    intent: row.intent,
    route: row.route,
    toolCalls,
    pendingActionId: row.pending_action_id,
    inputMode: row.input_mode,
    createdAt: row.created_at,
  };
}

function mapPendingAction(row: PendingActionRow): AiPendingAction {
  const safeParse = (raw: string | null): Record<string, unknown> => {
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  return {
    id: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    operation: row.operation,
    args: safeParse(row.args_json),
    argsHash: row.args_hash,
    riskLevel: row.risk_level,
    summary: row.summary,
    preview: safeParse(row.preview_json),
    status: row.status,
    result: row.result_json ? safeParse(row.result_json) : null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export function listConversations(userId: number, limit = 30): AiConversation[] {
  const rows = db
    .prepare(
      `SELECT * FROM ai_conversations
       WHERE user_id = ? AND archived = 0
       ORDER BY updated_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(userId, limit) as ConversationRow[];
  return rows.map(mapConversation);
}

export function createConversation(
  userId: number,
  opts?: { personality?: Personality | string; title?: string; mode?: 'chat' | 'voice' },
): AiConversation {
  const id = randomUUID();
  const personality = normalizePersonality(opts?.personality);
  const title = (opts?.title || 'AI Bro Chat').trim().slice(0, 80) || 'AI Bro Chat';
  const mode = opts?.mode === 'voice' ? 'voice' : 'chat';

  db.prepare(
    `INSERT INTO ai_conversations (id, user_id, title, personality, mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
  ).run(id, userId, title, personality, mode);

  const row = db
    .prepare('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?')
    .get(id, userId) as ConversationRow;
  return mapConversation(row);
}

export function getConversation(userId: number, convId: string): AiConversation | null {
  const row = db
    .prepare('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?')
    .get(convId, userId) as ConversationRow | undefined;
  return row ? mapConversation(row) : null;
}

export function getConversationMessages(
  userId: number,
  convId: string,
  limit = 100,
): {
  conversation: AiConversation;
  messages: AiMessage[];
  pendingActions: AiPendingAction[];
} | null {
  const conv = getConversation(userId, convId);
  if (!conv) return null;

  expireStaleActions(userId);

  const msgRows = db
    .prepare(
      `SELECT * FROM ai_messages
       WHERE conversation_id = ? AND user_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(convId, userId, limit) as MessageRow[];

  const actionRows = db
    .prepare(
      `SELECT * FROM ai_pending_actions
       WHERE user_id = ? AND conversation_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(userId, convId) as PendingActionRow[];

  return {
    conversation: conv,
    messages: msgRows.reverse().map(mapMessage),
    pendingActions: actionRows.map(mapPendingAction),
  };
}

export function deleteConversation(userId: number, convId: string): boolean {
  const res = db
    .prepare('DELETE FROM ai_conversations WHERE id = ? AND user_id = ?')
    .run(convId, userId);
  return res.changes > 0;
}

export function clearAllConversations(userId: number): number {
  const res = db.prepare('DELETE FROM ai_conversations WHERE user_id = ?').run(userId);
  return res.changes;
}

export function appendMessage(params: {
  conversationId: string;
  userId: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  personality?: Personality | null;
  intent?: string | null;
  route?: string | null;
  toolCalls?: AiToolCallRecord[] | null;
  pendingActionId?: string | null;
  inputMode?: 'text' | 'voice_note' | 'live_voice';
}): AiMessage {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO ai_messages (
      id, conversation_id, user_id, role, content, personality, intent, route,
      tool_calls_json, pending_action_id, input_mode, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.conversationId,
    params.userId,
    params.role,
    params.content,
    params.personality ?? null,
    params.intent ?? null,
    params.route ?? null,
    params.toolCalls && params.toolCalls.length > 0 ? JSON.stringify(params.toolCalls) : null,
    params.pendingActionId ?? null,
    params.inputMode ?? 'text',
    createdAt,
  );

  db.prepare(
    `UPDATE ai_conversations
     SET message_count = message_count + 1, updated_at = datetime('now')
     WHERE id = ? AND user_id = ?`,
  ).run(params.conversationId, params.userId);

  const row = db.prepare('SELECT * FROM ai_messages WHERE id = ?').get(id) as MessageRow;
  return mapMessage(row);
}

export function recordActionResolutionMessage(
  userId: number,
  conversationId: string | null,
  personality: Personality,
  summaryText: string,
  confirmed: boolean,
): AiMessage | undefined {
  if (!conversationId) return undefined;
  const conv = getConversation(userId, conversationId);
  if (!conv) return undefined;
  const content = buildActionConfirmationFollowup(personality, summaryText, confirmed);
  return appendMessage({
    conversationId,
    userId,
    role: 'assistant',
    content,
    personality,
    intent: confirmed ? 'action_confirmed' : 'action_cancelled',
    route: 'action_resolution',
    inputMode: 'text',
  });
}

// ---------------------------------------------------------------------------
// Selective Intent Classification (DO NOT invoke every agent on simple queries!)
// ---------------------------------------------------------------------------

const ACTION_VERBS_RX =
  /\b(add|log|record|spent|paid|bought|delete|remove|edit|update|change|rename|create|make|new|fund|deposit|put|transfer|pause|cancel|resume|archive|reset|bump|drop|lower|raise|increase|decrease|adjust|modify|fix|undo|clear|wipe|turn\s+(?:on|off)|do\s+it|go\s+ahead|apply|yes\s+please|start\s+new\s+cycle|set\s+(?:my\s+)?(?:allowance|budget|personality)|switch\s+(?:to\s+)?(?:bestie|professional|coach|calm))\b/i;

const ANALYTICS_RX =
  /\b(analy[sz]e|breakdown|pattern|trend|spike|weekend|report|export|compare|forecast|project|burn\s+rate|subscription|audit|why\s+am\s+i|where\s+did\s+my\s+money|roast\s+my\s+spending|habits?)\b/i;

const GOAL_COACH_RX = /\b(goal|save\s+for|saving\s+plan|target|how\s+long\s+to\s+save|milestone)\b/i;

const FINANCE_QA_RX =
  /\b(budget|allowance|spent|spend|remaining|left|balance|afford|safe\s+spend|transaction|expense|income|streak|xp|level|achievement|health\s+score|money|cash|bills?|rent|food|coffee|shopping|subs?)\b/i;

const SIMPLE_GREETING_RX =
  /^(hi|hey|hello|yo|sup|what'?s\s+up|gm|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ty|ok|okay|lol|haha|nice|cool|bet|bro|bestie)[!?. ]*$/i;

export function classifyIntent(message: string, hardshipDetected: boolean): IntentClassification {
  const trimmed = message.trim();

  if (hardshipDetected) {
    return {
      route: 'emotional_support',
      needsTools: false,
      needsInsightAgent: false,
      needsDeepModel: true,
      needsMemoryContext: true,
      confidence: 0.95,
    };
  }

  if (SIMPLE_GREETING_RX.test(trimmed) || trimmed.length <= 12) {
    return {
      route: 'simple_chat',
      needsTools: false,
      needsInsightAgent: false,
      needsDeepModel: false,
      needsMemoryContext: false,
      confidence: 0.92,
    };
  }

  if (ACTION_VERBS_RX.test(trimmed)) {
    return {
      route: 'action_request',
      needsTools: true,
      needsInsightAgent: false,
      needsDeepModel: false,
      needsMemoryContext: true,
      confidence: 0.88,
    };
  }

  if (ANALYTICS_RX.test(trimmed)) {
    return {
      route: 'analytics_insight',
      needsTools: true,
      needsInsightAgent: true,
      needsDeepModel: true,
      needsMemoryContext: true,
      confidence: 0.86,
    };
  }

  if (GOAL_COACH_RX.test(trimmed)) {
    return {
      route: 'goal_coaching',
      needsTools: true,
      needsInsightAgent: true,
      needsDeepModel: false,
      needsMemoryContext: true,
      confidence: 0.84,
    };
  }

  if (FINANCE_QA_RX.test(trimmed)) {
    return {
      route: 'financial_qa',
      needsTools: true,
      needsInsightAgent: false,
      needsDeepModel: false,
      needsMemoryContext: true,
      confidence: 0.82,
    };
  }

  return {
    route: 'simple_chat',
    needsTools: false,
    needsInsightAgent: false,
    needsDeepModel: false,
    needsMemoryContext: false,
    confidence: 0.7,
  };
}

function buildSuggestedPrompts(route: IntentClassification['route'], hasPending: boolean): string[] {
  if (hasPending) {
    return [
      'Show my updated spending summary',
      'What is my safe daily spend?',
      'Check my active savings goals',
    ];
  }
  switch (route) {
    case 'analytics_insight':
      return [
        'Where can I trim 15% this week?',
        'List my active subscriptions',
        'Check my weekend vs weekday spend',
      ];
    case 'goal_coaching':
      return [
        'How much can I safely fund into my top goal?',
        'Create a new savings goal',
        'Show my remaining budget',
      ];
    case 'action_request':
      return [
        'Show my recent transactions',
        'What is my remaining balance?',
        'Check my upcoming renewals',
      ];
    default:
      return [
        'How is my budget looking today?',
        'Roast my top spending category',
        'Can I afford a 500 treat right now?',
      ];
  }
}

function humanToolLabel(toolName: string): string {
  const labels: Record<string, string> = {
    get_financial_summary: 'Checking budget summary…',
    list_transactions: 'Looking up transactions…',
    get_spending_analytics: 'Analyzing spending patterns…',
    list_goals: 'Checking savings goals…',
    list_subscriptions: 'Checking subscriptions…',
    get_profile_and_progress: 'Checking streaks & XP…',
    check_affordability: 'Running affordability check…',
    generate_report: 'Building financial report…',
    export_data_snapshot: 'Preparing data snapshot…',
    list_ai_memories: 'Checking saved memories…',
    add_transaction: 'Preparing new transaction…',
    update_transaction: 'Preparing transaction edit…',
    delete_transaction: 'Preparing transaction deletion…',
    update_allowance: 'Preparing allowance update…',
    start_new_budget_cycle: 'Preparing budget cycle reset…',
    create_goal: 'Preparing new goal…',
    fund_goal: 'Preparing goal deposit…',
    update_goal: 'Preparing goal update…',
    delete_goal: 'Preparing goal deletion…',
    create_subscription: 'Preparing new subscription…',
    update_subscription: 'Preparing subscription update…',
    delete_subscription: 'Preparing subscription deletion…',
    update_ai_personality: 'Preparing personality switch…',
  };
  return labels[toolName] ?? `Running ${toolName}…`;
}

async function maybeUpdateRollingSummary(
  userId: number,
  convId: string,
  history: AiMessage[],
): Promise<void> {
  if (history.length < 14 || history.length % 6 !== 0) return;
  const snippet = history
    .slice(-12)
    .map((m) => `${m.role}: ${m.content.slice(0, 180)}`)
    .join('\n');

  const res = await generateText({
    userId,
    endpoint: 'rolling_summary',
    tier: 'fast',
    temperature: 0.1,
    maxOutputTokens: 160,
    systemInstruction:
      'Summarize the key financial topics, user goals, and decisions from this conversation in 3 concise sentences without any PII.',
    contents: snippet,
  });

  if (res.ok && res.data.trim()) {
    db.prepare(
      `UPDATE ai_conversations SET rolling_summary = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
    ).run(res.data.trim().slice(0, 800), convId, userId);
  }
}

// ---------------------------------------------------------------------------
// Core Turn Execution (shared by JSON & SSE Streaming)
// ---------------------------------------------------------------------------

async function executeTurn(
  userId: number,
  req: ChatRequest,
  emit?: StreamEmitter,
): Promise<ChatResponse> {
  const settings = getAiUserSettings(userId);
  const rawMessage = req.message.trim();
  const inputMode = req.inputMode ?? 'text';

  // Ensure or create conversation
  let conv = req.conversationId ? getConversation(userId, req.conversationId) : null;
  const requestedPersonality = req.personality ? normalizePersonality(req.personality) : undefined;

  // Build context first so we have active personality + authoritative financial snapshot
  const ctx = buildUserFinancialContext(userId, requestedPersonality ?? conv?.personality, true);
  const personality = ctx.personality;

  if (!conv) {
    const autoTitle = rawMessage.slice(0, 48) + (rawMessage.length > 48 ? '…' : '');
    conv = createConversation(userId, { personality, title: autoTitle, mode: 'chat' });
  } else if (requestedPersonality && conv.personality !== requestedPersonality) {
    db.prepare('UPDATE ai_conversations SET personality = ? WHERE id = ? AND user_id = ?').run(
      requestedPersonality,
      conv.id,
      userId,
    );
    conv.personality = requestedPersonality;
  }

  // Record user message immediately
  appendMessage({
    conversationId: conv.id,
    userId,
    role: 'user',
    content: rawMessage,
    personality,
    inputMode,
  });

  // Check explicit consent before calling Gemini
  if (!settings.consentAccepted) {
    const notice = buildUnavailableFallback(personality, 'CONSENT_REQUIRED');
    const assistantMessage = appendMessage({
      conversationId: conv.id,
      userId,
      role: 'assistant',
      content: notice,
      personality,
      intent: 'consent_required',
      route: 'consent_gate',
      inputMode: 'text',
    });
    const out: ChatResponse = {
      conversationId: conv.id,
      message: assistantMessage,
      pendingActions: [],
      suggestedPrompts: [],
      fallbackUsed: true,
      unavailableCode: 'CONSENT_REQUIRED',
    };
    emit?.('delta', { text: notice });
    emit?.('done', out as unknown as Record<string, unknown>);
    return out;
  }

  // Step 1: Safety Agent evaluation (deterministic + optional fast LLM check for edge cases)
  const userFullNameRow = db.prepare('SELECT name FROM users WHERE id = ?').get(userId) as
    | { name: string }
    | undefined;
  const safety = await evaluateUserInput(
    userId,
    rawMessage,
    ctx.behavior,
    userFullNameRow?.name,
    req.signal,
  );

  if (!safety.allowed) {
    const refusal =
      safety.refusalMessage ||
      'I stay focused on helping you with your BreadBuddy budget, spending, and savings goals.';
    const assistantMessage = appendMessage({
      conversationId: conv.id,
      userId,
      role: 'assistant',
      content: refusal,
      personality,
      intent: safety.crisisDetected
        ? 'crisis_support'
        : safety.promptInjectionDetected
          ? 'prompt_injection_blocked'
          : 'out_of_scope',
      route: 'safety_gate',
      inputMode: 'text',
    });
    const out: ChatResponse = {
      conversationId: conv.id,
      message: assistantMessage,
      pendingActions: [],
      suggestedPrompts: buildSuggestedPrompts('simple_chat', false),
      fallbackUsed: false,
    };
    emit?.('meta', { conversationId: conv.id, route: 'safety_gate', model: 'deterministic' });
    emit?.('delta', { text: refusal });
    emit?.('done', out as unknown as Record<string, unknown>);
    return out;
  }

  // Step 2: Selective Intent Classification
  const intent = classifyIntent(safety.sanitizedText, safety.hardshipDetected);
  const insightBrief = intent.needsInsightAgent ? buildInsightBriefForOrchestrator(ctx) : undefined;
  const systemInstruction = buildChatSystemPrompt({
    ctx: intent.needsMemoryContext ? ctx : { ...ctx, memories: [] },
    hardshipMode: safety.hardshipDetected,
    rollingSummary: conv.rollingSummary,
    insightBrief,
  });

  // Load recent conversation turns (last 10 messages excluding the newly inserted user turn)
  const priorRows = db
    .prepare(
      `SELECT * FROM ai_messages
       WHERE conversation_id = ? AND user_id = ? AND role IN ('user', 'assistant')
       ORDER BY created_at DESC, rowid DESC
       LIMIT 11`,
    )
    .all(conv.id, userId) as MessageRow[];
  const priorMsgs = priorRows.reverse().slice(0, -1);

  const contents: Content[] = priorMsgs.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content.slice(0, 1200) }],
  }));
  contents.push({
    role: 'user',
    parts: [{ text: safety.sanitizedText }],
  });

  const isBareGreeting = SIMPLE_GREETING_RX.test(safety.sanitizedText.trim());
  const enableTools = intent.needsTools || (priorMsgs.length > 0 && !isBareGreeting);
  const functionDeclarations = enableTools ? getGeminiFunctionDeclarations() : undefined;
  const tier: 'fast' | 'reasoning' = intent.needsDeepModel ? 'reasoning' : 'fast';

  emit?.('meta', {
    conversationId: conv.id,
    route: intent.route,
    tier,
  });

  // Step 3: Bounded Tool-Call Execution Loop (max 4 rounds)
  const toolRecords: AiToolCallRecord[] = [];
  const pendingActions: AiPendingAction[] = [];
  let finalText = '';
  let usedModel = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const isStreamingRound = Boolean(emit);
    let roundText = '';

    const result = isStreamingRound
      ? await streamWithTools(
          {
            userId,
            endpoint: 'chat_stream',
            tier,
            systemInstruction,
            contents,
            temperature: safety.hardshipDetected ? 0.35 : 0.6,
            maxOutputTokens: 900,
            functionDeclarations,
            signal: req.signal,
          },
          (delta) => {
            roundText += delta;
            emit?.('delta', { text: delta });
          },
        )
      : await generateWithTools({
          userId,
          endpoint: 'chat',
          tier,
          systemInstruction,
          contents,
          temperature: safety.hardshipDetected ? 0.35 : 0.6,
          maxOutputTokens: 900,
          functionDeclarations,
          signal: req.signal,
        });

    if (!result.ok) {
      const notice = buildUnavailableFallback(personality, result.code, result.retryAfterMs);
      const assistantMessage = appendMessage({
        conversationId: conv.id,
        userId,
        role: 'assistant',
        content: notice,
        personality,
        intent: intent.route,
        route: intent.route,
        toolCalls: toolRecords.length > 0 ? toolRecords : null,
        pendingActionId: pendingActions[0]?.id ?? null,
        inputMode: 'text',
      });
      const out: ChatResponse = {
        conversationId: conv.id,
        message: assistantMessage,
        pendingActions,
        suggestedPrompts: buildSuggestedPrompts(intent.route, pendingActions.length > 0),
        fallbackUsed: true,
        unavailableCode: result.code,
      };
      if (!roundText) {
        emit?.('delta', { text: notice });
      }
      emit?.('done', out as unknown as Record<string, unknown>);
      return out;
    }

    usedModel = result.model;
    const { text, functionCalls, modelContent } = result.data;
    if (text) {
      finalText += (finalText && !finalText.endsWith('\n') ? '\n' : '') + text;
    }

    if (!functionCalls || functionCalls.length === 0) {
      break;
    }

    // Append model turn with functionCalls before returning user role functionResponses
    contents.push(
      modelContent ?? {
        role: 'model',
        parts: functionCalls.map((fc) => ({
          functionCall: { id: fc.id, name: fc.name, args: fc.args },
        })),
      },
    );

    const responseParts = [];
    for (const call of functionCalls) {
      emit?.('tool_start', { tool: call.name, label: humanToolLabel(call.name) });
      const toolOut = await handleModelToolCall(userId, conv.id, call);
      emit?.('tool_result', { tool: call.name, ok: toolOut.ok, kind: toolOut.kind });

      toolRecords.push({
        id: call.id,
        name: call.name,
        args: call.args,
        pendingActionId: toolOut.pendingAction?.id,
        ok: toolOut.ok,
        kind: toolOut.kind,
      });

      if (toolOut.kind === 'confirmation_required' && toolOut.pendingAction) {
        pendingActions.push(toolOut.pendingAction);
        emit?.('action_proposed', { action: toolOut.pendingAction });
      }

      responseParts.push(
        createPartFromFunctionResponse(call.id ?? call.name, call.name, {
          result: toolOut.result,
        }),
      );
    }

    // Gemini requires role === 'user' for functionResponse turns
    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  // Fallback text if the model returned only tool calls without a concluding sentence
  if (!finalText.trim()) {
    if (pendingActions.length > 0) {
      const summaries = pendingActions.map((a) => a.summary).join('; ');
      finalText = `I've prepared that for you: ${summaries}. Tap Confirm below when you're ready to apply it!`;
      emit?.('delta', { text: finalText });
    } else {
      finalText = 'All checked! Let me know what you want to dive into next.';
      emit?.('delta', { text: finalText });
    }
  }

  // Step 4: Output Safety & Groundedness Guard
  const guarded = guardAssistantOutput(finalText.trim(), {
    hasPendingWriteActions: pendingActions.length > 0,
    executedWriteCount: 0, // Writes are NEVER auto-executed in chat turns!
    personality,
  });

  if (guarded.safeText !== finalText.trim() && emit) {
    // If groundedness appended a confirmation reminder, stream the suffix
    if (guarded.safeText.startsWith(finalText.trim())) {
      const suffix = guarded.safeText.slice(finalText.trim().length);
      if (suffix) emit('delta', { text: suffix });
    }
  }

  const assistantMessage = appendMessage({
    conversationId: conv.id,
    userId,
    role: 'assistant',
    content: guarded.safeText,
    personality,
    intent: intent.route,
    route: usedModel ? `${intent.route}:${usedModel}` : intent.route,
    toolCalls: toolRecords.length > 0 ? toolRecords : null,
    pendingActionId: pendingActions[0]?.id ?? null,
    inputMode: 'text',
  });

  const out: ChatResponse = {
    conversationId: conv.id,
    message: assistantMessage,
    pendingActions,
    suggestedPrompts: buildSuggestedPrompts(intent.route, pendingActions.length > 0),
    fallbackUsed: false,
  };

  emit?.('done', out as unknown as Record<string, unknown>);

  // Step 5: Non-blocking background memory extraction & rolling summary maintenance
  const MEMORY_CUE_RX =
    /\b(prefer|always|never|hate|love|usually|every\s+(?:day|week|weekend|month)|trying\s+to\s+save|my\s+goal|remind\s+me|call\s+me|saving\s+for|struggle|habit|budget\s+rule)\b/i;
  if (settings.memoryEnabled && intent.route !== 'simple_chat' && MEMORY_CUE_RX.test(rawMessage)) {
    void extractAndUpsertMemories(userId, safety.sanitizedText, guarded.safeText).catch(() => {});
  }
  const convMsgs = getConversationMessages(userId, conv.id, 30);
  if (convMsgs && convMsgs.messages.length >= 14) {
    void maybeUpdateRollingSummary(userId, conv.id, convMsgs.messages).catch(() => {});
  }

  return out;
}

export async function runChatTurn(userId: number, req: ChatRequest): Promise<ChatResponse> {
  return executeTurn(userId, req);
}

export async function streamChatTurn(
  userId: number,
  req: ChatRequest,
  emit: StreamEmitter,
): Promise<ChatResponse> {
  return executeTurn(userId, req, emit);
}
