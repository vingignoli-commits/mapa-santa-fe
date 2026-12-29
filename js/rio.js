// Altura del río Paraná en el hidrómetro del Puerto de Santa Fe: lectura actual e histórico.
// Fuente: INA (alerta.ina.gob.ar), serie 30, dato de Prefectura Naval Argentina.
// El histórico está en data/rio-parana.json (tools/actualizar_rio.py); los días que falten
// desde el último dato guardado se piden en vivo a la API pública del INA.

import { esc, fmtNum } from './utils.js';
import { ui } from './icons.js';

const API = 'https://alerta.ina.gob.ar/a5/obs/puntual/series/30/observaciones';
const DAY = 864e5;
const RECORD = { valor: 7.43, fecha: '22/06/1992' };
// Fecha local (Argentina, UTC−3) de un instante → medianoche local en ms.
const localDay = (ms) => Date.parse(new Date(ms - 3 * 3600e3).toISOString().slice(0, 10) + 'T00:00:00-03:00');
const fmtDate = (ms, o = { day: '2-digit', month: '2-digit', year: 'numeric' }) =>
  new Date(ms).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', ...o });

export async function loadRiver() {
  const d = await (await fetch('data/rio-parana.json')).json();
  const t0 = Date.parse(d.inicio + 'T00:00:00-03:00');
  const serie = d.dias.map((n, i) => [t0 + n * DAY, d.alturas[i]]);
  let vivo = false, error = null;
  try {
    const desde = new Date(serie[serie.length - 1][0] + DAY).toISOString().slice(0, 10);
    const hasta = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    if (desde <= hasta) {
      const res = await fetch(`${API}?timestart=${desde}&timeend=${hasta}`);
      if (!res.ok) throw new Error('INA respondió ' + res.status);
      const extra = new Map();
      for (const o of await res.json()) extra.set(localDay(Date.parse(o.timestart)), Math.round(o.valor * 100) / 100);
      const ultimo = serie[serie.length - 1][0];
      for (const [t, v] of [...extra].sort((a, b) => a[0] - b[0])) if (t > ultimo) serie.push([t, v]);
    }
    vivo = true;
  } catch (e) { error = e.message; }
  return { meta: d, serie, vivo, error };
}

function estado(v, m) {
  if (v >= m.nivel_evacuacion) return { id: 'evac', nombre: 'Evacuación', icono: 'alert' };
  if (v >= m.nivel_alerta) return { id: 'alerta', nombre: 'Alerta', icono: 'alert' };
  if (v <= m.nivel_aguas_bajas) return { id: 'bajas', nombre: 'Aguas bajas', icono: 'water' };
  return { id: 'normal', nombre: 'Normal', icono: 'check' };
}

const RANGES = [['30d', '30 días', 30], ['1a', '1 año', 365], ['10a', '10 años', 3650], ['todo', 'Todo', Infinity]];

/**
 * Dibuja el bloque del río en `root`. opts.getCero() → cero del hidrómetro (m IGN);
 * opts.onUse(altura) se llama con "Simular con esta altura".
 */
