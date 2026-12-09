// "Practically perfect" hindcasts (Brooks et al. 1998; Hitchens, Brooks & Kay 2013, Weather and
// Forecasting 28, 1146-1159): the outlook a forecaster who knew where a day's storm reports would
// fall would have drawn. Each kind of report is put on an 80 km grid (a cell with any report is
// 1, every other 0) and the grid smoothed with a Gaussian 1.5 cells (120 km) wide; the result,
// read as a probability, is what SPC's outlooks are measured against. Made here from SPC's
// preliminary reports, on an 80 km grid of our own (Lambert conformal, as NCEP's grid 211 is),
// read out on a quarter-degree lattice so its areas come out as smooth as an outlook's.
//
// Shared by Nexradar's archive (the day's areas on the map) and Stormycast's verification page
// and scoring (scripts/stormycast-score.mjs: practically perfect scored as a forecast, the most
// any forecast drawn this way could have scored).

import { latticeAreas } from './contour-areas.mjs';

export const PP_CELL_KM = 80;
export const PP_SIGMA_KM = 120;
export const PP_BOX = { west: -130, south: 20, east: -60, north: 55 };
export const PP_STEP = 0.25;

const SPC_TOR = [[2, '#008b00'], [5, '#8b4726'], [10, '#ffc800'], [15, '#ff0000'], [30, '#ff00ff'], [45, '#912cee'], [60, '#104e8b']];
const SPC_SVR = [[5, '#8b4726'], [15, '#ffc800'], [30, '#ff0000'], [45, '#ff00ff'], [60, '#912cee']];
const SPC_SIG = [[2, '#8b4726'], [5, '#ffc800'], [10, '#000000']];

/** The hazards, each with SPC's levels and colours; the significant ones (`sig`) also as SPC hatches them, at 10%. */
export const PP_HAZARDS = [
  { id: 'tor', label: 'Tornado', name: 'tornado', levels: SPC_TOR, sig: 'sigtor' },
  { id: 'hail', label: 'Hail', name: 'hail', levels: SPC_SVR, sig: 'sighail' },
  { id: 'wind', label: 'Wind', name: 'wind', levels: SPC_SVR, sig: 'sigwind' },
  { id: 'sigtor', label: 'EF2+ tornado', name: 'EF2+ tornado', levels: SPC_SIG },
  { id: 'sighail', label: '2 in+ hail', name: '2 in+ hail', levels: SPC_SIG },
  { id: 'sigwind', label: '65 kt+ wind', name: '65 kt+ wind', levels: SPC_SIG },
];

/**
 * A day's reports split by hazard. `rows`: [{ kind: 'tornado'|'tor'|'hail'|'wind', lat, lon,
 * mag }], mag as SPC gives it: a tornado's rating ('EF2', '2'), hail in inches or hundredths
 * (175 or 1.75), wind in mph. Unrated tornadoes and unmeasured wind count only as reports of
 * their kind.
 */
export function ppReports(rows) {
  const out = { tor: [], sigtor: [], hail: [], sighail: [], wind: [], sigwind: [] };
  for (const r of rows) {
    const lat = +r.lat;
    const lon = +r.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const k = r.kind === 'tornado' || r.kind === 'torn' ? 'tor' : r.kind;
    const m = String(r.mag ?? '').replace(/[^\d.]/g, '');
    const v = m === '' ? NaN : +m;
    if (k === 'tor') {
      out.tor.push([lat, lon]);
      if (v >= 2 && v <= 5) out.sigtor.push([lat, lon]);
    } else if (k === 'hail') {
      const inches = v > 10 ? v / 100 : v;
      if (Number.isFinite(inches) && inches < 1) continue;
      out.hail.push([lat, lon]);
      if (inches >= 2) out.sighail.push([lat, lon]);
    } else if (k === 'wind') {
      out.wind.push([lat, lon]);
      if (v >= 75) out.sigwind.push([lat, lon]);
    }
  }
  return out;
}

