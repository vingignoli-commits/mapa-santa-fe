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
| **Relieve** | Curvas de nivel (1–10 m), hipsometría (color por altura) y opacidad ajustable, sobre un modelo de **terreno** (sin edificios ni árboles) que se puede ajustar con **cotas de referencia** oficiales. |
| **Inundación** | Simulación por **altura del río**: hidrómetro del Puerto de Santa Fe para el Paraná/Setúbal (cota = cero 8,378 m IGN + altura) y cota propia opcional para el Salado. El agua avanza desde el cauce solo por terreno conectado y más bajo que el río, y es frenada por las **defensas** (cargadas de OpenStreetMap o dibujadas, con cota de coronamiento opcional). Lista los puntos afectados con su profundidad. |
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

## Sistema de diseño

Toda la apariencia sale de los tokens del principio de [`css/styles.css`](css/styles.css): colores en OKLCH
(tema claro y oscuro diseñados por separado), espaciado en grilla de 8 px, cuatro tamaños tipográficos
(40 / 24 / 16 / 14 px, IBM Plex Sans), radios de 8 / 12 / 16 px, cinco niveles de sombra, duraciones de animación
y capas. Cambiar la identidad visual es cambiar ese bloque.

- **Tema**: botón sol/luna del encabezado (automático → claro → oscuro); se recuerda en el navegador y se aplica
  antes de pintar la página para que no destelle.
- **Contraste**: todos los pares texto/fondo verificados con WCAG 2.2 AA (≥ 4,5:1; bordes de controles ≥ 3:1)
  en los dos temas.
- **Íconos**: los de interfaz son de línea (24 px, trazo 2) en `js/icons.js` (`ui()`); los de los puntos son Maki.
- **Movimiento**: transiciones de 120–320 ms; se desactivan con *reducir movimiento* del sistema.

## Estructura

