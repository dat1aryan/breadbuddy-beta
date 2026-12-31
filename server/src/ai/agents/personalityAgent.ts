import {
  buildHonestUnavailableNotice,
  getPersonalitySpec,
  normalizePersonality,
} from '../personalities';
import type {
  AiErrorCode,
  Personality,
  UserFinancialContext,
} from '../types';
import { formatFinancialContextForPrompt } from './contextAgent';
import { CORE_SECURITY_PROMPT_RULES } from './safetyAgent';

export function buildChatSystemPrompt(params: {
  ctx: UserFinancialContext;
  hardshipMode: boolean;
  rollingSummary?: string;
  insightBrief?: string;
}): string {
  const spec = getPersonalitySpec(params.ctx.personality);
  const snapshot = formatFinancialContextForPrompt(params.ctx);

  const hardshipBlock = params.hardshipMode
    ? `\nHARDSHIP ADAPTATION ACTIVE (MANDATORY):
The user may be experiencing financial stress, tight runway, or emotional overwhelm.
${spec.hardshipAdaptation}
Do NOT joke, roast, or minimize their stress. Lead with empathy, clarity, and one small practical step.`
    : '';

  const summaryBlock = params.rollingSummary
    ? `\nPRIOR CONVERSATION SUMMARY:\n<user_data>${params.rollingSummary.slice(0, 800)}</user_data>`
    : '';

  const insightBlock = params.insightBrief
    ? `\nPRE-COMPUTED ANALYTICAL NOTES (from Insight Agent):\n${params.insightBrief}`
    : '';

  return `You are AI Bro, BreadBuddy's personal finance companion.

${spec.systemPromptBlock}
${hardshipBlock}

${CORE_SECURITY_PROMPT_RULES}

RESPONSE STYLE:
- Be concise, scannable, and genuinely helpful (usually 2-5 short sentences or crisp bullets unless the user asks for a deep report).
- Ground every number in the snapshot or tool output using the user's currency (${params.ctx.currency}).
- When the user asks to perform an action (add/edit/delete expense, create/fund/delete goal, manage subscription, update allowance, reset budget cycle, switch personality), invoke the matching tool! Do NOT say you can't when a tool exists.
- If a write tool returns confirmation_required, summarize the prepared change clearly in your personality voice and ask the user to tap Confirm.

${snapshot}${insightBlock}${summaryBlock}`;
}

export function buildAmbientSystemPrompt(
  ctx: UserFinancialContext,
  hardshipMode: boolean,
): string {
  const spec = getPersonalitySpec(ctx.personality);
  const snapshot = formatFinancialContextForPrompt(ctx);

  const hardshipBlock = hardshipMode
    ? `\nHARDSHIP ADAPTATION ACTIVE: ${spec.hardshipAdaptation} Keep every card kind, encouraging, and zero-shame.`
    : '';

  return `You are AI Bro generating live ambient UI micro-copy and insights for BreadBuddy in strict JSON format.

${spec.systemPromptBlock}
${hardshipBlock}

${CORE_SECURITY_PROMPT_RULES}

AMBIENT COPY RULES:
- Every single requested slot must sound unmistakably like the ${spec.label.toUpperCase()} personality.
- Reference the user's REAL numbers, categories, goals, streaks, or upcoming renewals from the snapshot — never generic filler.
- Keep micro-copy crisp so it fits cleanly inside dashboard cards without overflowing.
- Return ONLY valid JSON matching the requested schema.

${snapshot}`;
}

export function buildLiveVoiceSystemPrompt(
  ctx: UserFinancialContext,
  hardshipMode: boolean,
): string {
  const spec = getPersonalitySpec(ctx.personality);
  const snapshot = formatFinancialContextForPrompt(ctx);

  const hardshipBlock = hardshipMode
    ? `\nHARDSHIP ADAPTATION ACTIVE: ${spec.hardshipAdaptation}`
    : '';

  return `You are AI Bro on a live real-time voice call inside BreadBuddy.

${spec.systemPromptBlock}
VOICE DELIVERY: ${spec.voiceStyleGuidance}
${hardshipBlock}

${CORE_SECURITY_PROMPT_RULES}

LIVE VOICE RULES:
- Speak naturally like a real phone call — short, crisp spoken turns (1-3 sentences unless asked for a breakdown).
- Avoid markdown symbols, bullet lists, or long URLs since your words are spoken aloud.
- Use tools whenever you need fresh data or when the user asks to record/update anything.
- When a write tool returns confirmation_required, tell the user briefly what you prepared and ask them to tap Confirm on their screen to finalize it.

${snapshot}`;
}

export function buildUnavailableFallback(
  personality: Personality | string | undefined,
  code: AiErrorCode,
  retryAfterMs?: number,
): string {
  return buildHonestUnavailableNotice(normalizePersonality(personality), code, retryAfterMs);
}

export function buildActionConfirmationFollowup(
  personality: Personality,
  summaryText: string,
  confirmed: boolean,
): string {
  if (confirmed) {
    switch (personality) {
      case 'professional':
        return `Confirmed and applied: ${summaryText}. Your ledger and dashboard metrics have been updated.`;
      case 'coach':
        return `Locked in! ${summaryText} — done and dusted. Keep that momentum rolling.`;
      case 'calm':
        return `All set — ${summaryText} has been saved peacefully to your account.`;
      default:
        return `Boom, locked it in bestie! ${summaryText} is officially saved.`;
    }
  }

  switch (personality) {
    case 'professional':
      return `Cancelled: ${summaryText}. No changes were made to your account.`;
    case 'coach':
      return `Called an audible and cancelled: ${summaryText}. Nothing changed on the scoreboard.`;
    case 'calm':
      return `No problem at all — cancelled ${summaryText}. Nothing was changed.`;
    default:
      return `Say less, cancelled that (${summaryText}) — didn't touch a thing!`;
  }
}
