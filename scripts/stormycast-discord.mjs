// Posts a new Stormycast run's risk areas to a Discord channel: every tornado area of 5% or
// more, hail of 15% or more and wind of 30% or more, on each day the run updated, named by
// the nearest sizeable place.
//
//   STORMYCAST_BOT_TOKEN=… DISCORD_CHANNEL_ID=… node scripts/stormycast-discord.mjs [RUN]
//
// posts as the Stormycast bot (it must be in the server, allowed to send messages and embed
// links there); DISCORD_WEBHOOK=https://discord.com/api/webhooks/… posts through a webhook.
//
// Reads what is live on the Pages branch, so it runs after publishing and needs nothing
// from the run itself. RUN (YYYYMMDDHH) defaults to latest.json's run. Without a webhook it
// prints the messages instead (--dry does the same with one set). Never fails the workflow.

import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.STORMYCAST_DATA || 'https://stormycast.nexradar.pages.dev';
const SITE = 'https://stormycast.pages.dev';
const SIG_LEVEL = 5; // % (significant severe shown beside an area from this)
const HAZARDS = [
  { id: 'tor', sig: 'sigtor', name: 'Tornado', icon: '🌪️', level: 5 },
  { id: 'hail', sig: 'sighail', name: 'Hail', icon: '🧊', level: 15 },
  { id: 'wind', sig: 'sigwind', name: 'Wind', icon: '💨', level: 30 },
];
const SIG = { sigtor: 'EF2+', sighail: '2 in+', sigwind: '65 kt+' };

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const noMaps = args.includes('--no-maps');
const runArg = args.find((a) => /^\d{10}$/.test(a));
const hook = (process.env.DISCORD_WEBHOOK || '').trim();
// As the Stormycast bot instead of a webhook: its token and the channel to post in.
const botToken = (process.env.STORMYCAST_BOT_TOKEN || '').replace(/\s/g, '');
const channel = (process.env.DISCORD_CHANNEL_ID || '').replace(/\D/g, '');

const here = dirname(fileURLToPath(import.meta.url));
const { places } = JSON.parse(readFileSync(join(here, 'stormycast-places.json'), 'utf8'));

const get = async (path, type) => {
  const r = await fetch(`${BASE}/${path}`, { headers: { 'User-Agent': 'Stormycast Discord poster' } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return type === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer());
};

const toRad = Math.PI / 180;
function km(la1, lo1, la2, lo2) {
  const a = Math.sin((la2 - la1) * toRad / 2) ** 2 + Math.cos(la1 * toRad) * Math.cos(la2 * toRad) * Math.sin((lo2 - lo1) * toRad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
function bearing(la1, lo1, la2, lo2) {
  const y = Math.sin((lo2 - lo1) * toRad) * Math.cos(la2 * toRad);
  const x = Math.cos(la1 * toRad) * Math.sin(la2 * toRad) - Math.sin(la1 * toRad) * Math.cos(la2 * toRad) * Math.cos((lo2 - lo1) * toRad);
  return DIRS[Math.round(((Math.atan2(y, x) / toRad + 360) % 360) / 45) % 8];
}

/** The biggest place within 150 km of a point (else the nearest), as "120 km SW of X, Region, Country". */
function placeName(lat, lon) {
  let best = null; let bestScore = -1; let near = null; let nearD = Infinity;
  for (const p of places) {
    if (Math.abs(p[3] - lat) > 3) continue;
    const d = km(lat, lon, p[3], p[4]);
    if (d < nearD) { nearD = d; near = p; }
    if (d <= 150) {
      const s = p[5] / (1 + (d / 60) ** 2);
      if (s > bestScore) { bestScore = s; best = p; }
    }
  }
  const p = best || near;
  if (!p) return `${lat.toFixed(1)}, ${lon.toFixed(1)}`;
  const d = km(p[3], p[4], lat, lon);
  const where = [p[0], p[1] && p[1] !== p[0] ? p[1] : '', p[2]].filter(Boolean).join(', ');
  return d < 30 ? `near ${where}` : `${Math.round(d / 10) * 10} km ${bearing(p[3], p[4], lat, lon)} of ${where}`;
}

/** Connected areas (8 neighbours, across the date line) of one hazard at LEVEL or more. */
function areas(bytes, grid, h, sigH, LEVEL) {
  const { nx, ny } = grid;
  const n = nx * ny;
  const plane = (k) => bytes.subarray(k * n, (k + 1) * n);
  const v = plane(h);
  const sig = sigH >= 0 ? plane(sigH) : null;
  const seen = new Uint8Array(n);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || v[i] < LEVEL || v[i] === 255) continue;
    const stack = [i]; seen[i] = 1;
    let max = 0; let at = i; let sigMax = 0; let cells = 0; let km2 = 0;
    while (stack.length) {
      const c = stack.pop();
      const r = (c / nx) | 0; const q = c % nx;
      const lat = grid.north - r * grid.step;
      cells++; km2 += 55.6 * 55.6 * Math.cos(lat * toRad);
      if (v[c] > max) { max = v[c]; at = c; }
      if (sig && sig[c] !== 255 && sig[c] > sigMax) sigMax = sig[c];
      for (let dr = -1; dr <= 1; dr++) for (let dq = -1; dq <= 1; dq++) {
        const rr = r + dr; if (rr < 0 || rr >= ny) continue;
        const qq = (q + dq + nx) % nx; const j = rr * nx + qq;
        if (!seen[j] && v[j] >= LEVEL && v[j] !== 255) { seen[j] = 1; stack.push(j); }
      }
    }
    const lat = grid.north - ((at / nx) | 0) * grid.step;
    const lon = grid.west + (at % nx) * grid.step;
    out.push({ max, sigMax, cells, km2, lat, lon });
  }
  return out.sort((a, b) => b.max - a.max || b.cells - a.cells);
}

const dayLabel = (date) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)))
  .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The day's map (stormycast-discord-map.py), or null when it cannot be drawn. */
