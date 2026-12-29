import {
  load, save as saveLocal, saveNow, clearSaved, hasSaved, uid, emptyFilters, defaultConfig, defaultHydro, defaultFlood, migrate,
  CRITICIDAD, registerMissingFields,
  SANTA_FE, SANTA_FE_BBOX,
} from './store.js';
import { TerrainLayer, HYPSO_STOPS } from './terrain.js';
import {
  dem, initDEM, setSmoothing, getElevation, sampleLatLng, cellIndex, SMOOTHING, setControls, correctionAt,
} from './dem.js';

// Área cubierta por el modelo de terreno (también se usa para buscar defensas en OpenStreetMap).
const MODEL_BBOX = { south: -31.80, west: -60.85, north: -31.48, east: -60.45 };
import { computeFlood, stageToLevel } from './flood.js';
import { ICON_GROUPS, iconHtml, ui } from './icons.js';
import { loadRiver, renderRiver } from './rio.js';
import { esc, fmtNum, parseValue, download, readFile, parseCSV, toCSV, debounce } from './utils.js';
import { sync, loadShared, pendingChanges, publish, discard, signIn, signOut, restoreSession } from './sync.js';

/** Guarda en este navegador y actualiza el aviso de cambios sin publicar. */
function save(s) {
  saveLocal(s);
  scheduleSyncStatus();
}

/* ------------------------------------------------------------------ */
/* Estado                                                              */
/* ------------------------------------------------------------------ */
const hadLocal = hasSaved(); // antes de cualquier guardado
const state = load();
const cfg = Object.assign(defaultConfig(), state.current || {});
cfg.filters = Object.assign(emptyFilters(), cfg.filters);
cfg.overlays = Object.assign(defaultConfig().overlays, cfg.overlays);
state.campos = state.campos || [];
state.controles = state.controles || [];
cfg.flood = Object.assign(defaultFlood(), cfg.flood);
cfg.terrain = Object.assign(defaultConfig().terrain, cfg.terrain);
state.hydro = Object.assign(defaultHydro(), state.hydro);
state.defensas = state.defensas || [];
const persist = () => { state.current = { ...cfg, view: currentView() }; save(state); };

const $ = (sel) => document.querySelector(sel);
const catById = (id) => state.categories.find((c) => c.id === id) || { id, nombre: id || 'Sin categoría', color: '#888', icono: 'marker', influencia: { modo: 'ninguno' } };

/* ------------------------------------------------------------------ */
/* Mapa y capas base                                                   */
/* ------------------------------------------------------------------ */
const map = L.map('map', { zoomControl: true }).setView(cfg.view?.center || SANTA_FE.center, cfg.view?.zoom || SANTA_FE.zoom);
L.control.scale({ imperial: false }).addTo(map);
map.createPane('terrain').style.zIndex = 300;
map.getPane('terrain').style.pointerEvents = 'none';

const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const BASES = {
  osm: { nombre: 'Calles (OpenStreetMap)', layer: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }) },
  carto: { nombre: 'Calles claro (CARTO)', layer: L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', { subdomains: 'abcd', maxZoom: 20, attribution: OSM_ATTR + ' &copy; <a href="https://carto.com/">CARTO</a>' }) },
  cartoDark: { nombre: 'Calles oscuro (CARTO)', layer: L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { subdomains: 'abcd', maxZoom: 20, attribution: OSM_ATTR + ' &copy; <a href="https://carto.com/">CARTO</a>' }) },
  sat: { nombre: 'Satélite (Esri)', layer: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imágenes &copy; Esri, Maxar, Earthstar Geographics' }) },
  topo: { nombre: 'Topográfico (OpenTopoMap)', layer: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: OSM_ATTR + ', SRTM | &copy; <a href="https://opentopomap.org">OpenTopoMap</a>' }) },
};
let activeBase = null;
function setBase(key) {
  if (!BASES[key]) key = 'osm';
  if (activeBase) map.removeLayer(activeBase);
  activeBase = BASES[key].layer.addTo(map);
  cfg.base = key;
}
$('#base-layers').innerHTML = Object.entries(BASES).map(([k, b]) =>
  `<label class="check"><input type="radio" name="base" value="${k}"> ${esc(b.nombre)}</label>`).join('');
$('#base-layers').addEventListener('change', (e) => { setBase(e.target.value); persist(); });

/* ------------------------------------------------------------------ */
/* Relieve: curvas de nivel, hipsometría                                */
/* ------------------------------------------------------------------ */
const terrain = {
  hypso: new TerrainLayer({ mode: 'hypso', pane: 'terrain', zIndex: 1 }),
  flood: new TerrainLayer({ mode: 'flood', pane: 'terrain', zIndex: 2 }),
  contours: new TerrainLayer({ mode: 'contours', pane: 'terrain', zIndex: 3, opacity: 1 }),
};
function updateTerrain() {
  const t = cfg.terrain;
  if (setSmoothing(t.smoothing) && dem.base) onModelChanged();
  terrain.hypso.setParams({ min: +t.min, max: +t.max });
  terrain.hypso.setOpacity(t.opacity);
  terrain.flood.setOpacity(Math.min(1, +t.opacity + 0.25));
  terrain.contours.setParams({ interval: Math.max(1, +t.interval) });
  for (const k of Object.keys(terrain)) {
    const on = !!cfg.overlays[k];
    if (on && !map.hasLayer(terrain[k])) terrain[k].addTo(map);
    if (!on && map.hasLayer(terrain[k])) map.removeLayer(terrain[k]);
  }
  const mid = (+t.min + +t.max) / 2;
  $('#hypso-legend').style.background = `linear-gradient(90deg, ${HYPSO_STOPS.map(([s, c]) => `rgb(${c}) ${s * 100}%`).join(',')})`;
  $('#hypso-legend').innerHTML = `<span style="left:0">${fmtNum(t.min, 0)} m</span><span style="left:45%">${fmtNum(mid, 0)} m</span><span style="right:0">${fmtNum(t.max, 0)} m</span>`;
}

/** El modelo se recalculó (carga inicial o cambio de suavizado). */
function onModelChanged() {
  for (const k of Object.keys(terrain)) terrain[k].setParams({});
  renderDefenses(); // los extremos abiertos dependen del terreno
  ensureCotas(state.pois, true);
  runFlood();
}

function renderDemStatus() {
  if (!dem.meta) return;
  const n = dem.controls.filter((c) => c.modelo != null).length;
  $('#dem-status').innerHTML = `Terreno: Copernicus 30 m sin edificios ni árboles (error típico ±1–2 m).` +
    (n ? ` <b>Ajustado con ${n} cota${n === 1 ? '' : 's'} de referencia.</b>` : ' Cargá cotas de referencia para ajustarlo.');
}

initDEM().then(() => {
  setControls(state.controles);
  renderDemStatus();
  renderControls();
  onModelChanged();
}).catch((err) => {
  console.error(err);
  $('#dem-status').textContent = 'No se pudo descargar el modelo de elevación. Revisá la conexión y recargá la página.';
});

/* ------------------------------------------------------------------ */
/* Cotas de referencia (calibración del modelo)                        */
/* ------------------------------------------------------------------ */
const controlLayer = L.layerGroup().addTo(map);
function renderControls() {
  controlLayer.clearLayers();
  const byId = new Map(dem.controls.map((c) => [c.id, c]));
  if (cfg.overlays.controles) {
    for (const c of state.controles) {
      const info = byId.get(c.id);
      const dif = info?.diferencia;
      L.marker([c.lat, c.lng], {
        icon: L.divIcon({ className: 'ctrl-icon', iconSize: [0, 0], html: `<span class="ctrl-pin">${ui('benchmark', 10)} ${fmtNum(c.cota, 2)}</span>` }),
        title: c.nombre, draggable: true,
      }).bindPopup(() => `<div class="popup"><h3>${esc(c.nombre)}</h3><table>
          <tr><td>Cota oficial</td><td><b>${fmtNum(c.cota, 2)} m</b></td></tr>
          <tr><td>Modelo sin ajustar</td><td>${info?.modelo != null ? fmtNum(info.modelo, 2) + ' m' : '—'}</td></tr>
          <tr><td>Diferencia</td><td>${dif != null ? (dif > 0 ? '+' : '') + fmtNum(dif, 2) + ' m' : '—'}</td></tr>
          ${c.fuente ? `<tr><td>Fuente</td><td>${esc(c.fuente)}</td></tr>` : ''}</table>
          <div class="btns"><button data-act="ctrl-edit" data-id="${esc(c.id)}">Editar</button></div></div>`)
        .on('dragend', (e) => {
          const p = e.target.getLatLng();
          c.lat = +p.lat.toFixed(6); c.lng = +p.lng.toFixed(6);
          onControlsChanged();
        })
        .addTo(controlLayer);
    }
  }
  const list = $('#ctrl-list');
  if (!list) return;
  list.innerHTML = state.controles.length ? state.controles.map((c) => {
    const info = byId.get(c.id), dif = info?.diferencia;
    const cls = dif == null ? '' : Math.abs(dif) <= 0.5 ? 'ok' : Math.abs(dif) <= 1.5 ? 'mid' : 'bad';
    return `<li data-act="ctrl-zoom" data-id="${esc(c.id)}">
      <div class="main"><div>${esc(c.nombre)}</div><div class="meta">oficial ${fmtNum(c.cota, 2)} m · modelo ${info?.modelo != null ? fmtNum(info.modelo, 2) : '—'} m</div></div>
      <span class="dif ${cls}">${dif != null ? (dif > 0 ? '+' : '') + fmtNum(dif, 2) : ''}</span>
      <span class="actions"><button data-act="ctrl-edit" data-id="${esc(c.id)}" title="Editar">${ui('edit')}</button></span></li>`;
  }).join('') : '<li class="empty">Sin cotas de referencia. Hacé clic en el mapa → "Cargar cota conocida".</li>';
  const difs = dem.controls.map((c) => c.diferencia).filter((d) => d != null);
  $('#ctrl-summary').textContent = difs.length
    ? `Diferencia promedio del modelo: ${fmtNum(difs.reduce((a, b) => a + b, 0) / difs.length, 2)} m; máxima ${fmtNum(Math.max(...difs.map(Math.abs)), 2)} m.`
    : '';
}
function onControlsChanged() {
  save(state);
  setControls(state.controles);
  renderDemStatus();
  renderControls();
  onModelChanged();
}
const ctrlDlg = $('#ctrl-dialog'), ctrlForm = $('#ctrl-form');
let editingCtrl = null;
function openControlDialog(c, latlng) {
  editingCtrl = c ? { c } : { c: null, lat: latlng[0], lng: latlng[1] };
  $('#ctrl-dialog-title').textContent = c ? 'Editar cota de referencia' : 'Nueva cota de referencia';
  ctrlForm.nombre.value = c?.nombre || '';
  ctrlForm.cota.value = c?.cota ?? '';
  ctrlForm.fuente.value = c?.fuente || '';
  const lat = c ? c.lat : latlng[0], lng = c ? c.lng : latlng[1];
  const m = sampleLatLng(lat, lng) - correctionAt(lat, lng);
  $('#ctrl-model').textContent = Number.isFinite(m) ? `El modelo sin ajustar da ${fmtNum(m, 2)} m en este lugar.` : '';
  $('#ctrl-delete').hidden = !c;
  map.closePopup();
  ctrlDlg.showModal();
}
ctrlForm.addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'ok' || !editingCtrl) return;
  const data = { nombre: ctrlForm.nombre.value.trim() || 'Cota de referencia', cota: +ctrlForm.cota.value, fuente: ctrlForm.fuente.value.trim() };
  if (!Number.isFinite(data.cota)) { e.preventDefault(); return toast('Ingresá la cota en metros'); }
  if (editingCtrl.c) Object.assign(editingCtrl.c, data);
  else state.controles.push({ id: uid(), lat: +editingCtrl.lat.toFixed(6), lng: +editingCtrl.lng.toFixed(6), ...data });
  editingCtrl = null;
  onControlsChanged();
  toast('Cota de referencia guardada: el modelo se ajustó');
});
$('#ctrl-delete').onclick = () => {
  const c = editingCtrl?.c;
  if (!c || !confirm(`¿Eliminar la cota de referencia "${c.nombre}"?`)) return;
  state.controles = state.controles.filter((x) => x !== c);
  editingCtrl = null;
  ctrlDlg.close();
  onControlsChanged();
};

/* ------------------------------------------------------------------ */
/* Inundación: ríos, defensas, ingresos de agua                        */
/* ------------------------------------------------------------------ */
const floodState = { result: null, key: '' };

function riverLevels() {
  const F = cfg.flood;
  const parana = stageToLevel(F.parana, state.hydro.parana.cero);
  const salado = F.saladoModo === 'propio' ? +F.salado : parana;
  return { parana, salado };
}

const runFlood = debounce(async () => {
  if (!cfg.overlays.flood) { renderImpact(); return; }
  const lv = riverLevels();
  const rivers = [
    { id: 'parana', nivel: lv.parana, ingresos: state.hydro.parana.ingresos },
    { id: 'salado', nivel: lv.salado, ingresos: state.hydro.salado.ingresos },
  ];
  const defs = cfg.flood.defensas ? state.defensas : [];
  const key = JSON.stringify([rivers, defs.map((d) => [d.coords.length, d.coords[0], d.cota, d.activa]), state.hydro.cotaDefensas, dem.version]);
  if (key !== floodState.key || !floodState.result) {
    try {
      floodState.result = await computeFlood(rivers, defs, state.hydro.cotaDefensas);
      floodState.key = key;
    } catch (e) {
      console.error(e);
      $('#flood-summary').textContent = 'No se pudo calcular la inundación: ' + e.message;
      return;
    }
  }
  terrain.flood.setParams({ flood: floodState.result });
  renderPois();
  renderImpact();
}, 120);

