#!/usr/bin/env python3
"""
Descarga el histórico de alturas del río Paraná en el hidrómetro del Puerto de Santa Fe
(serie 30 del INA, dato de Prefectura Naval Argentina) y lo guarda compacto en
data/rio-parana.json. El mapa completa en vivo los días que falten desde el último dato.

Uso: python3 tools/actualizar_rio.py
"""
import datetime as dt
import json
import os
import urllib.request

SERIE = 30
API = 'https://alerta.ina.gob.ar/a5/obs/puntual/series/{}'.format(SERIE)
SALIDA = os.path.join(os.path.dirname(__file__), '..', 'data', 'rio-parana.json')
ARG = dt.timezone(dt.timedelta(hours=-3))  # las lecturas son de la hora local (03:00 UTC = 00:00)


def leer(url):
    with urllib.request.urlopen(url, timeout=180) as r:
        return json.load(r)


def main():
    est = leer(API)['estacion']
    hoy = dt.date.today().isoformat()
    obs = leer(f'{API}/observaciones?timestart=1900-01-01&timeend={hoy}')
    por_dia = {}
    for o in sorted(obs, key=lambda o: o['timestart']):
        t = dt.datetime.fromisoformat(o['timestart'].replace('Z', '+00:00')).astimezone(ARG).date()
        por_dia[t] = round(float(o['valor']), 2)  # si hay más de una lectura en el día, queda la última
    dias = sorted(por_dia)
    inicio = dias[0]
    datos = {
        'fuente': 'INA (alerta.ina.gob.ar), serie 30: hidrómetro Puerto Santa Fe, dato de Prefectura Naval Argentina',
        'estacion': est['nombre'], 'serie': SERIE,
        'nivel_alerta': est['nivel_alerta'], 'nivel_evacuacion': est['nivel_evacuacion'],
        'nivel_aguas_bajas': est['nivel_aguas_bajas'], 'cero_ign': est['cero_ign'],
        'actualizado': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'),
        'inicio': inicio.isoformat(),
        # dias[i] = días desde "inicio"; alturas[i] = altura en m en el hidrómetro
        'dias': [(d - inicio).days for d in dias],
        'alturas': [por_dia[d] for d in dias],
    }
    assert len(datos['dias']) == len(datos['alturas']) > 0
    with open(SALIDA, 'w') as f:
        json.dump(datos, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(dias)} días, {inicio} a {dias[-1]}, último {por_dia[dias[-1]]} m → {os.path.abspath(SALIDA)}')


if __name__ == '__main__':
    main()
