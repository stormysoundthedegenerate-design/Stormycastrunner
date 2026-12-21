// Posts Stormycast's 00Z run to a Discord channel: one post for each risk area on days 1-5,
// with its map. A risk area is connected land with a tornado chance of 2%+, hail 5%+ or wind
// 5%+ (so nearby spots joined by lower chances count as one), posted when somewhere in it
// reaches tornado 5%, hail 15% or wind 30%.
//
//   STORMYCAST_BOT_TOKEN=… DISCORD_CHANNEL_ID=… node scripts/stormycast-discord.mjs [RUN]
//
// posts as the Stormycast bot (in the server, allowed to send messages, embed links and attach
// files there); DISCORD_WEBHOOK=https://discord.com/api/webhooks/… posts through a webhook.
// RUN (YYYYMMDDHH) is the run just published: only a 00Z run posts. Without one, the five live
// days from the newest run's first day (the test workflow). Reads what is live on the Pages
// branch. --dry prints instead, --out=DIR also saves each post's map and text there.
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.STORMYCAST_DATA || 'https://stormycast.nexradar.pages.dev';
const SITE = 'https://stormycast.pages.dev';
const SIG_LEVEL = 5; // % (significant severe shown beside an area from this)
const MAX_AREAS = 8; // a day, strongest first
const HAZARDS = [
  { id: 'tor', sig: 'sigtor', name: 'Tornado', icon: '🌪️', level: 5 },
  { id: 'hail', sig: 'sighail', name: 'Hail', icon: '🧊', level: 15 },
  { id: 'wind', sig: 'sigwind', name: 'Wind', icon: '💨', level: 30 },
];
const SIG = { sigtor: 'EF2+', sighail: '2 in+', sigwind: '65 kt+' };

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const noMaps = args.includes('--no-maps');
const outDir = args.find((a) => a.startsWith('--out='))?.slice(6);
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

/** The biggest place within 150 km of a point (else the nearest): { text: "120 km SW of X, Region, Country", town, country }. */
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
  if (!p) return { text: `${lat.toFixed(1)}, ${lon.toFixed(1)}`, country: '' };
  const d = km(p[3], p[4], lat, lon);
  const where = [p[0], p[1] && p[1] !== p[0] ? p[1] : '', p[2]].filter(Boolean).join(', ');
  return { text: d < 30 ? `near ${where}` : `${Math.round(d / 10) * 10} km ${bearing(p[3], p[4], lat, lon)} of ${where}`, town: p[0], country: p[2] };
}

// A risk area is connected land (8 neighbours, across the date line) with a tornado chance of
// 2%+, hail 5%+ or wind 5%+; posted when somewhere in it reaches a hazard's level.
const FLOOR = { tor: 2, hail: 5, wind: 5 };