/** Profundidad del agua (m) en una coordenada según la simulación actual. */
function floodDepthAt(lat, lng) {
  const r = floodState.result;
  if (!r || !cfg.overlays.flood) return 0;
  const c = cellIndex(lat, lng);
  if (c < 0 || !(r.surface[c] > 0)) return 0;
  const d = r.surface[c] - sampleLatLng(lat, lng);
  return d > 0 ? d : 0;
}
const poiDepth = (f) => floodDepthAt(f.geometry.coordinates[1], f.geometry.coordinates[0]);

function updateFloodLabels() {
  const F = cfg.flood, lv = riverLevels();
  $('#parana-label').textContent = `${fmtNum(F.parana, 2)} m → agua a ${fmtNum(lv.parana, 2)} m IGN`;
  $('#salado-label').textContent = `${fmtNum(lv.salado, 2)} m IGN`;
  $('#salado-level').disabled = F.saladoModo !== 'propio';
}
function syncFloodControls() {
  const F = cfg.flood;
  $('#parana-stage').value = F.parana;
  $('#parana-stage-num').value = F.parana;
  $('#parana-cero').value = state.hydro.parana.cero;
  document.querySelectorAll('input[name="salado-modo"]').forEach((r) => { r.checked = r.value === F.saladoModo; });
  $('#salado-level').value = F.salado;
  $('#flood-defenses').checked = !!F.defensas;
  $('#def-default-cota').value = state.hydro.cotaDefensas;
  updateFloodLabels();
}
function onFloodChange() {
  if (!cfg.overlays.flood) {
    cfg.overlays.flood = true;
    $('#ov-flood').checked = true;
    refreshView();
  }
  updateFloodLabels();
  persist();
  runFlood();
}
function setParana(v) {
  if (!Number.isFinite(v)) return;
  cfg.flood.parana = Math.round(v * 100) / 100;
  $('#parana-stage').value = cfg.flood.parana;
  $('#parana-stage-num').value = cfg.flood.parana;
  onFloodChange();
}
$('#parana-stage').addEventListener('input', (e) => setParana(+e.target.value));
$('#parana-stage-num').addEventListener('change', (e) => setParana(+e.target.value));
$('#parana-cero').addEventListener('change', (e) => {
  const v = +e.target.value;
  if (!Number.isFinite(v)) return;
  state.hydro.parana.cero = v;
  save(state);
  onFloodChange();
});
document.querySelectorAll('input[name="salado-modo"]').forEach((r) => r.addEventListener('change', () => {
  cfg.flood.saladoModo = r.value;
  onFloodChange();
}));
$('#salado-level').addEventListener('input', (e) => { cfg.flood.salado = +e.target.value; onFloodChange(); });
$('#def-default-cota').addEventListener('change', (e) => {
  const v = +e.target.value;
  if (e.target.value === '' || !Number.isFinite(v)) { e.target.value = state.hydro.cotaDefensas; return; }
  state.hydro.cotaDefensas = v;
  save(state);
  renderDefenses();
  onFloodChange();
});
$('#flood-defenses').addEventListener('change', (e) => { cfg.flood.defensas = e.target.checked; renderDefenses(); onFloodChange(); });

/* ---------- Defensas ---------- */
const defLayer = L.layerGroup().addTo(map);
const lineKm = (coords) => coords.reduce((acc, c, i) => (i ? acc + map.distance(coords[i - 1], c) : 0), 0) / 1000;

/* Extremos abiertos: puntas de una defensa que no tocan otra defensa y caen en terreno más bajo
   que su cota. Por ahí el agua puede rodear la defensa. */
const JOIN_M = 60;
function segDistM(p, a, b) {
  const k = 111320 * Math.cos(p[0] * Math.PI / 180), m = 110574;
  const px = p[1] * k, py = p[0] * m, ax = a[1] * k, ay = a[0] * m, bx = b[1] * k, by = b[0] * m;
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function openEnds() {
  if (!dem.meta) return [];
  const act = state.defensas.filter((d) => d.activa && d.coords?.length >= 2);
  const out = [];
  for (const d of act) {
    const crest = d.cota === '' || d.cota == null ? +state.hydro.cotaDefensas : +d.cota;
    for (const [end, p] of [['inicio', d.coords[0]], ['fin', d.coords[d.coords.length - 1]]]) {
      // Vértices de los últimos ~300 m de la defensa, desde la punta: si alguno toca otra
      // defensa, la punta queda "colgando" del otro lado y no es un hueco.
      const seq = end === 'inicio' ? d.coords : [...d.coords].reverse();
      const tail = [seq[0]];
      for (let i = 1, acc = 0; i < seq.length && acc < 300; i++) { acc += map.distance(seq[i - 1], seq[i]); tail.push(seq[i]); }
      const joined = tail.some((q) => act.some((o) => o !== d && o.coords.some((c, k) => k < o.coords.length - 1 && segDistM(q, c, o.coords[k + 1]) <= JOIN_M)));
      const other = end === 'inicio' ? d.coords[d.coords.length - 1] : d.coords[0];
      if (joined || map.distance(p, other) <= JOIN_M) continue; // unida a otra defensa, o anillo cerrado
      const z = sampleLatLng(p[0], p[1]);
      if (!Number.isFinite(z) || z >= crest - 0.05) continue; // apoyada en terreno alto: no es hueco
      out.push({ d, end, p, z, crest });
    }
  }
  return out;
}

function renderDefenses() {
  defLayer.clearLayers();
  if (cfg.overlays.defensas || cfg.overlays.flood) {
    for (const d of state.defensas) {
      if (editingDef?.d === d) continue; // se dibuja en el editor
      const on = d.activa && (cfg.flood.defensas || !cfg.overlays.flood);
      L.polyline(d.coords, { color: on ? '#8b1a1a' : '#888', weight: on ? 4 : 2, opacity: 0.9, dashArray: on ? null : '4 6', interactive: !drawing && !editingDef })
        .bindPopup(() => `<div class="popup"><h3>${esc(d.nombre)}</h3><table>
          <tr><td>Origen</td><td>${esc(d.origen)}${d.tipo ? ' · ' + esc(d.tipo) : ''}</td></tr>
          <tr><td>Longitud</td><td>${fmtNum(lineKm(d.coords), 2)} km</td></tr>
          <tr><td>Cota corona</td><td>${d.cota === null || d.cota === '' || d.cota === undefined ? fmtNum(state.hydro.cotaDefensas, 2) + ' m (por defecto)' : fmtNum(d.cota, 2) + ' m'}</td></tr>
          <tr><td>Estado</td><td>${d.activa ? 'activa' : 'desactivada'}</td></tr></table>
          <div class="btns"><button data-act="def-edit-pop" data-id="${esc(d.id)}">Editar trazado</button></div></div>`)
        .addTo(defLayer);
    }
    for (const o of openEnds()) {
      L.circleMarker(o.p, { radius: 8, color: '#fff', weight: 2, fillColor: '#d62828', fillOpacity: 1, interactive: !drawing && !editingDef })
        .bindTooltip(`Extremo abierto de "${esc(o.d.nombre)}": el terreno acá está a ${fmtNum(o.z, 1)} m, por debajo de la defensa (${fmtNum(o.crest, 1)} m). El agua puede rodearla: continuá la defensa hasta otra o hasta terreno alto.`, { direction: 'top' })
        .addTo(defLayer);
    }
  }
  const list = $('#def-list');
  if (!state.defensas.length) {
    list.innerHTML = `<li class="empty">${state.defensasOsmCargadas ? 'OpenStreetMap no devolvió defensas en la zona. Dibujalas a mano.' : 'Sin defensas. Cargalas de OpenStreetMap o dibujalas.'}</li>`;
    return;
  }
  const ends = openEnds();
  const abiertosDe = (d) => ends.filter((o) => o.d === d).length;
  list.innerHTML = state.defensas.map((d) => `<li>
      <input type="checkbox" data-act="def-toggle" data-id="${esc(d.id)}" ${d.activa ? 'checked' : ''} aria-label="Activar ${esc(d.nombre)}">
      <div class="main" data-act="def-zoom" data-id="${esc(d.id)}"><div title="${esc(d.nombre)}">${esc(d.nombre)}</div>
        <div class="meta">${esc(d.origen)}${d.tipo ? ' · ' + esc(d.tipo) : ''} · ${fmtNum(lineKm(d.coords), 2)} km${abiertosDe(d) ? ` · <span class="text-danger">${ui('alert', 14)} ${abiertosDe(d)} extremo${abiertosDe(d) > 1 ? 's' : ''} abierto${abiertosDe(d) > 1 ? 's' : ''}</span>` : ''}</div></div>
      <input type="number" step="0.01" placeholder="${fmtNum(state.hydro.cotaDefensas, 2)}" title="Cota de coronamiento propia (m IGN). Vacío = cota por defecto" value="${d.cota ?? ''}" data-act="def-cota" data-id="${esc(d.id)}">
      <span class="actions"><button data-act="def-edit" data-id="${esc(d.id)}" title="Editar trazado">${ui('edit')}</button><button data-act="def-del" data-id="${esc(d.id)}" title="Eliminar">${ui('close')}</button></span>
    </li>`).join('');
}
$('#def-list').addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const d = state.defensas.find((x) => x.id === el.dataset.id);
  if (!d) return;
  if (el.dataset.act === 'def-toggle') { d.activa = el.checked; save(state); renderDefenses(); runFlood(); }
  if (el.dataset.act === 'def-zoom') map.fitBounds(L.latLngBounds(d.coords).pad(0.2));
  if (el.dataset.act === 'def-edit') startEditDefense(d);
  if (el.dataset.act === 'def-del' && confirm(`¿Eliminar "${d.nombre}"?`)) {
    state.defensas = state.defensas.filter((x) => x !== d);
    save(state); renderDefenses(); runFlood();
  }
});
$('#def-list').addEventListener('change', (e) => {
  if (e.target.dataset.act !== 'def-cota') return;
  const d = state.defensas.find((x) => x.id === e.target.dataset.id);
  d.cota = e.target.value === '' ? null : +e.target.value;
  save(state); renderDefenses(); runFlood();
});

async function loadOsmDefenses() {
  const b = MODEL_BBOX;
  const bbox = `${b.south},${b.west},${b.north},${b.east}`;
  const q = `[out:json][timeout:60];(way["man_made"="dyke"](${bbox});way["man_made"="embankment"](${bbox});way["embankment"="yes"](${bbox});way["name"~"[Tt]erapl[eé]n|[Dd]efensa"](${bbox}););out geom;`;
  const btn = $('#def-osm');
  btn.disabled = true; btn.textContent = 'Cargando…';
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const known = new Set(state.defensas.map((d) => d.osm).filter(Boolean));
    let added = 0;
    for (const el of data.elements) {
      if (el.type !== 'way' || !el.geometry || known.has(`way/${el.id}`)) continue;
      const t = el.tags || {};
      const tipo = t.man_made === 'dyke' ? 'dique / defensa' : /terapl[eé]n|defensa/i.test(t.name || '') ? 'defensa (por nombre)' : t.highway ? 'terraplén vial' : t.railway ? 'terraplén ferroviario' : 'terraplén';
      state.defensas.push({
        id: uid(), osm: `way/${el.id}`, origen: 'OpenStreetMap', tipo,
        nombre: t.name || (t.man_made === 'dyke' ? 'Defensa sin nombre' : `Terraplén ${t.ref || ''}`.trim()),
        coords: el.geometry.map((g) => [+g.lat.toFixed(6), +g.lon.toFixed(6)]),
        cota: null, activa: true,
      });
      added++;
    }
    state.defensasOsmCargadas = true;
    save(state); renderDefenses(); runFlood();
    toast(added ? `${added} tramos de defensa/terraplén cargados de OpenStreetMap` : 'OpenStreetMap no devolvió defensas nuevas');
  } catch (err) {
    console.error(err);
    toast('No se pudieron traer las defensas de OpenStreetMap: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Cargar de OpenStreetMap';
  }
}
$('#def-osm').onclick = loadOsmDefenses;

let drawing = null;
/** Al dibujar o editar, un clic cerca de una punta (20 px) o vértice (14 px) de otra defensa se pega exactamente a él. */
function snapToDefense(ll, exclude = null) {
  const here = map.latLngToContainerPoint(ll);
  const nearest = (cands, maxPx) => {
    let best = null, bestD = maxPx;
    for (const c of cands) {
      const dpx = here.distanceTo(map.latLngToContainerPoint(c));
      if (dpx < bestD) { bestD = dpx; best = c; }
    }
    return best;
  };
  // Primero las puntas de las defensas (para cerrar huecos), después cualquier vértice.
  const others = state.defensas.filter((d) => d !== exclude && d.coords?.length);
  const ends = others.flatMap((d) => [d.coords[0], d.coords[d.coords.length - 1]]);
  if (drawing?.pts.length > 2) ends.push(drawing.pts[0]); // cerrar el propio trazado
  const best = nearest(ends, 20) || nearest(others.flatMap((d) => d.coords), 14);
  if (best) toast('Unido a una defensa existente');
  return best ? [best[0], best[1]] : [+ll.lat.toFixed(6), +ll.lng.toFixed(6)];
}
/* ---------- Edición del trazado de una defensa ---------- */
let editingDef = null; // { d, orig, hist, layer }
const editLayer = L.layerGroup().addTo(map);
const vtxIcon = (cls) => L.divIcon({ className: 'vtx-icon', iconSize: [0, 0], html: `<span class="vtx ${cls}"></span>` });

