# Draws one Stormycast day for the Discord post: a row for each region with an area at the
# posting levels (tornado 5%, hail 15%, wind 30%) (at most four, busiest first), tornado, hail and wind side by side, each region zoomed
# on its own areas; significant severe 5%+ hatched.
#   python3 scripts/stormycast-discord-map.py DAY.bin.gz OUT.png tor,sigtor,hail,...
# Exits 2 when there is nothing to draw. Needs numpy, matplotlib and cartopy.
import gzip, sys, warnings, numpy as np, matplotlib
warnings.filterwarnings('ignore')
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import cartopy.crs as ccrs, cartopy.feature as cf
b = np.frombuffer(gzip.open(sys.argv[1]).read(), np.uint8)
nx, ny = 720, 361
H = sys.argv[3].split(',') if len(sys.argv) > 3 else ['tor','sigtor','hail','sighail','wind','sigwind','thunder']
g = {h: b[i*nx*ny:(i+1)*nx*ny].reshape(ny, nx).astype(float) for i, h in enumerate(H)}
for v in g.values(): v[v == 255] = np.nan
lat = 90 - np.arange(ny) * 0.5; lon = -180 + np.arange(nx) * 0.5
LON, LAT = np.meshgrid(lon, lat)
REG = [('North America', -130, -60, 15, 56), ('South America', -85, -32, -57, 14), ('Europe', -13, 45, 34, 66),
       ('Middle East and North Africa', -18, 63, 12, 42), ('Southern Africa', 8, 52, -36, 0), ('Central Africa', -18, 52, -6, 14),
       ('South Asia', 60, 100, 0, 38), ('East Asia', 95, 150, 18, 52), ('Southeast Asia', 90, 155, -11, 18),
       ('Australia', 110, 156, -45, -9), ('New Zealand', 164, 180, -48, -33)]
# The posting levels: tornado 5%, hail 15%, wind 30%.
active = (np.nan_to_num(g['tor']) >= 5) | (np.nan_to_num(g['hail']) >= 15) | (np.nan_to_num(g['wind']) >= 30)
rows = []
for name, w, e, s, n in REG:
    m = active & (LON >= w) & (LON <= e) & (LAT >= s) & (LAT <= n)
    if m.sum() < 1: continue
    lo, la = LON[m], LAT[m]
    x0, x1, y0, y1 = lo.min() - 7, lo.max() + 7, la.min() - 5, la.max() + 5
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2; wd = max(x1 - x0, 24); ht = max(y1 - y0, wd / 1.45); wd = max(wd, ht * 1.45)
    rows.append((name, [cx - wd / 2, cx + wd / 2, cy - ht / 2, cy + ht / 2], int(m.sum())))
rows.sort(key=lambda r: -r[2]); rows = rows[:4]
if not rows: sys.exit(2)
SPEC = [('tor', 'sigtor', 'Tornado', [2,5,10,15,30,45,60,101], ['#008b00','#8b4726','#ffc800','#ff0000','#ff00ff','#912cee','#104e8b']),
        ('hail', 'sighail', 'Hail', [5,15,30,45,60,101], ['#8b4726','#ffc800','#ff0000','#ff00ff','#912cee']),
        ('wind', 'sigwind', 'Wind', [5,15,30,45,60,101], ['#8b4726','#ffc800','#ff0000','#ff00ff','#912cee'])]
fig, axs = plt.subplots(len(rows), 3, figsize=(13, 3.15 * len(rows) + 0.9), subplot_kw={'projection': ccrs.PlateCarree()}, squeeze=False)
fig.patch.set_facecolor('#2b2d31')
for r, (name, ext, _) in enumerate(rows):
    for c, (h, s, hname, lev, col) in enumerate(SPEC):
        ax = axs[r][c]
        ax.set_extent(ext, ccrs.PlateCarree())
        ax.set_facecolor('#1b2a36')
        ax.add_feature(cf.LAND.with_scale('50m'), facecolor='#e9e6df', zorder=0)
        ax.add_feature(cf.COASTLINE.with_scale('50m'), linewidth=0.5, edgecolor='#555', zorder=3)
        ax.add_feature(cf.BORDERS.with_scale('50m'), linewidth=0.35, edgecolor='#888', zorder=3)
        ax.contourf(lon, lat, g[h], levels=lev, colors=col, alpha=0.78, transform=ccrs.PlateCarree(), zorder=2)
        sg = g[s]
        if np.nanmax(np.where((LON >= ext[0]) & (LON <= ext[1]) & (LAT >= ext[2]) & (LAT <= ext[3]), sg, np.nan)) >= 5:
            ax.contourf(lon, lat, sg, levels=[5, 101], colors='none', hatches=['////'], transform=ccrs.PlateCarree(), zorder=2)
        box = np.where((LON >= ext[0]) & (LON <= ext[1]) & (LAT >= ext[2]) & (LAT <= ext[3]), g[h], np.nan)
        mx = int(np.nanmax(box))
        ax.set_title(f'{hname} {mx}%' if c else f'{name}\n{hname} {mx}%', color='white', fontsize=11, loc='left', fontweight='bold')
h1 = [plt.Rectangle((0,0),1,1,fc=c,alpha=.78) for c in SPEC[0][4]]
fig.legend(h1, ['2%','5%','10%','15%','30%','45%','60%'], title='Tornado', title_fontsize=9, loc='lower left', ncol=7, fontsize=9, frameon=False, labelcolor='white', bbox_to_anchor=(0.0, 0.0)).get_title().set_color('white')
h2 = [plt.Rectangle((0,0),1,1,fc=c,alpha=.78) for c in SPEC[1][4]]
fig.legend(h2, ['5%','15%','30%','45%','60%'], title='Hail and wind', title_fontsize=9, loc='lower center', ncol=5, fontsize=9, frameon=False, labelcolor='white', bbox_to_anchor=(0.62, 0.0)).get_title().set_color('white')
fig.text(0.99, 0.012, 'Hatched: significant severe 5%+', color='#b5bac1', fontsize=9, ha='right')
plt.tight_layout(rect=[0, 0.06, 1, 1])
fig.savefig(sys.argv[2], dpi=85, facecolor=fig.get_facecolor())
