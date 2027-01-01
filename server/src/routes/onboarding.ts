import { updateAiUserSettings } from '../ai/agents/contextAgent';
import { z } from 'zod';
import { db } from '../db/database';
import { authMiddleware, AuthedRequest } from '../middleware/auth';
import { day, get, goals, goalKey, positiveMoney, put } from '../ledger';
import india from '../india-education.json';
import { Router } from 'express';

const router = Router();

// Country codes allow ROR to filter institutions before ranking names.
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const codes = new Map<string, string>();
const countries: { country: string; iso2: string }[] = [];
for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const code = a + b;
    const name = regions.of(code);
    if (name && name !== code && !['ZZ', 'XA', 'XB', 'EU', 'UN', 'EZ'].includes(code)) {
      codes.set(name.toLowerCase(), code);
      countries.push({ country: name, iso2: code });
    }
  }
}

codes.set('usa', 'US');
codes.set('uk', 'GB');
codes.set('united states of america', 'US');
router.get('/countries', (_req, res) => res.json({ data: countries }));

router.get('/universities', async (req, res) => {
  const country = typeof req.query.country === 'string' ? req.query.country.trim() : '';
  if (!country || country.length > 100) return res.status(400).json({ error: 'Country required' });
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const code = codes.get(country.toLowerCase()) || (/^[a-z]{2}$/i.test(country) ? country.toUpperCase() : '');
  if (code === 'IN') {
    const words = query.toLowerCase().split(/\s+/);
    const matches = india.filter((names) => {
      const text = names.join(' ').toLowerCase();
      return words.every((word) => text.includes(word));
    });
    return res.json(matches.slice(0, query ? 40 : matches.length).map(([name]) => ({ name })));
  }
  if (code && query.length >= 2) {
    try {
      const params = new URLSearchParams({
        query,
        filter: 'country.country_code:' + code + ',types:education',
      });
      const response = await fetch('https://api.ror.org/v2/organizations?' + params, {
        signal: AbortSignal.timeout(3500),
      });
      if (response.ok) {
        const data = (await response.json()) as { items: { names: { types: string[]; value: string }[] }[] };
        const results = data.items.map((item) => ({
          name: item.names.find((n) => n.types.includes('ror_display'))?.value,
        }));
        if (results.length) return res.json(results);
      }
    } catch {
      /* Try the original directory below. */
    }
  }
  try {
    const params = new URLSearchParams({ country, name: query });
    const response = await fetch('https://universities.hipolabs.com/search?' + params, {
      signal: AbortSignal.timeout(3500),
    });
    res.json(response.ok ? await response.json() : []);
  } catch {
    res.json([]);
  }
});

const required = z.string().trim().min(1).max(256);
const setup = z.object({
  name: required.max(60),
  avatar: required,
  country: required,
  college: required,
  birthday: z.iso.date().refine((value) => value <= day()),
  shortBio: z.string().max(2000),
  currency: z.enum(['₹', '$', '€', '£', '¥', '₩']),
  monthlyAllowance: positiveMoney,
  primaryGoal: required,
  goalEmoji: required,
  targetAmount: positiveMoney,
  preferredPayments: z.array(required).min(1),
  aiConsent: z.boolean().optional(),
  aiPersonality: z.enum(['bestie', 'professional', 'coach', 'calm']),
});

// Commit the profile, preferences and first goal together. A lost response
// can safely be retried without creating a second goal.
const complete = db.transaction((id: number, input: z.infer<typeof setup>) => {
  const result = db
    .prepare(
      'UPDATE users SET name=?, monthly_allowance=?, currency=?, is_onboarded=1 WHERE id=? AND is_onboarded=0',
    )
    .run(input.name, input.monthlyAllowance, input.currency, id);
  if (!result.changes) return;
  if (input.aiConsent) updateAiUserSettings(id, {consentAccepted:true});
  const merge = (field: string, values: object) => {
    const key = 'breadbuddy_' + field + '_' + id;
    put(id, key, JSON.stringify({ ...JSON.parse(get(id, key)?.value ?? '{}'), ...values }));
  };
  const { country, college, birthday, shortBio, primaryGoal, currency, preferredPayments } = input;
  merge('profile', {
    country,
    college,
    birthday,
    shortBio,
    primaryGoal,
    favoriteGoal: primaryGoal,
    currencyPreferred: currency,
    preferredPaymentMethods: preferredPayments,
  });
  merge('prefs', { aiBroPersonality: input.aiPersonality, currency });
  put(id, 'breadbuddy_avatar_' + id, input.avatar);
  const list = goals(id);
  let goalId = Date.now();
  while (list.some((goal) => goal.id === goalId)) goalId++;
  list.push({
    id: goalId,
    title: primaryGoal,
    emoji: input.goalEmoji,
    current_amount: 0,
    target_amount: input.targetAmount,
    target_date: null,
    archived: false,
    created_at: new Date().toISOString(),
  });
  put(id, goalKey(id), JSON.stringify(list));
});

router.post('/complete', authMiddleware, (req: AuthedRequest, res) => {
  const parsed = setup.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Check your onboarding answers.' });
  complete.immediate(req.userId!, parsed.data);
  res.json({ ok: true });
});

export default router;
