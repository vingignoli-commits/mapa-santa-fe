// Modelo de elevación del TERRENO de Santa Fe y alrededores.
//
// Fuente: Copernicus DEM GLO-30 (ESA), procesado con tools/generar_mde.py para quitar
// edificios y vegetación y marcar el agua con la máscara oficial del producto. El resultado
// se guarda en este repositorio (data/mde/), así que no depende de servicios externos.
//
// Además, el modelo se puede corregir con COTAS DE REFERENCIA (puntos con cota oficial
// conocida): alrededor de cada una se ajusta el modelo por la diferencia medida, con una
// influencia que se desvanece a unos 2 km.

const DATA = 'data/mde/';

export const SMOOTHING = {
  bajo: { radius: 0, passes: 0, label: 'Sin suavizar (~30 m)' },
  medio: { radius: 1, passes: 1, label: 'Medio (~90 m)' },
  alto: { radius: 1, passes: 3, label: 'Alto (~150 m)' },
};

const CONTROL_SOFT_M = 150;   // dentro de este radio la corrección es prácticamente total
const CONTROL_RANGE_M = 2000; // a esta distancia la corrección ya cayó a la mitad o menos

export const dem = {
  meta: null,
  w: 0, h: 0,
  base: null,       // terreno sin suavizar (Float32Array)
  smoothed: null,   // terreno suavizado según la opción elegida
  correction: null, // ajuste por cotas de referencia
  elev: null,       // lo que usan todas las capas: suavizado + corrección
  water: null,      // 1 = agua permanente
  smoothing: 'medio',
  controls: [],     // [{ id, nombre, lat, lng, cota, modelo, diferencia }]
  stats: null,
  ready: null,
  version: 0,
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      resolve(ctx.getImageData(0, 0, img.width, img.height).data);
    };
    img.onerror = () => reject(new Error('No se pudo cargar ' + src));
    img.src = src;
  });
}

export function initDEM() {
  if (dem.ready) return dem.ready;
  dem.ready = (async () => {
    const meta = await (await fetch(DATA + 'meta.json')).json();
    const [rgb, agua] = await Promise.all([loadImage(DATA + 'terreno.png'), loadImage(DATA + 'agua.png')]);
    const n = meta.w * meta.h;
    const base = new Float32Array(n), water = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      base[i] = rgb[i * 4] * 256 + rgb[i * 4 + 1] + rgb[i * 4 + 2] / 256 - 32768;
      water[i] = agua[i * 4] > 127 ? 1 : 0;
    }
    Object.assign(dem, { meta, w: meta.w, h: meta.h, base, water });
    let wet = 0;
    for (let i = 0; i < n; i++) wet += water[i];
    dem.stats = { cells: n, water: wet };
    applySmoothing();
    return dem;
  })();
  return dem.ready;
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
  // El agua conserva su nivel (no se mezcla con la orilla).
  if (passes) { e = Float32Array.from(e); for (let i = 0; i < e.length; i++) if (dem.water[i]) e[i] = dem.base[i]; }
  dem.smoothed = e;
  rebuild();
}

/* ---------- Coordenadas ---------- */
/** Posición (fraccionaria) en la grilla; el centro de la celda (0,0) es (0,0). */
export function toGrid(lat, lng) {
  const m = dem.meta;
  return { fx: (lng - m.west) / m.dx - 0.5, fy: (m.north - lat) / m.dy - 0.5 };
}
export function cellLatLng(i) {
  const m = dem.meta, x = i % dem.w, y = (i - x) / dem.w;
  return [m.north - (y + 0.5) * m.dy, m.west + (x + 0.5) * m.dx];
}
/** Índice de celda para una coordenada, o -1 si cae fuera del modelo. */
export function cellIndex(lat, lng) {
  if (!dem.meta) return -1;
  const { fx, fy } = toGrid(lat, lng);
  const x = Math.round(fx), y = Math.round(fy);
  if (x < 0 || y < 0 || x >= dem.w || y >= dem.h) return -1;
  return y * dem.w + x;
}
function bilinear(arr, fx, fy) {
  if (!arr || fx < 0 || fy < 0 || fx > dem.w - 1 || fy > dem.h - 1) return NaN;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, dem.w - 1), y1 = Math.min(y0 + 1, dem.h - 1);
  const tx = fx - x0, ty = fy - y0, w = dem.w;
  const a = arr[y0 * w + x0], b = arr[y0 * w + x1], c = arr[y1 * w + x0], d = arr[y1 * w + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}