export function renderRiver(root, data, opts) {
  const { meta, serie } = data;
  if (!serie.length) { root.innerHTML = '<p class="hint">Sin datos del río.</p>'; return; }
  const [tAct, vAct] = serie[serie.length - 1];
  const prev = serie.length > 1 ? serie[serie.length - 2][1] : null;
  const dif = prev == null ? null : Math.round((vAct - prev) * 100) / 100;
  const est = estado(vAct, meta);
  const viejo = Date.now() - tAct > 3 * DAY;
  let range = '1a';
  root.innerHTML = `
    <div class="river-head">
      <span class="kpi-label">Altura del Paraná · Puerto Santa Fe</span>
      <div class="river-now">
        <span class="river-value">${fmtNum(vAct, 2)}<small> m</small></span>
        <span class="status status-${est.id}">${ui(est.icono, 14)}${est.nombre}</span>
      </div>
      <p class="river-sub">
        ${dif == null ? '' : `<span class="trend">${dif > 0 ? '↑' : dif < 0 ? '↓' : '='} ${dif > 0 ? '+' : ''}${fmtNum(dif, 2)} m vs. día anterior</span> · `}
        lectura del ${fmtDate(tAct)} · agua a <b>${fmtNum(vAct + +opts.getCero(), 2)} m IGN</b>
      </p>
      ${viejo ? `<p class="hint text-danger">${ui('alert', 14)} El último dato tiene más de 3 días.</p>` : ''}
      ${data.error ? `<p class="hint">No se pudo consultar el INA en vivo (${esc(data.error)}): se muestra el último dato guardado.</p>` : ''}
      <button type="button" class="btn small primary" data-river="use">Simular con esta altura</button>
    </div>
    <div class="river-chart">
      <div class="seg" role="group" aria-label="Período del gráfico">
        ${RANGES.map(([id, label]) => `<button type="button" data-range="${id}" aria-pressed="${id === range}">${label}</button>`).join('')}
      </div>
      <div class="chart" data-chart></div>
      <div class="chart-legend">
        <span><i class="ln ln-evac"></i>Evacuación ${fmtNum(meta.nivel_evacuacion, 2)} m</span>
        <span><i class="ln ln-alerta"></i>Alerta ${fmtNum(meta.nivel_alerta, 2)} m</span>
        <span><i class="ln ln-record"></i>Récord ${fmtNum(RECORD.valor, 2)} m (${RECORD.fecha})</span>
      </div>
      <dl class="river-stats" data-stats></dl>
      <p class="hint">Fuente: <a href="https://alerta.ina.gob.ar/a5/" target="_blank" rel="noopener">INA</a>, serie 30 (dato de Prefectura Naval). Altura en el hidrómetro; cero ${fmtNum(meta.cero_ign, 3)} m IGN según el INA.</p>
    </div>`;
  root.querySelector('[data-river=use]').onclick = () => opts.onUse(vAct);
  const chartEl = root.querySelector('[data-chart]');
  const draw = () => {
    const days = RANGES.find((r) => r[0] === range)[2];
    const desde = tAct - days * DAY;
    const pts = serie.filter(([t]) => t >= desde);
    drawChart(chartEl, pts, meta, range);
    renderStats(root.querySelector('[data-stats]'), pts);
  };
  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b) return;
    range = b.dataset.range;
    root.querySelectorAll('[data-range]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    draw();
  });
  new ResizeObserver(() => draw()).observe(chartEl);
}

function renderStats(el, pts) {
  let max = pts[0], min = pts[0], sum = 0;
  for (const p of pts) { if (p[1] > max[1]) max = p; if (p[1] < min[1]) min = p; sum += p[1]; }
  el.innerHTML = `
    <div><dt>Máximo</dt><dd>${fmtNum(max[1], 2)} m <small>${fmtDate(max[0])}</small></dd></div>
    <div><dt>Mínimo</dt><dd>${fmtNum(min[1], 2)} m <small>${fmtDate(min[0])}</small></dd></div>
    <div><dt>Promedio</dt><dd>${fmtNum(sum / pts.length, 2)} m <small>${pts.length.toLocaleString('es-AR')} lecturas</small></dd></div>`;
}