function startEditDefense(d) {
  if (!d) return;
  if (drawing) endDrawing();
  if (editingDef) finishEditDefense();
  map.closePopup();
  editingDef = { d, orig: { coords: structuredClone(d.coords), nombre: d.nombre, cota: d.cota }, hist: [] };
  cfg.overlays.defensas = true; $('#ov-defensas').checked = true;
  document.querySelector('.tab[data-tab=inundacion]').click();
  $('#def-edit-title').textContent = d.nombre;
  $('#def-edit-name').value = d.nombre;
  $('#def-edit-cota').value = d.cota ?? '';
  $('#def-edit-cota').placeholder = String(state.hydro.cotaDefensas);
  $('#def-edit-bar').hidden = false;
  $('#def-draw').disabled = true;
  $('.map-wrap').classList.add('drawing');
  map.doubleClickZoom.disable();
  renderDefenses();
  renderEditHandles();
}
function pushEditHistory() {
  editingDef.hist.push(structuredClone(editingDef.d.coords));
  if (editingDef.hist.length > 100) editingDef.hist.shift();
}
function renderEditHandles() {
  editLayer.clearLayers();
  if (!editingDef) return;
  const d = editingDef.d, cs = d.coords;
  const line = L.polyline(cs, { color: '#d97706', weight: 4, dashArray: '8 6', interactive: false }).addTo(editLayer);
  // Puntos intermedios: arrastrar uno agrega un vértice.
  for (let i = 0; i < cs.length - 1; i++) {
    const mid = [(cs[i][0] + cs[i + 1][0]) / 2, (cs[i][1] + cs[i + 1][1]) / 2];
    const m = L.marker(mid, { icon: vtxIcon('mid'), draggable: true, title: 'Arrastrar para agregar un vértice' }).addTo(editLayer);
    m.on('dragstart', () => { pushEditHistory(); cs.splice(i + 1, 0, mid); });
    m.on('drag', (e) => { const p = e.target.getLatLng(); cs[i + 1] = [p.lat, p.lng]; line.setLatLngs(cs); });
    m.on('dragend', (e) => { cs[i + 1] = snapToDefense(e.target.getLatLng(), d); renderEditHandles(); });
  }
  // Vértices: arrastrar para mover, clic para borrar.
  cs.forEach((c, i) => {
    const end = i === 0 || i === cs.length - 1;
    const m = L.marker(c, { icon: vtxIcon(end ? 'end' : ''), draggable: true, title: end ? 'Punta: arrastrar para mover · clic para borrar' : 'Arrastrar para mover · clic para borrar' }).addTo(editLayer);
    m.on('dragstart', () => pushEditHistory());
    m.on('drag', (e) => { const p = e.target.getLatLng(); cs[i] = [p.lat, p.lng]; line.setLatLngs(cs); });
    m.on('dragend', (e) => { cs[i] = snapToDefense(e.target.getLatLng(), d); renderEditHandles(); });
    m.on('click', () => {
      if (cs.length <= 2) return toast('Una defensa necesita al menos dos puntos');
      pushEditHistory(); cs.splice(i, 1); renderEditHandles();
    });
  });
}
function extendEditedDefense(ll) {
  const cs = editingDef.d.coords;
  const p = snapToDefense(ll, editingDef.d);
  pushEditHistory();
  if (map.distance(ll, cs[0]) < map.distance(ll, cs[cs.length - 1])) cs.unshift(p); else cs.push(p);
  renderEditHandles();
}
function closeEditor() {
  editLayer.clearLayers();
  editingDef = null;
  $('#def-edit-bar').hidden = true;
  $('#def-draw').disabled = false;
  $('.map-wrap').classList.remove('drawing');
  map.doubleClickZoom.enable();
}
function finishEditDefense() {
  if (!editingDef) return;
  const d = editingDef.d;
  d.nombre = $('#def-edit-name').value.trim() || d.nombre;
  const c = $('#def-edit-cota').value;
  d.cota = c === '' ? null : +c;
  d.coords = d.coords.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]);
  closeEditor();
  save(state); renderDefenses(); runFlood();
  toast('Defensa actualizada');
}
$('#def-edit-finish').onclick = finishEditDefense;
$('#def-edit-undo').onclick = () => {
  if (!editingDef?.hist.length) return toast('No hay nada para deshacer');
  editingDef.d.coords = editingDef.hist.pop();
  renderEditHandles();
};
$('#def-edit-cancel').onclick = () => {
  if (!editingDef) return;
  Object.assign(editingDef.d, structuredClone(editingDef.orig));
  closeEditor();
  renderDefenses();
};

function endDrawing() {
  if (drawing) map.removeLayer(drawing.line);
  drawing = null;
  $('#def-draw-bar').hidden = true;
  $('.map-wrap').classList.remove('drawing');
  map.doubleClickZoom.enable();
  renderDefenses();
}
$('#def-draw').onclick = () => {
  if (drawing) return;
  if (editingDef) finishEditDefense();
  if (!cfg.overlays.flood) { cfg.overlays.flood = true; $('#ov-flood').checked = true; refreshView(); }
  drawing = { pts: [], line: L.polyline([], { color: '#8b1a1a', weight: 4, dashArray: '6 6' }).addTo(map) };
  $('#def-draw-bar').hidden = false;
  $('.map-wrap').classList.add('drawing');
  map.doubleClickZoom.disable();
  map.closePopup();
  renderDefenses();
};
function finishDrawing() {
  if (!drawing) return;
  const pts = drawing.pts.filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
  if (pts.length < 2) return toast('Marcá al menos dos puntos');
  const cota = $('#def-cota').value;
  state.defensas.push({
    id: uid(), origen: 'dibujada', tipo: '', nombre: $('#def-name').value.trim() || 'Defensa dibujada',
    coords: pts, cota: cota === '' ? null : +cota, activa: true,
  });
  $('#def-name').value = ''; $('#def-cota').value = '';
  endDrawing();
  save(state); renderDefenses(); runFlood();
  toast('Defensa guardada');
}
$('#def-finish').onclick = finishDrawing;
$('#def-undo').onclick = () => { if (drawing) { drawing.pts.pop(); drawing.line.setLatLngs(drawing.pts); } };
$('#def-cancel').onclick = endDrawing;
map.on('dblclick', () => { if (drawing) finishDrawing(); });

/* ---------- Ingresos de agua ---------- */
const seedLayer = L.layerGroup().addTo(map);
const SEED_COLORS = { parana: '#1565c0', salado: '#2e7d32' };
function renderSeeds() {
  seedLayer.clearLayers();
  if (!cfg.overlays.flood) return;
  for (const rid of ['parana', 'salado']) {
    state.hydro[rid].ingresos.forEach((ll, i) => {
      L.marker(ll, {
        draggable: true, title: `Ingreso de agua: ${state.hydro[rid].nombre} (arrastrar al cauce)`,
        icon: L.divIcon({ className: 'seed-icon', iconSize: [14, 14], html: `<span style="background:${SEED_COLORS[rid]}"></span>` }),
      }).on('dragend', (e) => {
        const p = e.target.getLatLng();
        state.hydro[rid].ingresos[i] = [+p.lat.toFixed(5), +p.lng.toFixed(5)];
        save(state);
        runFlood();
      }).addTo(seedLayer);
    });
  }
}
$('#seeds-reset').onclick = () => {
  const d = defaultHydro();
  state.hydro.parana.ingresos = d.parana.ingresos;
  state.hydro.salado.ingresos = d.salado.ingresos;
  save(state); renderSeeds(); runFlood();
};

/* ------------------------------------------------------------------ */
/* Puntos de interés                                                   */
/* ------------------------------------------------------------------ */
const influenceLayer = L.layerGroup().addTo(map);
const poiLayer = L.layerGroup().addTo(map);
const markers = new Map(); // id -> marker

/* ---------- Campos, íconos, criticidad, áreas ---------- */
const fieldByKey = (k) => state.campos.find((c) => c.clave === k);
const fieldLabel = (k) => {
  const c = fieldByKey(k);
  return c ? c.nombre + (c.unidad ? ` (${c.unidad})` : '') : k;
};
const fieldsForCategory = (catId) => state.campos.filter((c) => !c.categorias?.length || c.categorias.includes(catId));
const critById = (id) => CRITICIDAD.find((c) => c.id === id);
const TIPO_LABEL = { numero: 'Número', texto: 'Texto', lista: 'Lista', si_no: 'Sí / No' };

function fmtField(k, v) {
  const c = fieldByKey(k);
  const s = typeof v === 'number' ? v.toLocaleString('es-AR') : String(v);
  return c?.unidad && typeof v === 'number' ? `${s} ${c.unidad}` : s;
}
function allMetaKeys(numericOnly = false) {
  const keys = state.campos.filter((c) => !numericOnly || c.tipo === 'numero').map((c) => c.clave);
  return keys.sort((a, b) => fieldLabel(a).localeCompare(fieldLabel(b), 'es'));
}
const poiIconKey = (p) => p.icono || catById(p.categoria).icono || 'marker';

/** Radio del área de influencia en metros (0 = sin área). */
function influenceRadius(f) {
  const p = f.properties;
  if (p.radio !== '' && p.radio != null && Number.isFinite(+p.radio)) return Math.max(0, +p.radio);
  const inf = catById(p.categoria).influencia;
  if (!inf || inf.modo === 'ninguno') return 0;
  if (inf.modo === 'fijo') return Math.max(0, +inf.radio || 0);
  const v = +p.meta?.[inf.campo];
  if (!Number.isFinite(v) || v <= 0) return 0;
  const r = v * (Number.isFinite(+inf.factor) ? +inf.factor : 1);
  return Math.min(+inf.max > 0 ? +inf.max : Infinity, Math.max(+inf.min || 0, r));
}
function describeInfluence(cat) {
  const inf = cat.influencia || {};
  if (inf.modo === 'fijo') return `radio ${fmtNum(inf.radio, 0)} m`;
  if (inf.modo === 'campo') return `radio según ${fieldLabel(inf.campo)}`;
  return 'sin área';
}
const chipHtml = (color, key, size = 22) =>
  `<span class="chip" style="background:${esc(color)};width:${size}px;height:${size}px">${iconHtml(key, Math.round(size * 0.55))}</span>`;

function matches(f) {
  const p = f.properties, F = cfg.filters;
  if (F.hiddenCats.includes(p.categoria)) return false;
  if ((F.hiddenCrit || []).includes(p.criticidad || 'sin')) return false;
  if (F.text) {
    const hay = [p.nombre, p.descripcion, (p.tags || []).join(' '), ...Object.entries(p.meta || {}).flat()].join(' ').toLowerCase();
    if (!hay.includes(F.text.toLowerCase())) return false;
  }
  if (F.tag && !(p.tags || []).some((t) => t.toLowerCase() === F.tag.trim().toLowerCase())) return false;
  if (F.field && F.value !== '') {
    const v = p.meta?.[F.field];
    if (v === undefined || v === '') return false;
    const target = parseValue(F.value);
    if (F.op === '~') {
      if (!String(v).toLowerCase().includes(String(F.value).toLowerCase())) return false;
    } else if (typeof target === 'number' && typeof v === 'number') {
      if (F.op === '>=' && !(v >= target)) return false;
      if (F.op === '<=' && !(v <= target)) return false;
      if (F.op === '=' && v !== target) return false;
    } else if (F.op === '=') {
      if (String(v).toLowerCase() !== String(F.value).toLowerCase()) return false;
    } else return false;
  }
  if (F.zmin !== '' && F.zmin != null && !(typeof p.cota === 'number' && p.cota >= +F.zmin)) return false;
  if (F.zmax !== '' && F.zmax != null && !(typeof p.cota === 'number' && p.cota <= +F.zmax)) return false;
  return true;
}
const filteredPois = () => state.pois.filter(matches);

