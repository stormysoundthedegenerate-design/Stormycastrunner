# Draws one Stormycast risk area for its Discord post, in the site's look: a dark map with
# city names, cropped to the area's whole outline, tornado always and hail or wind beside it
# when they reach their posting level (15%, 30%); significant severe 5%+ hatched.
#   python3 scripts/stormycast-discord-map.py DAY.bin.gz OUT.png AREA.json
# AREA.json: {"hazards": [...], "box": [w, e, s, n], "panels": ["tor", ...], "title": "...",
#             "foot": "...", "places": [[name, lat, lon, population], ...]}
# Needs numpy, matplotlib and cartopy (scipy for smoother outlines if it is there).
import gzip, json, sys, warnings
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import cartopy.crs as ccrs
import cartopy.feature as cf
warnings.filterwarnings('ignore')

src, out, spec = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3], encoding='utf-8'))
nx, ny = 720, 361
raw = np.frombuffer(gzip.open(src).read(), np.uint8)
H = spec['hazards']
grid = {h: raw[i * nx * ny:(i + 1) * nx * ny].reshape(ny, nx).astype(float) for i, h in enumerate(H)}
for v in grid.values():
    v[v == 255] = 0
lat = 90 - np.arange(ny) * 0.5
lon = -180 + np.arange(nx) * 0.5

# The site's colours.
LEVELS = {
    'tor': ([1, 2, 5, 10, 15, 30, 45, 60, 101], ['#8a8d93', '#16a316', '#8b4a2b', '#e6b800', '#e8231d', '#e626e6', '#8f3ff0', '#1f5fbf']),
    'hail': ([1, 5, 15, 30, 45, 60, 101], ['#8a8d93', '#8b4a2b', '#e6b800', '#e8231d', '#e626e6', '#8f3ff0']),
    'wind': ([1, 5, 15, 30, 45, 60, 101], ['#8a8d93', '#8b4a2b', '#e6b800', '#e8231d', '#e626e6', '#8f3ff0']),
}
NAMES = {'tor': 'Tornado', 'hail': 'Hail', 'wind': 'Wind'}
SIG = {'tor': 'sigtor', 'hail': 'sighail', 'wind': 'sigwind'}

w, e, s, n = spec['box']
# A margin, then the box widened to the panel's shape.
pad = max(e - w, n - s) * 0.12 + 1.5
w, e, s, n = w - pad, e + pad, max(s - pad, -85), min(n + pad, 85)
panels = spec['panels']
aspect = 1.7 if len(panels) == 1 else 1.1
mid = (s + n) / 2
kx = np.cos(np.radians(mid))
if (e - w) * kx / (n - s) < aspect:
    half = (n - s) * aspect / kx / 2; c = (w + e) / 2; w, e = c - half, c + half
else:
    half = (e - w) * kx / aspect / 2; c = (s + n) / 2; s, n = max(c - half, -85), min(c + half, 85)

# Window of the grid around the box, smoothed up so outlines are curves, not 0.5° steps.
def window(v):
    j0, j1 = max(int((90 - n) / 0.5) - 3, 0), min(int((90 - s) / 0.5) + 4, ny)
    lo = np.arange(int(np.floor(w / 0.5)) - 3, int(np.ceil(e / 0.5)) + 4)
    cols = (lo + 360) % nx
    sub, la, ln = v[j0:j1][:, cols], lat[j0:j1], lo * 0.5
    # Four times finer by straight-line steps between cells, then a light blur.
    f = 4
    la2, ln2 = np.linspace(la[0], la[-1], (len(la) - 1) * f + 1), np.linspace(ln[0], ln[-1], (len(ln) - 1) * f + 1)
    rows = np.array([np.interp(ln2, ln, r) for r in sub])
    fine = np.array([np.interp(la2[::-1], la[::-1], c[::-1])[::-1] for c in rows.T]).T
    k = np.array([1, 4, 6, 4, 1], float); k /= k.sum()
    for axis in (0, 1):
        fine = np.apply_along_axis(lambda x: np.convolve(np.pad(x, 2, mode='edge'), k, mode='valid'), axis, fine)
    return fine, la2, ln2

wpx = 7.2 if len(panels) == 1 else 4.4
hpx = wpx / aspect
TOP, BOT = 0.95 if len(panels) > 1 else 0.75, 0.8  # inches: title and run line above, keys below
W, Hh = wpx * len(panels) + 0.3, hpx + TOP + BOT
fig, axs = plt.subplots(1, len(panels), figsize=(W, Hh),
                        subplot_kw={'projection': ccrs.PlateCarree()}, squeeze=False)
