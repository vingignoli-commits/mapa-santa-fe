// Estado del proyecto y persistencia en localStorage.

const KEY = 'mapa-santa-fe:v1';

export const SANTA_FE = { center: [-31.6333, -60.7000], zoom: 13 };
// Límites aproximados del ejido urbano (sur, oeste, norte, este)
export const SANTA_FE_BBOX = [-31.76, -60.80, -31.53, -60.62];

// Área de influencia de una categoría:
//   modo 'ninguno' | 'fijo' (radio en metros) | 'campo' (radio = valor del campo × factor,
//   limitado entre min y max). Cada punto puede tener además un radio propio.
const sinArea = () => ({ modo: 'ninguno', radio: 500, campo: '', factor: 1, min: 0, max: 5000 });

export const DEFAULT_CATEGORIES = [
  { id: 'salud', nombre: 'Salud', color: '#e63946', icono: 'hospital', influencia: { ...sinArea(), modo: 'fijo', radio: 1000 } },
  { id: 'educacion', nombre: 'Educación', color: '#1d6fd8', icono: 'school', influencia: sinArea() },
  { id: 'gobierno', nombre: 'Gobierno', color: '#6a4c93', icono: 'town-hall', influencia: sinArea() },
  { id: 'transporte', nombre: 'Transporte', color: '#f08c00', icono: 'bus', influencia: sinArea() },
  { id: 'turismo', nombre: 'Turismo / cultura', color: '#2b9348', icono: 'attraction', influencia: sinArea() },
  { id: 'riesgo', nombre: 'Riesgo hídrico', color: '#0096c7', icono: 'caution', influencia: sinArea() },
  { id: 'bombas', nombre: 'Bombas / desagües', color: '#0b5394', icono: 'bomba', influencia: { ...sinArea(), modo: 'campo', campo: 'caudal_m3h', factor: 0.5, min: 150, max: 1500 } },
  { id: 'microbasurales', nombre: 'Microbasurales', color: '#7f4f24', icono: 'waste-basket', influencia: { ...sinArea(), modo: 'campo', campo: 'superficie_m2', factor: 0.5, min: 30, max: 400 } },
  { id: 'otro', nombre: 'Otro', color: '#6c757d', icono: 'marker', influencia: sinArea() },
];

// Íconos y áreas por defecto para categorías creadas antes de esta versión.
const LEGACY_ICONS = { salud: 'hospital', educacion: 'school', gobierno: 'town-hall', transporte: 'bus', turismo: 'attraction', riesgo: 'caution', otro: 'marker' };

// Niveles de criticidad de un punto (por ejemplo: bomba fuera de servicio = crítica).
export const CRITICIDAD = [
  { id: 'baja', nombre: 'Baja', color: '#2b9348' },
  { id: 'media', nombre: 'Media', color: '#e9b200' },
  { id: 'alta', nombre: 'Alta', color: '#f07800' },
  { id: 'critica', nombre: 'Crítica', color: '#d62828' },
];

// Campos de datos (metadata) de los puntos. `clave` es como se guarda; `nombre` es lo que se
// muestra y se puede cambiar. tipo: 'numero' | 'texto' | 'lista' | 'si_no'.
// `categorias` vacío = el campo aparece en todas las categorías.
export function defaultFields() {
  return [
    { clave: 'prioridad', nombre: 'Prioridad', tipo: 'numero', unidad: '', opciones: [], categorias: [] },
    { clave: 'visitantes_mes', nombre: 'Visitantes por mes', tipo: 'numero', unidad: 'personas', opciones: [], categorias: ['turismo', 'transporte', 'gobierno'] },
    { clave: 'camas', nombre: 'Camas', tipo: 'numero', unidad: '', opciones: [], categorias: ['salud'] },
    { clave: 'alumnos', nombre: 'Alumnos', tipo: 'numero', unidad: '', opciones: [], categorias: ['educacion'] },
    { clave: 'familias', nombre: 'Familias afectadas', tipo: 'numero', unidad: '', opciones: [], categorias: ['riesgo'] },
    { clave: 'estado', nombre: 'Estado', tipo: 'lista', unidad: '', opciones: ['Funciona', 'Funciona parcialmente', 'Fuera de servicio'], categorias: ['bombas'] },
    { clave: 'caudal_m3h', nombre: 'Caudal', tipo: 'numero', unidad: 'm³/h', opciones: [], categorias: ['bombas'] },
    { clave: 'superficie_m2', nombre: 'Superficie', tipo: 'numero', unidad: 'm²', opciones: [], categorias: ['microbasurales'] },
    { clave: 'tipo_residuo', nombre: 'Tipo de residuo', tipo: 'lista', unidad: '', opciones: ['Domiciliario', 'Poda', 'Escombros', 'Mixto'], categorias: ['microbasurales'] },
  ];
}

