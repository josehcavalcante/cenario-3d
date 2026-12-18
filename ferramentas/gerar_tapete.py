#!/usr/bin/env python3
"""Gera o modelo 3D (.glb) de um mousepad ou desk mat a partir de uma imagem da estampa.

A imagem precisa ter fundo transparente (PNG ou WebP com canal alfa): o contorno do tapete
é recortado do próprio alfa, então cantos arredondados e recortes da peça real saem iguais.
A estampa vai no topo; a borda (costura) e a base de borracha ficam pretas.

O modelo sai em metros, com a base em y = 0, centralizado em x e z, a largura no eixo X e a
profundidade no eixo Z (o alto da imagem fica para o fundo da mesa).

Uso:
    python3 -I ferramentas/gerar_tapete.py estampa.webp modelos/mousepad.glb \\
        --largura-cm 35.5 --profundidade-cm 25.5 --espessura-mm 3 [--nome "Mousepad"]

Requer Python 3.9+, Pillow e numpy.
"""

import argparse
import io
import json
import math
import os
import struct
import sys

import numpy as np
from PIL import Image

PASSOS = 720  # pontos do contorno (um a cada 0,5°)
MAX_TEXTURA = 2048


def amostrar(alfa, xs, ys):
    """Alfa (0..1) com interpolação bilinear nos pontos (xs, ys); fora da imagem vale 0."""
    h, w = alfa.shape
    x0 = np.floor(xs).astype(int)
    y0 = np.floor(ys).astype(int)
    fx, fy = xs - x0, ys - y0

    def px(x, y):
        dentro = (x >= 0) & (x < w) & (y >= 0) & (y < h)
        v = np.zeros_like(xs, dtype=float)
        v[dentro] = alfa[y[dentro], x[dentro]]
        return v

    return (
        px(x0, y0) * (1 - fx) * (1 - fy)
        + px(x0 + 1, y0) * fx * (1 - fy)
        + px(x0, y0 + 1) * (1 - fx) * fy
        + px(x0 + 1, y0 + 1) * fx * fy
    )


def contorno(alfa):
    """Contorno (em pixels) por raios a partir do centro da peça.

    Funciona para formas em que todo o contorno é visível do centro (caso de mousepads e
    desk mats). Se um raio sai e volta a entrar na peça, a forma não serve e o script avisa.
    """
    ys, xs = np.nonzero(alfa > 0.5)
    if not len(xs):
        raise ValueError(
            "a imagem não tem área opaca; ela precisa de fundo transparente"
        )
    cx, cy = xs.mean(), ys.mean()
    if alfa[round(cy), round(cx)] < 0.5:
        raise ValueError("o centro da imagem não fica dentro da peça")
    raio_max = math.hypot(alfa.shape[0], alfa.shape[1])
    t = np.arange(0, raio_max, 0.5)
    pontos = []
    for k in range(PASSOS):
        ang = 2 * math.pi * k / PASSOS
        dx, dy = math.cos(ang), math.sin(ang)
        a = amostrar(alfa, cx + dx * t, cy + dy * t)
        dentro = np.nonzero(a >= 0.5)[0]
        # Falhas de até 3 px são serrilhado do recorte; maiores, a forma não serve.
        if len(dentro) and (np.diff(dentro) > 6).any():
            raise ValueError(
                "o contorno não é visível do centro da peça (forma muito recortada)"
            )
        fim = min(dentro[-1] + 1, len(t) - 1)  # saída definitiva da peça
        # refina entre o último ponto dentro e o primeiro fora
        a0, a1 = a[fim - 1], a[fim]
        r = t[fim - 1] + (a0 - 0.5) / max(a0 - a1, 1e-6) * (t[fim] - t[fim - 1])
        pontos.append((cx + dx * r, cy + dy * r))
    p = np.array(pontos)
    # suaviza o serrilhado do recorte (média com os vizinhos)
    return (np.roll(p, 1, 0) + 2 * p + np.roll(p, -1, 0)) / 4


