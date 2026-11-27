// Datos compartidos guardados en el propio repositorio de GitHub.
//
// Todos los visitantes leen `data/proyecto.json` del repositorio. Los editores (personas con
// permiso de escritura en el repo) ingresan un token de GitHub y publican sus cambios: la app
// combina sus cambios con la última versión del archivo, elemento por elemento, y hace un commit.
// Así, si dos personas editan cosas distintas a la vez, no se pisan.
//
// Los cambios que todavía no se publicaron quedan guardados en el navegador, junto con la
// versión compartida sobre la que se hicieron ("base").

import { GITHUB } from './config.js';

const BASE_KEY = 'mapa-santa-fe:base';
const TOKEN_KEY = 'mapa-santa-fe:token';
const API = 'https://api.github.com';
const contentsUrl = () => `${API}/repos/${GITHUB.owner}/${GITHUB.repo}/contents/${GITHUB.path}`;

// Cómo se guarda cada colección del estado.
const COLLECTIONS = {
  pois: {
    get: (s) => s.pois,
    set: (s, v) => { s.pois = v; },
    id: (f) => f.properties.id,
    // La cota calculada con el modelo de elevación se recalcula en cada navegador: no se guarda.
    out: (f) => {
      if (f.properties.cotaFuente === 'manual') return f;
      const { cota, cotaFuente, ...props } = f.properties;
      return { ...f, properties: props };
    },
  },
  defensas: { get: (s) => s.defensas, set: (s, v) => { s.defensas = v; }, id: (d) => d.id },
  controles: { get: (s) => s.controles, set: (s, v) => { s.controles = v; }, id: (c) => c.id },
  categories: { get: (s) => s.categories, set: (s, v) => { s.categories = v; }, id: (c) => c.id, ordered: true },
  campos: { get: (s) => s.campos, set: (s, v) => { s.campos = v; }, id: (c) => c.clave, ordered: true },
  scenarios: { get: (s) => s.scenarios, set: (s, v) => { s.scenarios = v; }, id: (x) => x.id, ordered: true },
  dataLayers: { get: (s) => s.dataLayers, set: (s, v) => { s.dataLayers = v; }, id: (d) => d.id, ordered: true },
  config: {
    get: (s) => (s.hydro ? [{ id: 'proyecto', hydro: s.hydro, defensasOsmCargadas: !!s.defensasOsmCargadas }] : []),
    set: (s, v) => {
      const c = v[0];
      if (!c) return;
      s.hydro = { ...s.hydro, ...c.hydro };
      s.defensasOsmCargadas = !!c.defensasOsmCargadas;
    },
    id: (c) => c.id,
  },
};
const LABELS = { controles: 'cota', pois: 'punto', defensas: 'defensa', categories: 'categoría', campos: 'campo', scenarios: 'escenario', dataLayers: 'capa', config: 'configuración' };

export const sync = {
  token: null,
  login: null,
  canWrite: false,
  shared: null,     // null = todavía no se leyó; false = no hay archivo publicado; true = leído
  error: null,
  base: new Map(),  // "coleccion/id" -> JSON de la versión compartida
  busy: false,
};

/* ---------- Serialización y combinación ---------- */
const key = (col, id) => `${col}/${id}`;

/** Convierte un estado (o un archivo de proyecto) en filas "coleccion/id" -> {col, id, datos, json}. */
export function serialize(s) {
  const rows = new Map();
  for (const [col, def] of Object.entries(COLLECTIONS)) {
    (def.get(s) || []).forEach((item, i) => {
      const id = def.id(item);
      if (id == null) return;
      let datos = def.out ? def.out(item) : item;
      if (def.ordered) datos = { ...datos, _orden: i };
      rows.set(key(col, id), { col, id: String(id), datos, json: JSON.stringify(datos) });
    });
  }
  return rows;
}