/** Agrega definiciones para claves de metadata usadas en los puntos que no tengan campo. */
export function registerMissingFields(state) {
  const known = new Set(state.campos.map((c) => c.clave));
  const found = new Map();
  for (const f of state.pois) {
    for (const [k, v] of Object.entries(f.properties.meta || {})) {
      if (known.has(k)) continue;
      const prev = found.get(k);
      const num = typeof v === 'number';
      found.set(k, prev === undefined ? num : prev && num);
    }
  }
  for (const [clave, num] of found) {
    state.campos.push({ clave, nombre: clave.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), tipo: num ? 'numero' : 'texto', unidad: '', opciones: [], categorias: [] });
  }
  return found.size;
}

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function poi(nombre, categoria, lat, lng, descripcion, tags, meta, extra = {}) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: { id: uid(), nombre, categoria, descripcion, tags, meta, creado: new Date().toISOString(), ...extra },
  };
}

// Puntos de ejemplo (ubicaciones aproximadas, para probar la herramienta).
export function samplePois() {
  const n = 'Ubicación aproximada (dato de ejemplo).';
  return [
    poi('Casa de Gobierno', 'gobierno', -31.6481, -60.7086, n, ['centro', 'patrimonio'], { visitantes_mes: 3000, prioridad: 2 }),
    poi('Plaza 25 de Mayo', 'turismo', -31.6472, -60.7075, n, ['centro', 'espacio verde'], { visitantes_mes: 8000, prioridad: 1 }),
    poi('Puente Colgante', 'turismo', -31.6436, -60.6925, n, ['costanera', 'patrimonio'], { visitantes_mes: 15000, prioridad: 1 }),
    poi('Estación Belgrano', 'turismo', -31.6352, -60.7034, n, ['cultura', 'eventos'], { visitantes_mes: 9000, prioridad: 2 }),
    poi('Puerto de Santa Fe', 'transporte', -31.6527, -60.6990, n, ['puerto', 'costa'], { visitantes_mes: 6000, prioridad: 2 }),
    poi('Terminal de Ómnibus', 'transporte', -31.6418, -60.7010, n, ['transporte'], { visitantes_mes: 40000, prioridad: 1 }),
    poi('Hospital J. M. Cullen', 'salud', -31.6385, -60.7160, n, ['hospital', 'guardia'], { camas: 300, prioridad: 1 }),
    poi('Hospital de Niños O. Alassia', 'salud', -31.6262, -60.7050, n, ['hospital', 'pediatría'], { camas: 150, prioridad: 1 }),
    poi('Ciudad Universitaria UNL', 'educacion', -31.6405, -60.6730, n, ['universidad'], { alumnos: 20000, prioridad: 2 }),
    poi('Parque del Sur', 'turismo', -31.6580, -60.7080, n, ['espacio verde'], { visitantes_mes: 7000, prioridad: 3 }),
    poi('Parque Juan de Garay', 'turismo', -31.6290, -60.7180, n, ['espacio verde'], { visitantes_mes: 5000, prioridad: 3 }),
    poi('Zona baja oeste (relevamiento)', 'riesgo', -31.6200, -60.7320, 'Punto de ejemplo para escenarios de anegamiento.', ['salado', 'anegamiento'], { familias: 450, prioridad: 1 }, { criticidad: 'alta' }),
    poi('Estación de bombeo (ejemplo)', 'bombas', -31.6150, -60.7255, 'Dato ficticio para probar criticidad y área de influencia.', ['desagüe'], { estado: 'Fuera de servicio', caudal_m3h: 1800 }, { criticidad: 'critica' }),
    poi('Microbasural (ejemplo)', 'microbasurales', -31.6100, -60.7180, 'Dato ficticio: el área crece con la superficie.', ['ambiente'], { superficie_m2: 350, tipo_residuo: 'Mixto' }, { criticidad: 'media' }),
  ];
}