def montar_malha(pts_px, caixa, largura, profundidade, espessura):
    x0, y0, bw, bh = caixa
    u = (pts_px[:, 0] - x0) / bw
    v = (pts_px[:, 1] - y0) / bh
    x = (u - 0.5) * largura
    z = (v - 0.5) * profundidade
    n = len(x)
    cx, cz = x.mean(), z.mean()
    cu, cv = u.mean(), v.mean()

    # Topo e base: leque a partir do centro.
    def leque(y, normal_y):
        pos = [(cx, y, cz)] + [(x[i], y, z[i]) for i in range(n)]
        uv = [(cu, cv)] + [(u[i], v[i]) for i in range(n)]
        idx = []
        for i in range(n):
            a, b = 1 + i, 1 + (i + 1) % n
            # vetor normal do triângulo (centro, a, b): componente y de (a-c) x (b-c)
            ny = (z[i] - cz) * (x[(i + 1) % n] - cx) - (x[i] - cx) * (
                z[(i + 1) % n] - cz
            )
            idx += [0, a, b] if (ny > 0) == (normal_y > 0) else [0, b, a]
        nor = [(0.0, normal_y, 0.0)] * len(pos)
        return pos, nor, uv, idx

    topo = leque(espessura, 1.0)
    base = leque(0.0, -1.0)

    # Lateral: normais horizontais suaves (média das arestas vizinhas), apontando para fora.
    ex = np.roll(x, -1) - x
    ez = np.roll(z, -1) - z
    nx, nz = ez, -ex
    fora = (nx * (x - cx) + nz * (z - cz)) < 0
    nx[fora], nz[fora] = -nx[fora], -nz[fora]
    vx = nx + np.roll(nx, 1)
    vz = nz + np.roll(nz, 1)
    comp = np.hypot(vx, vz) + 1e-12
    vx, vz = vx / comp, vz / comp
    pos, nor, idx = [], [], []
    for i in range(n):
        pos += [(x[i], espessura, z[i]), (x[i], 0.0, z[i])]
        nor += [(vx[i], 0.0, vz[i])] * 2
    for i in range(n):
        j = (i + 1) % n
        a, b, c, d = 2 * i, 2 * i + 1, 2 * j, 2 * j + 1
        # orientação: a normal da face (a, b, c) deve apontar para fora
        px_ = (pos[b][1] - pos[a][1]) * (pos[c][2] - pos[a][2]) - (
            pos[b][2] - pos[a][2]
        ) * (pos[c][1] - pos[a][1])
        pz_ = (pos[b][0] - pos[a][0]) * (pos[c][1] - pos[a][1]) - (
            pos[b][1] - pos[a][1]
        ) * (pos[c][0] - pos[a][0])
        if px_ * (x[i] - cx) + pz_ * (z[i] - cz) > 0:
            idx += [a, b, c, c, b, d]
        else:
            idx += [a, c, b, c, d, b]
    lateral = (pos, nor, None, idx)
    return topo, lateral, base


def textura_jpeg(img_rgba, caixa):
    x0, y0, bw, bh = caixa
    rec = img_rgba.crop((x0, y0, x0 + bw, y0 + bh))
    fundo = Image.new(
        "RGB", rec.size, (12, 12, 16)
    )  # fora do recorte: escuro, como a borda
    fundo.paste(rec.convert("RGB"), mask=rec.getchannel("A"))
    if max(fundo.size) > MAX_TEXTURA:
        k = MAX_TEXTURA / max(fundo.size)
        fundo = fundo.resize(
            (round(fundo.width * k), round(fundo.height * k)), Image.LANCZOS
        )
    buf = io.BytesIO()
    fundo.save(buf, "JPEG", quality=90, optimize=True)
    return buf.getvalue()


