# Cenário 3D – Escritório

Cenário 3D de um escritório (mesa, prateleira, plantas, parede de cimento queimado e
iluminação com fita de LED), feito em [three.js](https://threejs.org/) a partir da imagem
de referência `escritorio.webp`. O cenário vem **sem** os equipamentos; eles entram como
modelos `.glb` em lugares já marcados: monitor, teclado, mouse, notebook, gabinete e cadeira.

## Como rodar

A página precisa ser servida por HTTP (abrir o `index.html` direto no navegador não funciona,
porque o navegador bloqueia módulos JavaScript em `file://`). Na pasta do projeto:

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Depois abra <http://localhost:8765>. É preciso internet para carregar o three.js do CDN (unpkg).

## Como usar

1. Em **Posicionar em**, escolha o lugar (Monitor, Teclado, Mouse, Notebook, Cadeira,
   Gabinete ou Livre).
2. Arraste um `.glb` para a tela ou use **Escolher .glb…**. Com **Ajustar ao tamanho típico
   do lugar** marcado, o modelo é redimensionado e apoiado na mesa ou no chão.
3. Clique no modelo para ajustar: `W` move, `E` gira, `R` escala, `Del` remove, `Esc` solta.
   **Apoiar na superfície** encosta a base do modelo no que estiver embaixo.
4. **Exportar .glb** salva a cena inteira com os modelos; **Salvar posições** gera um JSON
   com posição, rotação e escala de cada modelo.

O painel pode ser minimizado no botão **–** do canto.

## Modelos

Os modelos estão em `modelos/`:

| Arquivo | Lugar |
|---|---|
| `monitor.glb` | Monitor (tela original) |
| `monitor-nova-tela.glb` | Monitor com outra imagem na tela (textura emissiva) |
| `teclado.glb` | Teclado |
| `mouse.glb` | Mouse |
| `notebook.glb` | Notebook |
| `gabinete.glb` | Gabinete |
| `cadeira.glb` | Cadeira |

`notebook.glb` e `teclado.glb` tiveram as texturas comprimidas para caber no limite de
100 MB por arquivo do GitHub: imagens repetidas removidas, lado maior limitado a 4096 px,
JPEG para texturas opacas e WebP (`EXT_texture_webp`) para texturas com transparência.
A geometria e os materiais não foram alterados.

## Estrutura

- `index.html` – página e painel de controle.
- `cena.js` – cenário (geometria e texturas geradas por código), iluminação,
  pós-processamento e ferramenta de posicionamento dos modelos.
- `escritorio.webp` – imagem de referência.
- `modelos/` – modelos `.glb` e a imagem usada na tela do monitor.
