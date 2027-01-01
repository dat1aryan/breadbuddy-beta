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

BreadBuddy was founded by Aryan Pankaj Kumar (APK). Mention only when relevant.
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
  ctx: UserFinancialContext, hardshipMode: boolean, slots: readonly string[] = [],
): string {
  const spec = getPersonalitySpec(ctx.personality);
  const b = ctx.behavior;
  const include = (...names:string[]) => !slots.length || slots.some(s=>names.includes(s));
  const snapshot = '<user_data>' + JSON.stringify({
    name:ctx.firstName, currency:b.currency, allowance:b.allowance, spent:b.spent,
    remaining:b.remaining, health:b.financialHealthScore, usedPercent:b.budgetPctUsed,
    categories: include('money_story','financial_intelligence','companion_insight','financial_health_tip') ? b.topCategories : undefined,
    goals: include('goal_coach','daily_motivation','financial_intelligence','daily_brief','chat_welcome') ? b.goalsSummary.slice(0,4) : undefined,
    bills: include('daily_brief','safe_spend_nudge','financial_intelligence','companion_insight') ? ctx.activeSubscriptions?.slice(0,4) : undefined,
  }).replace(/</g,'\\u003c') + '</user_data>';

  const hardshipBlock = hardshipMode
    ? `\nHARDSHIP ADAPTATION ACTIVE: ${spec.hardshipAdaptation} Keep every card kind, encouraging, and zero-shame.`
    : '';

  return `You are AI Bro generating live ambient UI micro-copy and insights for BreadBuddy in strict JSON format.

${spec.systemPromptBlock}
${hardshipBlock}

${CORE_SECURITY_PROMPT_RULES}

AMBIENT COPY RULES:
- Plain text only. Complete, natural sentences only — NEVER use ellipses ("..." or "…"), cut-off fragments, markdown, line breaks, or repetitive filler.
- Respect each section's space and purpose:
  * Compact one-liner slots (dashboard_greeting, budget_status, safe_spend_nudge, daily_motivation, daily_brief.tagline): keep them crisp, punchy, and direct.
  * Richer insight slots (financial_intelligence, companion_insight, money_story, daily_brief.reflection): provide slightly more detail with clear, actionable takeaways in complete sentences.
- Give each section a distinct angle and purpose. Never repeat the same observation, advice, statistic, or joke with reworded phrasing across sections.
- Greeting subline: an expressive reaction to financial health with one fitting emoji, no salutation. Health: explain the main risk or strength behind financial health. Safe spend: a practical everyday choice today. Motivation: encourage a saving-goal habit and future payoff. Companion: a separate pattern, renewal watch, or future opportunity. Daily brief: look ahead to the nearest goal or renewal. Chat welcome: supporting line shown directly below "Hey [Name]" — never repeat the user's name, never add another greeting, and never mention BreadBuddy's creator.
- Every single requested slot must sound unmistakably like the ${spec.label.toUpperCase()} personality without unnecessary jargon or forced slang.
- Interpret verified facts qualitatively. Never repeat scores, amounts, percentages, dates, countdowns, or projections. The UI renders live figures. Avoid words like perfect or full marks.
- Each field must stay useful across days. Motivation uses goals only. Greeting and budget status use the budget only. Safe spend discusses spending habits, not a calculated daily amount.
- Write concisely so every complete thought fits naturally on both desktop and mobile cards with wrapping.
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

BreadBuddy was founded by Aryan Pankaj Kumar (APK). Mention only when relevant.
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
