# Mapa Santa Fe

Mapa interactivo de la ciudad de **Santa Fe (Argentina)** para cargar y analizar información territorial:
calles, cotas del terreno, puntos de interés con metadata, mapas de calor, escenarios y capas de datos.

Es una aplicación web estática (HTML + JavaScript, sin compilación). Funciona abriéndola con cualquier
servidor web y se puede publicar gratis en GitHub Pages.

## Funcionalidades

| Área | Qué hace |
|---|---|
| **Mapa base** | Calles de OpenStreetMap, CARTO claro/oscuro, satélite (Esri) y topográfico (OpenTopoMap). |
| **Búsqueda** | Buscador de calles, direcciones y lugares dentro de Santa Fe (Nominatim / OSM). |
| **Cotas** | Clic en cualquier punto → cota del terreno. La barra inferior muestra la cota bajo el cursor. |
| **Relieve** | Curvas de nivel (1–10 m), hipsometría (color por altura) y opacidad ajustable, calculadas sobre un modelo de elevación **depurado** (ver abajo). Suavizado bajo / medio / alto. |
| **Inundación** | Simulación por **altura del río**: hidrómetro del Puerto de Santa Fe para el Paraná/Setúbal (cota = cero 8,20 m IGN + altura) y cota propia opcional para el Salado. El agua avanza desde el cauce solo por terreno conectado y más bajo que el río, y es frenada por las **defensas** (cargadas de OpenStreetMap o dibujadas, con cota de coronamiento opcional). Lista los puntos afectados con su profundidad. |
| **Puntos de interés** | Agregar, editar, mover (arrastrando) y eliminar puntos con nombre, categoría, **ícono**, **criticidad** (baja / media / alta / crítica, con anillo de color), **área de influencia**, descripción, etiquetas, cota y datos. |
| **Categorías** | Color, ícono (74 íconos de mapa o un emoji) y área de influencia: sin área, radio fijo, o calculado desde un dato del punto (ej. superficie del microbasural × factor, con mínimo y máximo). |
| **Campos de datos** | Lista editable de los datos de los puntos: nombre visible, unidad, tipo (número, texto, lista de opciones, sí/no) y categorías donde aparecen. Se pueden crear, renombrar y borrar. |
| **Filtros** | Por texto, etiqueta, categoría, campo de metadata (≥, ≤, =, contiene) y rango de cota. |
| **Mapa de calor** | Sobre los puntos filtrados o sobre cualquier capa de datos, con peso por un campo numérico, radio, difuminado e intensidad. |
| **Escenarios** | Guardan vista, mapa base, capas activas, filtros, mapa de calor, curvas y **alturas de los ríos**. Incluye ejemplos: Paraná 5,87 m (nov. 2026), récord 1992 (7,43 m) y Salado 2003 (17,29 m). |
| **Capas de datos** | Importar GeoJSON o traer datos de OpenStreetMap (hospitales, escuelas, comisarías, bomberos, farmacias, plazas, paradas, bancos, lugares de culto). Se pueden convertir en puntos de interés. |
| **Datos** | Exportar/importar el proyecto completo (JSON), exportar puntos a GeoJSON o CSV e importar puntos desde CSV. |

**Datos compartidos**: los puntos, defensas, categorías, campos, escenarios y capas que todos ven se guardan
en este mismo repositorio, en [`data/proyecto.json`](data/proyecto.json). Los editores publican sus cambios
desde la app (ver "Editar los datos compartidos"). Cada publicación queda como un commit, con historial completo.

## Uso local

```bash
cd mapa-santa-fe
python3 -m http.server 8000
```

Abrí <http://localhost:8000>. (No funciona abriendo `index.html` con doble clic porque usa módulos JavaScript.)

## Publicar en GitHub Pages

El repositorio incluye `.github/workflows/pages.yml`. En GitHub: **Settings → Pages → Source: GitHub Actions**.
Cada push a `main` publica el sitio.

## Estructura

```
index.html            Interfaz (panel lateral con pestañas + mapa)
css/styles.css        Estilos (modo claro/oscuro, responsive)
js/app.js             Lógica principal: capas, puntos, filtros, calor, escenarios, importación
js/dem.js             Descarga y depuración del modelo de elevación; cota en cualquier punto
js/flood.js           Simulación de inundación por altura del río, con defensas
js/sync.js            Datos compartidos: lectura y publicación en data/proyecto.json vía la API de GitHub
js/config.js          Repositorio, rama y archivo donde se guardan los datos compartidos
data/proyecto.json    Datos compartidos del mapa (se crea con la primera publicación)
js/terrain.js         Dibujo de curvas de nivel, hipsometría e inundación
js/icons.js           Íconos de los puntos (selección de Maki, CC0, más ícono de bomba)
js/store.js           Estado, datos de ejemplo y persistencia
js/utils.js           Utilidades (CSV, descargas, formato)
data/                 Archivos de ejemplo para probar importaciones (CSV y GeoJSON)
vendor/               Leaflet 1.9.4, Leaflet.heat 0.2.0 y licencia de los íconos Maki (incluidos, sin depender de CDN)
```

## Formato de los puntos

Cada punto es un `Feature` GeoJSON:

```json
{
  "type": "Feature",
  "geometry": { "type": "Point", "coordinates": [-60.7086, -31.6481] },
  "properties": {
    "id": "abc123",
    "nombre": "Casa de Gobierno",
    "categoria": "gobierno",
    "descripcion": "…",
    "tags": ["centro", "patrimonio"],
    "cota": 18.4,
    "meta": { "visitantes_mes": 3000, "prioridad": 2 }
  }
}
```