fig.patch.set_facecolor('#0b2236')
states = cf.NaturalEarthFeature('cultural', 'admin_1_states_provinces_lakes', '50m', facecolor='none')
places = sorted(spec.get('places', []), key=lambda p: -p[3])
for ax, h in zip(axs[0], panels):
    ax.set_extent([w, e, s, n], ccrs.PlateCarree())
    ax.set_facecolor('#1f2125')
    ax.add_feature(cf.LAND.with_scale('50m'), facecolor='#3b3c40', zorder=0)
    ax.add_feature(cf.LAKES.with_scale('50m'), facecolor='#1f2125', zorder=0)
    v, la, ln = window(grid[h])
    lev, col = LEVELS[h]
    ax.contourf(ln, la, v, levels=lev, colors=col, alpha=0.62, transform=ccrs.PlateCarree(), zorder=2)
    ax.contour(ln, la, v, levels=lev[:-1], colors=col, linewidths=1.0, transform=ccrs.PlateCarree(), zorder=2)
    sg = SIG[h]
    if sg in grid and grid[sg].max() >= 5:
        sv, sla, sln = window(grid[sg])
        ax.contourf(sln, sla, sv, levels=[5, 101], colors='none', hatches=['////'], transform=ccrs.PlateCarree(), zorder=2)
    ax.add_feature(states, edgecolor='#6d7078', linewidth=0.35, zorder=3)
    ax.add_feature(cf.BORDERS.with_scale('50m'), edgecolor='#9a9da5', linewidth=0.6, zorder=3)
    ax.add_feature(cf.COASTLINE.with_scale('50m'), edgecolor='#8a8d95', linewidth=0.5, zorder=3)
    # City names, biggest first, skipping any that would crowd an earlier one.
    taken, room = [], (e - w) / (7 if len(panels) == 1 else 4.5)
    for name, plat, plon, pop in places:
        if not (w < plon < e and s < plat < n):
            continue
        if any(abs(plon - x) < room and abs(plat - y) < room * 0.35 for x, y in taken):
            continue
        taken.append((plon, plat))
        ax.text(plon, plat, name, color='#e8eaee', fontsize=8.5 if len(panels) == 1 else 7.5, ha='center', va='center',
                transform=ccrs.PlateCarree(), zorder=4)
        if len(taken) >= (26 if len(panels) == 1 else 14):
            break
    if len(panels) > 1:
        ax.set_title(NAMES[h], color='white', fontsize=11, fontweight='bold', loc='left', pad=3)
    for sp in ax.spines.values():
        sp.set_edgecolor('#2a5d82')

# Key along the bottom: the tornado scale, and the hail/wind one when those panels are shown.
bw, gap = 0.42 / W, 0.05 / W  # swatch width and gap, as figure fractions
def key(levels, colours, x0, label):
    fig.text(x0, 0.5 / Hh, label, color='#b9c7d3', fontsize=8.5)
    for k, (lv, cl) in enumerate(zip(levels[:-1], colours)):
        x = x0 + k * (bw + gap)
        fig.patches.append(Rectangle((x, 0.28 / Hh), bw, 0.17 / Hh, transform=fig.transFigure, facecolor=cl, alpha=.8, edgecolor='#e8eaee', lw=.4))
        fig.text(x + bw / 2, 0.1 / Hh, f'{lv}%', color='#e8eaee', fontsize=8, ha='center')
    return x0 + len(colours) * (bw + gap)
end = key(*LEVELS['tor'], 0.15 / W, 'Tornado')
if any(p != 'tor' for p in panels):
    key(*LEVELS['hail'], end + 0.3 / W, 'Hail and wind')
fig.text(0.15 / W, 1 - 0.12 / Hh, spec.get('title', ''), color='white', fontsize=13, fontweight='bold', va='top')
fig.text(0.15 / W, 1 - 0.42 / Hh, spec.get('foot', ''), color='#9fb2c2', fontsize=8, va='top')
plt.subplots_adjust(left=0.15 / W, right=1 - 0.15 / W, top=1 - TOP / Hh, bottom=BOT / Hh, wspace=0.03)
fig.savefig(out, dpi=100, facecolor=fig.get_facecolor())
