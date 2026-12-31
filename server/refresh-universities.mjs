import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

// ROR v2, CC0. Run with Node 20+ to refresh the offline Indian directory.
const records = new Map();
// Partition by ROR ID. Equal-score results can move between API pages.
async function collect(prefix) {
  const url =
    'https://api.ror.org/v2/organizations?filter=country.country_code:IN,types:education&query.advanced=id:*org?' +
    prefix +
    '*';
  let data;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error(String(response.status));
      data = await response.json();
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await wait(attempt * 2000);
    }
  }
  await wait(210);
  if (data.number_of_results > 20) {
    let count = 0;
    for (const char of '0123456789abcdefghjkmnpqrstvwxyz') {
      count += await collect(prefix + char);
    }
    if (count !== data.number_of_results) throw Error('Incomplete partition ' + prefix);
    return count;
  }
  for (const item of data.items) {
    const name = item.names.find((n) => n.types.includes('ror_display')).value;
    records.set(item.id, [
      name,
      ...item.names
        .filter((n) => n.value !== name && (n.lang === 'en' || n.types.includes('acronym')))
        .map((n) => n.value),
    ]);
  }
  return data.items.length;
}
const total = await collect('0');
if (total !== records.size || total < 2000) throw Error('Incomplete directory');
const rows = [...records.values()].sort(([a], [b]) => a.localeCompare(b, 'en'));
await writeFile(
  new URL('./src/india-education.json', import.meta.url),
  '[\n' + rows.map((row) => JSON.stringify(row)).join(',\n') + '\n]\n',
);
console.log(
  records.size,
  rows.find(([name]) => name.includes('Shoolini')),
);