CSV de importación: columnas `lat` y `lon` (o `latitud`/`longitud`), opcionales `nombre`, `categoria`,
`descripcion`, `tags` (separadas por `;`) y `cota`. Cualquier otra columna se guarda como metadata.
Ver `data/ejemplo-puntos.csv`.

## Editar los datos compartidos

Cualquiera que abra el mapa ve lo publicado en `data/proyecto.json`. Para publicar cambios:

1. **Tener permiso de escritura en el repositorio.** El dueño agrega a cada editor en GitHub:
   *Settings → Collaborators → Add people*.
2. **Crear un token** (cada editor, una sola vez): GitHub → *Settings → Developer settings → Personal access
   tokens → Fine-grained tokens → Generate new token*. En *Repository access* elegir **Only select
   repositories → mapa-santa-fe**; en *Permissions → Contents* elegir **Read and write**. Copiar el token.
3. En el mapa, tocar **Ingresar** (arriba a la derecha) y pegar el token. Queda guardado solo en ese navegador.
4. Editar normalmente. Arriba del panel aparece "N cambios sin publicar": tocar **Publicar para todos**.

- Los cambios se combinan elemento por elemento: si dos personas editan cosas distintas al mismo tiempo, se
  guardan las dos. Si editan el mismo punto, queda la última publicación.
- Mientras no se publican, los cambios quedan en el navegador (sobreviven a recargar la página).
  **Descartar** vuelve a la versión compartida.
- Quien no ingresa puede explorar y simular; sus cambios quedan solo en su navegador.
- Las publicaciones son commits en `main`, así que se puede ver el historial y volver atrás desde GitHub.
- Después de publicar, otros visitantes ven los cambios al abrir o recargar el mapa (puede demorar hasta un
  minuto por la caché de GitHub).

## Modelo de elevación: cómo se depura

Las teselas [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (AWS Open Data, derivadas de SRTM)
traen en Santa Fe valores imposibles (picos de −138 m y +48 m), alturas redondeadas al metro y el sesgo de
edificios y árboles. `js/dem.js` arma una única grilla de ~16 m para toda la zona (sin cortes entre teselas) y:

1. descarta valores fuera de 3–45 m,
2. descarta picos que se apartan más de 3 m de la mediana local,
3. rellena los huecos con sus vecinos,
4. aplica mediana y suavizado (bajo ≈50 m, medio ≈100 m, alto ≈150 m),
5. marca como agua permanente lo que está por debajo de 9 m (nivel del río cuando se tomó SRTM, febrero de 2000).

Aun así el error vertical es de ±2–3 m y en zonas con edificación densa el terreno puede aparecer más alto de
lo real. Para trabajo técnico conviene reemplazarlo por un modelo oficial (IGN MDE-Ar, relevamientos municipales).

## Simulación de inundación: cómo funciona

`js/flood.js` hace una propagación por conectividad: el agua entra por los **ingresos de agua** (puntos en el
cauce del Paraná/Setúbal y del Salado, que se pueden arrastrar) y avanza celda por celda solo hacia terreno más
bajo que el nivel del río. Las defensas activas se graban en la grilla como barreras y el agua solo las
cruza cuando el nivel del río **supera su cota de coronamiento**. Por defecto todas las defensas están a
**16 m IGN** (editable en la pestaña *Inundación*); cada tramo puede tener una cota propia.

- **Cero del hidrómetro del Puerto: 8,20 m IGN** (dato publicado por medios locales; verificar con INA/Prefectura).
  Es editable en la pestaña *Inundación*.
- **Defensas**: se traen de OpenStreetMap (`man_made=dyke`, `man_made=embankment`, `embankment=yes` y
  elementos cuyo nombre contiene "terraplén" o "defensa"). La
  cobertura de OSM puede estar incompleta: revisá que estén el terraplén Irigoyen, la defensa oeste y las
  defensas costeras, y dibujá las que falten con su cota de coronamiento. Los terraplenes viales también
  aparecen; desactivá los que tengan alcantarillas o puentes.
- No modela lluvia, desagües, bombeo, compuertas, tiempos ni caudales. Las zonas bajas detrás de una defensa
  quedan secas aunque en la realidad se aneguen por lluvia.

## Fuentes de datos

- **Elevación**: Terrain Tiles (AWS / Mapzen), SRTM.
- **Calles, lugares y defensas**: © colaboradores de OpenStreetMap (ODbL).
- **Niveles de referencia**: El Litoral, Mirador Provincial, informes de la inundación 2003 (UNL, pericia hidráulica).
- Los **puntos de ejemplo** tienen ubicaciones aproximadas; se pueden borrar desde *Datos → Borrar todo* o
  uno por uno.

## Próximos pasos sugeridos

- Importar un MDE oficial (GeoTIFF del IGN o de la Municipalidad) para reemplazar SRTM.
- Cargar las defensas oficiales con sus cotas de coronamiento.
- Dibujar polígonos y líneas (zonas, recorridos) además de puntos.
- Comparación lado a lado de dos escenarios.

## Licencia

MIT. Leaflet (BSD-2), Leaflet.heat (BSD-2) y los íconos Maki de Mapbox (CC0) se incluyen con sus licencias.