const work = mkdtempSync(join(tmpdir(), 'stormycast-'));
function dayMap(gz, name, hazards) {
  const src = join(work, `${name}.bin.gz`);
  const png = join(work, `${name}.png`);
  writeFileSync(src, gz);
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const r = spawnSync(py, [join(here, 'stormycast-discord-map.py'), src, png, hazards.join(',')], { encoding: 'utf8', timeout: 240000 });
  if (r.status !== 0 || !existsSync(png)) {
    if (r.status !== 2) console.error(`Map for ${name} not drawn: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
    return null;
  }
  return { name: `${name}.png`, bytes: readFileSync(png) };
}

async function post(body, files = []) {
  const asBot = botToken && channel;
  if (dry || (!asBot && !hook)) { console.log(JSON.stringify(body, null, 1), files.map((f) => `${f.name} ${f.bytes.length} bytes`)); return; }
  const url = asBot ? `https://discord.com/api/v10/channels/${channel}/messages` : `${hook}?wait=true`;
  const headers = { 'User-Agent': 'DiscordBot (https://stormycast.pages.dev, 1)' };
  if (asBot) { headers.Authorization = `Bot ${botToken}`; delete body.username; }
  // Pictures go up with the message, each embed showing its own by attachment://name.
  body.attachments = files.map((f, id) => ({ id, filename: f.name }));
  const form = () => {
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify(body));
    files.forEach((f, id) => fd.append(`files[${id}]`, new Blob([f.bytes], { type: 'image/png' }), f.name));
    return fd;
  };
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { method: 'POST', headers, body: form() });
    if (r.ok) return;
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1000 * (Number(r.headers.get('retry-after')) || 2))); continue; }
    throw new Error(`Discord ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

async function main() {
  let latest = await get('latest.json', 'json');
  const run = runArg
    ? new Date(Date.UTC(+runArg.slice(0, 4), +runArg.slice(4, 6) - 1, +runArg.slice(6, 8), +runArg.slice(8, 10))).toISOString()
    : latest.run;
  // Just published: Pages can take a minute or two to serve it.
  for (let i = 0; runArg && i < 10 && !latest.days.some((d) => d.run === run); i++) {
    await new Promise((ok) => setTimeout(ok, 30000));
    latest = await get(`latest.json?t=${Date.now()}`, 'json');
  }
  const days = latest.days.filter((d) => d.run === run);
  if (!days.length) { console.log(`No days from run ${run}`); return; }
  const runName = `${run.slice(11, 13)}Z ${dayLabel(run.slice(0, 10).replace(/-/g, ''))}`;
  const embeds = [];
  const maps = new Map(); // embed index -> picture
  for (const [k, d] of days.entries()) {
    const gz = await get(d.file);
    const bytes = gunzipSync(gz);
    const idx = (id) => d.hazards.indexOf(id);
    const lines = [];
    for (const hz of HAZARDS) {
      const h = idx(hz.id);
      if (h < 0) continue;
      const found = areas(bytes, latest.grid, h, idx(hz.sig), hz.level);
      for (const a of found.slice(0, 15)) {
        const sig = a.sigMax >= SIG_LEVEL ? ` · ${SIG[hz.sig]} ${a.sigMax}%` : '';
        lines.push(`${hz.icon} **${hz.name} ${a.max}%**${sig} · ${placeName(a.lat, a.lon)}`);
      }
      if (found.length > 15) lines.push(`${hz.icon} …and ${found.length - 15} more ${hz.name.toLowerCase()} areas`);
    }
    if (!lines.length) continue;
    const map = noMaps ? null : dayMap(gz, `day${k + 1}-${d.date}`, d.hazards);
    if (map) maps.set(embeds.length, map);
    embeds.push({
      title: `Day ${k + 1} · ${dayLabel(d.date)}`,
      url: SITE,
      description: lines.join('\n').slice(0, 4000),
      color: 0x2aa7e8,
      ...(map ? { image: { url: `attachment://${map.name}` } } : {}),
    });
  }
  if (!embeds.length) { console.log(`Run ${runName}: nothing at the posting levels`); return; }
  // Discord allows 10 embeds and 6,000 characters a message.
  for (let i = 0; i < embeds.length; i += 4) {
    await post({
      username: 'Stormycast',
      content: i === 0 ? `**Stormycast ${runName} run** · tornado 5%+, hail 15%+, wind 30%+` : '',
      embeds: embeds.slice(i, i + 4),
      allowed_mentions: { parse: [] },
    }, [...maps].filter(([e]) => e >= i && e < i + 4).map(([, f]) => f));
  }
  console.log(`Run ${runName}: posted ${embeds.length} day(s)`);
}

// --strict (the test workflow) fails on an error; the forecast's own job never does.
main().catch((e) => { console.error(`Discord post failed: ${e.message}`); if (args.includes('--strict')) process.exitCode = 1; });
