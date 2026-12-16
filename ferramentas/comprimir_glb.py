#!/usr/bin/env python3
"""Reduz o tamanho de um .glb mexendo só nas texturas embutidas.

O que a ferramenta faz:
- remove imagens idênticas (mesmo conteúdo binário) e aponta as texturas para uma só;
- descarta imagens que nenhuma textura usa;
- reduz as imagens maiores que --max-dim px no lado maior;
- grava como JPEG as imagens sem transparência e como WebP (extensão EXT_texture_webp)
  as que têm transparência de fato e são cor-base de material BLEND ou MASK;
- não recodifica imagens que já estão em JPEG ou WebP dentro do limite de tamanho,
  para não somar perdas a cada execução. Texturas KTX2 (KHR_texture_basisu) ficam como estão.

Geometria, materiais, animações e hierarquia não são alterados. O arquivo de entrada
nunca é modificado.

Uso:
    python3 -I ferramentas/comprimir_glb.py entrada.glb saida.glb [--max-dim 4096]
        [--qualidade 90] [--sobrescrever]

Requer Python 3.9+, Pillow (com suporte a WebP) e numpy.
"""

import argparse
import hashlib
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

WEBP = "EXT_texture_webp"
BASISU = "KHR_texture_basisu"
FORMATOS_PERDA = {"image/jpeg", "image/webp"}


def ler_glb(caminho):
    with open(caminho, "rb") as f:
        dados = f.read()
    magic, versao, tamanho = struct.unpack_from("<4sII", dados, 0)
    if magic != b"glTF" or versao != 2:
        raise ValueError(f"{caminho} não é um GLB 2.0")
    pos, json_bytes, bin_bytes = 12, None, b""
    while pos < tamanho:
        clen, ctipo = struct.unpack_from("<I4s", dados, pos)
        corpo = dados[pos + 8 : pos + 8 + clen]
        if ctipo == b"JSON":
            json_bytes = corpo
        elif ctipo == b"BIN\0":
            bin_bytes = corpo
        pos += 8 + clen
    return json.loads(json_bytes.decode("utf-8")), bin_bytes


def gravar_glb(caminho, g, binario):
    js = json.dumps(g, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(binario)
    with open(caminho, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(js), b"JSON"))
        f.write(js)
        f.write(struct.pack("<I4s", len(binario), b"BIN\0"))
        f.write(binario)


def verificar_suporte(g):
    """Recusa casos em que reescrever o buffer quebraria o arquivo."""
    if len(g.get("buffers", [])) > 1:
        raise ValueError("GLB com mais de um buffer não é suportado")
    if any("uri" in b for b in g.get("buffers", [])):
        raise ValueError("GLB com buffer externo (uri) não é suportado")
    usadas = set(g.get("extensionsUsed", []))
    for ext in ("EXT_meshopt_compression", "KHR_meshopt_compression"):
        if ext in usadas:
            raise ValueError(
                f"GLB com {ext} não é suportado; comprima antes de aplicar meshopt"
            )


def imagem_da_textura(t):
    """Índice da imagem que a textura de fato exibe (WebP tem prioridade sobre o fallback)."""
    ext = t.get("extensions", {})
    if WEBP in ext:
        return ext[WEBP].get("source")
    return t.get("source")


def imagens_com_alfa(g):
    """Imagens usadas como cor-base em material BLEND ou MASK."""
    precisa = set()
    for m in g.get("materials", []):
        if m.get("alphaMode", "OPAQUE") == "OPAQUE":
            continue
        ref = m.get("pbrMetallicRoughness", {}).get("baseColorTexture")
        if ref is not None:
            idx = imagem_da_textura(g["textures"][ref["index"]])
            if idx is not None:
                precisa.add(idx)
    return precisa


def psnr(a, b):
    """PSNR em dB entre duas imagens do mesmo tamanho.

    Com transparência, compara a cor multiplicada pelo alfa e o próprio alfa: a cor de
    um pixel totalmente transparente não aparece (e o WebP a descarta), então não conta.
    """
    if a.mode == "RGBA":
        x = np.asarray(a, dtype=np.float64)
        y = np.asarray(b.convert("RGBA"), dtype=np.float64)
        x[..., :3] *= x[..., 3:] / 255.0
        y[..., :3] *= y[..., 3:] / 255.0
    else:
        x = np.asarray(a.convert("RGB"), dtype=np.float64)
        y = np.asarray(b.convert("RGB"), dtype=np.float64)
    mse = float(np.mean((x - y) ** 2))
    return float("inf") if mse == 0 else 10 * np.log10(255.0**2 / mse)