// Ríos que alimentan la simulación. Los puntos de ingreso deben caer en el cauce
// (el modelo busca la celda más baja en ~130 m alrededor). Se pueden arrastrar en el mapa.
export function defaultHydro() {
  return {
    parana: {
      nombre: 'Paraná / Setúbal',
      // Cero del hidrómetro del Puerto de Santa Fe ≈ 8,20 m IGN (verificar con INA/Prefectura).
      cero: 8.20,
      ingresos: [[-31.600, -60.660], [-31.664, -60.703], [-31.545, -60.640]],
    },
    salado: {
      nombre: 'Salado',
      ingresos: [[-31.672, -60.737]],
    },
    // Cota de coronamiento de las defensas/terraplenes de la ciudad (m IGN). El agua no las
    // cruza hasta superar esta cota. Cada defensa puede tener una cota propia.
    cotaDefensas: 16,
  };
}

export function defaultFlood() {
  return {
    parana: 5.87,        // altura en el hidrómetro del Puerto (m)
    saladoModo: 'igual', // 'igual' al Paraná o 'propio'
    salado: 14.0,        // cota IGN del agua del Salado (m) si el modo es 'propio'
    defensas: true,      // considerar defensas
  };
}

export function sampleScenarios() {
  const base = {
    base: 'osm', view: { center: SANTA_FE.center, zoom: 13 },
    overlays: { pois: true, influencia: true, defensas: true, controles: true, heat: false, contours: false, hypso: false, flood: false },
    terrain: { interval: 1, min: 8, max: 25, opacity: 0.6, smoothing: 'medio' },
    flood: defaultFlood(),
    filters: emptyFilters(),
    heat: { source: 'pois', weight: '', radius: 30, blur: 20, max: 1 },
    dataLayers: [],
  };
  const fl = (o) => ({ ...base, base: 'carto', overlays: { ...base.overlays, flood: true }, flood: { ...base.flood, ...o } });
  return [
    { ...base, id: uid(), nombre: 'Vista general', descripcion: 'Ciudad completa con puntos de interés.' },
    {
      ...fl({ parana: 5.87 }), id: uid(), nombre: 'Paraná 5,87 m (nov. 2026)',
      descripcion: 'Altura registrada en el hidrómetro del Puerto el 20/11/2026 (≈14,07 m IGN).',
    },
    {
      ...fl({ parana: 7.43 }), id: uid(), nombre: 'Paraná 7,43 m (récord 1992)',
      descripcion: 'Pico histórico de 1992 en el Puerto de Santa Fe (≈15,63 m IGN), con defensas.',
    },
    {
      ...fl({ parana: 5.5, saladoModo: 'propio', salado: 17.29 }), id: uid(), nombre: 'Salado 17,29 m (2003)',
      descripcion: 'Cota del Salado citada en los informes de la inundación de 2003 (sistema IGM).',
    },
    {
      ...base, id: uid(), nombre: 'Calor: visitantes por mes',
      descripcion: 'Mapa de calor ponderado por la metadata "visitantes_mes".',
      base: 'carto', overlays: { ...base.overlays, heat: true },
      heat: { ...base.heat, weight: 'visitantes_mes', radius: 45, blur: 30 },
    },
    {
      ...base, id: uid(), nombre: 'Relieve y cotas',
      descripcion: 'Hipsometría + curvas de nivel cada 1 m.',
      base: 'carto', overlays: { ...base.overlays, contours: true, hypso: true },
    },
  ];
}

