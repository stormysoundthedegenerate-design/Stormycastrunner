// Fetches the days already published (https://stormycast.nexradar.pages.dev) into
// site-data/stormycast/site before a run, so a deploy — which replaces the whole branch —
// keeps the earlier days as well as adding the new ones.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://stormycast.nexradar.pages.dev';
const SITE = join(dirname(fileURLToPath(import.meta.url)), '../site-data/stormycast/site');
mkdirSync(SITE, { recursive: true });

const r = await fetch(`${BASE}/latest.json`, { cache: 'no-store', signal: AbortSignal.timeout(30000) }).catch(() => null);
if (!r?.ok) {
  console.log('nothing published yet; starting fresh');
  process.exit(0);
}
const doc = await r.json();
let n = 0;
// The days shown now, and the earlier runs' (latest.json `history`) the website can go back to.
const files = new Map([...(doc.days || []), ...(doc.history || []).flatMap((h) => h.days || [])].map((e) => [e.file, e]));
for (const e of files.values()) {
  if (!/^\d{8}-\d{10}\.bin\.gz$/.test(e.file)) continue;
  const f = await fetch(`${BASE}/${e.file}`, { signal: AbortSignal.timeout(60000) }).catch(() => null);
  if (!f?.ok) { console.log('missing', e.file); continue; }
  // Saved as published (gzipped); a server along the way may have unpacked it.
  let b = new Uint8Array(await f.arrayBuffer());
  if (b[0] !== 0x1f || b[1] !== 0x8b) b = (await import('node:zlib')).gzipSync(b, { level: 9 });
  writeFileSync(join(SITE, e.file), b);
  n++;
}
// The scorecard and its notes of earlier runs (stormycast-score.mjs) carry on from run to run.
for (const name of ['scores.json', 'score-pending.json']) {
  const f = await fetch(`${BASE}/${name}`, { cache: 'no-store', signal: AbortSignal.timeout(60000) }).catch(() => null);
  if (f?.ok) { writeFileSync(join(SITE, name), Buffer.from(await f.arrayBuffer())); console.log('pulled', name); }
}
// The verification page's day maps (verify/<date>.json, listed in verify/index.json).
const vi = await fetch(`${BASE}/verify/index.json`, { cache: 'no-store', signal: AbortSignal.timeout(30000) }).catch(() => null);
if (vi?.ok) {
  const { days = [] } = await vi.json();
  mkdirSync(join(SITE, 'verify'), { recursive: true });
  let got = 0;
  for (let k = 0; k < days.length; k += 6) {
    await Promise.all(days.slice(k, k + 6).map(async (d) => {
      if (!/^\d{8}$/.test(d)) return;
      const f = await fetch(`${BASE}/verify/${d}.json`, { signal: AbortSignal.timeout(60000) }).catch(() => null);
      if (f?.ok) { writeFileSync(join(SITE, 'verify', `${d}.json`), Buffer.from(await f.arrayBuffer())); got++; }
    }));
  }
  writeFileSync(join(SITE, 'verify', 'index.json'), JSON.stringify({ days: days.filter((d) => /^\d{8}$/.test(d)) }));
  console.log(`pulled ${got} of ${days.length} verification days`);
}
// Only days whose file came down are kept.
writeFileSync(join(SITE, 'latest.json'), JSON.stringify(doc));
console.log(`pulled ${n} of ${files.size} day files (run ${doc.run}, ${(doc.history || []).length} earlier runs)`);