```
index.html            Interfaz (panel lateral con pestañas + mapa)
css/styles.css        Estilos (modo claro/oscuro, responsive)
js/app.js             Lógica principal: capas, puntos, filtros, calor, escenarios, importación
js/dem.js             Modelo de terreno: carga, suavizado, cota en cualquier punto y ajuste por cotas de referencia
data/mde/             Modelo de terreno de Santa Fe (Copernicus GLO-30 procesado) y máscara de agua
tools/generar_mde.py  Genera data/mde/ a partir de Copernicus
js/flood.js           Simulación de inundación por altura del río, con defensas
js/rio.js             Altura del Paraná: lectura actual (INA en vivo) y gráfico histórico
js/sync.js            Datos compartidos: lectura y publicación en data/proyecto.json vía la API de GitHub
js/config.js          Repositorio, rama y archivo donde se guardan los datos compartidos
data/rio-parana.json  Histórico de alturas del Paraná en Santa Fe desde 1925 (INA)
tools/actualizar_rio.py  Regenera data/rio-parana.json desde la API del INA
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

## Altura del río Paraná

La pestaña *Inundación* empieza con la altura actual del Paraná en el hidrómetro del Puerto de Santa Fe, su
estado (normal, alerta 5,30 m, evacuación 5,70 m, aguas bajas 2,00 m), la variación contra el día anterior y un
gráfico histórico desde 1925 (30 días, 1 año, 10 años o todo), con máximo, mínimo y promedio del período.
**Simular con esta altura** lleva ese valor a la simulación de inundación.

- Fuente: [INA](https://alerta.ina.gob.ar/a5/), serie 30 (dato de Prefectura Naval Argentina).
- El histórico está guardado en [`data/rio-parana.json`](data/rio-parana.json); al abrir el mapa se piden en
  vivo al INA los días que falten. Para regenerar el archivo completo: `python3 tools/actualizar_rio.py`.
- Si el INA no responde, se muestra el último dato guardado y un aviso.

## Editar los datos compartidos

Los visitantes ven las pestañas **Capas, Puntos, Filtros e Inundación**. Las pestañas **Calor, Escenarios y
Datos** aparecen solo después de ingresar con un token con permiso de escritura. (Es una separación de la
interfaz: los datos publicados en `data/proyecto.json` son públicos, como todo el repositorio.)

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

## Modelo de terreno y cotas

El mapa usa un modelo de **terreno** propio, guardado en el repositorio (`data/mde/`), generado con
[`tools/generar_mde.py`](tools/generar_mde.py) a partir de **Copernicus DEM GLO-30** (ESA/Airbus, ~30 m,
datos 2011–2015):

1. Recorta la zona y marca ríos y lagunas con la máscara de agua oficial del producto.
2. Quita edificios y arboledas: los modelos satelitales miden la altura de techos y copas (en el centro de
   Santa Fe daban ~6 m de más). Donde la superficie sobresale, se toma el nivel bajo del entorno (calles,
   patios, claros); en campo abierto se deja el valor medido.
3. Suaviza levemente (configurable en *Capas → Suavizado*).

**Precisión**: error típico de ±1–2 m en terreno abierto; puede ser mayor en manzanas muy densas. Es mucho
mejor que el SRTM usado antes (que en Santa Fe tenía errores de 3 a 6 m), pero no reemplaza un relevamiento.

**Cotas de referencia**: para llevar el modelo a cotas oficiales, cargá puntos con cota conocida (planos
municipales, mojones del IGN, relevamientos): clic en el mapa → *Cargar cota conocida*. El modelo se ajusta
alrededor de cada punto (la corrección se desvanece a unos 2 km) y la lista muestra cuánto se equivocaba en
cada lugar. Las cotas de referencia se publican con los demás datos compartidos.

**Cotas oficiales incorporadas al modelo**: [`data/mde/referencias.json`](data/mde/referencias.json) guarda
cotas oficiales (por ejemplo de IDESF) que se usan al generar el modelo para corregirlo en su entorno. No se
muestran en el mapa. Para sumar una, agregala a ese archivo y regenerá el modelo.

Para regenerar el modelo (por ejemplo, con otro recorte):

```bash
pip install numpy tifffile imagecodecs pillow
python3 tools/generar_mde.py
```

## Simulación de inundación: cómo funciona

`js/flood.js` hace una propagación por conectividad: el agua entra por los **ingresos de agua** (puntos en el
cauce del Paraná/Setúbal y del Salado, que se pueden arrastrar) y avanza celda por celda solo hacia terreno más
bajo que el nivel del río. Las defensas activas se graban en la grilla como barreras y el agua solo las
cruza cuando el nivel del río **supera su cota de coronamiento**. Por defecto todas las defensas están a
**16 m IGN** (editable en la pestaña *Inundación*); cada tramo puede tener una cota propia.

- **Cero del hidrómetro del Puerto: 8,378 m IGN** (INA, ficha de la serie 30). Antes se usaba 8,20 m, valor publicado por medios locales.
  Es editable en la pestaña *Inundación*.
- **Defensas dibujadas**: se ven siempre (capa *Defensas y terraplenes*). Un **punto rojo** marca un extremo
  abierto: una punta que no toca otra defensa y cae en terreno más bajo que su cota, por donde el agua puede
  rodearla. Al dibujar, un clic cerca de la punta de otra defensa se une exactamente a ella.
- **Editar una defensa**: botón ✎ en la lista (pestaña *Inundación*) o *Editar trazado* al tocarla en el mapa.
  Arrastrar un vértice lo mueve, arrastrar un punto intermedio agrega uno, un clic en un vértice lo borra y un
  clic en el mapa la extiende desde la punta más cercana. También se cambian el nombre y la cota.
- **Defensas de OpenStreetMap**: se traen de OpenStreetMap (`man_made=dyke`, `man_made=embankment`, `embankment=yes` y
  elementos cuyo nombre contiene "terraplén" o "defensa"). La
  cobertura de OSM puede estar incompleta: revisá que estén el terraplén Irigoyen, la defensa oeste y las
  defensas costeras, y dibujá las que falten con su cota de coronamiento. Los terraplenes viales también
  aparecen; desactivá los que tengan alcantarillas o puentes.
- No modela lluvia, desagües, bombeo, compuertas, tiempos ni caudales. Las zonas bajas detrás de una defensa
  quedan secas aunque en la realidad se aneguen por lluvia.

## Fuentes de datos

- **Terreno**: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH 2014-2018, provisto bajo COPERNICUS por la Unión Europea y la ESA (procesado para quitar edificios y vegetación).
- **Calles, lugares y defensas**: © colaboradores de OpenStreetMap (ODbL).
- **Niveles de referencia**: El Litoral, Mirador Provincial, informes de la inundación 2003 (UNL, pericia hidráulica).
- Los **puntos de ejemplo** tienen ubicaciones aproximadas; se pueden borrar desde *Datos → Borrar todo* o
  uno por uno.

## Próximos pasos sugeridos

- Importar un MDE oficial de mayor resolución (IGN MDE-Ar 5 m o relevamiento municipal) para reemplazar Copernicus.
- Cargar las defensas oficiales con sus cotas de coronamiento.
- Dibujar polígonos y líneas (zonas, recorridos) además de puntos.
- Comparación lado a lado de dos escenarios.

## Licencia

MIT. Leaflet (BSD-2), Leaflet.heat (BSD-2) y los íconos Maki de Mapbox (CC0) se incluyen con sus licencias.
