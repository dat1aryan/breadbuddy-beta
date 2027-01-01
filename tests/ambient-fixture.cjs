module.exports = function buildAll11AmbientPayload(alertKeys = []) {
  const out = {
    companion_insight: {
      text: 'You used 90% of your budget — tighten up discretionary snacks for the next few days.',
      emoji: '🔥',
      tone: 'caution',
    },
    daily_motivation: {
      quote: 'Every skipped impulse order brings your laptop goal closer.',
      tag: 'Stay Locked In',
      emoji: '⚡',
    },
    dashboard_greeting: {
      greeting: 'Hey Voice, budget check time!',
      subline: 'Watch your daily safe spend to finish strong this cycle.',
    },
    money_story: {
      points: [
        { emoji: '🍕', text: 'Food leads your cycle spending so far.' },
        { emoji: '🎯', text: 'Your Laptop goal is already 80% funded.' },
        { emoji: '🔔', text: 'Keep an eye on your remaining budget runway.' },
      ],
    },
    financial_health_tip: {
      description: 'High spend velocity is pulling down your score slightly.',
      focusAction: 'Hold discretionary spending below your daily safe cap.',
    },
    safe_spend_nudge: {
      nudge: 'Stick to your daily safe spend so you coast cleanly to cycle end.',
      emoji: '🧭',
    },
    daily_brief: {
      tagline: 'Watchful pace today',
      forecastDesc: 'Current burn rate is running warm against your monthly allowance.',
      reflection: 'Pause before late-night delivery orders to protect your runway.',
      signOff: 'You got this!',
    },
    budget_status: {
      headline: 'Running Warm',
      detail: 'Most of your monthly allowance is already spoken for — stay sharp.',
      status: 'alert',
    },
    financial_intelligence: {
      insights: [
        { title: 'Burn Pace', detail: 'High share of allowance already spent.', emoji: '🔥' },
        { title: 'Goal Momentum', detail: 'Laptop goal is almost crossed.', emoji: '🎯' },
      ],
      patterns: [
        { label: 'Top Category', detail: 'Food dominates current spending.' },
        { label: 'Runway', detail: 'Protect remaining daily safe spend.' },
      ],
    },
    chat_welcome: {
      welcomeMessage: 'Hey! Ask me about your budget, food spend, or your Laptop goal.',
      suggestedPrompts: [
        'Where did most of my money go?',
        'Can I afford a 200 coffee?',
        'How close am I to my Laptop goal?',
      ],
    },
    goal_coach: {
      headline: 'Almost There!',
      tip: 'Your Laptop goal is at 80% — one small push finishes it.',
      nextStep: 'Fund the final 20% once your next inflow hits.',
    },
  };
  if (alertKeys.length > 0) {
    out.alerts = alertKeys.map((key) => ({
      key,
      title: 'Heads Up',
      message: 'Your budget pace is running hot — review your recent spend.',
    }));
  }
  return out;
};