function poiPopup(f) {
  const p = f.properties, c = catById(p.categoria), cr = critById(p.criticidad);
  const [lng, lat] = f.geometry.coordinates;
  const meta = Object.entries(p.meta || {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) =>
    `<tr><td>${esc(fieldByKey(k)?.nombre || k)}</td><td>${esc(fmtField(k, v))}</td></tr>`).join('');
  const depth = poiDepth(f);
  const flood = depth > 0 ? `<tr><td>Escenario</td><td style="color:#1e64dc"><b>Bajo el agua (${fmtNum(depth, 2)} m)</b></td></tr>` : '';
  const r = influenceRadius(f);
  let area = '';
  if (r > 0) {
    const here = L.latLng(lat, lng);
    const inside = state.pois.filter((g) => g !== f && map.distance(here, [g.geometry.coordinates[1], g.geometry.coordinates[0]]) <= r);
    area = `<tr><td>Área de influencia</td><td>${fmtNum(r, 0)} m · ${inside.length} punto${inside.length === 1 ? '' : 's'} dentro</td></tr>`;
  }
  return `<div class="popup">
    <h3>${esc(p.nombre)}</h3>
    <div class="row" style="margin:0">${chipHtml(c.color, poiIconKey(p))}<b>${esc(c.nombre)}</b>
      ${cr ? `<span class="crit-tag"><i style="background:${cr.color}"></i>${esc(cr.nombre)}</span>` : ''}</div>
    ${p.descripcion ? `<p style="margin:6px 0">${esc(p.descripcion)}</p>` : ''}
    ${(p.tags || []).length ? `<div class="tags">${p.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    <table>
      <tr><td>Cota</td><td>${typeof p.cota === 'number' ? fmtNum(p.cota) + ' m' : '—'}</td></tr>
      ${area}${flood}${meta}
      <tr><td>Coord.</td><td>${lat.toFixed(5)}, ${lng.toFixed(5)}</td></tr>
    </table>
    <div class="btns">
      <button data-act="edit-poi" data-id="${esc(p.id)}">Editar</button>
      <button data-act="zoom-poi" data-id="${esc(p.id)}">Acercar</button>
    </div>
  </div>`;
}

function poiIcon(f) {
  const p = f.properties, c = catById(p.categoria), cr = critById(p.criticidad);
  const s = cr?.id === 'critica' ? 30 : 26;
  const cls = ['poi-pin', cr ? 'has-crit crit-' + cr.id : '', poiDepth(f) > 0 ? 'flooded' : ''].join(' ');
  return L.divIcon({
    className: 'poi-icon', iconSize: [s, s], iconAnchor: [s / 2, s / 2], popupAnchor: [0, -s / 2],
    html: `<span class="${cls}" style="width:${s}px;height:${s}px;background:${esc(c.color)};${cr ? `--crit:${cr.color}` : ''}">${iconHtml(poiIconKey(p), Math.round(s * 0.55))}</span>`,
  });
}

function renderPois() {
  poiLayer.clearLayers();
  influenceLayer.clearLayers();
  markers.clear();
  const list = filteredPois();
  if (cfg.overlays.pois) {
    for (const f of list) {
      const [lng, lat] = f.geometry.coordinates;
      if (cfg.overlays.influencia) {
        const r = influenceRadius(f);
        if (r > 0) {
          const cr = critById(f.properties.criticidad), color = cr?.color || catById(f.properties.categoria).color;
          L.circle([lat, lng], { radius: r, color, weight: 1.5, fillColor: color, fillOpacity: 0.12, dashArray: cr ? null : '5 5', interactive: false }).addTo(influenceLayer);
        }
      }
      const m = L.marker([lat, lng], { icon: poiIcon(f), draggable: true, title: f.properties.nombre, riseOnHover: true })
        .bindPopup(() => poiPopup(f), { maxWidth: 320 });
      m.on('dragend', async () => {
        const ll = m.getLatLng();
        f.geometry.coordinates = [+ll.lng.toFixed(6), +ll.lat.toFixed(6)];
        if (f.properties.cotaFuente !== 'manual') f.properties.cota = await getElevation(ll).catch(() => f.properties.cota);
        save(state);
        refreshData();
        toast('Punto movido');
      });
      m.addTo(poiLayer);
      markers.set(f.properties.id, m);
    }
  }
  renderPoiList(list);
}

function renderPoiList(list) {
  $('#poi-count').textContent = list.length === state.pois.length
    ? `${list.length} puntos` : `${list.length} de ${state.pois.length} puntos`;
  $('#poi-list').innerHTML = list.length ? list
    .slice().sort((a, b) => a.properties.nombre.localeCompare(b.properties.nombre, 'es'))
    .map((f) => {
      const p = f.properties, c = catById(p.categoria), cr = critById(p.criticidad);
      return `<li data-act="zoom-poi" data-id="${esc(p.id)}">
        ${chipHtml(c.color, poiIconKey(p))}
        <div class="main"><div>${esc(p.nombre)}</div>
          <div class="meta">${esc(c.nombre)}${cr ? ` · <span class="crit-tag"><i style="background:${cr.color}"></i>${esc(cr.nombre)}</span>` : ''}${typeof p.cota === 'number' ? ' · ' + fmtNum(p.cota) + ' m' : ''}${poiDepth(f) > 0 ? ` · <span class="text-water">${ui('water', 14)} ${fmtNum(poiDepth(f), 2)} m</span>` : ''}</div></div>
        <span class="actions"><button data-act="edit-poi" data-id="${esc(p.id)}" title="Editar">${ui('edit')}</button></span>
      </li>`;
    }).join('') : '<li class="empty">No hay puntos que coincidan con los filtros.</li>';
}

async function ensureCotas(features = state.pois, recompute = false) {
  const pending = features.filter((f) => typeof f.properties.cota !== 'number' || (recompute && f.properties.cotaFuente !== 'manual'));
  if (!pending.length) return;
  for (let i = 0; i < pending.length; i += 8) {
    await Promise.all(pending.slice(i, i + 8).map(async (f) => {
      const [lng, lat] = f.geometry.coordinates;
      try { f.properties.cota = await getElevation([lat, lng]); f.properties.cotaFuente = 'modelo'; } catch { /* sin conexión al MDE */ }
    }));
  }
  save(state);
  refreshData();
}

/* ---------- Selector de íconos ---------- */
let iconPick = null; // callback
function openIconPicker(current, { allowDefault = false } = {}, cb) {
  iconPick = cb;
  $('#icon-default').hidden = !allowDefault;
  $('#icon-text').value = current?.startsWith?.('txt:') ? current.slice(4) : '';
  $('#icon-grid').innerHTML = ICON_GROUPS.map(([g, items]) => `<h3>${esc(g)}</h3><div class="grid">${items.map(([k, label]) =>
    `<button type="button" data-icon="${k}" class="${k === current ? 'selected' : ''}">${chipHtml('#5d6878', k, 30)}${esc(label)}</button>`).join('')}</div>`).join('');
  $('#icon-dialog').showModal();
}
function pickIcon(v) {
  $('#icon-dialog').close();
  if (iconPick) iconPick(v);
  iconPick = null;
}
$('#icon-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-icon]');
  if (b) pickIcon(b.dataset.icon);
});
$('#icon-default').onclick = () => pickIcon(null);
$('#icon-text-ok').onclick = () => {
  const t = $('#icon-text').value.trim();
  if (t) pickIcon('txt:' + [...t].slice(0, 2).join(''));
};

/* ---------- Formulario de punto ---------- */
const dlg = $('#poi-dialog');
const form = $('#poi-form');
let editing = null; // { feature | null, latlng, icono, autoCota }

function metaRow(k = '', v = '') {
  const div = document.createElement('div');
  div.className = 'meta-row';
  div.innerHTML = `<input placeholder="dato" value="${esc(k)}" list="meta-keys"><input placeholder="valor" value="${esc(v)}"><button type="button" title="Quitar">${ui('close')}</button>`;
  div.querySelector('button').onclick = () => div.remove();
  return div;
}
const metaKeysList = document.createElement('datalist');
metaKeysList.id = 'meta-keys';
document.body.appendChild(metaKeysList);

function fieldInput(c, v) {
  const val = v ?? '';
  const id = `fi-${c.clave}`;
  let input;
  if (c.tipo === 'lista') {
    const opts = [...new Set([...(c.opciones || []), ...(val !== '' ? [String(val)] : [])])];
    input = `<select id="${id}" data-key="${esc(c.clave)}"><option value=""></option>${opts.map((o) => `<option ${String(val) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  } else if (c.tipo === 'si_no') {
    input = `<select id="${id}" data-key="${esc(c.clave)}"><option value=""></option><option ${val === 'Sí' ? 'selected' : ''}>Sí</option><option ${val === 'No' ? 'selected' : ''}>No</option></select>`;
  } else {
    input = `<input id="${id}" data-key="${esc(c.clave)}" ${c.tipo === 'numero' ? 'type="number" step="any"' : ''} value="${esc(val)}">`;
  }
  return `<label for="${id}">${esc(c.nombre)}${c.unidad ? ` <span class="unit">(${esc(c.unidad)})</span>` : ''}${input}</label>`;
}
function renderMetaSections(catId, meta) {
  const defs = fieldsForCategory(catId);
  const shown = new Set(defs.map((c) => c.clave));
  $('#field-inputs').innerHTML = defs.length ? defs.map((c) => fieldInput(c, meta[c.clave])).join('')
    : '<p class="hint">Esta categoría no tiene campos. Podés asignarle campos en Puntos → Campos de datos.</p>';
  const rows = $('#meta-rows');
  rows.innerHTML = '';
  const extra = Object.entries(meta).filter(([k]) => !shown.has(k));
  extra.forEach(([k, v]) => rows.appendChild(metaRow(k, v)));
  $('#meta-extra').open = extra.length > 0;
}
function collectMeta() {
  const meta = {};
  for (const el of $('#field-inputs').querySelectorAll('[data-key]')) {
    const c = fieldByKey(el.dataset.key);
    if (el.value === '') continue;
    meta[el.dataset.key] = c?.tipo === 'numero' ? parseValue(el.value) : el.value;
  }
  for (const row of $('#meta-rows').children) {
    const [k, v] = row.querySelectorAll('input');
    const key = k.value.trim();
    if (!key) continue;
    // Si escribieron el nombre visible de un campo, se usa su clave.
    const byName = state.campos.find((c) => c.nombre.toLowerCase() === key.toLowerCase());
    meta[byName ? byName.clave : key] = parseValue(v.value);
  }
  return meta;
}
function updateIconButton() {
  const cat = catById(form.categoria.value);
  $('#poi-icon-btn').innerHTML = chipHtml(cat.color, editing?.icono || cat.icono || 'marker', 26);
}
function updateRadioHint() {
  const cat = catById(form.categoria.value);
  form.radio.placeholder = cat.influencia?.modo === 'fijo' ? String(cat.influencia.radio) : '';
  $('#poi-radio-hint').textContent = `Área de la categoría: ${describeInfluence(cat)}. Escribí un radio para este punto solo si querés reemplazarla (0 = sin área).`;
}

async function openPoiDialog(feature, latlng) {
  editing = { feature, latlng: feature ? L.latLng(feature.geometry.coordinates[1], feature.geometry.coordinates[0]) : L.latLng(latlng) };
  const p = feature?.properties || { nombre: '', categoria: state.categories[0]?.id, descripcion: '', tags: [], meta: {} };
  editing.icono = p.icono || null;
  $('#poi-dialog-title').textContent = feature ? 'Editar punto de interés' : 'Nuevo punto de interés';
  form.categoria.innerHTML = state.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.nombre)}</option>`).join('');
  form.criticidad.innerHTML = '<option value="">Sin definir</option>' + CRITICIDAD.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join('');
  form.nombre.value = p.nombre;
  form.categoria.value = p.categoria;
  form.criticidad.value = p.criticidad || '';
  form.radio.value = p.radio ?? '';
  form.descripcion.value = p.descripcion || '';
  form.tags.value = (p.tags || []).join(', ');
  form.cota.value = typeof p.cota === 'number' ? p.cota : '';
  editing.autoCota = p.cotaFuente === 'manual' ? null : (typeof p.cota === 'number' ? p.cota : null);
  metaKeysList.innerHTML = state.campos.map((c) => `<option value="${esc(c.clave)}">${esc(c.nombre)}</option>`).join('');
  renderMetaSections(p.categoria, { ...(p.meta || {}) });
  updateIconButton();
  updateRadioHint();
  $('#poi-delete').hidden = !feature;
  $('#poi-coords').textContent = `Coordenadas: ${editing.latlng.lat.toFixed(6)}, ${editing.latlng.lng.toFixed(6)}`;
  map.closePopup();
  dlg.showModal();
  if (!feature) {
    form.cota.placeholder = '…';
    getElevation(editing.latlng).then((z) => { if (editing) editing.autoCota = z; if (form.cota.value === '' && z !== null) form.cota.value = z; }).catch(() => {}).finally(() => { form.cota.placeholder = ''; });
  }
}
$('#meta-add').onclick = () => { $('#meta-extra').open = true; $('#meta-rows').appendChild(metaRow()); };
form.categoria.addEventListener('change', () => {
  renderMetaSections(form.categoria.value, collectMeta());
  updateIconButton();
  updateRadioHint();
});
$('#poi-icon-btn').onclick = () => openIconPicker(editing?.icono || catById(form.categoria.value).icono, { allowDefault: true }, (v) => {
  if (!editing) return;
  editing.icono = v;
  updateIconButton();
});

form.addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'ok' || !editing) return;
  const props = {
    nombre: form.nombre.value.trim(),
    categoria: form.categoria.value,
    criticidad: form.criticidad.value || undefined,
    icono: editing.icono || undefined,
    radio: form.radio.value === '' ? undefined : Math.max(0, +form.radio.value),
    descripcion: form.descripcion.value.trim(),
    tags: form.tags.value.split(',').map((t) => t.trim()).filter(Boolean),
    cota: form.cota.value === '' ? undefined : +form.cota.value,
    cotaFuente: form.cota.value === '' || (editing.autoCota != null && Math.abs(+form.cota.value - editing.autoCota) < 0.05) ? 'modelo' : 'manual',
    meta: collectMeta(),
  };
  let target;
  if (editing.feature) {
    target = editing.feature;
    Object.assign(target.properties, props, { modificado: new Date().toISOString() });
  } else {
    target = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [+editing.latlng.lng.toFixed(6), +editing.latlng.lat.toFixed(6)] },
      properties: { id: uid(), ...props, creado: new Date().toISOString() },
    };
    state.pois.push(target);
  }
  for (const k of ['criticidad', 'icono', 'radio', 'cota']) if (target.properties[k] === undefined) delete target.properties[k];
  editing = null;
  const nuevos = registerMissingFields(state);
  save(state);
  refreshData();
  if (typeof target.properties.cota !== 'number') ensureCotas([target]);
  toast(nuevos ? `Punto guardado (${nuevos} campo${nuevos > 1 ? 's' : ''} nuevo${nuevos > 1 ? 's' : ''})` : 'Punto guardado');
});
$('#poi-delete').onclick = () => {
  if (!editing?.feature || !confirm(`¿Eliminar "${editing.feature.properties.nombre}"?`)) return;
  state.pois = state.pois.filter((f) => f !== editing.feature);
  editing = null;
  dlg.close();
  save(state);
  refreshData();
  toast('Punto eliminado');
};

