// Modelo digital de elevación (MDE) depurado para Santa Fe y alrededores.
//
// Fuente: teselas "Terrarium" (AWS Open Data / Mapzen), derivadas de SRTM.
// Los datos crudos tienen problemas conocidos:
//   * valores imposibles (picos de -138 m o +48 m en la zona),
//   * alturas redondeadas al metro (generan escalones falsos),
//   * es un modelo de SUPERFICIE: edificios y arboledas suman varios metros.
// Por eso se arma una grilla única de toda la zona (sin cortes entre teselas) y se depura:
//   1. descarta valores fuera del rango plausible para la zona,
//   2. descarta picos que se apartan más de 3 m de la mediana local,
//   3. rellena los huecos con los vecinos,
//   4. suaviza (filtro de mediana + desenfoque gaussiano aproximado).
// Todas las capas (cotas, curvas, hipsometría, inundación) usan esta misma grilla.

const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const Z = 13; // ~16 m por celda en Santa Fe; SRTM tiene ~30 m de resolución real
export const MODEL_BBOX = { south: -31.80, west: -60.85, north: -31.48, east: -60.55 };
const VALID_MIN = 3;   // m IGN; nada en la zona está por debajo
const VALID_MAX = 45;  // m IGN; nada en la zona está por encima
const SPIKE = 3;       // m de diferencia con la mediana local para considerar "pico"
// Espejos de agua: SRTM se tomó en feb. 2000 y registra la superficie del agua (≈8 m en la
// Setúbal) con escalones artificiales. Las celdas por debajo de esta cota se tratan como agua
// permanente: no se dibujan curvas ni hipsometría sobre ellas.
export const WATER_MAX = 9.0;

export const SMOOTHING = {
  bajo: { radius: 1, passes: 2, label: 'Bajo (~50 m)' },
  medio: { radius: 2, passes: 3, label: 'Medio (~100 m)' },
  alto: { radius: 3, passes: 3, label: 'Alto (~150 m)' },
};

export const dem = {
  z: Z, ox: 0, oy: 0, w: 0, h: 0,
  base: null,  // depurado sin suavizar
  water: null, // 1 = espejo de agua permanente
  elev: null,  // depurado y suavizado (lo que usan todas las capas)
  smoothing: 'medio',
  stats: null,
  ready: null,
  version: 0,  // cambia cada vez que se recalcula `elev`
};

export const project = (latlng, z = Z) => L.CRS.EPSG3857.latLngToPoint(L.latLng(latlng), z);
export const unproject = (x, y, z = Z) => L.CRS.EPSG3857.pointToLatLng(L.point(x, y), z);

function loadTile(x, y) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      resolve(ctx.getImageData(0, 0, 256, 256).data);
    };
    img.onerror = () => reject(new Error(`No se pudo descargar la tesela de elevación ${Z}/${x}/${y}`));
    img.src = L.Util.template(TERRARIUM_URL, { z: Z, x, y });
  });
}

export function initDEM() {
  if (dem.ready) return dem.ready;
  dem.ready = (async () => {
    const nw = project([MODEL_BBOX.north, MODEL_BBOX.west]);
    const se = project([MODEL_BBOX.south, MODEL_BBOX.east]);
    const tx0 = Math.floor(nw.x / 256), ty0 = Math.floor(nw.y / 256);
    const tx1 = Math.floor(se.x / 256), ty1 = Math.floor(se.y / 256);
    const w = (tx1 - tx0 + 1) * 256, h = (ty1 - ty0 + 1) * 256;
    const raw = new Float32Array(w * h);
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        jobs.push(loadTile(tx, ty).then((d) => {
          const offX = (tx - tx0) * 256, offY = (ty - ty0) * 256;
          for (let py = 0; py < 256; py++) {
            for (let px = 0; px < 256; px++) {
              const k = (py * 256 + px) * 4;
              raw[(offY + py) * w + offX + px] = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
            }
          }
        }));
      }
    }
    await Promise.all(jobs);
    Object.assign(dem, { ox: tx0 * 256, oy: ty0 * 256, w, h });
    dem.base = clean(raw, w, h);
    dem.water = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (!(raw[i] >= VALID_MIN && raw[i] <= VALID_MAX) || dem.base[i] <= WATER_MAX) dem.water[i] = 1;
    }
    applySmoothing();
    return dem;
  })();
  return dem.ready;
}

