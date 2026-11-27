#!/usr/bin/env python3
"""
Genera el modelo de elevación del terreno de Santa Fe que usa el mapa (data/mde/).

Fuente: Copernicus DEM GLO-30 (ESA / Airbus, resolución 1 segundo de arco ≈ 30 m), un modelo de
SUPERFICIE: mide techos y copas de árboles. Este script:
  1. recorta el área del mapa y marca el agua con la máscara oficial del producto (WBM),
  2. estima el terreno desnudo: donde la superficie sobresale (edificios, arboledas) toma un
     percentil bajo del entorno (calles, patios, claros); en campo abierto deja el valor medido,
  3. ajusta el resultado con cotas oficiales conocidas (data/mde/referencias.json): alrededor de
     cada referencia se corrige por la diferencia medida, con un efecto que se desvanece a ~2 km,
  4. suaviza levemente y guarda el resultado en PNG con codificación Terrarium
     (altura = R*256 + G + B/256 - 32768, precisión < 1 cm) más una máscara de agua.

Uso:  pip install numpy tifffile imagecodecs pillow
      python3 tools/generar_mde.py
"""
import json
import os
import urllib.request

import numpy as np
import tifffile
from numpy.lib.stride_tricks import sliding_window_view as sw
from PIL import Image

AREA = {'north': -31.48, 'south': -31.80, 'west': -60.85, 'east': -60.45}
TILE = 'Copernicus_DSM_COG_10_S32_00_W061_00'  # cubre lat -32..-31, lon -61..-60
BASE = f'https://copernicus-dem-30m.s3.amazonaws.com/{TILE}_DEM'
ORIGEN = (-31.0, -61.0)  # esquina noroeste de la tesela
PASO = 1 / 3600
SALIDA = os.path.join(os.path.dirname(__file__), '..', 'data', 'mde')
REFERENCIAS = os.path.join(SALIDA, 'referencias.json')
REF_SUAVE_M = 150    # dentro de este radio la corrección es casi total
REF_ALCANCE_M = 2000  # a esta distancia la corrección cae a la mitad o menos
CACHE = os.environ.get('MDE_CACHE', '/tmp/mde-cache')


def descargar(url, destino):
    if not os.path.exists(destino):
        print('Descargando', url)
        urllib.request.urlretrieve(url, destino)
    return destino


def percentil(x, k, q):
    r = k // 2
    return np.percentile(sw(np.pad(x, r, mode='edge'), (k, k)), q, axis=(-1, -2))


def promedio(x, r):
    return sw(np.pad(x, r, mode='edge'), (2 * r + 1, 2 * r + 1)).mean(axis=(-1, -2))


def main():
    os.makedirs(CACHE, exist_ok=True)
    dem = tifffile.imread(descargar(f'{BASE}/{TILE}_DEM.tif', f'{CACHE}/dem.tif')).astype('float64')
    wbm = tifffile.imread(descargar(f'{BASE}/AUXFILES/{TILE}_WBM.tif', f'{CACHE}/wbm.tif'))

    y0 = round((ORIGEN[0] - AREA['north']) / PASO); y1 = round((ORIGEN[0] - AREA['south']) / PASO)
    x0 = round((AREA['west'] - ORIGEN[1]) / PASO); x1 = round((AREA['east'] - ORIGEN[1]) / PASO)
    d = dem[y0:y1, x0:x1]
    agua = wbm[y0:y1, x0:x1] > 0
    tierra = ~agua

    # Terreno desnudo
    med = percentil(d, 3, 50)
    sin_agua = np.where(agua, 99.0, d)          # el agua no cuenta como suelo
    p7 = percentil(sin_agua, 9, 10)              # ~270 m
    p13 = percentil(sin_agua, 15, 10)            # ~450 m, para edificación densa o monte
    d7 = float(np.median((med - p7)[tierra]))    # sesgo del percentil en campo abierto
    d13 = float(np.median((med - p13)[tierra]))
    rugosidad = promedio(np.clip(med - p7 - d7, 0, None), 3)
    peso = np.clip((rugosidad - 0.5) / 1.5, 0, 1)  # 0 = campo abierto, 1 = edificación o monte denso
    terreno = np.minimum(med, (1 - peso) * (p7 + d7) + peso * (p13 + d13))
    terreno[agua] = d[agua]
    terreno = promedio(promedio(terreno, 1), 1)

    # Ajuste con cotas oficiales conocidas
    refs = json.load(open(REFERENCIAS))['referencias'] if os.path.exists(REFERENCIAS) else []
    if refs:
        alto, ancho = terreno.shape
        lat_media = np.radians((AREA['north'] + AREA['south']) / 2)
        mx, my = PASO * 111320 * np.cos(lat_media), PASO * 110574
        yy, xx = np.mgrid[0:alto, 0:ancho]
        px, py = xx * mx, yy * my
        suma_w = np.full(terreno.shape, 1 / REF_ALCANCE_M ** 2); suma_v = np.zeros(terreno.shape)
        for ref in refs:
            fx = (ref['lng'] - AREA['west']) / PASO - 0.5; fy = (AREA['north'] - ref['lat']) / PASO - 0.5
            x0, y0 = int(fx), int(fy); tx, ty = fx - x0, fy - y0
            modelo = (terreno[y0, x0] * (1 - tx) + terreno[y0, x0 + 1] * tx) * (1 - ty) \
                + (terreno[y0 + 1, x0] * (1 - tx) + terreno[y0 + 1, x0 + 1] * tx) * ty
            dif = ref['cota'] - modelo
            print(f"  Referencia {ref['nombre']}: oficial {ref['cota']:.2f}, modelo {modelo:.2f}, ajuste {dif:+.2f} m")
            w = 1 / ((px - fx * mx) ** 2 + (py - fy * my) ** 2 + REF_SUAVE_M ** 2)
            suma_w += w; suma_v += w * dif
        ajuste = np.where(agua, 0, suma_v / suma_w)
        terreno = terreno + ajuste

    corr = d - terreno
    print(f'Grilla {terreno.shape[1]}×{terreno.shape[0]}; corrección por edificios/árboles: '
          f'mediana {np.median(corr[tierra]):.2f} m, p95 {np.percentile(corr[tierra], 95):.2f} m')

    v = np.clip(terreno + 32768, 0, 65535.996)
    r = np.floor(v / 256); g = np.floor(v - r * 256); b = np.round((v - np.floor(v)) * 256)
    b = np.minimum(b, 255)
    rgb = np.stack([r, g, b], -1).astype(np.uint8)
    os.makedirs(SALIDA, exist_ok=True)
    Image.fromarray(rgb, 'RGB').save(os.path.join(SALIDA, 'terreno.png'), optimize=True)
    Image.fromarray((agua * 255).astype(np.uint8), 'L').save(os.path.join(SALIDA, 'agua.png'), optimize=True)
    meta = {
        'fuente': 'Copernicus DEM GLO-30 (ESA), terreno estimado quitando edificios y vegetación',
        'atribucion': '© DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH 2014-2018, provisto bajo COPERNICUS por la Unión Europea y la ESA',
        'codificacion': 'terrarium',
        'north': AREA['north'], 'west': AREA['west'],
        'dx': PASO, 'dy': PASO, 'w': int(terreno.shape[1]), 'h': int(terreno.shape[0]),
        'error_tipico_m': 1.5,
        'referencias': len(refs),
    }
    with open(os.path.join(SALIDA, 'meta.json'), 'w') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print('Listo:', os.path.abspath(SALIDA))


if __name__ == '__main__':
    main()
