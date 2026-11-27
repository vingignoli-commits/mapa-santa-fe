// Simulación de inundación por conectividad hidráulica.
//
// El agua entra desde puntos de ingreso ubicados en cada río y avanza celda por celda
// (4 vecinos) solamente por terreno que esté por debajo del nivel del río. Las defensas
// (terraplenes, diques) se "queman" en la grilla como barreras: el agua las cruza solo si
// el nivel supera su cota de coronamiento. Las zonas bajas que no están conectadas al río
// (por ejemplo, detrás de una defensa) quedan secas.
//
// Límites: no modela lluvia, bombeo, desagües, compuertas, tiempos ni caudales; usa el
// MDE satelital depurado (error vertical de varios metros).

import { dem, initDEM, project, cellSizeMeters } from './dem.js';

/** Altura en el hidrómetro (m) -> cota IGN del agua. */
export const stageToLevel = (altura, cero) => +cero + +altura;

function burnDefenses(defenses, defaultCrest) {
  const { w, h } = dem;
  const crest = new Float32Array(w * h).fill(NaN);
  const mark = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const j = y * w + x;
    if (!(crest[j] >= c)) crest[j] = c;
  };
  for (const d of defenses) {
    if (!d.activa || !d.coords || d.coords.length < 2) continue;
    // Sin cota propia se usa la cota por defecto de las defensas (16 m IGN en Santa Fe).
    const own = d.cota === '' || d.cota == null || !Number.isFinite(+d.cota) ? null : +d.cota;
    const c = own ?? (Number.isFinite(+defaultCrest) ? +defaultCrest : Infinity);
    const pts = d.coords.map(([lat, lng]) => {
      const p = project([lat, lng]);
      return [Math.floor(p.x - dem.ox), Math.floor(p.y - dem.oy)];
    });
    for (let i = 1; i < pts.length; i++) {
      // Bresenham, con trazo engrosado para que el agua no se filtre en diagonal.
      let [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      for (;;) {
        mark(x0, y0, c); mark(x0 + 1, y0, c); mark(x0, y0 + 1, c);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
    }
  }
  return crest;
}

/** Busca la celda más baja cerca del punto de ingreso (por si el punto no cae justo en el cauce). */
function snapSeed(lat, lng, radius = 8) {
  const p = project([lat, lng]);
  const cx = Math.floor(p.x - dem.ox), cy = Math.floor(p.y - dem.oy);
  let best = -1, bestV = Infinity;
  for (let y = cy - radius; y <= cy + radius; y++) {
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (x < 0 || y < 0 || x >= dem.w || y >= dem.h) continue;
      const v = dem.elev[y * dem.w + x];
      if (v < bestV) { bestV = v; best = y * dem.w + x; }
    }
  }
  return best;
}

/**
 * rivers: [{ id, nombre, nivel (m IGN), ingresos: [[lat,lng], ...] }]
 * defenses: [{ coords: [[lat,lng],...], cota, activa }]; defaultCrest: cota de las que no tienen propia
 * Devuelve { surface: Float32Array (cota del agua por celda, 0 = seco), stats }
 */
export async function computeFlood(rivers, defenses, defaultCrest = 16) {
  await initDEM();
  const { w, h, elev } = dem;
  const n = w * h;
  const crest = burnDefenses(defenses, defaultCrest);
  const surface = new Float32Array(n);
  const queue = new Int32Array(n);
  const seen = new Uint8Array(n);
  const cellKm2 = cellSizeMeters() ** 2 / 1e6;
  const stats = { rios: {}, totalKm2: 0 };

  for (const r of rivers) {
    const L0 = +r.nivel;
    stats.rios[r.id] = { km2: 0, nivel: L0, ingresosSecos: 0 };
    if (!Number.isFinite(L0)) continue;
    seen.fill(0);
    let head = 0, tail = 0;
    for (const [lat, lng] of r.ingresos || []) {
      const s = snapSeed(lat, lng);
      if (s < 0) continue;
      if (elev[s] > L0) { stats.rios[r.id].ingresosSecos++; continue; }
      if (!seen[s]) { seen[s] = 1; queue[tail++] = s; }
    }
    let count = 0;
    while (head < tail) {
      const i = queue[head++];
      count++;
      if (surface[i] < L0) surface[i] = L0;
      const x = i % w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < n - w ? i + w : -1];
      for (const j of nb) {
        if (j < 0 || seen[j]) continue;
        seen[j] = 1;
        if (elev[j] > L0) continue;
        if (crest[j] >= L0) continue; // defensa no superada
        queue[tail++] = j;
      }
    }
    stats.rios[r.id].km2 = count * cellKm2;
  }
  let wet = 0;
  for (let i = 0; i < n; i++) if (surface[i] > 0 && surface[i] > elev[i]) wet++;
  stats.totalKm2 = wet * cellKm2;
  return { surface, stats, version: dem.version };
}