// Lambert conformal on a sphere, standard parallel 25 N, centred on 95 W (as grid 211): km.
const R = 6371.2;
const RAD = Math.PI / 180;
const N = Math.sin(25 * RAD);
const F = (Math.cos(25 * RAD) * Math.tan(Math.PI / 4 + 12.5 * RAD) ** N) / N;
const RHO0 = (R * F) / Math.tan(Math.PI / 4 + 25 * RAD / 2) ** N;
function lcc(lat, lon) {
  const rho = (R * F) / Math.tan(Math.PI / 4 + (lat * RAD) / 2) ** N;
  const th = N * (lon + 95) * RAD;
  return [rho * Math.sin(th), RHO0 - rho * Math.cos(th)];
}

/** The 80 km cells holding at least one report, as their centres (km on the Lambert plane). */
function cellsOf(points) {
  const seen = new Map();
  for (const [lat, lon] of points) {
    const [x, y] = lcc(lat, lon);
    const i = Math.floor(x / PP_CELL_KM);
    const j = Math.floor(y / PP_CELL_KM);
    seen.set(`${i},${j}`, [(i + 0.5) * PP_CELL_KM, (j + 0.5) * PP_CELL_KM]);
  }
  return [...seen.values()];
}

/** A maker of the practically perfect chance (0-1) at any place, for one hazard's reports. */
export function ppAt(points) {
  const cells = cellsOf(points);
  const s2 = 2 * (PP_SIGMA_KM / PP_CELL_KM) ** 2;
  const k = 1 / (Math.PI * s2); // 1 / (2 pi sigma^2), sigma in cells
  const far = (5 * PP_SIGMA_KM) ** 2;
  return (lat, lon) => {
    const [x, y] = lcc(lat, lon);
    let p = 0;
    for (const [cx, cy] of cells) {
      const d2 = (x - cx) ** 2 + (y - cy) ** 2;
      if (d2 < far) p += k * Math.exp(-d2 / (PP_CELL_KM * PP_CELL_KM) / s2);
    }
    return Math.min(1, p);
  };
}

/** The practically perfect chance (percent) on the quarter-degree lattice, south row first. */
export function ppField(points, box = PP_BOX, step = PP_STEP) {
  const nx = Math.round((box.east - box.west) / step) + 1;
  const ny = Math.round((box.north - box.south) / step) + 1;
  const z = new Float32Array(nx * ny);
  if (points.length) {
    const at = ppAt(points);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z[j * nx + i] = 100 * at(box.south + j * step, box.west + i * step);
  }
  return { z, nx, ny, box, step };
}

/**
 * A hazard's practically perfect areas as GeoJSON features, each level's colour in `fill` and
 * `stroke` (SPC's), and, for tornado, hail and wind, its significant kind's 10% area as a
 * feature with `sig: true` (SPC hatches those).
 */
export function ppAreas(reports, hazardId) {
  const hz = PP_HAZARDS.find((h) => h.id === hazardId) || PP_HAZARDS[0];
  const out = [];
  const add = (h, sig) => {
    const { z, nx, ny, box, step } = ppField(reports[h.id] || []);
    const levels = sig ? [[10, '#000000']] : h.levels;
    for (const [L, colour, polys] of latticeAreas(z, nx, ny, levels, box, step, 2, { round: 3 })) {
      if (!polys.length) continue;
      out.push({
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: polys },
        properties: { level: L, label: `${L}%`, detail: `${L}% ${h.name}, practically perfect`, fill: colour, stroke: colour, sig: !!sig, kind: h.id },
      });
    }
  };
  add(hz, false);
  if (hz.sig) add(PP_HAZARDS.find((h) => h.id === hz.sig), true);
  return out;
}

export const PP_CREDIT = 'Practically perfect from SPC storm reports (NOAA), after Hitchens, Brooks & Kay (2013)';