/** Cota del terreno interpolada (m IGN aprox.). NaN fuera del modelo. */
export function sampleLatLng(lat, lng) {
  if (!dem.meta) return NaN;
  const { fx, fy } = toGrid(lat, lng);
  return bilinear(dem.elev, fx, fy);
}
/** Tamaño de celda en metros (ancho, alto). */
export function cellSizeMeters() {
  const m = dem.meta, lat = (m.north - (dem.h * m.dy) / 2) * Math.PI / 180;
  return { x: m.dx * 111320 * Math.cos(lat), y: m.dy * 110574 };
}

/** Cota del terreno en un punto; null fuera del área del modelo. */
export async function getElevation(latlng) {
  await initDEM();
  const ll = L.latLng(latlng);
  const v = sampleLatLng(ll.lat, ll.lng);
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

/* ---------- Cotas de referencia ---------- */
/**
 * controls: [{ id, nombre, lat, lng, cota }]. Calcula la diferencia de cada una contra el
 * modelo sin corregir y arma un campo de corrección (promedio ponderado por distancia, que
 * se desvanece lejos de las referencias).
 */
export function setControls(controls) {
  dem.controls = (controls || []).filter((c) => Number.isFinite(+c.cota) && Number.isFinite(+c.lat) && Number.isFinite(+c.lng))
    .map((c) => ({ ...c, cota: +c.cota }));
  if (dem.smoothed) rebuild();
}

function rebuild() {
  const pts = [];
  for (const c of dem.controls) {
    const { fx, fy } = toGrid(c.lat, c.lng);
    const modelo = bilinear(dem.smoothed, fx, fy);
    c.modelo = Number.isFinite(modelo) ? Math.round(modelo * 100) / 100 : null;
    c.diferencia = c.modelo == null ? null : Math.round((c.cota - c.modelo) * 100) / 100;
    if (c.modelo != null) pts.push(c);
  }
  if (!pts.length) {
    dem.correction = null;
    dem.elev = dem.smoothed;
  } else {
    const { x: mx, y: my } = cellSizeMeters();
    const s2 = CONTROL_SOFT_M ** 2, w0 = 1 / CONTROL_RANGE_M ** 2;
    const P = pts.map((c) => { const g = toGrid(c.lat, c.lng); return [g.fx * mx, g.fy * my, c.diferencia]; });
    const corr = new Float32Array(dem.w * dem.h), elev = new Float32Array(dem.w * dem.h);
    for (let y = 0; y < dem.h; y++) {
      const py = y * my;
      for (let x = 0; x < dem.w; x++) {
        const px = x * mx;
        let sw = w0, sv = 0;
        for (const [qx, qy, r] of P) {
          const wgt = 1 / ((px - qx) ** 2 + (py - qy) ** 2 + s2);
          sw += wgt; sv += wgt * r;
        }
        const i = y * dem.w + x;
        corr[i] = dem.water[i] ? 0 : sv / sw;
        elev[i] = dem.smoothed[i] + corr[i];
      }
    }
    dem.correction = corr;
    dem.elev = elev;
  }
  dem.version++;
}

/** Corrección aplicada en un punto (m), 0 si no hay referencias cerca. */
export function correctionAt(lat, lng) {
  if (!dem.correction) return 0;
  const { fx, fy } = toGrid(lat, lng);
  const v = bilinear(dem.correction, fx, fy);
  return Number.isFinite(v) ? v : 0;
}