/** Arma el contenido del archivo a partir de filas. */
function toData(rows, extra = {}) {
  const data = { version: 3, ...extra };
  const byCol = {};
  for (const r of rows.values()) (byCol[r.col] ||= []).push(r.datos);
  for (const [col, def] of Object.entries(COLLECTIONS)) {
    const items = (byCol[col] || []).map((d) => structuredClone(d));
    if (def.ordered) items.sort((a, b) => (a._orden ?? 0) - (b._orden ?? 0));
    items.forEach((it) => { delete it._orden; });
    if (col === 'config') def.set(data, items);
    else def.set(data, items);
  }
  return data;
}

/** Reemplaza en el estado las colecciones con las filas dadas (conserva cotas ya calculadas). */
function applyRows(state, rows) {
  const data = toData(rows);
  const prev = new Map((state.pois || []).map((f) => [f.properties.id, f.properties]));
  for (const f of data.pois) {
    const p = prev.get(f.properties.id);
    if (typeof f.properties.cota !== 'number' && p && typeof p.cota === 'number') {
      f.properties.cota = p.cota;
      f.properties.cotaFuente = 'modelo';
    }
  }
  for (const col of Object.keys(COLLECTIONS)) {
    if (col === 'config') { if (data.hydro) COLLECTIONS.config.set(state, COLLECTIONS.config.get(data)); continue; }
    COLLECTIONS[col].set(state, COLLECTIONS[col].get(data));
  }
}

/**
 * Combinación de tres vías, elemento por elemento: parte de la versión remota y aplica
 * encima solo lo que cambió localmente respecto de la base.
 */
function threeWay(remote, base, local) {
  const out = new Map(remote);
  for (const k of new Set([...base.keys(), ...local.keys()])) {
    const l = local.get(k);
    if ((l?.json ?? null) === (base.get(k) ?? null)) continue; // sin cambios locales
    if (l) out.set(k, l); else out.delete(k);
  }
  return out;
}

/** Lista de cambios locales respecto de la base. */
export function pendingChanges(state) {
  if (sync.shared === null) return [];
  const local = serialize(state);
  const out = [];
  for (const [k, r] of local) if (sync.base.get(k) !== r.json) out.push({ k, col: r.col, tipo: sync.base.has(k) ? 'cambio' : 'alta' });
  for (const k of sync.base.keys()) if (!local.has(k)) out.push({ k, col: k.split('/')[0], tipo: 'baja' });
  return out;
}

function describe(changes) {
  const n = {};
  for (const c of changes) n[c.col] = (n[c.col] || 0) + 1;
  return Object.entries(n).map(([col, c]) => `${c} ${LABELS[col] || col}${c > 1 ? (LABELS[col]?.endsWith('n') ? 'es' : 's') : ''}`).join(', ');
}

/* ---------- GitHub ---------- */
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function gh(path, opts = {}) {
  const res = await fetch(path.startsWith('http') ? path : API + path, {
    cache: 'no-store',
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      ...(sync.token ? { Authorization: `Bearer ${sync.token}` } : {}),
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...opts.headers,
    },
  });
  return res;
}