def recodificar(dados, mime, manter_alfa, max_dim, qualidade):
    """Devolve (bytes, mime, tamanho_antes, tamanho_depois, psnr ou None, ação)."""
    if mime == "image/ktx2":
        return dados, mime, None, None, None, "mantida: KTX2"
    im = Image.open(io.BytesIO(dados))
    im.load()
    antes = im.size
    grande = max(antes) > max_dim
    if mime in FORMATOS_PERDA and not grande:
        return dados, mime, antes, antes, None, "mantida: já comprimida"

    if grande:
        k = max_dim / max(antes)
        im = im.resize(
            (max(1, round(antes[0] * k)), max(1, round(antes[1] * k))), Image.LANCZOS
        )

    tem_alfa = im.mode in ("RGBA", "LA") or (
        im.mode == "P" and "transparency" in im.info
    )
    buf = io.BytesIO()
    if tem_alfa and manter_alfa and im.convert("RGBA").getextrema()[3][0] < 255:
        im = im.convert("RGBA")
        im.save(buf, "WEBP", quality=qualidade, alpha_quality=100, method=6)
        novo_mime = "image/webp"
    else:
        im = im.convert("RGB")
        im.save(buf, "JPEG", quality=qualidade, optimize=True, progressive=True)
        novo_mime = "image/jpeg"
    novo = buf.getvalue()
    if not grande and len(novo) >= len(dados):
        return dados, mime, antes, antes, None, "mantida: recodificar não reduzia"
    qualidade_db = psnr(im, Image.open(io.BytesIO(novo)))
    acao = "reduzida e recodificada" if grande else "recodificada"
    return novo, novo_mime, antes, im.size, qualidade_db, acao


def comprimir(origem, destino, max_dim=4096, qualidade=90):
    g, binario = ler_glb(origem)
    verificar_suporte(g)
    views = g.get("bufferViews", [])
    imagens = g.get("images", [])
    texturas = g.get("textures", [])

    def bytes_da_view(i):
        v = views[i]
        o = v.get("byteOffset", 0)
        return binario[o : o + v["byteLength"]]

    # 1) Imagens idênticas viram uma só.
    canon, por_hash = {}, {}
    for i, im in enumerate(imagens):
        if "bufferView" not in im:
            raise ValueError(f"imagem {i} não está embutida no GLB (uri externa)")
        h = hashlib.sha1(bytes_da_view(im["bufferView"])).hexdigest()
        canon[i] = por_hash.setdefault(h, i)

    usadas = set()
    for t in texturas:
        idx = imagem_da_textura(t)
        if idx is not None:
            usadas.add(canon[idx])
        basis = t.get("extensions", {}).get(BASISU)
        if basis and "source" in basis:
            usadas.add(canon[basis["source"]])
    com_alfa = {canon[i] for i in imagens_com_alfa(g)}

    # 2) Recodifica as imagens únicas usadas.
    novas, novo_indice, blobs, relatorio = [], {}, [], []
    for i in sorted(usadas):
        orig = bytes_da_view(imagens[i]["bufferView"])
        mime = imagens[i].get("mimeType", "")
        dados, novo_mime, antes, depois, db, acao = recodificar(
            orig, mime, i in com_alfa, max_dim, qualidade
        )
        novo_indice[i] = len(novas)
        entrada = {
            k: v for k, v in imagens[i].items() if k not in ("bufferView", "mimeType")
        }
        entrada["mimeType"] = novo_mime
        novas.append(entrada)
        blobs.append(dados)
        relatorio.append(
            (
                imagens[i].get("name") or f"imagem {i}",
                antes,
                depois,
                mime,
                novo_mime,
                len(orig),
                len(dados),
                db,
                acao,
            )
        )

    # 3) Aponta as texturas para as imagens novas.
    usa_webp = False
    for t in texturas:
        ext = t.get("extensions", {})
        idx = imagem_da_textura(t)
        if idx is not None:
            n = novo_indice[canon[idx]]
            if novas[n]["mimeType"] == "image/webp":
                t.pop("source", None)  # sem fallback: o three.js lê WebP
                ext[WEBP] = {"source": n}
                t["extensions"] = ext
                usa_webp = True
            else:
                t["source"] = n
                ext.pop(WEBP, None)
        if BASISU in ext and "source" in ext[BASISU]:
            ext[BASISU]["source"] = novo_indice[canon[ext[BASISU]["source"]]]
        if not ext:
            t.pop("extensions", None)
    for chave in ("extensionsUsed", "extensionsRequired"):
        lista = [e for e in g.get(chave, []) if e != WEBP] + (
            [WEBP] if usa_webp else []
        )
        if lista:
            g[chave] = lista
        else:
            g.pop(chave, None)

    # 4) Reconstrói o buffer: views que não são de imagem e, depois, as imagens novas.
    views_de_imagem = {im["bufferView"] for im in imagens}
    saida, novas_views, mapa = bytearray(), [], {}

    def anexar(dados, base):
        saida.extend(b"\0" * ((4 - len(saida) % 4) % 4))
        v = {
            k: val
            for k, val in base.items()
            if k not in ("byteOffset", "byteLength", "buffer")
        }
        v.update(buffer=0, byteOffset=len(saida), byteLength=len(dados))
        saida.extend(dados)
        novas_views.append(v)
        return len(novas_views) - 1

    for i, v in enumerate(views):
        if i not in views_de_imagem:
            mapa[i] = anexar(bytes_da_view(i), v)
    for entrada, dados in zip(novas, blobs):
        entrada["bufferView"] = anexar(dados, {})

    def remapear(obj):
        if "bufferView" in obj:
            obj["bufferView"] = mapa[obj["bufferView"]]

    for a in g.get("accessors", []):
        remapear(a)
        esparso = a.get("sparse")
        if esparso:
            remapear(esparso["indices"])
            remapear(esparso["values"])
    for m in g.get("meshes", []):
        for p in m.get("primitives", []):
            draco = p.get("extensions", {}).get("KHR_draco_mesh_compression")
            if draco:
                remapear(draco)

    saida.extend(b"\0" * ((4 - len(saida) % 4) % 4))
    g["images"] = novas
    g["bufferViews"] = novas_views
    g["buffers"] = [{"byteLength": len(saida)}]
    gravar_glb(destino, g, bytes(saida))
    return relatorio, len(imagens)


