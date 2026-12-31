export const CURRENCY_TARGET_PRESETS: Record<string, number[]> = {
  '₹': [5000, 10000, 25000, 50000, 100000],
  $: [100, 250, 500, 1000, 2500],
  '€': [100, 250, 500, 1000, 2500],
  '£': [80, 200, 400, 800, 2000],
  '¥': [15000, 30000, 60000, 150000, 300000],
  '₩': [150000, 300000, 600000, 1500000, 3000000],
};

// One fifth of the smallest preset keeps the existing ₹1,000 milestone.
// These are local goals, not exchange rates.
export function firstSavingsTarget(currency: string) {
  return (CURRENCY_TARGET_PRESETS[currency]?.[0] ?? 5000) / 5;
}
