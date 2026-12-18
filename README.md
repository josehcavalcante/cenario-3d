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

## Slides na tela do monitor e do notebook

Qualquer modelo `.glb` colocado em **Monitor** ou **Notebook** pode exibir uma sequência de
imagens na tela, com troca direta (sem transição). A imagem é desenhada só dentro da área
útil da tela, mantendo a moldura (e o logo, quando ele faz parte da textura).

Como a tela é encontrada:

1. **Escolha salva** – se você já escolheu a tela daquele arquivo (veja abaixo), ela é usada.
2. **Modelos conhecidos** – `monitor.glb`, `monitor-nova-tela.glb` e `notebook.glb` têm a
   área útil medida (inclusive a borda curva do monitor).
3. **Detecção automática** – o cenário "olha" o modelo de frente e usa a maior superfície
   lisa voltada para a frente. Se essa superfície tiver textura, o slide é desenhado dentro
   da textura e a moldura é estimada (faixas homogêneas nas bordas, como moldura e queixo);
   se não tiver, é criada uma camada própria sobre a superfície.

Se a detecção errar (por exemplo, com o modelo virado de costas):

- **Escolher tela** (rodapé): clique depois na tela do modelo na cena (`Esc` cancela).
- **Bordas** (rodapé): ajusta, em %, quanto da moldura fica fora do slide em cada lado
  (topo, base, esquerda, direita). **Automático** refaz a estimativa.
- A tela escolhida e as bordas ficam salvas no navegador por nome de arquivo e são
  reaplicadas quando o mesmo modelo é carregado de novo.

- As imagens da pasta `slides/` são carregadas sozinhas ao abrir a página, em ordem
  numérica (`1.png`, `2.png`, … `10.png`). A pasta fica fora do git (`.gitignore`):
  crie-a localmente com as suas imagens. Também dá para adicionar imagens pelo botão
  **+ Imagens** do rodapé ou arrastando-as para a página.
- A apresentação **não começa sozinha**: até você clicar em **▶ Iniciar** no rodapé, as
  telas do monitor e do notebook mostram a imagem original. **▶ Iniciar** começa pelo
  1º slide; com a apresentação rodando, o mesmo botão vira **■ Encerrar**, que volta a
  imagem original das telas. Clicar numa miniatura também inicia, a partir daquele slide.
- Com a apresentação iniciada, ⏴ ⏵ (ou as setas `←` `→` do teclado) trocam de slide; antes
  disso, as setas não fazem nada. **Preencher a tela** faz a imagem cobrir a tela inteira
  (por padrão ela aparece inteira, com faixas pretas nas laterais). A troca é manual; não
  há passagem automática.
- Nas miniaturas do rodapé: clique para exibir, arraste para reordenar e use **×** para remover.
- Com o notebook na cena, o seletor **Notebook** do rodapé define o que a tela dele mostra:
  **Acompanhar o monitor** (mesmo slide), **Parado no 1º slide** ou **Tela original**
  (a imagem de fábrica do notebook). A escolha fica salva no navegador.
- O botão **–** do rodapé minimiza os controles, deixando só **▶ Iniciar**/**■ Encerrar** e as setas ⏴ ⏵.

A listagem da pasta `slides/` funciona com `python3 -m http.server`. Em servidores que não
listam pastas (como o GitHub Pages), crie `slides/slides.json` com os nomes dos arquivos:

```json
["1.png", "2.png", "3.png"]
```

O **Exportar .glb** grava a tela com o slide que estiver aparecendo no momento; o formato
glTF não guarda a sequência de slides.

## Modelos

Os modelos estão em `modelos/`:

| Arquivo | Lugar |
|---|---|
| `monitor.glb` | Monitor (tela original) |
| `monitor-nova-tela.glb` | Monitor com outra imagem na tela (textura emissiva) |
| `teclado.glb` | Teclado |
| `mouse.glb` | Mouse |
| `notebook.glb` | Notebook |
| `monitor-cb272-p6.glb` | Monitor (tela detectada automaticamente) |
| `notebook-TMP414-56.glb` | Notebook (tela detectada automaticamente) |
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