def mb(n):
    return f"{n / 1e6:.2f} MB"


def main():
    p = argparse.ArgumentParser(
        description="Comprime as texturas embutidas de um .glb."
    )
    p.add_argument("entrada")
    p.add_argument("saida")
    p.add_argument(
        "--max-dim",
        type=int,
        default=4096,
        help="lado maior máximo das texturas, em px (padrão 4096)",
    )
    p.add_argument(
        "--qualidade",
        type=int,
        default=90,
        help="qualidade do JPEG/WebP, de 1 a 100 (padrão 90)",
    )
    p.add_argument(
        "--sobrescrever",
        action="store_true",
        help="permite substituir um arquivo de saída que já existe",
    )
    a = p.parse_args()

    if not 1 <= a.qualidade <= 100:
        p.error("--qualidade deve estar entre 1 e 100")
    if a.max_dim < 1:
        p.error("--max-dim deve ser positivo")
    if os.path.abspath(a.entrada) == os.path.abspath(a.saida):
        p.error("a saída precisa ser outro arquivo; a entrada nunca é alterada")
    if os.path.exists(a.saida) and not a.sobrescrever:
        p.error(f"{a.saida} já existe; use --sobrescrever para substituir")

    try:
        relatorio, total_imagens = comprimir(a.entrada, a.saida, a.max_dim, a.qualidade)
    except ValueError as e:
        print(f"erro: {e}", file=sys.stderr)
        sys.exit(1)

    for nome, antes, depois, mime, novo_mime, t0, t1, db, acao in relatorio:
        dims = f"{antes[0]}x{antes[1]}" if antes else "?"
        if depois and depois != antes:
            dims += f" -> {depois[0]}x{depois[1]}"
        fmt = mime.split("/")[-1] + (
            "" if novo_mime == mime else " -> " + novo_mime.split("/")[-1]
        )
        q = f", PSNR {db:.1f} dB" if db is not None else ""
        print(f"  {nome}: {dims}, {fmt}, {mb(t0)} -> {mb(t1)} ({acao}{q})")
    t_in, t_out = os.path.getsize(a.entrada), os.path.getsize(a.saida)
    print(
        f"{a.entrada}: {mb(t_in)} -> {a.saida}: {mb(t_out)} "
        f"({total_imagens} imagens -> {len(relatorio)})"
    )


if __name__ == "__main__":
    main()
