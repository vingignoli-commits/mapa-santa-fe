// Sincronización con la base compartida (Supabase).
//
// Cada elemento del proyecto (punto, defensa, categoría, escenario, capa) es una fila de la
// tabla `elementos`. Al guardar, se comparan los datos con la última versión sincronizada y
// solo se suben las filas que cambiaron. Los cambios de otras personas llegan en tiempo real.
// Las reglas de la base (supabase/esquema.sql) permiten leer a cualquiera y escribir solo a
// los emails cargados en la tabla `editores`.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const TABLE = 'elementos';

// Cómo se mapea cada colección del estado a filas.
const COLLECTIONS = {
  pois: {
    get: (s) => s.pois,
    set: (s, v) => { s.pois = v; },
    id: (f) => f.properties.id,
    // La cota calculada con el modelo se recalcula en cada navegador: no se sube.
    out: (f) => {
      if (f.properties.cotaFuente === 'manual') return f;
      const { cota, cotaFuente, ...props } = f.properties;
      return { ...f, properties: props };
    },
  },
  defensas: { get: (s) => s.defensas, set: (s, v) => { s.defensas = v; }, id: (d) => d.id, ordered: false },
  categorias: { get: (s) => s.categories, set: (s, v) => { s.categories = v; }, id: (c) => c.id, ordered: true },
  campos: { get: (s) => s.campos, set: (s, v) => { s.campos = v; }, id: (c) => c.clave, ordered: true },
  escenarios: { get: (s) => s.scenarios, set: (s, v) => { s.scenarios = v; }, id: (x) => x.id, ordered: true },
  capas: { get: (s) => s.dataLayers, set: (s, v) => { s.dataLayers = v; }, id: (d) => d.id, ordered: true },
  config: {
    get: (s) => [{ id: 'proyecto', hydro: s.hydro, defensasOsmCargadas: !!s.defensasOsmCargadas }],
    set: (s, v) => {
      const c = v[0];
      if (!c) return;
      if (c.hydro) s.hydro = { ...s.hydro, ...c.hydro };
      s.defensasOsmCargadas = !!c.defensasOsmCargadas;
    },
    id: (c) => c.id,
  },
};

export const cloud = {
  enabled: !!(SUPABASE_URL && SUPABASE_ANON_KEY),
  client: null,
  user: null,
  editor: false,
  empty: false,      // la base no tiene datos todavía
  last: new Map(),   // "coleccion/id" -> JSON de lo último sincronizado
  pushing: false,
  pending: false,
  listeners: { status: () => {}, remote: () => {}, error: () => {} },
};

const key = (col, id) => `${col}/${id}`;

function serialize(state) {
  const rows = new Map();
  for (const [col, def] of Object.entries(COLLECTIONS)) {
    (def.get(state) || []).forEach((item, i) => {
      const id = def.id(item);
      if (id == null) return;
      let datos = def.out ? def.out(item) : item;
      if (def.ordered) datos = { ...datos, _orden: i };
      rows.set(key(col, id), { coleccion: col, id: String(id), datos, json: JSON.stringify(datos) });
    });
  }
  return rows;
}

/** Reemplaza las colecciones del estado con las filas de la base. */
function applyRows(state, rows) {
  const byCol = {};
  for (const r of rows) (byCol[r.coleccion] ||= []).push(r);
  for (const [col, def] of Object.entries(COLLECTIONS)) {
    const list = byCol[col] || [];
    if (col === 'config' && !list.length) continue;
    const items = list.map((r) => structuredClone(r.datos));
    if (def.ordered) items.sort((a, b) => (a._orden ?? 0) - (b._orden ?? 0));
    items.forEach((it) => { delete it._orden; });
    if (col === 'pois') {
      // Conserva la cota ya calculada localmente para no recalcular todo.
      const prev = new Map((state.pois || []).map((f) => [f.properties.id, f.properties]));
      for (const f of items) {
        const p = prev.get(f.properties.id);
        if (typeof f.properties.cota !== 'number' && p && typeof p.cota === 'number') f.properties.cota = p.cota;
      }
    }
    def.set(state, items);
  }
  cloud.last = new Map(rows.map((r) => [key(r.coleccion, r.id), JSON.stringify(r.datos)]));
}