/** Gráfico de líneas en SVG. Si hay más datos que píxeles, cada píxel muestra mínimo–máximo y promedio. */
function drawChart(el, pts, meta, range) {
  const W = Math.max(240, el.clientWidth), H = 208;
  const pad = { l: 36, r: 8, t: 12, b: 24 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  let lo = Infinity, hi = -Infinity;
  for (const [, v] of pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  hi = Math.max(hi, meta.nivel_evacuacion);
  if (range === 'todo') hi = Math.max(hi, RECORD.valor);
  const span = hi - lo || 1;
  lo -= span * 0.08; hi += span * 0.08;
  const x = (t) => pad.l + (t1 === t0 ? iw / 2 : ((t - t0) / (t1 - t0)) * iw);
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ih;

  // Agrupar por píxel
  const buckets = new Map();
  for (const [t, v] of pts) {
    const k = Math.round(x(t));
    const b = buckets.get(k) || { min: v, max: v, sum: 0, n: 0, t };
    b.min = Math.min(b.min, v); b.max = Math.max(b.max, v); b.sum += v; b.n++;
    buckets.set(k, b);
  }
  const bs = [...buckets].sort((a, b) => a[0] - b[0]);
  const dense = bs.some(([, b]) => b.n > 1);
  const line = bs.map(([px, b], i) => `${i ? 'L' : 'M'}${px},${y(b.sum / b.n).toFixed(1)}`).join('');
  const band = dense ? bs.map(([px, b], i) => `${i ? 'L' : 'M'}${px},${y(b.max).toFixed(1)}`).join('') +
    bs.slice().reverse().map(([px, b]) => `L${px},${y(b.min).toFixed(1)}`).join('') + 'Z' : '';
  const area = `${line}L${bs[bs.length - 1][0]},${pad.t + ih}L${bs[0][0]},${pad.t + ih}Z`;

  // Ejes
  const step = niceStep((hi - lo) / 4);
  const yt = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) yt.push(v);
  const days = (t1 - t0) / DAY;
  const fmtX = days <= 62 ? { day: '2-digit', month: '2-digit' } : days <= 800 ? { month: 'short', year: '2-digit' } : { year: 'numeric' };
  const nx = Math.max(2, Math.floor(iw / 80));
  const xt = Array.from({ length: nx }, (_, i) => t0 + ((t1 - t0) * i) / (nx - 1));
  const ref = (v, cls, label) => (v > lo && v < hi
    ? `<line class="ref ${cls}" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"><title>${label}</title></line>` : ''); // la leyenda nombra las líneas
  const [tl, vl] = pts[pts.length - 1];
  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Altura del Paraná entre ${fmtDate(t0)} y ${fmtDate(t1)}: última ${fmtNum(vl, 2)} m">
    ${yt.map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmtNum(Math.abs(v) < 1e-9 ? 0 : v, step < 1 ? 1 : 0)}</text>`).join('')}
    ${xt.map((t, i) => `<text class="axis" x="${x(t)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === nx - 1 ? 'end' : 'middle'}">${fmtDate(t, fmtX)}</text>`).join('')}
    <path class="area" d="${area}"/>
    ${band ? `<path class="band" d="${band}"/>` : ''}
    <path class="line" d="${line}"/>
    ${ref(meta.nivel_evacuacion, 'evac', 'Evacuación')}
    ${ref(meta.nivel_alerta, 'alerta', 'Alerta')}
    ${ref(RECORD.valor, 'record', 'Récord 1992')}
    <circle class="end" cx="${x(tl)}" cy="${y(vl)}" r="4"/>
    <g class="hover" visibility="hidden"><line class="cross" y1="${pad.t}" y2="${pad.t + ih}"/><circle r="4"/></g>
  </svg><div class="tip" hidden></div>`;

  const svg = el.querySelector('svg'), hov = svg.querySelector('.hover'), tip = el.querySelector('.tip');
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect(), px = e.clientX - r.left;
    let best = bs[0];
    for (const b of bs) if (Math.abs(b[0] - px) < Math.abs(best[0] - px)) best = b;
    const [bx, b] = best, v = b.sum / b.n;
    hov.setAttribute('visibility', 'visible');
    hov.querySelector('line').setAttribute('x1', bx); hov.querySelector('line').setAttribute('x2', bx);
    hov.querySelector('circle').setAttribute('cx', bx); hov.querySelector('circle').setAttribute('cy', y(v));
    tip.hidden = false;
    tip.innerHTML = `<b>${fmtNum(v, 2)} m</b>${b.n > 1 ? ` <small>prom. · ${fmtNum(b.min, 2)}–${fmtNum(b.max, 2)}</small>` : ''}<br><small>${fmtDate(b.t)}</small>`;
    tip.style.left = Math.min(Math.max(bx - tip.offsetWidth / 2, 0), W - tip.offsetWidth) + 'px';
  });
  svg.addEventListener('pointerleave', () => { hov.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