/** Lee el archivo compartido. Devuelve el objeto, o null si todavía no existe. */
async function fetchShared() {
  try {
    const res = await gh(`${contentsUrl()}?ref=${GITHUB.branch}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
    if (res.status === 404) return null;
    if (res.ok) return await res.json();
    throw new Error(`GitHub respondió ${res.status}`);
  } catch (err) {
    // Sin acceso a la API (por ejemplo, límite de consultas): copia publicada en la página.
    const res = await fetch(`${GITHUB.path}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw err;
    return await res.json();
  }
}

function saveBase() {
  try { localStorage.setItem(BASE_KEY, JSON.stringify(Object.fromEntries(sync.base))); } catch { /* sin espacio */ }
}

/**
 * Carga los datos compartidos y les aplica encima los cambios locales sin publicar.
 * `hadLocal`: si este navegador ya tenía datos guardados de antes.
 */
export async function loadShared(state, hadLocal) {
  let storedBase = null;
  try { const b = localStorage.getItem(BASE_KEY); if (b) storedBase = new Map(Object.entries(JSON.parse(b))); } catch { /* nada */ }
  try {
    const data = await fetchShared();
    sync.error = null;
    if (!data) {
      // Todavía no se publicó nada: lo local queda como está, todo cuenta como cambio pendiente.
      sync.shared = false;
      sync.base = new Map();
      return false;
    }
    const remote = serialize(data);
    let merged;
    if (!hadLocal) merged = remote;                                         // visitante nuevo
    else merged = threeWay(remote, storedBase || new Map(), serialize(state)); // conserva lo no publicado
    sync.shared = true;
    sync.base = new Map([...remote].map(([k, r]) => [k, r.json]));
    saveBase();
    applyRows(state, merged);
    return true;
  } catch (err) {
    sync.error = err.message;
    sync.shared = null;
    return false;
  }
}

export async function signIn(token) {
  sync.token = token.trim();
  const u = await gh('/user');
  if (u.status === 401) { sync.token = null; throw new Error('El token no es válido o venció'); }
  if (!u.ok) { sync.token = null; throw new Error(`GitHub respondió ${u.status}`); }
  sync.login = (await u.json()).login;
  const r = await gh(`/repos/${GITHUB.owner}/${GITHUB.repo}`);
  const repo = r.ok ? await r.json() : null;
  sync.canWrite = !!repo?.permissions?.push;
  try { localStorage.setItem(TOKEN_KEY, sync.token); } catch { /* nada */ }
}

export async function restoreSession() {
  let t = null;
  try { t = localStorage.getItem(TOKEN_KEY); } catch { /* nada */ }
  if (!t) return;
  try { await signIn(t); } catch { signOut(); }
}

export function signOut() {
  sync.token = null; sync.login = null; sync.canWrite = false;
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* nada */ }
}

/** Publica los cambios locales en el repositorio. Devuelve un resumen. */
export async function publish(state) {
  if (!sync.token || !sync.canWrite) throw new Error('Ingresá con un token con permiso de escritura');
  const changes = pendingChanges(state);
  if (!changes.length) return { changes: 0 };
  sync.busy = true;
  try {
    for (let intento = 0; intento < 3; intento++) {
      const metaRes = await gh(`${contentsUrl()}?ref=${GITHUB.branch}`);
      let sha, remote = new Map();
      if (metaRes.ok) {
        const meta = await metaRes.json();
        sha = meta.sha;
        const rawRes = await gh(`${contentsUrl()}?ref=${GITHUB.branch}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
        if (!rawRes.ok) throw new Error(`No se pudo leer la versión actual (${rawRes.status})`);
        remote = serialize(await rawRes.json());
      } else if (metaRes.status !== 404) throw new Error(`GitHub respondió ${metaRes.status}`);

      const merged = threeWay(remote, sync.base, serialize(state));
      const data = toData(merged, { actualizado: new Date().toISOString(), autor: sync.login });
      const res = await gh(contentsUrl(), {
        method: 'PUT',
        body: JSON.stringify({
          message: `Mapa: ${describe(changes)} (${sync.login})`,
          content: b64encode(JSON.stringify(data, null, 1) + '\n'),
          branch: GITHUB.branch,
          ...(sha ? { sha } : {}),
        }),
      });
      if (res.status === 409 || res.status === 422) continue; // alguien publicó justo antes: reintenta
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))).message || res.status;
        throw new Error(res.status === 403 || res.status === 404 ? `Sin permiso para escribir en el repositorio (${msg})` : `GitHub respondió: ${msg}`);
      }
      applyRows(state, merged);
      sync.base = new Map([...merged].map(([k, r]) => [k, r.json]));
      sync.shared = true;
      saveBase();
      return { changes: changes.length, otros: remote.size ? [...remote.keys()].filter((k) => !sync.base.has(k)).length : 0 };
    }
    throw new Error('Otra persona está publicando al mismo tiempo. Probá de nuevo en unos segundos.');
  } finally {
    sync.busy = false;
  }
}

/** Descarta los cambios locales y vuelve a la versión compartida. */
export async function discard(state) {
  const data = await fetchShared();
  sync.base = new Map();
  if (data) {
    const remote = serialize(data);
    sync.base = new Map([...remote].map(([k, r]) => [k, r.json]));
    applyRows(state, remote);
    sync.shared = true;
  }
  saveBase();
}
