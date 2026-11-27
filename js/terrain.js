// Capas de relieve dibujadas a partir del MDE depurado (ver dem.js):
// hipsometría, curvas de nivel e inundación. No se descargan teselas propias:
// cada tesela de pantalla se calcula interpolando la grilla del modelo.

import { dem, initDEM } from './dem.js';

export const HYPSO_STOPS = [
  [0.00, [38, 115, 77]],
  [0.25, [120, 178, 90]],
  [0.50, [230, 220, 130]],
  [0.75, [214, 150, 80]],
  [1.00, [140, 80, 50]],
];
const HYPSO_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < HYPSO_STOPS.length - 2 && t > HYPSO_STOPS[k + 1][0]) k++;
    const [t0, c0] = HYPSO_STOPS[k], [t1, c1] = HYPSO_STOPS[k + 1];
    const f = (t - t0) / (t1 - t0);
    for (let j = 0; j < 3; j++) lut[i * 3 + j] = c0[j] + (c1[j] - c0[j]) * f;
  }
  return lut;
})();

function tileElevation(coords) {
  const e = new Float32Array(256 * 256).fill(NaN);
  const idx = new Int32Array(256 * 256).fill(-1);
  const water = new Uint8Array(256 * 256);
  const m = dem.meta, W = dem.w, H = dem.h, arr = dem.elev;
  const n = 256 * 2 ** coords.z;
  // Longitud por columna y latitud por fila (Web Mercator).
  const fxs = new Float64Array(256);
  for (let px = 0; px < 256; px++) {
    const lng = ((coords.x * 256 + px + 0.5) / n) * 360 - 180;
    fxs[px] = (lng - m.west) / m.dx - 0.5;
  }
  for (let py = 0; py < 256; py++) {
    const yy = (coords.y * 256 + py + 0.5) / n;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * yy))) * 180) / Math.PI;
    const fy = (m.north - lat) / m.dy - 0.5;
    if (fy < 0 || fy > H - 1) continue;
    const y0 = Math.floor(fy), y1 = Math.min(y0 + 1, H - 1), ty = fy - y0, yr = Math.round(fy);
    for (let px = 0; px < 256; px++) {
      const fx = fxs[px];
      if (fx < 0 || fx > W - 1) continue;
      const x0 = Math.floor(fx), x1 = Math.min(x0 + 1, W - 1), tx = fx - x0;
      const i = py * 256 + px;
      e[i] = (arr[y0 * W + x0] * (1 - tx) + arr[y0 * W + x1] * tx) * (1 - ty)
        + (arr[y1 * W + x0] * (1 - tx) + arr[y1 * W + x1] * tx) * ty;
      const c = yr * W + Math.round(fx);
      idx[i] = c;
      water[i] = dem.water[c];
    }
  }
  return { e, idx, water };
}

const renderers = {
  hypso(t, out, o) {
    const span = Math.max(0.1, o.min === o.max ? 1 : o.max - o.min);
    for (let i = 0; i < t.e.length; i++) {
      const v = t.e[i];
      if (!Number.isFinite(v)) continue;
      if (t.water[i]) {
        out[i * 4] = 150; out[i * 4 + 1] = 190; out[i * 4 + 2] = 225; out[i * 4 + 3] = 255;
        continue;
      }
      const k = Math.round(Math.min(1, Math.max(0, (v - o.min) / span)) * 255) * 3;
      out[i * 4] = HYPSO_LUT[k]; out[i * 4 + 1] = HYPSO_LUT[k + 1]; out[i * 4 + 2] = HYPSO_LUT[k + 2];
      out[i * 4 + 3] = 255;
    }
  },
  contours(t, out, o) {
    const step = o.interval, major = step * 5, e = t.e;
    for (let y = 0; y < 255; y++) {
      for (let x = 0; x < 255; x++) {
        const i = y * 256 + x;
        const a = e[i], r = e[i + 1], b = e[i + 256];
        if (!Number.isFinite(a) || !Number.isFinite(r) || !Number.isFinite(b)) continue;
        if (t.water[i] || t.water[i + 1] || t.water[i + 256]) continue;
        const la = Math.floor(a / step);
        const crossR = la !== Math.floor(r / step), crossB = la !== Math.floor(b / step);
        if (!crossR && !crossB) continue;
        const lvl = Math.floor(Math.max(a, crossR ? r : a, crossB ? b : a) / step) * step;
        const isMajor = Math.abs(lvl / major - Math.round(lvl / major)) < 1e-6;
        out[i * 4] = 110; out[i * 4 + 1] = 60; out[i * 4 + 2] = 20;
        out[i * 4 + 3] = isMajor ? 255 : 160;
      }
    }
  },
  flood(t, out, o) {
    const surf = o.flood?.surface;
    if (!surf) return;
    for (let i = 0; i < t.e.length; i++) {
      const c = t.idx[i];
      if (c < 0) continue;
      const level = surf[c];
      if (!(level > 0)) continue;
      const depth = level - t.e[i];
      if (!(depth > 0)) continue;
      const f = Math.min(1, depth / 3);
      out[i * 4] = 70 - 50 * f; out[i * 4 + 1] = 150 - 90 * f; out[i * 4 + 2] = 235 - 60 * f;
      out[i * 4 + 3] = 150 + 90 * f;
    }
  },
};

/** mode: 'hypso' | 'contours' | 'flood'. setParams() redibuja sin recalcular la grilla. */
export const TerrainLayer = L.GridLayer.extend({
  options: {
    mode: 'hypso', min: 8, max: 25, interval: 1, flood: null,
    tileSize: 256, opacity: 0.6, minZoom: 9, maxZoom: 20,
    attribution: 'Terreno: <a href="https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model">Copernicus DEM GLO-30</a> © DLR, Airbus (procesado)',
  },
  createTile(coords, done) {
    const tile = L.DomUtil.create('canvas', 'leaflet-tile');
    tile.width = tile.height = 256;
    initDEM().then(() => {
      tile._coords = coords;
      this._draw(tile);
      done(null, tile);
    }).catch((err) => done(err, tile));
    return tile;
  },
  setParams(params) {
    L.setOptions(this, params);
    for (const key in this._tiles) {
      const el = this._tiles[key].el;
      if (el._coords) this._draw(el);
    }
  },
  _draw(tile) {
    if (!tile._data || tile._version !== dem.version) {
      tile._data = tileElevation(tile._coords);
      tile._version = dem.version;
    }
    const ctx = tile.getContext('2d');
    const img = ctx.createImageData(256, 256);
    renderers[this.options.mode](tile._data, img.data, this.options);
    ctx.putImageData(img, 0, 0);
  },
});