function zoomToPoi(id) {
  const f = state.pois.find((x) => x.properties.id === id);
  if (!f) return;
  const [lng, lat] = f.geometry.coordinates;
  map.setView([lat, lng], Math.max(map.getZoom(), 16));
  const m = markers.get(id);
  if (m) m.openPopup();
  else L.popup().setLatLng([lat, lng]).setContent(poiPopup(f) + '<p class="hint">(oculto por los filtros)</p>').openOn(map);
}

$('#poi-fit').onclick = () => {
  const list = filteredPois();
  if (!list.length) return;
  map.fitBounds(L.latLngBounds(list.map((f) => [f.geometry.coordinates[1], f.geometry.coordinates[0]])).pad(0.15));
};

/* ---------- Categorías ---------- */
function renderCategories() {
  const counts = {};
  state.pois.forEach((f) => { counts[f.properties.categoria] = (counts[f.properties.categoria] || 0) + 1; });
  $('#cat-list').innerHTML = state.categories.map((c) => `<li data-act="cat-edit" data-id="${esc(c.id)}" title="Editar categoría">
      ${chipHtml(c.color, c.icono || 'marker')}
      <div class="main"><div>${esc(c.nombre)}</div><div class="meta">${counts[c.id] || 0} puntos · ${esc(describeInfluence(c))}</div></div>
      <span class="actions"><button data-act="cat-edit" data-id="${esc(c.id)}" title="Editar">${ui('edit')}</button></span>
    </li>`).join('');
}
const catDlg = $('#cat-dialog'), catForm = $('#cat-edit-form');
let editingCat = null; // { cat | null, icono }
function syncCatModo() {
  catForm.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== catForm.modo.value; });
}
function openCategoryDialog(cat) {
  const inf = { modo: 'ninguno', radio: 500, campo: '', factor: 1, min: 0, max: 5000, ...(cat?.influencia || {}) };
  editingCat = { cat, icono: cat?.icono || 'marker' };
  $('#cat-dialog-title').textContent = cat ? 'Editar categoría' : 'Nueva categoría';
  catForm.nombre.value = cat?.nombre || '';
  catForm.color.value = cat?.color || '#6a4c93';
  catForm.modo.value = inf.modo;
  catForm.radio.value = inf.radio;
  const numericos = state.campos.filter((c) => c.tipo === 'numero');
  catForm.campo.innerHTML = numericos.length
    ? numericos.map((c) => `<option value="${esc(c.clave)}">${esc(fieldLabel(c.clave))}</option>`).join('')
    : '<option value="">(no hay campos numéricos)</option>';
  catForm.campo.value = inf.campo || numericos[0]?.clave || '';
  catForm.factor.value = inf.factor;
  catForm.min.value = inf.min;
  catForm.max.value = inf.max;
  $('#cat-delete').hidden = !cat || cat.id === 'otro';
  $('#cat-icon-btn').innerHTML = chipHtml(catForm.color.value, editingCat.icono, 26);
  syncCatModo();
  catDlg.showModal();
}
catForm.modo.addEventListener('change', syncCatModo);
catForm.color.addEventListener('input', () => { $('#cat-icon-btn').innerHTML = chipHtml(catForm.color.value, editingCat.icono, 26); });
$('#cat-icon-btn').onclick = () => openIconPicker(editingCat.icono, {}, (v) => {
  editingCat.icono = v || 'marker';
  $('#cat-icon-btn').innerHTML = chipHtml(catForm.color.value, editingCat.icono, 26);
});
$('#cat-new').onclick = () => openCategoryDialog(null);
catForm.addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'ok' || !editingCat) return;
  const data = {
    nombre: catForm.nombre.value.trim(), color: catForm.color.value, icono: editingCat.icono,
    influencia: {
      modo: catForm.modo.value, radio: +catForm.radio.value || 0, campo: catForm.campo.value,
      factor: catForm.factor.value === '' ? 1 : +catForm.factor.value, min: +catForm.min.value || 0, max: +catForm.max.value || 0,
    },
  };
  if (editingCat.cat) Object.assign(editingCat.cat, data);
  else {
    let id = data.nombre.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || uid();
    if (state.categories.some((c) => c.id === id)) id += '-' + uid().slice(0, 4);
    state.categories.push({ id, ...data });
  }
  editingCat = null;
  save(state);
  refreshData();
  toast('Categoría guardada');
});
$('#cat-delete').onclick = () => {
  const c = editingCat?.cat;
  if (!c || !confirm(`¿Eliminar la categoría "${c.nombre}"? Sus puntos pasan a "Otro".`)) return;
  ensureOtherCategory();
  state.pois.forEach((f) => { if (f.properties.categoria === c.id) f.properties.categoria = 'otro'; });
  state.categories = state.categories.filter((x) => x.id !== c.id);
  state.campos.forEach((fd) => { fd.categorias = (fd.categorias || []).filter((x) => x !== c.id); });
  cfg.filters.hiddenCats = cfg.filters.hiddenCats.filter((x) => x !== c.id);
  editingCat = null;
  catDlg.close();
  save(state);
  refreshData();
};
function ensureOtherCategory() {
  if (!state.categories.some((c) => c.id === 'otro')) {
    state.categories.push({ id: 'otro', nombre: 'Otro', color: '#6c757d', icono: 'marker', influencia: { modo: 'ninguno', radio: 500, campo: '', factor: 1, min: 0, max: 5000 } });
  }
}

/* ---------- Campos de datos ---------- */
const fieldUsage = (k) => state.pois.filter((f) => f.properties.meta && f.properties.meta[k] !== undefined && f.properties.meta[k] !== '').length;
function renderFields() {
  $('#field-list').innerHTML = state.campos.length ? state.campos
    .slice().sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    .map((c) => {
      const cats = c.categorias?.length ? c.categorias.map((id) => catById(id).nombre).join(', ') : 'todas las categorías';
      return `<li data-act="field-edit" data-key="${esc(c.clave)}" title="Editar campo">
        <div class="main"><div>${esc(c.nombre)}${c.unidad ? ` <span class="meta">(${esc(c.unidad)})</span>` : ''}</div>
          <div class="meta">${TIPO_LABEL[c.tipo] || c.tipo} · ${fieldUsage(c.clave)} puntos · ${esc(cats)}</div></div>
        <span class="actions"><button data-act="field-edit" data-key="${esc(c.clave)}" title="Editar">${ui('edit')}</button></span>
      </li>`;
    }).join('') : '<li class="empty">No hay campos. Creá uno o cargá datos en un punto.</li>';
}
const fieldDlg = $('#field-dialog'), fieldForm = $('#field-form');
let editingField = null;
const slug = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
function syncFieldTipo() {
  fieldForm.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== fieldForm.tipo.value; });
}
function openFieldDialog(fd) {
  editingField = fd;
  $('#field-dialog-title').textContent = fd ? 'Editar campo' : 'Nuevo campo';
  fieldForm.nombre.value = fd?.nombre || '';
  fieldForm.unidad.value = fd?.unidad || '';
  fieldForm.tipo.value = fd?.tipo || 'numero';
  fieldForm.clave.value = fd?.clave || '';
  fieldForm.clave.readOnly = !!fd;
  fieldForm.clave.title = fd ? 'La clave no se puede cambiar: los datos de los puntos están guardados con ella.' : 'minúsculas, números y _';
  fieldForm.opciones.value = (fd?.opciones || []).join(', ');
  $('#field-cats').innerHTML = state.categories.map((c) => `<label class="check">
    <input type="checkbox" value="${esc(c.id)}" ${fd?.categorias?.includes(c.id) ? 'checked' : ''}> ${chipHtml(c.color, c.icono || 'marker', 18)} ${esc(c.nombre)}</label>`).join('');
  const n = fd ? fieldUsage(fd.clave) : 0;
  $('#field-usage').textContent = fd ? `Cargado en ${n} punto${n === 1 ? '' : 's'}.` : '';
  $('#field-delete').hidden = !fd;
  syncFieldTipo();
  fieldDlg.showModal();
}
fieldForm.tipo.addEventListener('change', syncFieldTipo);
fieldForm.nombre.addEventListener('input', () => { if (!editingField) fieldForm.clave.value = slug(fieldForm.nombre.value); });
$('#field-new').onclick = () => openFieldDialog(null);
fieldForm.addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'ok') return;
  const clave = editingField ? editingField.clave : slug(fieldForm.clave.value || fieldForm.nombre.value);
  if (!clave) { e.preventDefault(); return toast('Escribí un nombre para el campo'); }
  if (!editingField && state.campos.some((c) => c.clave === clave)) { e.preventDefault(); return toast(`Ya existe un campo con la clave "${clave}"`); }
  const data = {
    clave, nombre: fieldForm.nombre.value.trim(), tipo: fieldForm.tipo.value, unidad: fieldForm.unidad.value.trim(),
    opciones: fieldForm.opciones.value.split(',').map((o) => o.trim()).filter(Boolean),
    categorias: [...$('#field-cats').querySelectorAll('input:checked')].map((i) => i.value),
  };
  if (editingField) {
    if (data.tipo === 'numero' && editingField.tipo !== 'numero') {
      state.pois.forEach((f) => { const m = f.properties.meta; if (m && m[clave] !== undefined) m[clave] = parseValue(String(m[clave])); });
    }
    Object.assign(editingField, data);
  } else state.campos.push(data);
  editingField = null;
  save(state);
  refreshData();
  toast('Campo guardado');
});
$('#field-delete').onclick = () => {
  const fd = editingField;
  if (!fd) return;
  const n = fieldUsage(fd.clave);
  if (!confirm(n ? `¿Eliminar el campo "${fd.nombre}"? Se borra el dato en los ${n} puntos que lo tienen.` : `¿Eliminar el campo "${fd.nombre}"?`)) return;
  state.pois.forEach((f) => { if (f.properties.meta) delete f.properties.meta[fd.clave]; });
  state.campos = state.campos.filter((c) => c !== fd);
  if (cfg.filters.field === fd.clave) cfg.filters.field = '';
  if (cfg.heat.weight === fd.clave) cfg.heat.weight = '';
  editingField = null;
  fieldDlg.close();
  save(state);
  refreshData();
  toast('Campo eliminado');
};

/* ------------------------------------------------------------------ */
/* Filtros                                                             */
/* ------------------------------------------------------------------ */
function renderFilterCats() {
  $('#f-cats').innerHTML = state.categories.map((c) => `<label class="check">
    <input type="checkbox" value="${esc(c.id)}" ${cfg.filters.hiddenCats.includes(c.id) ? '' : 'checked'}>
    ${chipHtml(c.color, c.icono || 'marker', 18)} ${esc(c.nombre)}</label>`).join('');
  const hc = cfg.filters.hiddenCrit || [];
  $('#f-crit').innerHTML = [...CRITICIDAD, { id: 'sin', nombre: 'Sin definir', color: '#9aa5b4' }].map((c) => `<label class="check">
    <input type="checkbox" value="${c.id}" ${hc.includes(c.id) ? '' : 'checked'}>
    <span class="swatch" style="background:${c.color}"></span> ${esc(c.nombre)}</label>`).join('');
}
function renderFilterOptions() {
  const tags = [...new Set(state.pois.flatMap((f) => f.properties.tags || []))].sort();
  $('#tag-options').innerHTML = tags.map((t) => `<option value="${esc(t)}">`).join('');
  const sel = $('#f-field');
  sel.innerHTML = '<option value="">(campo)</option>' + allMetaKeys().map((k) => `<option value="${esc(k)}">${esc(fieldLabel(k))}</option>`).join('');
  sel.value = cfg.filters.field;
}
function syncFilterControls() {
  const F = cfg.filters;
  $('#f-text').value = F.text; $('#f-tag').value = F.tag;
  $('#f-op').value = F.op; $('#f-value').value = F.value;
  $('#f-zmin').value = F.zmin; $('#f-zmax').value = F.zmax;
  renderFilterCats(); renderFilterOptions();
}
function updateFilterSummary() {
  const n = filteredPois().length;
  $('#filter-summary').textContent = `${n} de ${state.pois.length} puntos visibles`;
}
const onFilterChange = debounce(() => {
  const F = cfg.filters;
  F.text = $('#f-text').value; F.tag = $('#f-tag').value;
  F.field = $('#f-field').value; F.op = $('#f-op').value; F.value = $('#f-value').value;
  F.zmin = $('#f-zmin').value; F.zmax = $('#f-zmax').value;
  F.hiddenCats = [...$('#f-cats').querySelectorAll('input')].filter((i) => !i.checked).map((i) => i.value);
  F.hiddenCrit = [...$('#f-crit').querySelectorAll('input')].filter((i) => !i.checked).map((i) => i.value);
  persist();
  refreshView();
}, 150);
$('#panel-filtros').addEventListener('input', onFilterChange);
$('#panel-filtros').addEventListener('change', onFilterChange);
$('#f-clear').onclick = () => { cfg.filters = emptyFilters(); syncFilterControls(); persist(); refreshView(); };

/* ------------------------------------------------------------------ */
/* Mapa de calor                                                       */
/* ------------------------------------------------------------------ */
const heatLayer = L.heatLayer([], { radius: 30, blur: 20, max: 1, maxZoom: 12 });

