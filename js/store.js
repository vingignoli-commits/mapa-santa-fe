// Estado del proyecto y persistencia en localStorage.

const KEY = 'mapa-santa-fe:v1';

export const SANTA_FE = { center: [-31.6333, -60.7000], zoom: 13 };
// Límites aproximados del ejido urbano (sur, oeste, norte, este)
export const SANTA_FE_BBOX = [-31.76, -60.80, -31.53, -60.62];

export const DEFAULT_CATEGORIES = [
  { id: 'salud', nombre: 'Salud', color: '#e63946' },
  { id: 'educacion', nombre: 'Educación', color: '#1d6fd8' },
  { id: 'gobierno', nombre: 'Gobierno', color: '#6a4c93' },
  { id: 'transporte', nombre: 'Transporte', color: '#f08c00' },
  { id: 'turismo', nombre: 'Turismo / cultura', color: '#2b9348' },
  { id: 'riesgo', nombre: 'Riesgo hídrico', color: '#0096c7' },
  { id: 'otro', nombre: 'Otro', color: '#6c757d' },
];

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function poi(nombre, categoria, lat, lng, descripcion, tags, meta) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: { id: uid(), nombre, categoria, descripcion, tags, meta, creado: new Date().toISOString() },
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
    poi('Zona baja oeste (relevamiento)', 'riesgo', -31.6200, -60.7320, 'Punto de ejemplo para escenarios de anegamiento.', ['salado', 'anegamiento'], { familias: 450, prioridad: 1 }),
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
    overlays: { pois: true, heat: false, contours: false, hypso: false, flood: false },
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
  return { text: '', tag: '', hiddenCats: [], field: '', op: '>=', value: '', zmin: '', zmax: '' };
}

export function defaultState() {
  return {
    version: 2,
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    pois: samplePois(),
    scenarios: sampleScenarios(),
    dataLayers: [], // { id, nombre, color, visible, geojson }
    hydro: defaultHydro(),
    defensas: [],   // { id, nombre, coords: [[lat,lng],...], cota, activa, origen }
    defensasOsmCargadas: false,
    current: null,  // última configuración de UI (mismo formato que un escenario)
  };
}

// v1 -> v2: la inundación pasa de "cota de agua" a "altura del río" con defensas.
// Las cotas de los puntos se recalculan con el modelo depurado.
export function migrate(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.version === 2) return s;
  if (s.version !== 1) return null;
  const OLD_SAMPLES = ['Vista general', 'Inundación: cota 16 m', 'Calor: visitantes por mes', 'Relieve y cotas'];
  const own = (s.scenarios || []).filter((x) => !OLD_SAMPLES.includes(x.nombre));
  for (const sc of own) upgradeConfig(sc);
  if (s.current) upgradeConfig(s.current);
  for (const f of s.pois || []) delete f.properties.cota;
  return {
    ...s, version: 2,
    scenarios: [...sampleScenarios(), ...own],
    hydro: defaultHydro(), defensas: [], defensasOsmCargadas: false,
  };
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