function riskAreas(bytes, grid, hazards) {
  const { nx, ny } = grid;
  const n = nx * ny;
  const plane = (id) => { const k = hazards.indexOf(id); return k < 0 ? null : bytes.subarray(k * n, (k + 1) * n); };
  const P = Object.fromEntries(['tor', 'sigtor', 'hail', 'sighail', 'wind', 'sigwind'].map((id) => [id, plane(id)]));
  const val = (id, c) => { const v = P[id]?.[c]; return v == null || v === 255 ? 0 : v; };
  const inside = (c) => val('tor', c) >= FLOOR.tor || val('hail', c) >= FLOOR.hail || val('wind', c) >= FLOOR.wind;
  const seen = new Uint8Array(n);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || !inside(i)) continue;
    const stack = [i]; seen[i] = 1;
    const a = { max: {}, at: {}, r0: Infinity, r1: -Infinity, cols: new Set() };
    for (const id of Object.keys(P)) { a.max[id] = 0; a.at[id] = i; }
    while (stack.length) {
      const c = stack.pop();
      const r = (c / nx) | 0; const q = c % nx;
      if (r < a.r0) a.r0 = r; if (r > a.r1) a.r1 = r; a.cols.add(q);
      for (const id of Object.keys(P)) { const v = val(id, c); if (v > a.max[id]) { a.max[id] = v; a.at[id] = c; } }
      for (let dr = -1; dr <= 1; dr++) for (let dq = -1; dq <= 1; dq++) {
        const rr = r + dr; if (rr < 0 || rr >= ny) continue;
        const j = rr * nx + (q + dq + nx) % nx;
        if (!seen[j] && inside(j)) { seen[j] = 1; stack.push(j); }
      }
    }
    // How far past its level the strongest hazard goes; under 1 = not posted. Tornado leads ties.
    let lead = null; a.score = 0;
    for (const hz of HAZARDS) { const x = a.max[hz.id] / hz.level; if (x > a.score + 1e-9) { a.score = x; lead = hz.id; } }
    if (a.score < 1) continue;
    if (a.max.tor >= 5) lead = 'tor';
    const at = a.at[lead];
    a.lat = grid.north - ((at / nx) | 0) * grid.step;
    a.lon = grid.west + (at % nx) * grid.step;
    // Its box: rows, and columns from the widest empty gap (so an area across the date line is whole).
    const cols = [...a.cols].sort((x, y) => x - y);
    let gap = nx - cols.at(-1) + cols[0]; let c0 = cols[0]; let c1 = cols.at(-1);
    for (let k = 1; k < cols.length; k++) if (cols[k] - cols[k - 1] > gap) { gap = cols[k] - cols[k - 1]; c0 = cols[k]; c1 = cols[k - 1] + nx; }
    a.box = [grid.west + c0 * grid.step, grid.west + c1 * grid.step, grid.north - a.r1 * grid.step, grid.north - a.r0 * grid.step];
    delete a.cols;
    out.push(a);
  }
  return out.sort((x, y) => (y.max.tor >= 5) - (x.max.tor >= 5) || y.score - x.score);
}

const dayLabel = (date) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)))
  .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const runLabel = (iso) => `${iso.slice(11, 13)}Z ${dayLabel(iso.slice(0, 10).replace(/-/g, ''))}`;