function heatFeatures() {
  if (cfg.heat.source === 'pois') return filteredPois().map((f) => ({ f, props: f.properties.meta || {} }));
  const dl = state.dataLayers.find((d) => d.id === cfg.heat.source);
  if (!dl) return [];
  return pointFeatures(dl.geojson).map((f) => ({ f, props: f.properties || {} }));
}
function heatWeightOptions() {
  if (cfg.heat.source === 'pois') return allMetaKeys(true);
  const keys = new Set();
  for (const { props } of heatFeatures()) {
    for (const [k, v] of Object.entries(props)) if (typeof parseValue(v) === 'number') keys.add(k);
  }
  return [...keys].sort();
}
function renderHeatControls() {
  const src = $('#heat-source');
  src.innerHTML = '<option value="pois">Puntos de interés (filtrados)</option>' +
    state.dataLayers.map((d) => `<option value="${esc(d.id)}">Capa: ${esc(d.nombre)}</option>`).join('');
  if (![...src.options].some((o) => o.value === cfg.heat.source)) cfg.heat.source = 'pois';
  src.value = cfg.heat.source;
  const w = $('#heat-weight');
  w.innerHTML = '<option value="">(sin peso: densidad de puntos)</option>' + heatWeightOptions().map((k) => `<option value="${esc(k)}">${esc(cfg.heat.source === 'pois' ? fieldLabel(k) : k)}</option>`).join('');
  w.value = cfg.heat.weight;
  if (w.value !== cfg.heat.weight) cfg.heat.weight = '';
  for (const k of ['radius', 'blur', 'max']) {
    $('#heat-' + k).value = cfg.heat[k];
    $(`#heat-${k}-label`).textContent = cfg.heat[k];
  }
}
function updateHeat() {
  const on = !!cfg.overlays.heat;
  if (!on) { if (map.hasLayer(heatLayer)) map.removeLayer(heatLayer); return; }
  const items = heatFeatures();
  const wk = cfg.heat.weight;
  let maxW = 1;
  if (wk) maxW = Math.max(1e-9, ...items.map(({ props }) => Math.abs(+parseValue(props[wk]) || 0)));
  const pts = items.map(({ f, props }) => {
    const [lng, lat] = f.geometry.coordinates;
    const w = wk ? Math.abs(+parseValue(props[wk]) || 0) / maxW : 1;
    return [lat, lng, w];
  }).filter((p) => p[2] > 0);
  heatLayer.setOptions({ radius: +cfg.heat.radius, blur: +cfg.heat.blur, max: +cfg.heat.max });
  if (!map.hasLayer(heatLayer)) heatLayer.addTo(map);
  heatLayer.setLatLngs(pts);
}
$('#panel-calor').addEventListener('input', (e) => {
  const id = e.target.id;
  if (id === 'heat-source') { cfg.heat.source = e.target.value; cfg.heat.weight = ''; renderHeatControls(); }
  else if (id === 'heat-weight') cfg.heat.weight = e.target.value;
  else if (/^heat-(radius|blur|max)$/.test(id)) {
    const k = id.slice(5);
    cfg.heat[k] = +e.target.value;
    $(`#heat-${k}-label`).textContent = e.target.value;
  }
  if (!cfg.overlays.heat) { cfg.overlays.heat = true; $('#ov-heat').checked = true; }
  updateHeat();
  persist();
});

/* ------------------------------------------------------------------ */
/* Capas de datos (GeoJSON importado / OpenStreetMap)                  */
/* ------------------------------------------------------------------ */
const OSM_PRESETS = {
  hospitales: { nombre: 'Hospitales y centros de salud', q: ['nwr["amenity"~"^(hospital|clinic|doctors)$"]'], color: '#e63946', categoria: 'salud' },
  escuelas: { nombre: 'Escuelas y universidades', q: ['nwr["amenity"~"^(school|kindergarten|college|university)$"]'], color: '#1d6fd8', categoria: 'educacion' },
  policia: { nombre: 'Comisarías', q: ['nwr["amenity"="police"]'], color: '#283593', categoria: 'gobierno' },
  bomberos: { nombre: 'Bomberos', q: ['nwr["amenity"="fire_station"]'], color: '#d84315', categoria: 'riesgo' },
  farmacias: { nombre: 'Farmacias', q: ['nwr["amenity"="pharmacy"]'], color: '#c2185b', categoria: 'salud' },
  plazas: { nombre: 'Plazas y parques', q: ['nwr["leisure"~"^(park|playground)$"]'], color: '#2b9348', categoria: 'turismo' },
  paradas: { nombre: 'Paradas de colectivo', q: ['node["highway"="bus_stop"]'], color: '#f08c00', categoria: 'transporte' },
  bancos: { nombre: 'Bancos y cajeros', q: ['nwr["amenity"~"^(bank|atm)$"]'], color: '#455a64', categoria: 'otro' },
  culto: { nombre: 'Lugares de culto', q: ['nwr["amenity"="place_of_worship"]'], color: '#8d6e63', categoria: 'turismo' },
};
$('#osm-preset').innerHTML += Object.entries(OSM_PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.nombre)}</option>`).join('');

const dataGroups = new Map(); // id -> L.GeoJSON

function pointFeatures(gj) {
  const feats = gj?.type === 'FeatureCollection' ? gj.features : gj?.type === 'Feature' ? [gj] : [];
  return feats.filter((f) => f?.geometry?.type === 'Point');
}

function featurePopup(props) {
  const rows = Object.entries(props || {}).filter(([, v]) => v !== null && typeof v !== 'object').slice(0, 25)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  const title = props?.nombre || props?.name || 'Elemento';
  return `<div class="popup"><h3>${esc(title)}</h3><table>${rows}</table></div>`;
}

function renderDataLayers() {
  for (const g of dataGroups.values()) map.removeLayer(g);
  dataGroups.clear();
  for (const d of state.dataLayers) {
    const g = L.geoJSON(d.geojson, {
      style: { color: d.color, weight: 2, fillOpacity: 0.2 },
      pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 5, color: '#fff', weight: 1, fillColor: d.color, fillOpacity: 0.9 }),
      onEachFeature: (f, layer) => layer.bindPopup(() => featurePopup(f.properties)),
    });
    dataGroups.set(d.id, g);
    if (d.visible) g.addTo(map);
  }
  $('#data-layers').innerHTML = state.dataLayers.length ? `<ul class="list compact">${state.dataLayers.map((d) => {
    const n = d.geojson?.features?.length ?? 1;
    return `<li>
      <input type="checkbox" data-act="dl-toggle" data-id="${esc(d.id)}" ${d.visible ? 'checked' : ''} aria-label="Mostrar ${esc(d.nombre)}">
      <input type="color" value="${esc(d.color)}" data-act="dl-color" data-id="${esc(d.id)}" aria-label="Color">
      <div class="main"><div title="${esc(d.nombre)}">${esc(d.nombre)}</div><div class="meta">${n} elementos</div></div>
      <span class="actions">
        <button data-act="dl-zoom" data-id="${esc(d.id)}" title="Acercar">${ui('locate')}</button>
        <button data-act="dl-topoi" data-id="${esc(d.id)}" title="Convertir en puntos de interés">${ui('convert')}</button>
        <button data-act="dl-del" data-id="${esc(d.id)}" title="Eliminar">${ui('close')}</button>
      </span></li>`;
  }).join('')}</ul>` : '<p class="hint">Sin capas de datos. Importá un GeoJSON o traé datos de OpenStreetMap.</p>';
}

function addDataLayer(nombre, geojson, color, categoria) {
  const d = { id: uid(), nombre, color: color || `hsl(${Math.floor(Math.random() * 360)} 70% 45%)`, visible: true, geojson, categoria };
  if (!d.color.startsWith('#')) d.color = hslToHex(d.color);
  state.dataLayers.push(d);
  save(state);
  renderDataLayers();
  renderHeatControls();
  const g = dataGroups.get(d.id);
  try { const b = g.getBounds(); if (b.isValid()) map.fitBounds(b.pad(0.1)); } catch { /* geometría vacía */ }
  return d;
}

function hslToHex(hsl) {
  const [h, s, l] = hsl.match(/[\d.]+/g).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n) => { const k = (n + h / 30) % 12; const c = l / 100 - a * Math.max(Math.min(k - 3, 9 - k, 1), -1); return Math.round(255 * c).toString(16).padStart(2, '0'); };
  return `#${f(0)}${f(8)}${f(4)}`;
}

$('#data-layers').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const d = state.dataLayers.find((x) => x.id === btn.dataset.id);
  if (!d) return;
  switch (btn.dataset.act) {
    case 'dl-toggle':
      d.visible = btn.checked;
      if (d.visible) dataGroups.get(d.id).addTo(map); else map.removeLayer(dataGroups.get(d.id));
      save(state);
      break;
    case 'dl-zoom': {
      const b = dataGroups.get(d.id).getBounds();
      if (b.isValid()) map.fitBounds(b.pad(0.1));
      break;
    }
    case 'dl-del':
      if (!confirm(`¿Eliminar la capa "${d.nombre}"?`)) return;
      state.dataLayers = state.dataLayers.filter((x) => x !== d);
      if (cfg.heat.source === d.id) cfg.heat.source = 'pois';
      save(state); renderDataLayers(); renderHeatControls(); updateHeat();
      break;
    case 'dl-topoi': {
      const pts = pointFeatures(d.geojson);
      if (!pts.length) return toast('La capa no tiene puntos');
      if (!confirm(`¿Agregar ${pts.length} elementos de "${d.nombre}" como puntos de interés?`)) return;
      const cat = state.categories.some((c) => c.id === d.categoria) ? d.categoria : (ensureOtherCategory(), 'otro');
      const nuevos = pts.map((f) => {
        const { nombre, name, ...rest } = f.properties || {};
        const meta = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && typeof v !== 'object').slice(0, 20).map(([k, v]) => [k, parseValue(String(v))]));
        return {
          type: 'Feature', geometry: { type: 'Point', coordinates: f.geometry.coordinates.slice(0, 2) },
          properties: { id: uid(), nombre: String(nombre || name || d.nombre), categoria: cat, descripcion: `Importado de la capa "${d.nombre}"`, tags: [], meta, creado: new Date().toISOString() },
        };
      });
      state.pois.push(...nuevos);
      registerMissingFields(state);
      save(state); refreshData(); ensureCotas(nuevos);
      toast(`${nuevos.length} puntos agregados`);
      break;
    }
  }
});
$('#data-layers').addEventListener('input', (e) => {
  if (e.target.dataset.act !== 'dl-color') return;
  const d = state.dataLayers.find((x) => x.id === e.target.dataset.id);
  d.color = e.target.value;
  save(state);
  const g = dataGroups.get(d.id);
  g.setStyle({ color: d.color, fillColor: d.color });
  g.eachLayer((l) => l instanceof L.CircleMarker && l.setStyle({ color: '#fff', fillColor: d.color }));
});

$('#osm-load').onclick = async () => {
  const key = $('#osm-preset').value;
  const p = OSM_PRESETS[key];
  if (!p) return toast('Elegí qué traer de OpenStreetMap');
  const b = map.getZoom() >= 13 ? map.getBounds()
    : L.latLngBounds([SANTA_FE_BBOX[0], SANTA_FE_BBOX[1]], [SANTA_FE_BBOX[2], SANTA_FE_BBOX[3]]);
  const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((n) => n.toFixed(5)).join(',');
  const q = `[out:json][timeout:30];(${p.q.map((s) => `${s}(${bbox});`).join('')});out center 3000;`;
  const btn = $('#osm-load');
  btn.disabled = true; btn.textContent = 'Cargando…';
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const features = data.elements.map((el) => {
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      if (lat == null || lon == null) return null;
      return {
        type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: { nombre: el.tags?.name || p.nombre, ...el.tags, osm: `${el.type}/${el.id}` },
      };
    }).filter(Boolean);
    if (!features.length) return toast('No se encontraron elementos en esta zona');
    addDataLayer(`OSM: ${p.nombre}`, { type: 'FeatureCollection', features }, p.color, p.categoria);
    toast(`${features.length} elementos cargados de OpenStreetMap`);
  } catch (err) {
    console.error(err);
    toast('No se pudo consultar OpenStreetMap: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Cargar';
  }
};

$('#import-geojson').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    let gj = JSON.parse(await readFile(file));
    if (gj.type && !['FeatureCollection', 'Feature'].includes(gj.type)) gj = { type: 'Feature', geometry: gj, properties: {} };
    if (gj.type === 'Feature') gj = { type: 'FeatureCollection', features: [gj] };
    if (gj.type !== 'FeatureCollection') throw new Error('no es GeoJSON');
    addDataLayer(file.name.replace(/\.(geo)?json$/i, ''), gj);
    toast(`Capa "${file.name}" importada`);
  } catch (err) {
    toast('Archivo inválido: ' + err.message);
  }
};

