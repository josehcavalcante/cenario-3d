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
- O botão **–** do rodapé minimiza os controles, deixando só **▶ Iniciar**/**■ Encerrar**,
  **🖥 Apresentar** e as setas ⏴ ⏵.

A listagem da pasta `slides/` funciona com `python3 -m http.server`. Em servidores que não
listam pastas (como o GitHub Pages), crie `slides/slides.json` com os nomes dos arquivos:

```json
["1.png", "2.png", "3.png"]
```

O **Exportar .glb** grava a tela com o slide que estiver aparecendo no momento; o formato
glTF não guarda a sequência de slides.

## Modo Apresentar

O botão **🖥 Apresentar** do rodapé (visível também com o rodapé minimizado) mostra só a
tela do monitor, de perto, em tela cheia:

- a página entra em tela cheia; se o navegador não permitir (por exemplo, dentro de um
  iframe), o modo funciona dentro da janela;
- o painel, o rodapé, os marcadores dos lugares e o gizmo somem, e a seleção é solta;
- a câmera voa até a frente da tela e a enquadra inteira, com um pouco da moldura;
- se a apresentação ainda não tiver começado, ela começa no 1º slide.

A tela usada é a do modelo no lugar **Monitor**; sem ele, a de outro monitor; sem monitor,
a do notebook. Funciona com qualquer modelo cuja tela tenha sido reconhecida, detectada ou
escolhida (veja acima). O botão fica desativado quando não há tela na cena.

Durante a apresentação:

| Ação | Teclas |
|---|---|
| Próximo slide | `→`, `↓`, `PageDown`, espaço, `Enter` ou clique na cena |
| Slide anterior | `←`, `↑`, `PageUp` ou `Backspace` |
| Primeiro / último slide | `Home` / `End` |
| Sair | `Esc` (ou sair da tela cheia pelo navegador) |

Passadores de slide USB costumam mandar `PageDown`/`PageUp` e funcionam direto. A
apresentação para no último slide: avançar ali (ou voltar no primeiro) não faz nada, só
mostra o indicador de novo. Fora do modo Apresentar, as setas do rodapé dão a volta. Arrastar o mouse não troca de slide, e as teclas
de edição (`W`, `E`, `R`, `Del`) ficam desativadas. Um indicador "3 / 9" aparece no canto a
cada troca e some em 2 s, e o cursor some depois de 2 s parado.

Ao sair, a câmera volta exatamente para onde estava e a interface reaparece; os slides
continuam nas telas da cena (use **■ Encerrar** para voltar a imagem original).

Para a imagem ficar nítida de perto, enquanto o modo está ativo:

- a tela em foco ganha uma textura maior (até 4×), calculada para ter pelo menos 1 texel
  por pixel da janela; ao sair, volta ao tamanho normal;
- a oclusão ambiente (GTAO) é desligada, porque de perto ela escurecia o próprio slide.

Em monitores 4K, slides de 1920×1080 aparecem ampliados; para nitidez máxima, use imagens
maiores (por exemplo, 3840×2160).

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

### Comprimir um modelo

A ferramenta `ferramentas/comprimir_glb.py` faz essa compressão em qualquer `.glb`. Ela
precisa de Python 3.9+, Pillow (com WebP) e numpy:

```bash
python3 -I ferramentas/comprimir_glb.py entrada.glb modelos/saida.glb
```

O que ela faz com as texturas embutidas:

- remove imagens repetidas e imagens que nenhuma textura usa;
- reduz as imagens maiores que 4096 px no lado maior (`--max-dim` muda o limite);
- grava em JPEG as imagens sem transparência e em WebP as que têm transparência de fato,
  com qualidade 90 (`--qualidade` muda, de 1 a 100);
- não recodifica imagens que já estão em JPEG ou WebP dentro do limite (rodar de novo
  não piora a qualidade) e mantém a original quando recodificar não a deixaria menor.

Geometria, materiais e hierarquia não mudam, e o arquivo de entrada nunca é alterado. A
saída precisa ser outro arquivo; para substituir uma saída que já existe, use
`--sobrescrever`. GLBs com mais de um buffer ou com compressão meshopt são recusados.

Para cada imagem, a ferramenta mostra o tamanho antes e depois e o PSNR (diferença entre a
imagem recodificada e a imagem antes da recodificação; acima de ~40 dB a diferença não se
vê). A perda pela redução de resolução não entra no PSNR.

Guarde os originais fora do repositório: a compressão tem perda e não pode ser desfeita.

## Estrutura

- `index.html` – página e painel de controle.
- `cena.js` – cenário (geometria e texturas geradas por código), iluminação,
  pós-processamento e ferramenta de posicionamento dos modelos.
- `escritorio.webp` – imagem de referência.
- `modelos/` – modelos `.glb` e a imagem usada na tela do monitor.
- `ferramentas/` – scripts auxiliares (compressão de `.glb`).