export function emptyFilters() {
  return { text: '', tag: '', hiddenCats: [], hiddenCrit: [], field: '', op: '>=', value: '', zmin: '', zmax: '' };
}

export function defaultState() {
  return {
    version: 3,
    categories: structuredClone(DEFAULT_CATEGORIES),
    campos: defaultFields(),
    pois: samplePois(),
    scenarios: sampleScenarios(),
    dataLayers: [], // { id, nombre, color, visible, geojson }
    hydro: defaultHydro(),
    defensas: [],   // { id, nombre, coords: [[lat,lng],...], cota, activa, origen }
    controles: [],  // cotas de referencia: { id, nombre, lat, lng, cota, fuente }
    defensasOsmCargadas: false,
    current: null,  // última configuración de UI (mismo formato que un escenario)
  };
}

// v1 -> v2: la inundación pasa de "cota de agua" a "altura del río" con defensas.
// Las cotas de los puntos se recalculan con el modelo depurado.
export function migrate(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.version === 3) return s;
  if (s.version === 2) return toV3(s);
  if (s.version !== 1) return null;
  const OLD_SAMPLES = ['Vista general', 'Inundación: cota 16 m', 'Calor: visitantes por mes', 'Relieve y cotas'];
  const own = (s.scenarios || []).filter((x) => !OLD_SAMPLES.includes(x.nombre));
  for (const sc of own) upgradeConfig(sc);
  if (s.current) upgradeConfig(s.current);
  for (const f of s.pois || []) delete f.properties.cota;
  return toV3({
    ...s, version: 2,
    scenarios: [...sampleScenarios(), ...own],
    hydro: defaultHydro(), defensas: [], defensasOsmCargadas: false,
  });
}

// v2 -> v3: íconos y áreas de influencia en categorías, campos editables, criticidad.
function toV3(s) {
  const cats = (s.categories || []).map((c) => ({
    icono: LEGACY_ICONS[c.id] || 'marker', influencia: sinArea(), ...c,
  }));
  for (const def of DEFAULT_CATEGORIES) {
    if ((def.id === 'bombas' || def.id === 'microbasurales') && !cats.some((c) => c.id === def.id)) {
      cats.splice(Math.max(0, cats.length - 1), 0, structuredClone(def));
    }
  }
  const s3 = { ...s, version: 3, categories: cats, campos: Array.isArray(s.campos) ? s.campos : [] };
  const used = new Set((s.pois || []).flatMap((f) => Object.keys(f.properties.meta || {})));
  for (const f of defaultFields()) {
    const forNew = f.categorias.some((c) => c === 'bombas' || c === 'microbasurales');
    if ((used.has(f.clave) || forNew) && !s3.campos.some((c) => c.clave === f.clave)) s3.campos.push(f);
  }
  registerMissingFields(s3);
  return s3;
}

function upgradeConfig(c) {
  const water = c.terrain?.water;
  c.flood = { ...defaultFlood(), ...c.flood };
  if (Number.isFinite(+water) && water !== undefined) c.flood.parana = Math.round((water - 8.20) * 100) / 100;
  if (c.terrain) { delete c.terrain.water; if (c.terrain.interval < 1) c.terrain.interval = 1; }
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = migrate(JSON.parse(raw));
      if (s) return s;
    }
  } catch (e) {
    console.warn('No se pudo leer el estado guardado', e);
  }
  return defaultState();
}

let saveTimer = null;
export function save(state) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('No se pudo guardar (¿cuota de almacenamiento llena?)', e);
    }
  }, 250);
}

/** ¿Este navegador ya tenía datos guardados? */
export function hasSaved() {
  try { return localStorage.getItem(KEY) !== null; } catch { return false; }
}

export function saveNow(state) {
  clearTimeout(saveTimer);
  localStorage.setItem(KEY, JSON.stringify(state));
}

export function clearSaved() {
  clearTimeout(saveTimer);
  localStorage.removeItem(KEY);
}

export function defaultConfig() {
  const { id, nombre, descripcion, ...cfg } = sampleScenarios()[0];
  return cfg;
}