/* ------------------------------------------------------------------ */
/* Escenarios                                                          */
/* ------------------------------------------------------------------ */
function currentView() {
  const c = map.getCenter();
  return { center: [+c.lat.toFixed(5), +c.lng.toFixed(5)], zoom: map.getZoom() };
}
function snapshot() {
  return structuredClone({
    ...cfg, view: currentView(),
    dataLayers: state.dataLayers.filter((d) => d.visible).map((d) => d.id),
  });
}
function applyScenario(s) {
  const c = structuredClone(s);
  const d = defaultConfig();
  Object.assign(cfg, d, {
    base: c.base || d.base,
    overlays: { ...d.overlays, ...c.overlays },
    terrain: { ...d.terrain, ...c.terrain },
    filters: { ...emptyFilters(), ...c.filters },
    heat: { ...d.heat, ...c.heat },
    flood: { ...d.flood, ...c.flood },
    view: c.view || d.view,
  });
  if (Array.isArray(c.dataLayers) && c.dataLayers.length) {
    state.dataLayers.forEach((d) => { d.visible = c.dataLayers.includes(d.id); });
  }
  if (c.view) map.setView(c.view.center, c.view.zoom);
  syncAllControls();
  renderDataLayers();
  refreshView();
  persist();
  toast(`Escenario "${s.nombre}" aplicado`);
}
function describeScenario(s) {
  const o = s.overlays || {};
  const parts = [];
  if (o.flood) {
    const F = { ...defaultFlood(), ...s.flood };
    parts.push(`Paraná ${fmtNum(F.parana, 2)} m` + (F.saladoModo === 'propio' ? ` · Salado ${fmtNum(F.salado, 2)} m IGN` : '') + (F.defensas ? '' : ' · sin defensas'));
  }
  if (o.contours) parts.push(`curvas ${s.terrain.interval} m`);
  if (o.hypso) parts.push('hipsometría');
  if (o.heat) parts.push('calor' + (s.heat.weight ? ` (${s.heat.weight})` : ''));
  const f = s.filters || {};
  if (f.text || f.tag || f.field || (f.hiddenCats || []).length || (f.hiddenCrit || []).length || f.zmin || f.zmax) parts.push('con filtros');
  return parts.join(' · ') || 'solo puntos';
}
function renderScenarios() {
  $('#scn-list').innerHTML = state.scenarios.length ? state.scenarios.map((s) => `<li data-act="scn-apply" data-id="${esc(s.id)}" title="${esc(s.descripcion || '')}">
      <div class="main"><div><b>${esc(s.nombre)}</b></div>
        <div class="meta">${esc(describeScenario(s))}</div>
        ${s.descripcion ? `<div class="meta">${esc(s.descripcion)}</div>` : ''}</div>
      <span class="actions">
        <button data-act="scn-update" data-id="${esc(s.id)}" title="Sobrescribir con la vista actual">${ui('refresh')}</button>
        <button data-act="scn-del" data-id="${esc(s.id)}" title="Eliminar">${ui('close')}</button>
      </span></li>`).join('') : '<li class="empty">Todavía no hay escenarios.</li>';
}
$('#scn-form').addEventListener('submit', (e) => {
  e.preventDefault();
  state.scenarios.push({ id: uid(), nombre: $('#scn-name').value.trim(), descripcion: $('#scn-desc').value.trim(), creado: new Date().toISOString(), ...snapshot() });
  $('#scn-name').value = ''; $('#scn-desc').value = '';
  save(state); renderScenarios();
  toast('Escenario guardado');
});
$('#scn-list').addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const s = state.scenarios.find((x) => x.id === el.dataset.id);
  if (!s) return;
  e.stopPropagation();
  if (el.dataset.act === 'scn-apply') applyScenario(s);
  if (el.dataset.act === 'scn-update' && confirm(`¿Sobrescribir "${s.nombre}" con la configuración actual?`)) {
    Object.assign(s, snapshot(), { modificado: new Date().toISOString() });
    save(state); renderScenarios(); toast('Escenario actualizado');
  }
  if (el.dataset.act === 'scn-del' && confirm(`¿Eliminar el escenario "${s.nombre}"?`)) {
    state.scenarios = state.scenarios.filter((x) => x !== s);
    save(state); renderScenarios();
  }
});

function renderImpact() {
  const sum = $('#flood-summary'), list = $('#impact-list');
  if (!cfg.overlays.flood) {
    sum.textContent = 'Activá la simulación para calcular.';
    list.innerHTML = '';
    return;
  }
  const r = floodState.result;
  if (!r) { sum.textContent = 'Calculando (descargando el modelo de elevación)…'; return; }
  const lv = riverLevels();
  const hit = state.pois.map((f) => ({ f, d: poiDepth(f) })).filter((x) => x.d > 0).sort((a, b) => b.d - a.d);
  const warn = [];
  if (r.stats.rios.parana?.ingresosSecos || r.stats.rios.salado?.ingresosSecos) warn.push('Algún ingreso de agua quedó por encima del nivel del río: arrastralo al cauce.');
  if (cfg.flood.defensas && !state.defensas.some((d) => d.activa)) warn.push('No hay defensas cargadas: el resultado no considera ninguna protección.');
  if (!cfg.flood.defensas) warn.push('Defensas desactivadas.');
  const abiertos = cfg.flood.defensas ? openEnds().length : 0;
  if (abiertos) warn.push(`Hay ${abiertos} extremo${abiertos === 1 ? '' : 's'} de defensa abierto${abiertos === 1 ? '' : 's'} (puntos rojos): el agua puede entrar por ahí.`);
  sum.innerHTML = `<div class="kpis">
      <div class="kpi kpi-main"><span class="kpi-label">Puntos afectados</span><span class="kpi-value">${hit.length}<small> de ${state.pois.length}</small></span></div>
      <div class="kpi"><span class="kpi-label">Paraná</span><span class="kpi-value">${fmtNum(lv.parana, 2)}<small> m IGN</small></span></div>
      <div class="kpi"><span class="kpi-label">Salado</span><span class="kpi-value">${fmtNum(lv.salado, 2)}<small> m IGN</small></span></div>
    </div>
    <span>Superficie con agua en el área del modelo: ${fmtNum(r.stats.totalKm2, 1)} km² (incluye cauces y lagunas).</span>` +
    (warn.length ? `<span class="alert">${ui('alert', 16)}<span>${warn.map(esc).join(' ')}</span></span>` : '');
  list.innerHTML = hit.map(({ f, d }) => {
    const p = f.properties, c = catById(p.categoria);
    return `<li data-act="zoom-poi" data-id="${esc(p.id)}"><span class="swatch" style="background:${esc(c.color)}"></span>
      <div class="main"><div>${esc(p.nombre)}</div></div>
      <span class="meta">${fmtNum(d, 2)} m de agua</span></li>`;
  }).join('');
}

/* ------------------------------------------------------------------ */
/* Datos: exportar / importar                                          */
/* ------------------------------------------------------------------ */
const stamp = () => new Date().toISOString().slice(0, 10);
$('#export-project').onclick = () => {
  state.current = snapshot();
  download(`mapa-santa-fe-proyecto-${stamp()}.json`, JSON.stringify(state, null, 2));
};
$('#import-project').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const s = JSON.parse(await readFile(file));
    const m = migrate(JSON.parse(JSON.stringify(s)));
    if (!m || !Array.isArray(m.pois)) throw new Error('formato desconocido');
    {
      if (!confirm('Esto reemplaza los datos del mapa en este navegador por los del archivo. Después podés publicarlos para todos. ¿Continuar?')) return;
      Object.assign(state, {
        pois: m.pois, categories: m.categories, campos: m.campos || [], scenarios: m.scenarios, dataLayers: m.dataLayers || [],
        defensas: m.defensas || [], hydro: { ...defaultHydro(), ...m.hydro }, defensasOsmCargadas: !!m.defensasOsmCargadas,
      });
      save(state);
      renderDataLayers();
      refreshData();
      ensureCotas();
      toast('Proyecto importado. Revisalo y tocá "Publicar para todos" para compartirlo.');
    }
  } catch (err) {
    toast('No se pudo importar: ' + err.message);
  }
};
$('#export-geojson').onclick = () => {
  download(`puntos-santa-fe-${stamp()}.geojson`, JSON.stringify({ type: 'FeatureCollection', features: state.pois }, null, 2), 'application/geo+json');
};
$('#export-csv').onclick = () => {
  const rows = state.pois.map((f) => {
    const p = f.properties;
    return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], nombre: p.nombre, categoria: p.categoria, criticidad: p.criticidad || '', icono: p.icono || '', radio: p.radio ?? '', descripcion: p.descripcion, tags: (p.tags || []).join(';'), cota: p.cota ?? '', ...p.meta };
  });
  download(`puntos-santa-fe-${stamp()}.csv`, toCSV(rows), 'text/csv');
};
$('#import-csv').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const rows = parseCSV(await readFile(file));
  if (!rows.length) return toast('El CSV está vacío');
  const cols = Object.keys(rows[0]);
  const find = (...names) => cols.find((c) => names.includes(c.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')));
  const cLat = find('lat', 'latitud', 'latitude', 'y'), cLon = find('lon', 'lng', 'long', 'longitud', 'longitude', 'x');
  if (!cLat || !cLon) return toast('No encontré columnas de latitud/longitud');
  const cNom = find('nombre', 'name', 'titulo'), cCat = find('categoria', 'category', 'tipo');
  const cDesc = find('descripcion', 'description'), cTags = find('tags', 'etiquetas'), cCota = find('cota', 'altura', 'elevacion');
  const cCrit = find('criticidad'), cIcon = find('icono'), cRadio = find('radio');
  const used = new Set([cLat, cLon, cNom, cCat, cDesc, cTags, cCota, cCrit, cIcon, cRadio].filter(Boolean));
  const critId = (v) => CRITICIDAD.find((c) => c.id === v || c.nombre.toLowerCase() === String(v).toLowerCase())?.id;
  ensureOtherCategory();
  const nuevos = [];
  for (const r of rows) {
    const lat = +String(r[cLat]).replace(',', '.'), lon = +String(r[cLon]).replace(',', '.');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    let cat = cCat ? r[cCat] : '';
    let catObj = state.categories.find((c) => c.id === cat || c.nombre.toLowerCase() === String(cat).toLowerCase());
    if (!catObj && cat) {
      catObj = { id: cat.toLowerCase().replace(/[^a-z0-9]+/g, '-') || uid(), nombre: cat, color: hslToHex(`hsl(${Math.floor(Math.random() * 360)} 65% 45%)`), icono: 'marker', influencia: { modo: 'ninguno', radio: 500, campo: '', factor: 1, min: 0, max: 5000 } };
      state.categories.push(catObj);
    }
    const meta = Object.fromEntries(cols.filter((c) => !used.has(c) && r[c] !== '').map((c) => [c, parseValue(r[c])]));
    nuevos.push({
      type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        id: uid(), nombre: (cNom && r[cNom]) || 'Punto importado', categoria: catObj ? catObj.id : 'otro',
        descripcion: cDesc ? r[cDesc] : '', tags: cTags ? r[cTags].split(/[;,|]/).map((t) => t.trim()).filter(Boolean) : [],
        cota: cCota && r[cCota] !== '' ? +String(r[cCota]).replace(',', '.') : undefined,
        cotaFuente: cCota && r[cCota] !== '' ? 'manual' : undefined,
        ...(cCrit && critId(r[cCrit]) ? { criticidad: critId(r[cCrit]) } : {}),
        ...(cIcon && r[cIcon] ? { icono: r[cIcon] } : {}),
        ...(cRadio && r[cRadio] !== '' && Number.isFinite(+r[cRadio]) ? { radio: +r[cRadio] } : {}),
        meta, creado: new Date().toISOString(),
      },
    });
  }
  state.pois.push(...nuevos);
  registerMissingFields(state);
  save(state); refreshData(); ensureCotas(nuevos);
  toast(`${nuevos.length} puntos importados`);
};
$('#reset-all').onclick = () => {
  if (!confirm('Se borra la copia de este navegador (incluidos los cambios sin publicar) y se vuelven a cargar los datos compartidos. ¿Continuar?')) return;
  clearSaved();
  try { localStorage.removeItem('mapa-santa-fe:base'); } catch { /* nada */ }
  location.reload();
};

/* ------------------------------------------------------------------ */
/* Búsqueda de calles / direcciones (Nominatim)                        */
/* ------------------------------------------------------------------ */
let searchMarker = null;
$('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#search-input').value.trim();
  const ul = $('#search-results');
  if (!q) { ul.hidden = true; return; }
  ul.hidden = false;
  ul.innerHTML = '<li>Buscando…</li>';
  const [s, w, n, ea] = SANTA_FE_BBOX;
  const base = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&countrycodes=ar&accept-language=es';
  try {
    let res = await (await fetch(`${base}&bounded=1&viewbox=${w},${n},${ea},${s}&q=${encodeURIComponent(q)}`)).json();
    if (!res.length) res = await (await fetch(`${base}&q=${encodeURIComponent(q + ', Santa Fe, Argentina')}`)).json();
    ul.innerHTML = res.length ? res.map((r, i) => `<li data-i="${i}">${esc(r.display_name)}</li>`).join('') : '<li>Sin resultados</li>';
    ul.onclick = (ev) => {
      const li = ev.target.closest('li[data-i]');
      if (!li) return;
      const r = res[+li.dataset.i];
      ul.hidden = true;
      const ll = L.latLng(+r.lat, +r.lon);
      map.setView(ll, Math.max(map.getZoom(), 17));
      if (searchMarker) map.removeLayer(searchMarker);
      searchMarker = L.circleMarker(ll, { radius: 9, color: '#111', weight: 2, fillColor: '#ffd60a', fillOpacity: 0.9 }).addTo(map);
      showPointInfo(ll, r.display_name);
    };
  } catch (err) {
    ul.innerHTML = `<li>Error de búsqueda: ${esc(err.message)}</li>`;
  }
});
document.addEventListener('click', (e) => { if (!e.target.closest('#search-form')) $('#search-results').hidden = true; });