/** Aplica un cambio puntual llegado en tiempo real. Devuelve true si cambió algo. */
function applyRemoteChange(state, payload) {
  const isDelete = payload.eventType === 'DELETE';
  const row = isDelete ? payload.old : payload.new;
  if (!row || !COLLECTIONS[row.coleccion]) return false;
  const def = COLLECTIONS[row.coleccion];
  const k = key(row.coleccion, row.id);
  if (isDelete) {
    if (!cloud.last.has(k)) return false;
    cloud.last.delete(k);
    if (row.coleccion === 'config') return false;
    def.set(state, (def.get(state) || []).filter((it) => String(def.id(it)) !== String(row.id)));
    return true;
  }
  const json = JSON.stringify(row.datos);
  if (cloud.last.get(k) === json) return false; // eco de un cambio propio
  cloud.last.set(k, json);
  const item = structuredClone(row.datos);
  delete item._orden;
  if (row.coleccion === 'config') { def.set(state, [item]); return true; }
  const list = (def.get(state) || []).slice();
  const i = list.findIndex((it) => String(def.id(it)) === String(row.id));
  if (row.coleccion === 'pois' && i >= 0 && typeof item.properties.cota !== 'number'
      && list[i].properties.cotaFuente !== 'manual') {
    item.properties.cota = list[i].properties.cota;
  }
  if (i >= 0) list[i] = item;
  else if (def.ordered && Number.isFinite(row.datos._orden)) list.splice(Math.min(row.datos._orden, list.length), 0, item);
  else list.push(item);
  def.set(state, list);
  return true;
}

async function refreshEditor() {
  cloud.editor = false;
  if (cloud.user?.email) {
    const { data, error } = await cloud.client.from('editores').select('email').limit(1);
    cloud.editor = !error && data.length > 0;
  }
  cloud.listeners.status(cloud);
}

/**
 * Conecta, descarga los datos y se suscribe a los cambios.
 * Devuelve true si el estado se reemplazó con los datos de la base.
 */
export async function connect(state, listeners) {
  Object.assign(cloud.listeners, listeners);
  if (!cloud.enabled) return false;
  if (!window.supabase?.createClient) throw new Error('No se cargó la librería de Supabase');
  cloud.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  const { data: sess } = await cloud.client.auth.getSession();
  cloud.user = sess?.session?.user || null;
  cloud.client.auth.onAuthStateChange((_e, session) => {
    cloud.user = session?.user || null;
    refreshEditor();
  });
  await refreshEditor();

  const { data, error } = await cloud.client.from(TABLE).select('coleccion,id,datos');
  if (error) throw new Error(error.message);
  cloud.empty = data.length === 0;
  if (!cloud.empty) applyRows(state, data);

  cloud.client.channel('elementos-cambios')
    .on('postgres_changes', { event: '*', schema: 'public', table: TABLE }, (payload) => {
      if (applyRemoteChange(state, payload)) {
        cloud.empty = false;
        cloud.listeners.remote();
      }
    })
    .subscribe();
  cloud.listeners.status(cloud);
  return !cloud.empty;
}

let pushTimer = null;
/** Programa la subida de los cambios locales (solo editores). */
export function schedulePush(state) {
  if (!cloud.client || !cloud.editor) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => push(state), 600);
}

export async function push(state) {
  if (!cloud.client || !cloud.editor) return { up: 0, del: 0 };
  if (cloud.pushing) { cloud.pending = true; return { up: 0, del: 0 }; }
  cloud.pushing = true;
  try {
    const cur = serialize(state);
    const ups = [...cur.entries()].filter(([k, r]) => cloud.last.get(k) !== r.json);
    const dels = [...cloud.last.keys()].filter((k) => !cur.has(k));
    if (ups.length) {
      const rows = ups.map(([, r]) => ({ coleccion: r.coleccion, id: r.id, datos: r.datos, autor: cloud.user?.email, actualizado: new Date().toISOString() }));
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await cloud.client.from(TABLE).upsert(rows.slice(i, i + 200));
        if (error) throw new Error(error.message);
      }
      for (const [k, r] of ups) cloud.last.set(k, r.json);
    }
    const byCol = {};
    for (const k of dels) {
      const [col, ...rest] = k.split('/');
      (byCol[col] ||= []).push(rest.join('/'));
    }
    for (const [col, ids] of Object.entries(byCol)) {
      const { error } = await cloud.client.from(TABLE).delete().eq('coleccion', col).in('id', ids);
      if (error) throw new Error(error.message);
      for (const id of ids) cloud.last.delete(key(col, id));
    }
    if (ups.length || dels.length) cloud.empty = false;
    cloud.listeners.status(cloud);
    return { up: ups.length, del: dels.length };
  } catch (err) {
    cloud.listeners.error(err);
    return { up: 0, del: 0, error: err };
  } finally {
    cloud.pushing = false;
    if (cloud.pending) { cloud.pending = false; schedulePush(state); }
  }
}

export async function signIn(email, password) {
  const { error } = await cloud.client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Email o contraseña incorrectos' : error.message);
  const { data } = await cloud.client.auth.getUser();
  cloud.user = data.user;
  await refreshEditor();
}

export async function signOut() {
  await cloud.client.auth.signOut();
  cloud.user = null;
  cloud.editor = false;
  cloud.listeners.status(cloud);
}

/** Vuelve a descargar todo (por ejemplo, para descartar cambios locales de un visitante). */
export async function reload(state) {
  const { data, error } = await cloud.client.from(TABLE).select('coleccion,id,datos');
  if (error) throw new Error(error.message);
  cloud.empty = data.length === 0;
  if (!cloud.empty) applyRows(state, data);
  return !cloud.empty;
}