const work = mkdtempSync(join(tmpdir(), 'stormycast-'));
/** An area's map (stormycast-discord-map.py), or null when it cannot be drawn. */
function areaMap(gz, name, spec) {
  const src = join(work, `${name}.bin.gz`);
  const png = join(work, `${name}.png`);
  const js = join(work, `${name}.json`);
  writeFileSync(src, gz);
  writeFileSync(js, JSON.stringify(spec));
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const r = spawnSync(py, [join(here, 'stormycast-discord-map.py'), src, png, js], { encoding: 'utf8', timeout: 240000 });
  if (r.status !== 0 || !existsSync(png)) {
    console.error(`Map for ${name} not drawn: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
    return null;
  }
  return { name: `${name}.png`, bytes: readFileSync(png) };
}

async function post(body, files = []) {
  const asBot = botToken && channel;
  if (dry || (!asBot && !hook)) { console.log(JSON.stringify(body.embeds[0].title), files.map((f) => `${f.name} ${f.bytes.length} bytes`)); return; }
  const url = asBot ? `https://discord.com/api/v10/channels/${channel}/messages` : `${hook}?wait=true`;
  const headers = { 'User-Agent': 'DiscordBot (https://stormycast.pages.dev, 1)' };
  if (asBot) { headers.Authorization = `Bot ${botToken}`; delete body.username; }
  // The picture goes up with the message, the embed showing it by attachment://name.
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
  if (runArg && runArg.slice(8) !== '00') { console.log(`Run ${runArg}: only the 00Z run posts`); return; }
  let latest = await get('latest.json', 'json');
  let days;
  if (runArg) {
    const run = new Date(Date.UTC(+runArg.slice(0, 4), +runArg.slice(4, 6) - 1, +runArg.slice(6, 8))).toISOString();
    // Just published: Pages can take a minute or two to serve it.
    for (let i = 0; i < 10 && !latest.days.some((d) => d.run === run); i++) {
      await new Promise((ok) => setTimeout(ok, 30000));
      latest = await get(`latest.json?t=${Date.now()}`, 'json');
    }
    days = latest.days.filter((d) => d.run === run);
  } else {
    // A test: what is live now for the five days from the newest run's first day.
    const from = latest.days.filter((d) => d.run === latest.run).map((d) => d.date).sort()[0];
    days = latest.days.filter((d) => d.date >= from).slice(0, 5);
  }
  if (!days.length) { console.log('No days to post'); return; }
  let posted = 0;
  for (const [k, d] of days.entries()) {
    const gz = await get(d.file);
    const bytes = gunzipSync(gz);
    const found = riskAreas(bytes, latest.grid, d.hazards);
    for (const [j, a] of found.slice(0, MAX_AREAS).entries()) {
      const where = placeName(a.lat, a.lon);
      const part = (hz) => {
        const v = a.max[hz.id];
        if (v < FLOOR[hz.id]) return '';
        const sig = a.max[hz.sig] >= SIG_LEVEL ? ` (${SIG[hz.sig]} ${a.max[hz.sig]}%)` : '';
        const txt = `${hz.icon} ${hz.name} ${v}%${sig}`;
        return v >= hz.level ? `**${txt}**` : txt;
      };
      const panels = HAZARDS.filter((hz) => hz.id === 'tor' || a.max[hz.id] >= hz.level).map((hz) => hz.id);
      const title = `Day ${k + 1} · ${dayLabel(d.date)} · ${where.country || where.text}`;
      const what = panels.length === 1 ? 'Tornado' : panels.map((id) => HAZARDS.find((hz) => hz.id === id).name).join(', ');
      const [w, e, s, n] = a.box;
      const pad = 6;
      const near = places.filter((p) => p[3] > s - pad && p[3] < n + pad && ((p[4] - w + 540) % 360) - 180 > -pad && ((p[4] - w + 540) % 360) - 180 < e - w + pad)
        .sort((x, y) => y[5] - x[5]).slice(0, 400).map((p) => [p[0], p[3], p[4] + Math.round((w - p[4]) / 360) * 360 * (Math.abs(p[4] - w) > 180 ? 1 : 0), p[5]]);
      const map = noMaps ? null : areaMap(gz, `day${k + 1}-${d.date}-area${j + 1}`, {
        hazards: d.hazards, box: a.box, panels, places: near,
        title: `Stormycast · ${what} · Day ${k + 1} · ${dayLabel(d.date)}`,
        foot: `${runLabel(d.run)} run · Chance within 25 mi · Experimental, not an official forecast · stormycast.pages.dev`,
      });
      const body = {
        username: 'Stormycast',
        embeds: [{
          title,
          url: SITE,
          description: `${where.text}\n${HAZARDS.map(part).filter(Boolean).join(' · ')}`,
          color: a.max.tor >= 5 ? 0x16a316 : a.max.hail >= 15 || a.max.wind >= 30 ? 0xe6b800 : 0x2aa7e8,
          footer: { text: `Stormycast ${runLabel(d.run)} run · area ${j + 1} of ${Math.min(found.length, MAX_AREAS)} that day` },
          ...(map ? { image: { url: `attachment://${map.name}` } } : {}),
        }],
        allowed_mentions: { parse: [] },
      };
      if (outDir && map) { writeFileSync(join(outDir, map.name), map.bytes); writeFileSync(join(outDir, map.name.replace('.png', '.json')), JSON.stringify(body.embeds[0])); }
      await post(body, map ? [map] : []);
      posted++;
    }
  }
  console.log(`Posted ${posted} area(s) over ${days.length} day(s)`);
}

// --strict (the test workflow) fails on an error; the forecast's own job never does.
main().catch((e) => { console.error(`Discord post failed: ${e.message}`); if (args.includes('--strict')) process.exitCode = 1; });