/* ------------------------------------------------------------------ */
/* Clic en el mapa: cota + agregar punto. Barra de estado.             */
/* ------------------------------------------------------------------ */
function showPointInfo(ll, title = '') {
  const popup = L.popup().setLatLng(ll).setContent(`<div class="popup">
    ${title ? `<h3>${esc(title.split(',')[0])}</h3>` : ''}
    <div>Cota del terreno: <b class="cota-val">calculando…</b></div>
    <div class="hint">${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}</div>
    <div class="btns"><button data-act="add-poi-at" data-lat="${ll.lat}" data-lng="${ll.lng}">${ui('plus', 14)} Agregar punto aquí</button>
      <button data-act="add-ctrl-at" data-lat="${ll.lat}" data-lng="${ll.lng}">${ui('benchmark', 14)} Cargar cota conocida</button></div>
  </div>`).openOn(map);
  getElevation(ll).then((z) => {
    const el = popup.getElement()?.querySelector('.cota-val');
    if (!el) return;
    if (z === null) { el.textContent = 'fuera del área del modelo'; return; }
    const corr = correctionAt(ll.lat, ll.lng);
    el.textContent = fmtNum(z) + (Math.abs(corr) >= 0.05 ? ` m (ajustada ${corr > 0 ? '+' : ''}${fmtNum(corr, 2)} m por cotas de referencia)` : ' m (modelo de terreno, ±1–2 m)');
    const d = floodDepthAt(ll.lat, ll.lng);
    if (d > 0) el.insertAdjacentHTML('afterend', ` <span style="color:#1e64dc">(bajo el agua: ${fmtNum(d, 2)} m)</span>`);
  }).catch(() => {
    const el = popup.getElement()?.querySelector('.cota-val');
    if (el) el.textContent = 'no disponible';
  });
}
map.on('click', (e) => {
  if (editingDef) { extendEditedDefense(e.latlng); return; }
  if (drawing) {
    drawing.pts.push(snapToDefense(e.latlng));
    drawing.line.setLatLngs(drawing.pts);
    return;
  }
  showPointInfo(e.latlng);
});

let lastMove = 0;
map.on('mousemove', (e) => {
  const now = Date.now();
  if (now - lastMove < 120) return;
  lastMove = now;
  const ll = e.latlng;
  const txt = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)} · z${map.getZoom()}`;
  $('#statusbar').textContent = txt;
  getElevation(ll).then((z) => {
    if (lastMove !== now || z === null) return;
    const d = floodDepthAt(ll.lat, ll.lng);
    $('#statusbar').textContent = `${txt} · cota ${fmtNum(z)} m` + (d > 0 ? ` · agua ${fmtNum(d, 2)} m` : '');
  }).catch(() => {});
});
map.on('moveend', debounce(persist, 400));

/* Acciones globales (popups y listas) */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  if (act === 'edit-poi') { e.stopPropagation(); openPoiDialog(state.pois.find((f) => f.properties.id === id)); }
  else if (act === 'zoom-poi') zoomToPoi(id);
  else if (act === 'add-poi-at') openPoiDialog(null, [+el.dataset.lat, +el.dataset.lng]);
  else if (act === 'def-edit-pop') startEditDefense(state.defensas.find((d) => d.id === id));
  else if (act === 'add-ctrl-at') openControlDialog(null, [+el.dataset.lat, +el.dataset.lng]);
  else if (act === 'ctrl-edit') openControlDialog(state.controles.find((c) => c.id === id));
  else if (act === 'ctrl-zoom') { const c = state.controles.find((x) => x.id === id); if (c) map.setView([c.lat, c.lng], Math.max(map.getZoom(), 16)); }
  else if (act === 'cat-edit') openCategoryDialog(state.categories.find((c) => c.id === id));
  else if (act === 'field-edit') openFieldDialog(state.campos.find((c) => c.clave === el.dataset.key));
});

/* ------------------------------------------------------------------ */
/* Controles de capas                                                  */
/* ------------------------------------------------------------------ */
for (const k of ['pois', 'influencia', 'defensas', 'controles', 'heat', 'contours', 'hypso', 'flood']) {
  $('#ov-' + k).addEventListener('change', (e) => {
    cfg.overlays[k] = e.target.checked;
    persist();
    refreshView();
    if (k === 'flood' && e.target.checked && !state.defensasOsmCargadas) loadOsmDefenses();
  });
}
const onTerrainInput = () => {
  const t = cfg.terrain;
  t.interval = +$('#contour-interval').value;
  t.min = +$('#hypso-min').value; t.max = +$('#hypso-max').value;
  t.opacity = +$('#terrain-opacity').value;
  t.smoothing = $('#dem-smoothing').value;
  updateTerrain();
  persist();
};
['contour-interval', 'hypso-min', 'hypso-max', 'terrain-opacity', 'dem-smoothing'].forEach((id) => $('#' + id).addEventListener('input', onTerrainInput));

function syncAllControls() {
  $(`#base-layers input[value="${cfg.base}"]`) && ($(`#base-layers input[value="${cfg.base}"]`).checked = true);
  for (const k of ['pois', 'influencia', 'defensas', 'controles', 'heat', 'contours', 'hypso', 'flood']) $('#ov-' + k).checked = !!cfg.overlays[k];
  $('#contour-interval').value = String(cfg.terrain.interval);
  $('#hypso-min').value = cfg.terrain.min; $('#hypso-max').value = cfg.terrain.max;
  $('#terrain-opacity').value = cfg.terrain.opacity;
  $('#dem-smoothing').value = SMOOTHING[cfg.terrain.smoothing] ? cfg.terrain.smoothing : 'medio';
  syncFloodControls();
  syncFilterControls();
  renderHeatControls();
}

/* ------------------------------------------------------------------ */
/* UI general                                                          */
/* ------------------------------------------------------------------ */
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => { x.classList.toggle('active', x === t); x.setAttribute('aria-selected', x === t); });
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + t.dataset.tab));
}));
/* Tema: automático (sistema) → claro → oscuro. La preferencia se guarda en este navegador. */
const THEMES = { auto: ['auto', 'Tema: automático'], light: ['sun', 'Tema: claro'], dark: ['moon', 'Tema: oscuro'] };
function applyTheme(t) {
  if (!THEMES[t]) t = 'auto';
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  try { localStorage.setItem('mapa-santa-fe:tema', t); } catch { /* sin almacenamiento */ }
  const b = $('#theme-btn');
  b.innerHTML = ui(THEMES[t][0]);
  b.title = `${THEMES[t][1]} (cambiar)`;
  b.setAttribute('aria-label', b.title);
  b.dataset.theme = t;
}
let savedTheme = 'auto';
try { savedTheme = localStorage.getItem('mapa-santa-fe:tema') || 'auto'; } catch { /* nada */ }
applyTheme(savedTheme);
$('#theme-btn').onclick = () => {
  const order = ['auto', 'light', 'dark'];
  applyTheme(order[(order.indexOf($('#theme-btn').dataset.theme) + 1) % order.length]);
};

$('#toggle-sidebar').onclick = () => {
  $('#sidebar').classList.toggle('collapsed');
  setTimeout(() => map.invalidateSize(), 50);
};
if (window.innerWidth < 760) $('#sidebar').classList.add('collapsed');

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/** Redibuja lo que depende de la configuración (capas, filtros, calor). */
function refreshView() {
  setBase(cfg.base);
  updateTerrain();
  renderPois();
  updateHeat();
  renderDefenses();
  renderSeeds();
  renderControls();
  runFlood();
  renderImpact();
  updateFilterSummary();
}
/** Redibuja además lo que depende de los datos (listas, opciones). */
function refreshData() {
  renderCategories();
  renderFields();
  renderFilterCats();
  renderFilterOptions();
  renderHeatControls();
  renderScenarios();
  refreshView();
}

/* Inicio */
renderDataLayers();
syncAllControls();
refreshData();
ensureCotas();

/* ------------------------------------------------------------------ */
/* Datos compartidos en GitHub                                         */
/* ------------------------------------------------------------------ */
/** Pestañas solo para editores (Calor, Escenarios, Datos). */
function updateEditorTabs() {
  const editor = !!sync.canWrite;
  document.querySelectorAll('.tab[data-editor]').forEach((t) => { t.hidden = !editor; });
  const active = document.querySelector('.tab.active');
  if (!editor && active?.hasAttribute('data-editor')) document.querySelector('.tab[data-tab=capas]').click();
}

function renderSyncStatus() {
  updateEditorTabs();
  const btn = $('#cloud-btn'), ban = $('#cloud-banner');
  btn.hidden = false;
  btn.classList.toggle('editor', sync.canWrite);
  btn.innerHTML = sync.login ? (sync.canWrite ? `${ui('check', 16)} ${esc(sync.login)}` : `${esc(sync.login)} (sin permiso)`) : 'Ingresar';
  btn.title = sync.login ? 'Sesión de editor' : 'Ingresar para publicar cambios';
  const changes = pendingChanges(state);
  const n = changes.length;
  const nTxt = `${n} cambio${n === 1 ? '' : 's'}`;
  let html, cls = '';
  if (sync.error) {
    html = `No se pudieron leer los datos compartidos (${esc(sync.error)}). Se muestran los de este navegador.`;
    cls = 'warn';
  } else if (sync.shared === null) {
    html = 'Cargando datos compartidos…';
  } else if (sync.busy) {
    html = 'Publicando…';
  } else if (sync.canWrite && n) {
    html = `<b>${nTxt} sin publicar.</b> <button class="btn small primary" data-act="sync-publish">Publicar para todos</button> <button class="btn small" data-act="sync-discard">Descartar</button>`;
    cls = 'pending';
  } else if (sync.canWrite) {
    html = sync.shared ? 'Editor: todo publicado. Lo que cambies queda pendiente hasta que toques "Publicar para todos".' : 'Todavía no hay datos compartidos publicados.';
  } else if (sync.login) {
    html = `${esc(sync.login)} no tiene permiso de escritura en el repositorio. Pedile al dueño que te agregue como colaborador.`;
    cls = 'warn';
  } else if (n && sync.shared) {
    html = `Tenés ${nTxt} que solo se ve${n === 1 ? '' : 'n'} en este navegador. <button class="btn small" data-act="sync-login">Ingresar para publicarlos</button> <button class="btn small" data-act="sync-discard">Descartar</button>`;
    cls = 'pending';
  } else if (!sync.shared) {
    html = 'Todavía no hay datos compartidos publicados: se muestran datos de ejemplo. <button class="btn small" data-act="sync-login">Ingresar</button>';
  } else {
    html = 'Estás viendo los datos compartidos. Para editarlos para todos: <button class="btn small" data-act="sync-login">Ingresar</button>';
  }
  ban.innerHTML = html;
  ban.className = 'banner' + (cls ? ' ' + cls : '');
  ban.hidden = false;
}
let syncTimer = null;
function scheduleSyncStatus() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(renderSyncStatus, 300);
}

function afterDataReplaced() {
  saveLocal(state);
  state.controles = state.controles || [];
  if (dem.meta) { setControls(state.controles); renderDemStatus(); onModelChanged(); }
  renderControls();
  renderDataLayers();
  refreshData();
  ensureCotas();
  renderSyncStatus();
}

function openLogin() {
  const logged = !!sync.login;
  $('#login-in').hidden = logged;
  $('#login-out').hidden = !logged;
  $('#login-submit').hidden = logged;
  $('#logout-btn').hidden = !logged;
  $('#login-who').textContent = logged
    ? `Conectado como ${sync.login}${sync.canWrite ? ' (puede publicar).' : ' (sin permiso de escritura en el repositorio).'}` : '';
  $('#login-error').hidden = true;
  $('#login-dialog').showModal();
}
$('#cloud-btn').onclick = openLogin;
$('#cloud-banner').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'sync-login') openLogin();
  if (el.dataset.act === 'sync-publish') {
    el.disabled = true;
    renderSyncStatus();
    try {
      const r = await publish(state);
      afterDataReplaced();
      toast(`Publicado: ${r.changes} cambio${r.changes === 1 ? '' : 's'}. Ya lo ven todos.`);
    } catch (err) {
      toast('No se pudo publicar: ' + err.message);
      renderSyncStatus();
    }
  }
  if (el.dataset.act === 'sync-discard') {
    const n = pendingChanges(state).length;
    if (!confirm(`¿Descartar ${n} cambio${n === 1 ? '' : 's'} sin publicar y volver a los datos compartidos?`)) return;
    try {
      await discard(state);
      afterDataReplaced();
      toast('Cambios descartados');
    } catch (err) {
      toast('No se pudo descartar: ' + err.message);
    }
  }
});
$('#login-form').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault();
  const btn = $('#login-submit');
  btn.disabled = true;
  try {
    await signIn($('#login-token').value);
    $('#login-token').value = '';
    $('#login-dialog').close();
    renderSyncStatus();
    toast(sync.canWrite ? `Ingresaste como ${sync.login}` : 'Ingresaste, pero sin permiso de escritura en el repositorio');
  } catch (err) {
    $('#login-error').textContent = err.message;
    $('#login-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
});
$('#logout-btn').onclick = () => {
  signOut();
  $('#login-dialog').close();
  renderSyncStatus();
  toast('Sesión cerrada');
};

renderSyncStatus();
restoreSession().finally(async () => {
  const replaced = await loadShared(state, hadLocal);
  if (replaced) afterDataReplaced();
  else renderSyncStatus();
});
/* Altura actual e histórico del Paraná (INA) */
loadRiver().then((d) => renderRiver($('#river'), d, {
  getCero: () => state.hydro.parana.cero,
  onUse: (v) => {
    if (!cfg.overlays.flood) { cfg.overlays.flood = true; $('#ov-flood').checked = true; refreshView(); }
    setParana(v);
    toast(`Simulación con la altura actual del Paraná: ${fmtNum(v, 2)} m`);
  },
})).catch((err) => {
  console.error(err);
  $('#river').innerHTML = '<p class="hint">No se pudo cargar la altura del río. Recargá la página para reintentar.</p>';
});

window.mapaSantaFe = { map, state, cfg, __abiertos: () => openEnds().length }; // útil para depurar desde la consola