function median9(a, w, h, valid) {
  const out = new Float32Array(a.length);
  const buf = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (valid && !valid[j]) continue;
          // inserción ordenada
          let i = k++;
          const v = a[j];
          while (i > 0 && buf[i - 1] > v) { buf[i] = buf[i - 1]; i--; }
          buf[i] = v;
        }
      }
      out[y * w + x] = k ? (k % 2 ? buf[k >> 1] : (buf[(k >> 1) - 1] + buf[k >> 1]) / 2) : NaN;
    }
  }
  return out;
}

function clean(raw, w, h) {
  const n = w * h;
  const valid = new Uint8Array(n);
  let outOfRange = 0, spikes = 0;
  for (let i = 0; i < n; i++) {
    if (raw[i] >= VALID_MIN && raw[i] <= VALID_MAX) valid[i] = 1; else outOfRange++;
  }
  const med = median9(raw, w, h, valid);
  for (let i = 0; i < n; i++) {
    if (valid[i] && Math.abs(raw[i] - med[i]) > SPIKE) { valid[i] = 0; spikes++; }
  }
  // Relleno de huecos: promedio de vecinos válidos, de afuera hacia adentro.
  const a = Float32Array.from(raw);
  let holes = [];
  for (let i = 0; i < n; i++) if (!valid[i]) holes.push(i);
  for (let pass = 0; holes.length && pass < 1000; pass++) {
    const next = [], filled = [];
    for (const i of holes) {
      const x = i % w, y = (i - x) / w;
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          if (valid[j]) { s += a[j]; c++; }
        }
      }
      if (c) filled.push([i, s / c]); else next.push(i);
    }
    for (const [i, v] of filled) { a[i] = v; valid[i] = 1; }
    holes = next;
  }
  dem.stats = { outOfRange, spikes, total: n };
  return median9(a, w, h, null);
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, x - r), e = Math.min(w - 1, x + r); k <= e; k++) { s += src[row + k]; c++; }
      tmp[row + x] = s / c;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, y - r), e = Math.min(h - 1, y + r); k <= e; k++) { s += tmp[k * w + x]; c++; }
      out[y * w + x] = s / c;
    }
  }
  return out;
}

export function setSmoothing(level) {
  if (!SMOOTHING[level]) level = 'medio';
  if (level === dem.smoothing && dem.elev) return false;
  dem.smoothing = level;
  if (dem.base) applySmoothing();
  return true;
}

function applySmoothing() {
  const { radius, passes } = SMOOTHING[dem.smoothing];
  let e = dem.base;
  for (let i = 0; i < passes; i++) e = boxBlur(e, dem.w, dem.h, radius);
  dem.elev = e;
  dem.version++;
}

/** Altura interpolada (bilineal) en coordenadas de píxel global a zoom Z. NaN fuera del modelo. */
export function sampleGlobal(gx, gy) {
  const fx = gx - dem.ox - 0.5, fy = gy - dem.oy - 0.5;
  if (!dem.elev || fx < 0 || fy < 0 || fx > dem.w - 1 || fy > dem.h - 1) return NaN;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, dem.w - 1), y1 = Math.min(y0 + 1, dem.h - 1);
  const tx = fx - x0, ty = fy - y0, e = dem.elev, w = dem.w;
  const a = e[y0 * w + x0], b = e[y0 * w + x1], c = e[y1 * w + x0], d = e[y1 * w + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Índice de celda de la grilla para una coordenada global, o -1 si cae afuera. */
export function cellIndexGlobal(gx, gy) {
  const x = Math.floor(gx - dem.ox), y = Math.floor(gy - dem.oy);
  if (x < 0 || y < 0 || x >= dem.w || y >= dem.h) return -1;
  return y * dem.w + x;
}

/** Cota del terreno (m IGN aprox.) según el modelo depurado; null fuera del área. */
export async function getElevation(latlng) {
  await initDEM();
  const p = project(latlng);
  const v = sampleGlobal(p.x, p.y);
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

/** Tamaño de celda en metros (aprox.) en la latitud de Santa Fe. */
export function cellSizeMeters() {
  const lat = (MODEL_BBOX.north + MODEL_BBOX.south) / 2;
  return (156543.03392 * Math.cos(lat * Math.PI / 180)) / 2 ** Z;
}