def gravar_glb(destino, nome, partes, jpeg, dims_cm):
    binario = bytearray()
    views, acessores = [], []

    def anexar(dados, alvo=None):
        binario.extend(b"\0" * ((4 - len(binario) % 4) % 4))
        v = {"buffer": 0, "byteOffset": len(binario), "byteLength": len(dados)}
        if alvo:
            v["target"] = alvo
        binario.extend(dados)
        views.append(v)
        return len(views) - 1

    def acessor(arr, tipo, alvo, com_limites=False):
        arr = np.asarray(arr)
        if tipo == "SCALAR":
            dados = arr.astype(np.uint32)
            comp = 5125
        else:
            dados = arr.astype(np.float32)
            comp = 5126
        a = {
            "bufferView": anexar(dados.tobytes(), alvo),
            "componentType": comp,
            "count": len(arr),
            "type": tipo,
        }
        if com_limites:
            a["min"] = dados.min(axis=0).tolist()
            a["max"] = dados.max(axis=0).tolist()
        acessores.append(a)
        return len(acessores) - 1

    primitivas = []
    for (pos, nor, uv, idx), material in partes:
        atributos = {
            "POSITION": acessor(pos, "VEC3", 34962, True),
            "NORMAL": acessor(nor, "VEC3", 34962),
        }
        if uv is not None:
            atributos["TEXCOORD_0"] = acessor(uv, "VEC2", 34962)
        primitivas.append(
            {
                "attributes": atributos,
                "indices": acessor(idx, "SCALAR", 34963),
                "material": material,
            }
        )

    img_view = anexar(jpeg)
    binario.extend(b"\0" * ((4 - len(binario) % 4) % 4))
    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "cenario-3d/ferramentas/gerar_tapete.py",
        },
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": nome, "mesh": 0, "extras": {"dimensoes_cm": dims_cm}}],
        "meshes": [{"name": nome, "primitives": primitivas}],
        "materials": [
            {
                "name": "Estampa",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicFactor": 0,
                    "roughnessFactor": 0.85,
                },
            },
            {
                "name": "Borda costurada",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.02, 0.02, 0.025, 1],
                    "metallicFactor": 0,
                    "roughnessFactor": 0.6,
                },
            },
            {
                "name": "Base de borracha",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.03, 0.03, 0.03, 1],
                    "metallicFactor": 0,
                    "roughnessFactor": 0.95,
                },
            },
        ],
        "textures": [{"source": 0, "sampler": 0}],
        "samplers": [
            {"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}
        ],
        "images": [
            {"bufferView": img_view, "mimeType": "image/jpeg", "name": "estampa"}
        ],
        "accessors": acessores,
        "bufferViews": views,
        "buffers": [{"byteLength": len(binario)}],
    }
    js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    with open(destino, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(binario)))
        f.write(struct.pack("<I4s", len(js), b"JSON"))
        f.write(js)
        f.write(struct.pack("<I4s", len(binario), b"BIN\0"))
        f.write(binario)


def main():
    p = argparse.ArgumentParser(
        description="Gera o .glb de um mousepad ou desk mat a partir da estampa."
    )
    p.add_argument("imagem", help="PNG ou WebP com fundo transparente")
    p.add_argument("saida", help="arquivo .glb a gerar")
    p.add_argument(
        "--largura-cm", type=float, required=True, help="lado maior, de lado a lado"
    )
    p.add_argument(
        "--profundidade-cm",
        type=float,
        required=True,
        help="da borda de trás à da frente",
    )
    p.add_argument("--espessura-mm", type=float, default=3.0)
    p.add_argument("--nome", default="Mousepad")
    p.add_argument(
        "--sobrescrever",
        action="store_true",
        help="permite substituir uma saída existente",
    )
    a = p.parse_args()

    if min(a.largura_cm, a.profundidade_cm, a.espessura_mm) <= 0:
        p.error("as medidas precisam ser positivas")
    if os.path.exists(a.saida) and not a.sobrescrever:
        p.error(f"{a.saida} já existe; use --sobrescrever para substituir")

    img = Image.open(a.imagem)
    if "A" not in img.getbands():
        print(
            "erro: a imagem precisa de fundo transparente (canal alfa)", file=sys.stderr
        )
        sys.exit(1)
    img = img.convert("RGBA")
    alfa = np.asarray(img.getchannel("A"), dtype=float) / 255.0
    try:
        pts = contorno(alfa)
    except ValueError as e:
        print(f"erro: {e}", file=sys.stderr)
        sys.exit(1)

    ys, xs = np.nonzero(alfa > 0.5)
    caixa = (
        int(xs.min()),
        int(ys.min()),
        int(xs.max() - xs.min() + 1),
        int(ys.max() - ys.min() + 1),
    )
    proporcao_img = caixa[2] / caixa[3]
    proporcao = a.largura_cm / a.profundidade_cm
    if abs(proporcao_img / proporcao - 1) > 0.05:
        print(
            f"aviso: a proporção da imagem ({proporcao_img:.3f}) difere da das medidas ({proporcao:.3f}); "
            "a estampa vai ficar esticada",
            file=sys.stderr,
        )

    topo, lateral, base = montar_malha(
        pts, caixa, a.largura_cm / 100, a.profundidade_cm / 100, a.espessura_mm / 1000
    )
    jpeg = textura_jpeg(img, caixa)
    dims = {
        "largura": a.largura_cm,
        "profundidade": a.profundidade_cm,
        "espessura": a.espessura_mm / 10,
    }
    gravar_glb(a.saida, a.nome, [(topo, 0), (lateral, 1), (base, 2)], jpeg, dims)
    print(
        f"{a.saida}: {a.largura_cm} x {a.profundidade_cm} cm, {a.espessura_mm} mm, "
        f"{len(pts)} pontos no contorno, {os.path.getsize(a.saida) / 1e6:.2f} MB"
    )


if __name__ == "__main__":
    main()
