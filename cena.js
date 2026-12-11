// Cenário 3D do escritório (referência: escritorio.webp), sem cadeira, monitor,
// teclado, mouse e notebook. Esses lugares ficam marcados para receber GLBs.
// Unidades em metros. Eixos: X para a direita, Y para cima, Z saindo da parede do fundo.
//
// Todas as texturas são geradas aqui mesmo (sem arquivos externos): cada material
// tem mapa de cor, de relevo (normal) e, quando faz diferença, de rugosidade.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const V3 = THREE.Vector3, V2 = THREE.Vector2, TAU = Math.PI * 2;
const CDN = 'https://unpkg.com/three@0.163.0/examples/jsm/libs/';

// Aleatório com semente fixa: a cena sai igual em toda abertura.
let seed = 1337;
const rnd = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rr = (a, b) => a + (b - a) * rnd();
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- renderer
RectAreaLightUniformsLib.init();
const canvas = document.getElementById('cena');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// A cena é estática: sombras só são recalculadas quando um modelo muda,
// e o quadro só é redesenhado quando a câmera ou algo na cena muda.
renderer.shadowMap.autoUpdate = false;
// Cada quadro é sempre desenhado com a mesma qualidade (oclusão ambiente, brilho e
// antisserrilhado), para a luz não mudar de aparência enquanto a câmera se move.
let dirty = true, shadowsDirty = true;
const invalidate = () => { dirty = true; };
const invalidateShadows = () => { shadowsDirty = true; dirty = true; };
const ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
scene.background = new THREE.Color('#1a1714');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.3;

// Ajudantes (marcadores e gizmo) ficam numa cena à parte, desenhada por cima,
// para não receberem oclusão ambiente nem entrarem no .glb exportado.
const overlay = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 60);
const CAM_POS = new V3(-1.25, 2.2, 3.25);
const CAM_TGT = new V3(0.15, 0.98, 0.3);
camera.position.copy(CAM_POS);

const orbit = new OrbitControls(camera, canvas);
orbit.target.copy(CAM_TGT);
orbit.enableDamping = true;
orbit.maxDistance = 9;
orbit.update();
orbit.addEventListener('change', invalidate);

// ---------------------------------------------------------------- ruído procedural (repetível nas bordas)
function vnoise(px, py) {
  const g = new Float32Array(px * py);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  return (u, v) => {
    const x = u * px, y = v * py;
    let xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    xi = ((xi % px) + px) % px; yi = ((yi % py) + py) % py;
    const x1 = (xi + 1) % px, y1 = (yi + 1) % py;
    const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    const a = g[yi * px + xi], b = g[yi * px + x1], c = g[y1 * px + xi], d = g[y1 * px + x1];
    const top = a + (b - a) * sx, bot = c + (d - c) * sx;
    return top + (bot - top) * sy;
  };
}
function fbm(px, py, octaves) {
  const ns = [];
  for (let o = 0; o < octaves; o++) ns.push(vnoise(px << o, py << o));
  return (u, v) => {
    let s = 0, a = 0.5, t = 0;
    for (const n of ns) { s += n(u, v) * a; t += a; a *= 0.5; }
    return s / t;
  };
}

// Gera mapa de cor + relevo + rugosidade pixel a pixel.
// fn(u, v, out) preenche out = [r, g, b, altura, rugosidade(-1 = sem mapa)].
function makeMaps(w, h, fn, { normal = 2, repeat = [1, 1] } = {}) {
  const cc = document.createElement('canvas');
  cc.width = w; cc.height = h;
  const ctx = cc.getContext('2d');
  const img = ctx.createImageData(w, h);
  const hgt = new Float32Array(w * h);
  const rough = new Uint8ClampedArray(w * h);
  let hasRough = false;
  const out = [0, 0, 0, 0, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      out[4] = -1;
      fn(x / w, y / h, out);
      const i = y * w + x, j = i * 4;
      img.data[j] = out[0] * 255; img.data[j + 1] = out[1] * 255; img.data[j + 2] = out[2] * 255; img.data[j + 3] = 255;
      hgt[i] = out[3];
      if (out[4] >= 0) { rough[i] = out[4] * 255; hasRough = true; }
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = (c, srgb) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat[0], repeat[1]);
    t.anisotropy = ANISO;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const maps = { map: tex(cc, true) };
  if (normal) maps.normalMap = tex(normalCanvas(hgt, w, h, normal), false);
  if (hasRough) {
    const rc = document.createElement('canvas');
    rc.width = w; rc.height = h;
    const rctx = rc.getContext('2d');
    const rimg = rctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      rimg.data[i * 4] = rimg.data[i * 4 + 1] = rimg.data[i * 4 + 2] = rough[i];
      rimg.data[i * 4 + 3] = 255;
    }
    rctx.putImageData(rimg, 0, 0);
    maps.roughnessMap = tex(rc, false);
  }
  return maps;
}
function normalCanvas(hgt, w, h, strength) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const yu = ((y - 1 + h) % h) * w, yd = ((y + 1) % h) * w;
    for (let x = 0; x < w; x++) {
      const xl = (x - 1 + w) % w, xr = (x + 1) % w;
      let nx = (hgt[y * w + xl] - hgt[y * w + xr]) * strength;
      let ny = (hgt[yd + x] - hgt[yu + x]) * strength;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const j = (y * w + x) * 4;
      img.data[j] = (nx * inv * 0.5 + 0.5) * 255;
      img.data[j + 1] = (ny * inv * 0.5 + 0.5) * 255;
      img.data[j + 2] = (inv * 0.5 + 0.5) * 255;
      img.data[j + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function withRepeat(maps, x, y) {
  const out = {};
  for (const [k, t] of Object.entries(maps)) {
    const c = t.clone();
    c.repeat.set(x, y);
    c.needsUpdate = true;
    out[k] = c;
  }
  return out;
}

// ---------------------------------------------------------------- texturas
// Madeira: veios deformados por ruído, poros alongados e variação de cor por régua.
function woodFn({ base, strips = 1, rings = 26, poreDensity = 0.8, gap = 0 }) {
  const warp = fbm(3, 6, 4), fig = fbm(2, 3, 4), pores = vnoise(40, 700), fine = fbm(8, 160, 2);
  const stripTint = Array.from({ length: strips }, () => rr(-0.09, 0.09));
  const stripOff = Array.from({ length: strips }, () => rr(0, 20));
  return (u, v, out) => {
    const si = Math.min(strips - 1, Math.floor(v * strips));
    const lv = v * strips - si;
    const gpos = v * rings + warp(u, v) * 3.2 + fig(u, v) * 2 + stripOff[si];
    const ring = 0.5 + 0.5 * Math.sin(gpos * TAU);
    const late = Math.pow(ring, 7);
    const p = smooth(poreDensity, 0.95, pores(u, v));
    const f = fig(u * 1.3, v) - 0.5;
    const streak = fine(u, v) - 0.5;
    let k = 1 + stripTint[si] - 0.3 * late - 0.25 * f - 0.22 * p + 0.12 * streak;
    let hgt = 0.5 - 0.25 * late - 0.6 * p + 0.1 * streak;
    let rough = 0.42 + 0.18 * late + 0.25 * p;
    if (gap && strips > 1) {
      const e = Math.min(lv, 1 - lv) * strips;
      const g = 1 - smooth(0, gap, e);
      k -= 0.25 * g; hgt -= 0.8 * g; rough += 0.2 * g;
    }
    out[0] = clamp01(base[0] * k); out[1] = clamp01(base[1] * k); out[2] = clamp01(base[2] * k);
    out[3] = hgt; out[4] = clamp01(rough);
  };
}
const woodTopMaps = makeMaps(2048, 1024, woodFn({ base: [0.72, 0.43, 0.2], strips: 5, rings: 30, gap: 0.004 }), { normal: 3 });
const woodDarkMaps = makeMaps(1024, 256, woodFn({ base: [0.3, 0.19, 0.11], rings: 14 }), { normal: 2 });

// Piso: tábuas com comprimentos variados, chanfro nas bordas e tom diferente por tábua.
const floorMaps = (() => {
  const rows = 10, grainFn = woodFn({ base: [0.5, 0.31, 0.17], rings: 60, poreDensity: 0.78 });
  const plankRows = Array.from({ length: rows }, () => {
    const cuts = [];
    let x = -rr(0, 0.5);
    while (x < 1) { cuts.push({ x0: x, tint: rr(-0.14, 0.12) }); x += rr(0.35, 0.7); }
    return cuts;
  });
  const tmp = [0, 0, 0, 0, 0];
  return makeMaps(1024, 1024, (u, v, out) => {
    const ri = Math.min(rows - 1, Math.floor(v * rows));
    const lv = v * rows - ri;
    const cuts = plankRows[ri];
    let pi = 0;
    for (let i = 0; i < cuts.length; i++) if (u >= cuts[i].x0) pi = i;
    const x0 = Math.max(0, cuts[pi].x0), x1 = pi + 1 < cuts.length ? cuts[pi + 1].x0 : 1;
    grainFn((u + pi * 0.37) % 1, (v + ri * 0.13) % 1, tmp);
    const k = 1 + cuts[pi].tint;
    const edgeV = Math.min(lv, 1 - lv) * (1024 / rows);
    const edgeU = Math.min((u - x0) * 1024, (x1 - u) * 1024);
    const bevel = 1 - smooth(0, 3, Math.min(edgeV, pi + 1 < cuts.length || cuts[pi].x0 > 0 ? edgeU : 99));
    out[0] = clamp01(tmp[0] * k * (1 - 0.45 * bevel));
    out[1] = clamp01(tmp[1] * k * (1 - 0.45 * bevel));
    out[2] = clamp01(tmp[2] * k * (1 - 0.45 * bevel));
    out[3] = tmp[3] - 1.2 * bevel;
    out[4] = clamp01(tmp[4] + 0.08 + 0.3 * bevel);
  }, { normal: 3, repeat: [2.4, 2.4] });
})();

// Cimento queimado: manchas em várias escalas e microfuros.
const concreteMaps = (() => {
  const big = fbm(3, 3, 5), mid = fbm(12, 12, 3), pin = vnoise(900, 900), grit = vnoise(512, 512);
  return makeMaps(1024, 1024, (u, v, out) => {
    const n = big(u, v) - 0.5, m = mid(u, v) - 0.5, g = grit(u, v) - 0.5;
    const hole = smooth(0.9, 0.97, pin(u, v));
    const k = 1 + n * 0.3 + m * 0.1 + g * 0.03 - hole * 0.1;
    out[0] = clamp01(0.74 * k); out[1] = clamp01(0.71 * k); out[2] = clamp01(0.67 * k);
    out[3] = n * 0.3 + m * 0.35 + g * 0.12 - hole * 0.5;
    out[4] = clamp01(0.82 + m * 0.2 - n * 0.1);
  }, { normal: 1.5 });
})();

// Tapete: trama de fios com variação de cor.
const rugMaps = (() => {
  const W = 170, mott = fbm(4, 4, 4), jit = vnoise(W, W);
  return makeMaps(1024, 1024, (u, v, out) => {
    const iu = Math.floor(u * W), iv = Math.floor(v * W);
    const fu = u * W - iu, fv = v * W - iv;
    const over = (iu + iv) % 2 === 0;
    const h = over ? Math.sin(fv * Math.PI) : Math.sin(fu * Math.PI);
    const k = 0.88 + 0.18 * h + (mott(u, v) - 0.5) * 0.22 + (jit(u, v) - 0.5) * 0.12;
    out[0] = clamp01(0.7 * k); out[1] = clamp01(0.63 * k); out[2] = clamp01(0.52 * k);
    out[3] = h;
    out[4] = 1;
  }, { normal: 2.2, repeat: [3, 3] });
})();

// Feltro do desk mat.
const feltMaps = (() => {
  const n = fbm(64, 64, 3);
  return makeMaps(512, 512, (u, v, out) => {
    const x = n(u, v) - 0.5;
    const k = 0.17 + x * 0.05;
    out[0] = out[1] = out[2] = k;
    out[3] = x;
    out[4] = 0.95;
  }, { normal: 1.5, repeat: [2, 1] });
})();

// Pintura eletrostática preta (estrutura da mesa, luminária).
const powderMaps = (() => {
  const n = vnoise(256, 256);
  return makeMaps(256, 256, (u, v, out) => {
    const x = n(u, v) - 0.5;
    out[0] = out[1] = out[2] = 0.035 + x * 0.01;
    out[3] = x;
    out[4] = 0.5 + x * 0.1;
  }, { normal: 0.6, repeat: [2, 2] });
})();

// Folha: nervura central, nervuras laterais e degradê da base para a ponta.
const leafMaps = (() => {
  const n = fbm(4, 8, 3);
  return makeMaps(128, 512, (u, v, out) => {
    const x = Math.abs(u - 0.5);
    const t = 1 - v;
    const mid = Math.exp(-((x / 0.02) ** 2));
    const d = t * 16 - x * 9;
    const vein = Math.exp(-(((d - Math.round(d)) / 0.08) ** 2)) * smooth(0.02, 0.08, x) * (1 - x * 1.7);
    const s = 0.55 + 0.45 * t + (n(u, v) - 0.5) * 0.3;
    out[0] = clamp01(0.17 * s + mid * 0.12 + vein * 0.04);
    out[1] = clamp01(0.38 * s + mid * 0.16 + vein * 0.07);
    out[2] = clamp01(0.12 * s + mid * 0.05 + vein * 0.02);
    out[3] = -(mid * 0.9 + vein * 0.5);
    out[4] = 0.5;
  }, { normal: 4 });
})();

// Paisagem desfocada vista pela janela.
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = ANISO;
  return t;
}
const outsideTex = canvasTex(1024, 768, (g, w, h) => {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#f2ede3'); sky.addColorStop(0.5, '#e5dfcf'); sky.addColorStop(1, '#c9c1ae');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.filter = 'blur(12px)';
  for (let i = 0; i < 150; i++) {
    g.fillStyle = `hsl(${rr(80, 120)}, ${rr(22, 42)}%, ${rr(20, 44)}%)`;
    g.beginPath(); g.arc(rnd() * w, h * rr(0.3, 1.05), rr(20, 90), 0, TAU); g.fill();
  }
  g.filter = 'none';
});
const posterTex = canvasTex(400, 560, (g, w, h) => {
  g.fillStyle = '#f1eee7'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(120,110,90,${rr(0.02, 0.06)})`; g.fillRect(rnd() * w, rnd() * h, 1, 1); }
  g.fillStyle = '#151515'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 46px Georgia, "Times New Roman", serif';
  ['FOCO', 'DISCIPLINA', 'EXECUÇÃO', 'SUCESSO'].forEach((t, i) => g.fillText(t, w / 2, 130 + i * 100));
});
// Brilho da fita de LED na parede: forte na borda de origem, sumindo ao se afastar.
function glowTex(fromTop) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const v = g.createLinearGradient(0, fromTop ? 0 : 256, 0, fromTop ? 256 : 0);
  v.addColorStop(0, 'rgba(255,255,255,1)'); v.addColorStop(0.25, 'rgba(255,255,255,.45)');
  v.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = v; g.fillRect(0, 0, 256, 256);
  g.globalCompositeOperation = 'destination-in';
  const hz = g.createLinearGradient(0, 0, 256, 0);
  hz.addColorStop(0, 'rgba(0,0,0,0)'); hz.addColorStop(0.15, 'rgba(0,0,0,1)');
  hz.addColorStop(0.85, 'rgba(0,0,0,1)'); hz.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = hz; g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

// ---------------------------------------------------------------- materiais
const std = (o) => new THREE.MeshStandardMaterial(o);
const phys = (o) => new THREE.MeshPhysicalMaterial(o);
const M = {
  wood: phys({ ...woodTopMaps, roughness: 1, clearcoat: 0.35, clearcoatRoughness: 0.35, normalScale: new V2(0.6, 0.6) }),
  woodDark: phys({ ...woodDarkMaps, roughness: 1, clearcoat: 0.2, clearcoatRoughness: 0.4, normalScale: new V2(0.5, 0.5) }),
  metal: std({ ...powderMaps, color: '#ffffff', metalness: 0.35, roughness: 1, normalScale: new V2(0.4, 0.4) }),
  floor: phys({ ...floorMaps, roughness: 1, clearcoat: 0.15, clearcoatRoughness: 0.5, normalScale: new V2(0.7, 0.7) }),
  rug: std({ ...rugMaps, roughness: 1, normalScale: new V2(1.2, 1.2) }),
  felt: std({ ...feltMaps, roughness: 1, normalScale: new V2(0.5, 0.5) }),
  white: std({ color: '#ebe7df', roughness: 0.55 }),
  ceramic: phys({ color: '#e7e1d6', roughness: 0.45, clearcoat: 0.7, clearcoatRoughness: 0.15 }),
  potConcrete: std({ ...withRepeat(concreteMaps, 2, 1), color: '#9c978f', roughness: 1 }),
  black: std({ color: '#161616', roughness: 0.55 }),
  blackGloss: phys({ color: '#141414', metalness: 0.2, roughness: 0.3, clearcoat: 0.6 }),
  bronze: std({ color: '#2a2622', metalness: 0.8, roughness: 0.38 }),
  frame: std({ ...powderMaps, color: '#ffffff', metalness: 0.3, roughness: 1 }),
  soil: std({ ...feltMaps, color: '#7a5a40', roughness: 1 }),
  stem: std({ color: '#4a5a35', roughness: 0.7 }),
  pages: std({ color: '#ebe3d0', roughness: 0.9 }),
  blinds: std({ color: '#d9d4ca', roughness: 0.6 }),
  led: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc58a').multiplyScalar(4), toneMapped: false }),
  bulb: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd7a3').multiplyScalar(6), toneMapped: false }),
  glass: phys({ color: '#ffffff', transparent: true, opacity: 0.08, roughness: 0.03 }),
  outside: new THREE.MeshBasicMaterial({ map: outsideTex, color: new THREE.Color(1.1, 1.05, 1.0) }),
  poster: std({ map: posterTex, roughness: 0.85 }),
};
const leafMats = ['#ffffff', '#d6ecc8', '#bcd9a8', '#e9f7d6', '#a9c992'].map((c) =>
  std({ ...leafMaps, color: c, roughness: 1, side: THREE.DoubleSide, normalScale: new V2(0.8, 0.8) }));

// ---------------------------------------------------------------- helpers de geometria
const env = new THREE.Group();
env.name = 'Cenario';
scene.add(env);

function shadowed(m, cast = true, receive = true) { m.castShadow = cast; m.receiveShadow = receive; return m; }
function box(w, h, d, mat, x, y, z, parent = env, radius = 0) {
  const geo = radius > 0
    ? new RoundedBoxGeometry(w, h, d, 3, Math.min(radius, w / 2, h / 2, d / 2))
    : new THREE.BoxGeometry(w, h, d);
  const m = shadowed(new THREE.Mesh(geo, mat));
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function cyl(rt, rb, h, mat, x, y, z, parent = env, seg = 32) {
  const m = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat));
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function between(a, b, r, mat, parent) {
  const len = a.distanceTo(b);
  const m = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 16), mat));
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new V3(0, 1, 0), b.clone().sub(a).normalize());
  parent.add(m);
  return m;
}
function lathe(points, mat, seg = 64) {
  return shadowed(new THREE.Mesh(new THREE.LatheGeometry(points.map(([x, y]) => new V2(x, y)), seg), mat));
}
// Vaso com parede de verdade (borda com espessura) e terra. Devolve o grupo e a altura da terra.
function pot(rTop, rBot, h, mat) {
  const g = new THREE.Group();
  const wall = 0.006;
  g.add(lathe([
    [0, 0], [rBot - 0.004, 0], [rBot, 0.004], [rTop, h - 0.003], [rTop - 0.002, h], [rTop - wall, h - 0.002],
    [rTop - wall - 0.002, h * 0.9], [0, h * 0.9],
  ], mat));
  const soil = shadowed(new THREE.Mesh(new THREE.CircleGeometry(rTop - wall - 0.002, 32), M.soil), false, true);
  soil.rotation.x = -Math.PI / 2;
  soil.position.y = h * 0.86;
  g.add(soil);
  return { g, top: h * 0.86 };
}
// Folha em malha subdividida: formato lanceolado, dobra na nervura, curvatura e torção.
function leafGeo(len, w, { bend = 0.3, fold = 0.35, twist = 0, shape = 0.75 } = {}) {
  const geo = new THREE.PlaneGeometry(1, 1, 4, 14);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i), t = p.getY(i) + 0.5;
    const width = w * Math.pow(Math.sin(Math.PI * Math.pow(t, shape)), 0.9);
    let x = u * width, y = t * len;
    let z = bend * len * t * t - fold * Math.abs(x);
    const a = twist * t;
    const xr = x * Math.cos(a) - z * Math.sin(a), zr = x * Math.sin(a) + z * Math.cos(a);
    p.setXYZ(i, xr, y, zr);
  }
  geo.computeVertexNormals();
  return geo;
}
function plant({ n, len, w, tilt, bend, shape = 0.75 }) {
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const L = rr(len[0], len[1]);
    const m = shadowed(new THREE.Mesh(
      leafGeo(L, rr(w[0], w[1]), { bend: bend * rr(0.7, 1.3), fold: rr(0.2, 0.5), twist: rr(-0.5, 0.5), shape }),
      pick(leafMats)), true, true);
    m.rotation.order = 'YXZ';
    m.rotation.y = rnd() * TAU;
    m.rotation.x = rr(tilt[0], tilt[1]);
    g.add(m);
  }
  return g;
}
// Tom âmbar do brilho na parede, calibrado já com o tone mapping aplicado
// (cores mais claras e fortes ficavam esbranquiçadas, parecendo luz apagada).
const LED_GLOW = '#ffa040';
function wallGlow(w, h, color, strength, fromTop) {
  const mat = new THREE.MeshBasicMaterial({
    map: glowTex(fromTop), color: new THREE.Color(color).multiplyScalar(strength),
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.userData.noSupport = true;
  m.raycast = () => {};
  return m;
}

// ---------------------------------------------------------------- sala
const ROOM = { x0: -1.6, x1: 3.0, z1: 4.6, h: 2.8 };
const TILE = 2.0; // metros por repetição do cimento queimado

{
  const W = ROOM.x1 - ROOM.x0;
  const floor = shadowed(new THREE.Mesh(new THREE.PlaneGeometry(W, ROOM.z1), M.floor), false, true);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((ROOM.x0 + ROOM.x1) / 2, 0, ROOM.z1 / 2);
  floor.name = 'Piso';
  env.add(floor);

  const wallMat = (w, h) => std({ ...withRepeat(concreteMaps, w / TILE, h / TILE), roughness: 1, normalScale: new V2(0.5, 0.5) });

  const back = shadowed(new THREE.Mesh(new THREE.PlaneGeometry(W, ROOM.h), wallMat(W, ROOM.h)), false, true);
  back.position.set((ROOM.x0 + ROOM.x1) / 2, ROOM.h / 2, 0);
  back.name = 'ParedeFundo';
  env.add(back);

  const right = shadowed(new THREE.Mesh(new THREE.PlaneGeometry(ROOM.z1, ROOM.h), wallMat(ROOM.z1, ROOM.h)), false, true);
  right.rotation.y = -Math.PI / 2;
  right.position.set(ROOM.x1, ROOM.h / 2, ROOM.z1 / 2);
  right.name = 'ParedeDireita';
  env.add(right);

  // Parede esquerda com o vão da janela. Depois da rotação, x local = -z do mundo.
  const WIN = { z0: 0.25, z1: 1.45, y0: 0.9, y1: 2.3 };
  const s = new THREE.Shape();
  s.moveTo(-ROOM.z1, 0); s.lineTo(0, 0); s.lineTo(0, ROOM.h); s.lineTo(-ROOM.z1, ROOM.h); s.lineTo(-ROOM.z1, 0);
  const hole = new THREE.Path();
  hole.moveTo(-WIN.z1, WIN.y0); hole.lineTo(-WIN.z0, WIN.y0); hole.lineTo(-WIN.z0, WIN.y1); hole.lineTo(-WIN.z1, WIN.y1); hole.lineTo(-WIN.z1, WIN.y0);
  s.holes.push(hole);
  const left = shadowed(new THREE.Mesh(new THREE.ShapeGeometry(s), wallMat(TILE, TILE)), true, true);
  left.rotation.y = Math.PI / 2;
  left.position.x = ROOM.x0;
  left.name = 'ParedeEsquerda';
  env.add(left);

  // Janela
  const win = new THREE.Group();
  win.name = 'Janela';
  env.add(win);
  const zc = (WIN.z0 + WIN.z1) / 2, wz = WIN.z1 - WIN.z0, yc = (WIN.y0 + WIN.y1) / 2, wy = WIN.y1 - WIN.y0;
  box(0.12, 0.05, wz, M.frame, ROOM.x0, WIN.y1 - 0.025, zc, win, 0.004);
  box(0.12, 0.05, wz, M.frame, ROOM.x0, WIN.y0 + 0.025, zc, win, 0.004);
  box(0.12, wy, 0.05, M.frame, ROOM.x0, yc, WIN.z0 + 0.025, win, 0.004);
  box(0.12, wy, 0.05, M.frame, ROOM.x0, yc, WIN.z1 - 0.025, win, 0.004);
  box(0.08, wy, 0.035, M.frame, ROOM.x0, yc, zc, win, 0.004);
  box(0.2, 0.03, wz + 0.12, M.white, ROOM.x0 + 0.08, WIN.y0 - 0.015, zc, win, 0.005);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(wz, wy), M.glass);
  glass.rotation.y = Math.PI / 2;
  glass.position.set(ROOM.x0 - 0.01, yc, zc);
  glass.raycast = () => {};
  win.add(glass);
  const outside = new THREE.Mesh(new THREE.PlaneGeometry(5, 3.4), M.outside);
  outside.rotation.y = Math.PI / 2;
  outside.position.set(ROOM.x0 - 0.9, 1.5, zc);
  win.add(outside);
  // Persiana recolhida no alto
  for (let i = 0; i < 16; i++) {
    const slat = box(0.045, 0.004, wz - 0.06, M.blinds, ROOM.x0 + 0.09, WIN.y1 - 0.05 - i * 0.026, zc, win, 0.0015);
    slat.rotation.z = 0.35;
  }
  box(0.05, 0.03, wz - 0.04, M.blinds, ROOM.x0 + 0.09, WIN.y1 - 0.05 - 16 * 0.026, zc, win, 0.005);

  // Rodapés
  box(W, 0.07, 0.015, M.white, (ROOM.x0 + ROOM.x1) / 2, 0.035, 0.0075, env, 0.003);
  box(0.015, 0.07, ROOM.z1, M.white, ROOM.x0 + 0.0075, 0.035, ROOM.z1 / 2, env, 0.003);

  // Tapete
  const rug = box(2.5, 0.012, 2.1, M.rug, -0.05, 0.006, 1.5, env, 0.005);
  rug.castShadow = false;
  rug.name = 'Tapete';
}

// ---------------------------------------------------------------- mesa
const DESK = { cx: 0.2, cz: 0.43, w: 1.8, d: 0.75, top: 0.76, th: 0.04 };
{
  const g = new THREE.Group();
  g.name = 'Mesa';
  env.add(g);
  const { cx, cz, w, d, top, th } = DESK;
  box(w, th, d, M.wood, cx, top - th / 2, cz, g, 0.006).name = 'TampoMesa';
  const lx = w / 2 - 0.06, lz = d / 2 - 0.05, legH = top - th;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(0.05, legH - 0.008, 0.05, M.metal, cx + sx * lx, legH / 2 + 0.004, cz + sz * lz, g, 0.004);
      cyl(0.016, 0.018, 0.008, M.black, cx + sx * lx, 0.004, cz + sz * lz, g);   // sapata niveladora
    }
    box(0.035, 0.05, d - 0.1, M.metal, cx + sx * lx, legH - 0.025, cz, g, 0.003);  // travessa superior lateral
    box(0.05, 0.035, d - 0.1, M.metal, cx + sx * lx, 0.0255, cz, g, 0.003);        // travessa do pé
  }
  for (const sz of [-1, 1]) box(w - 0.12, 0.05, 0.03, M.metal, cx, legH - 0.025, cz + sz * lz, g, 0.003);

  // Desk mat de feltro
  const mat = box(0.9, 0.004, 0.4, M.felt, 0.1, top + 0.002, 0.5, g, 0.0019);
  mat.castShadow = false;
  mat.name = 'DeskMat';

  // Fita de LED atrás da mesa iluminando a parede
  box(w - 0.15, 0.006, 0.01, M.led, cx, top - th - 0.004, 0.06, g).castShadow = false;
  const up = wallGlow(w + 0.2, 0.75, LED_GLOW, 0.67, false);
  up.position.set(cx, top + 0.33, 0.003);
  g.add(up);
  const down = wallGlow(w + 0.2, 0.55, LED_GLOW, 0.4, true);
  down.position.set(cx, top - th - 0.27, 0.003);
  g.add(down);
  const deskLed = new THREE.RectAreaLight('#ffb36b', 3, w - 0.15, 0.04);
  deskLed.position.set(cx, top - th - 0.01, 0.05);
  deskLed.lookAt(cx, top - th - 0.01, -1);
  g.add(deskLed);
}

// ---------------------------------------------------------------- prateleira e decoração
const SHELF = { cx: 0.35, y: 1.75, w: 1.9, d: 0.24, th: 0.035 };
const shelfTop = SHELF.y + SHELF.th / 2;
{
  const g = new THREE.Group();
  g.name = 'Prateleira';
  env.add(g);
  box(SHELF.w, SHELF.th, SHELF.d, M.woodDark, SHELF.cx, SHELF.y, SHELF.d / 2, g, 0.004).name = 'TabuaPrateleira';
  box(SHELF.w - 0.1, 0.006, 0.012, M.led, SHELF.cx, SHELF.y - SHELF.th / 2 - 0.003, 0.035, g).castShadow = false;
  const glow = wallGlow(SHELF.w + 0.5, 0.95, LED_GLOW, 0.85, true);
  glow.position.set(SHELF.cx, SHELF.y - SHELF.th / 2 - 0.475, 0.003);
  g.add(glow);
  const shelfLed = new THREE.RectAreaLight('#ffb36b', 5, SHELF.w - 0.1, 0.05);
  shelfLed.position.set(SHELF.cx, SHELF.y - SHELF.th / 2 - 0.01, 0.07);
  shelfLed.lookAt(SHELF.cx, 0, 0.35);
  g.add(shelfLed);

  // Quadro "FOCO / DISCIPLINA / EXECUÇÃO / SUCESSO" com passe-partout e vidro
  const frame = new THREE.Group();
  frame.position.set(-0.3, shelfTop, 0.07);
  frame.rotation.x = -0.09;
  box(0.25, 0.34, 0.016, M.frame, 0, 0.17, 0, frame, 0.003);
  box(0.226, 0.316, 0.004, M.white, 0, 0.17, 0.007, frame);
  const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.27), M.poster);
  paper.position.set(0, 0.17, 0.0092);
  frame.add(paper);
  const fglass = new THREE.Mesh(new THREE.PlaneGeometry(0.226, 0.316), phys({ color: '#fff', transparent: true, opacity: 0.12, roughness: 0.02, clearcoat: 1 }));
  fglass.position.set(0, 0.17, 0.0098);
  frame.add(fglass);
  g.add(frame);

  // Estatueta (figura em resina escura)
  const st = new THREE.Group();
  st.position.set(-0.07, shelfTop, 0.11);
  box(0.06, 0.015, 0.06, M.blackGloss, 0, 0.0075, 0, st, 0.003);
  const legs = lathe([[0, 0], [0.016, 0], [0.013, 0.06], [0.018, 0.075], [0, 0.075]], M.bronze, 24);
  legs.position.y = 0.015;
  st.add(legs);
  const torso = lathe([[0, 0], [0.018, 0], [0.024, 0.04], [0.026, 0.07], [0.012, 0.085], [0, 0.085]], M.bronze, 24);
  torso.position.y = 0.088;
  st.add(torso);
  const head = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.016, 24, 16), M.bronze));
  head.position.y = 0.19;
  head.scale.set(0.9, 1.1, 0.95);
  st.add(head);
  g.add(st);

  // Caixa escura e câmera decorativa
  box(0.2, 0.07, 0.14, M.black, 0.2, shelfTop + 0.035, 0.12, g, 0.006);
  const cam = new THREE.Group();
  cam.position.set(0.45, shelfTop, 0.12);
  cam.rotation.y = -0.3;
  box(0.12, 0.072, 0.06, M.black, 0, 0.036, 0, cam, 0.006);
  box(0.03, 0.06, 0.025, M.black, -0.048, 0.033, 0.035, cam, 0.008);
  const lens = cyl(0.03, 0.032, 0.05, M.blackGloss, 0.01, 0.04, 0.05, cam);
  lens.rotation.x = Math.PI / 2;
  const glassL = new THREE.Mesh(new THREE.CircleGeometry(0.022, 32), phys({ color: '#0b1018', metalness: 0.2, roughness: 0.05, clearcoat: 1 }));
  glassL.position.set(0.01, 0.04, 0.0755);
  cam.add(glassL);
  cyl(0.011, 0.011, 0.01, M.metal, 0.035, 0.077, -0.01, cam);
  box(0.04, 0.012, 0.03, M.black, 0.005, 0.078, 0, cam, 0.003);
  g.add(cam);

  // Livros: capa, lombada e bloco de páginas
  const bookCols = ['#1d1d1f', '#3a3a3c', '#6b5b4a', '#d9d2c2', '#2b3a4a', '#4a3a2e', '#7d2e24'];
  let bx = 0.63;
  while (bx < 0.98) {
    const bw = rr(0.024, 0.042), bh = rr(0.2, 0.27), bd = rr(0.16, 0.19);
    const cover = std({ color: pick(bookCols), roughness: rr(0.45, 0.8) });
    const b = new THREE.Group();
    b.position.set(bx + bw / 2, shelfTop, 0.11);
    const c = 0.0022;
    box(c, bh, bd, cover, -bw / 2 + c / 2, bh / 2, 0, b, 0.0008);
    box(c, bh, bd, cover, bw / 2 - c / 2, bh / 2, 0, b, 0.0008);
    box(bw, bh, 0.004, cover, 0, bh / 2, bd / 2 - 0.002, b, 0.0015);
    box(bw - 2 * c, bh - 0.008, bd - 0.008, M.pages, 0, bh / 2, -0.002, b);
    g.add(b);
    bx += bw + 0.002;
  }

  // Vaso branco com planta (direita)
  const p1 = pot(0.07, 0.055, 0.11, M.ceramic);
  p1.g.position.set(1.15, shelfTop, 0.12);
  const pl1 = plant({ n: 16, len: [0.1, 0.2], w: [0.025, 0.04], tilt: [0.1, 0.8], bend: 0.3 });
  pl1.position.y = p1.top;
  p1.g.add(pl1);
  g.add(p1.g);

  // Planta pendente (esquerda)
  const p2 = pot(0.075, 0.06, 0.1, M.ceramic);
  p2.g.position.set(-0.68, shelfTop, 0.12);
  const top2 = plant({ n: 14, len: [0.06, 0.11], w: [0.035, 0.05], tilt: [0.4, 1.2], bend: 0.35, shape: 0.6 });
  top2.position.y = p2.top;
  p2.g.add(top2);
  for (let i = 0; i < 8; i++) {
    const a = rr(-0.6, 1.2) + Math.PI / 2;
    const start = new V3(Math.cos(a) * 0.06, p2.top, Math.sin(a) * 0.06);
    const drop = rr(0.25, 0.6);
    const curve = new THREE.CatmullRomCurve3([
      start,
      new V3(start.x * 1.6, p2.top + 0.02, 0.1 + rr(0, 0.05)),
      new V3(start.x * 1.8 + rr(-0.05, 0.05), p2.top - 0.08, 0.16 + rr(0, 0.04)),
      new V3(start.x * 2 + rr(-0.08, 0.08), p2.top - drop, 0.17 + rr(0, 0.06)),
    ]);
    p2.g.add(shadowed(new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.0018, 6), M.stem), true, false));
    const nLeaves = Math.floor(drop / 0.026);
    for (let k = 1; k <= nLeaves; k++) {
      const pt = curve.getPointAt(k / (nLeaves + 1));
      const leaf = shadowed(new THREE.Mesh(
        leafGeo(rr(0.035, 0.05), rr(0.028, 0.036), { bend: 0.2, fold: 0.3, shape: 0.55 }), pick(leafMats)), true, false);
      leaf.position.copy(pt);
      leaf.rotation.set(rr(-1, 1.5), rnd() * TAU, rr(-1, 1));
      p2.g.add(leaf);
    }
  }
  g.add(p2.g);
}

// ---------------------------------------------------------------- objetos sobre a mesa
{
  const g = new THREE.Group();
  g.name = 'DecoracaoMesa';
  env.add(g);
  const T = DESK.top;

  // Vaso de cerâmica com galhos de eucalipto (direita)
  const vase = lathe([[0, 0], [0.036, 0], [0.04, 0.004], [0.065, 0.05], [0.06, 0.1], [0.032, 0.155], [0.026, 0.185],
    [0.031, 0.195], [0.024, 0.195], [0.02, 0.18], [0, 0.17]], M.ceramic);
  vase.position.set(0.8, T, 0.22);
  g.add(vase);
  for (let i = 0; i < 5; i++) {
    const base = new V3(0.8, T + 0.17, 0.22);
    const tip = base.clone().add(new V3(rr(-0.09, 0.09), rr(0.14, 0.24), rr(-0.06, 0.06)));
    const mid = base.clone().lerp(tip, 0.5).add(new V3(rr(-0.02, 0.02), 0, rr(-0.02, 0.02)));
    const curve = new THREE.QuadraticBezierCurve3(base, mid, tip);
    g.add(shadowed(new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.0016, 6), M.stem), true, false));
    for (let k = 0; k < 8; k++) {
      const t = 0.3 + k * 0.09;
      const pt = curve.getPoint(t);
      for (const side of [-1, 1]) {
        const leaf = shadowed(new THREE.Mesh(
          leafGeo(rr(0.02, 0.028), rr(0.018, 0.024), { bend: 0.1, fold: 0.15, shape: 0.5 }), pick(leafMats)), true, false);
        leaf.position.copy(pt);
        leaf.rotation.set(rr(-0.4, 0.4), rnd() * TAU, side * rr(0.8, 1.4));
        g.add(leaf);
      }
    }
  }

  // Luminária articulada
  const lamp = new THREE.Group();
  lamp.position.set(1.0, T, 0.2);
  g.add(lamp);
  const lampBase = lathe([[0, 0], [0.073, 0], [0.075, 0.004], [0.072, 0.018], [0.06, 0.022], [0, 0.022]], M.metal);
  lamp.add(lampBase);
  const P0 = new V3(0, 0.02, 0), P1 = new V3(-0.04, 0.43, -0.03), P2 = new V3(-0.26, 0.47, 0.09);
  between(P0, P1, 0.0075, M.metal, lamp);
  between(P1, P2, 0.0065, M.metal, lamp);
  for (const P of [P0, P1]) {
    const j = cyl(0.014, 0.014, 0.022, M.metal, P.x, P.y, P.z, lamp);
    j.rotation.x = Math.PI / 2;
  }
  const lampWorld = lamp.position.clone().add(P2);
  const target = new V3(0.62, T, 0.46);
  const dir = target.clone().sub(lampWorld).normalize();
  const shade = lathe([[0.018, 0.11], [0.02, 0.1], [0.04, 0.03], [0.046, 0], [0.044, 0], [0.038, 0.03], [0.016, 0.1]],
    std({ ...powderMaps, color: '#ffffff', metalness: 0.35, roughness: 1, side: THREE.DoubleSide }), 48);
  shade.position.copy(P2).addScaledVector(dir, -0.06);
  shade.quaternion.setFromUnitVectors(new V3(0, -1, 0), dir);
  shade.position.addScaledVector(dir, 0.11);
  lamp.add(shade);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.016, 16, 12), M.bulb);
  bulb.position.copy(P2).addScaledVector(dir, 0.025);
  lamp.add(bulb);
  const spot = new THREE.SpotLight('#ffcf9a', 4, 0, 0.62, 0.65, 2);
  spot.position.copy(lampWorld).addScaledVector(dir, 0.04);
  spot.target.position.copy(target);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0004;
  spot.shadow.camera.near = 0.03;
  scene.add(spot, spot.target);
}

// ---------------------------------------------------------------- espada-de-são-jorge no chão
// Fica à direita da mesa, longe o bastante do tampo (borda em x = 1,1) para as folhas
// não atravessarem a mesa. Folhas mais eretas e rígidas, como as da planta real.
{
  const p = pot(0.2, 0.15, 0.42, M.potConcrete);
  p.g.position.set(1.95, 0, 0.45);
  p.g.name = 'EspadaSaoJorge';
  const pl = plant({ n: 34, len: [0.55, 1.0], w: [0.06, 0.1], tilt: [0.05, 0.45], bend: 0.1 });
  pl.position.y = p.top;
  p.g.add(pl);
  env.add(p.g);
}

// ---------------------------------------------------------------- luzes
scene.add(new THREE.HemisphereLight('#fff1e0', '#3a2a1e', 0.35));
{
  const sun = new THREE.DirectionalLight('#ffe6c8', 1.6);
  sun.position.set(-4.5, 3.2, 0.9);
  sun.target.position.set(0.3, 0.7, 0.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 12 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.015;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
}

// ---------------------------------------------------------------- otimização
// Junta as peças estáticas do cenário que usam o mesmo material numa malha só.
// Cai de ~400 objetos para algumas dezenas, o que pesa muito em GPU integrada.
function bakeStatic(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map();
  const remove = [];
  root.traverse((o) => {
    if (!o.isMesh || o.material.transparent || o.material.blending !== THREE.NormalBlending) return;
    if (Object.prototype.hasOwnProperty.call(o, 'raycast')) return; // raycast desativado de propósito
    const key = `${o.material.uuid}|${o.castShadow}|${o.receiveShadow}`;
    if (!buckets.has(key)) buckets.set(key, { mat: o.material, cast: o.castShadow, receive: o.receiveShadow, geos: [] });
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(o.matrixWorld);
    buckets.get(key).geos.push(g);
    remove.push(o);
  });
  for (const o of remove) o.parent.remove(o);
  for (const b of buckets.values()) {
    const merged = new THREE.Mesh(mergeGeometries(b.geos), b.mat);
    b.geos.forEach((g) => g.dispose());
    merged.castShadow = b.cast;
    merged.receiveShadow = b.receive;
    root.add(merged);
  }
}
bakeStatic(env);

// ---------------------------------------------------------------- pós-processamento
// Oclusão ambiente (sombra de contato nos cantos e sob objetos) e brilho nos LEDs.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
const gtao = new GTAOPass(scene, camera, 1, 1);
gtao.output = GTAOPass.OUTPUT.Default;
gtao.blendIntensity = 1;
gtao.updateGtaoMaterial({ radius: 0.25, distanceExponent: 1, thickness: 1, scale: 1, samples: 16 });
gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 16 });
composer.addPass(gtao);
const bloom = new UnrealBloomPass(new V2(1, 1), 0.3, 0.55, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------------------------------------------------------------- lugares para os GLBs
const T = DESK.top;
const SLOTS = {
  monitor:  { label: 'Monitor',  pos: [0.15, T, 0.2],          rotY: 0,              size: 0.86, box: [0.86, 0.45, 0.22] },
  teclado:  { label: 'Teclado',  pos: [-0.03, T + 0.004, 0.5], rotY: 0,              size: 0.44, box: [0.44, 0.03, 0.14] },
  mouse:    { label: 'Mouse',    pos: [0.3, T + 0.004, 0.5],   rotY: 0,              size: 0.12, box: [0.065, 0.04, 0.12] },
  notebook: { label: 'Notebook', pos: [0.72, T, 0.55],         rotY: -0.15,          size: 0.32, box: [0.32, 0.018, 0.22] },
  cadeira:  { label: 'Cadeira',  pos: [-0.45, 0, 1.3],         rotY: Math.PI + 0.35, size: 1.2,  box: [0.66, 1.2, 0.66] },
  // Gabinete sobre o tampo, no canto esquerdo, com a frente virada para a sala (+Z).
  gabinete: { label: 'Gabinete', pos: [-0.54, T, 0.38],        rotY: 0,              size: 0.47, box: [0.21, 0.47, 0.45] },
  livre:    { label: 'Livre',    pos: [0.2, T, 0.42],          rotY: 0,              size: null, box: null },
};

const anchors = new THREE.Group();
anchors.name = 'Marcadores';
overlay.add(anchors);
for (const [key, s] of Object.entries(SLOTS)) {
  if (!s.box) continue;
  const geo = new THREE.BoxGeometry(...s.box);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#4da3ff', transparent: true, opacity: 0.1, depthWrite: false })));
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#4da3ff', transparent: true, opacity: 0.8 })));
  g.position.set(s.pos[0], s.pos[1] + s.box[1] / 2, s.pos[2]);
  g.rotation.y = s.rotY;
  g.userData.slot = key;
  anchors.add(g);
}

// ---------------------------------------------------------------- GLBs do usuário
const models = new THREE.Group();
models.name = 'Modelos';
scene.add(models);
const placed = [];

const draco = new DRACOLoader().setDecoderPath(CDN + 'draco/gltf/');
const ktx2 = new KTX2Loader().setTranscoderPath(CDN + 'basis/').detectSupport(renderer);
const loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);

const tc = new TransformControls(camera, canvas);
tc.setSize(0.8);
overlay.add(tc);
let gizmoUsed = false;
tc.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; });
tc.addEventListener('mouseDown', () => { gizmoUsed = true; });
tc.addEventListener('objectChange', () => { updatePanel(); invalidateShadows(); });
tc.addEventListener('change', invalidate);

const $ = (id) => document.getElementById(id);
const ui = {
  slot: $('slot'), auto: $('autoescala'), file: $('arquivo'), list: $('lista'), empty: $('vazio'),
  sel: $('sel'), selName: $('selNome'), selDim: $('selDim'), scale: $('escala'), rotY: $('rotY'),
  markers: $('marcadores'), status: $('status'), drop: $('drop'),
};
const status = (msg) => { ui.status.textContent = msg; };

function addModel(obj, name, slotKey) {
  const slot = SLOTS[slotKey];
  const root = new THREE.Group();
  root.name = name.replace(/\.glb$/i, '');
  root.userData.slot = slotKey;
  root.add(obj);
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    // Alguns GLBs vêm sem normais (ex.: o painel do monitor). Sem elas a iluminação
    // fica errada e a oclusão ambiente pinta a peça de preto.
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
  });

  obj.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(obj);
  const size = b.getSize(new V3());
  const maxD = Math.max(size.x, size.y, size.z) || 1;
  let k, why;
  if (slot.size && ui.auto.checked) { k = slot.size / maxD; why = `ajustado para ~${Math.round(slot.size * 100)} cm`; }
  else if (maxD > 100) { k = 0.001; why = 'unidade detectada: mm'; }
  else if (maxD > 10) { k = 0.01; why = 'unidade detectada: cm'; }
  else { k = 1; why = 'unidade: m'; }
  obj.scale.multiplyScalar(k);
  obj.updateMatrixWorld(true);
  b.setFromObject(obj);
  const c = b.getCenter(new V3());
  obj.position.x -= c.x;
  obj.position.z -= c.z;
  obj.position.y -= b.min.y;

  root.position.fromArray(slot.pos);
  root.rotation.y = slot.rotY;
  if (slotKey === 'livre') root.position.x += placed.filter((p) => p.userData.slot === 'livre').length * 0.18;

  models.add(root);
  placed.push(root);
  setupScreens(root);
  refreshAnchors();
  refreshList();
  select(root);
  status(`${root.name} → ${slot.label} (${why}).`);
}

async function loadFiles(files) {
  const list = [...files].filter((f) => /\.glb$/i.test(f.name));
  if (!list.length) { status('Só arquivos .glb são aceitos.'); return; }
  let slotKey = ui.slot.value;
  for (const f of list) {
    status(`Carregando ${f.name}…`);
    try {
      const gltf = await loader.parseAsync(await f.arrayBuffer(), '');
      addModel(gltf.scene, f.name, slotKey);
    } catch (err) {
      console.error(err);
      status(`Erro ao ler ${f.name}: ${err.message || err}`);
    }
    slotKey = 'livre'; // vários arquivos de uma vez: só o primeiro vai para o lugar escolhido
  }
}

function refreshAnchors() {
  const used = new Set(placed.map((p) => p.userData.slot));
  anchors.visible = ui.markers.checked;
  anchors.children.forEach((a) => { a.visible = !used.has(a.userData.slot); });
  invalidateShadows();
}

let selected = null;
function select(root) {
  selected = root;
  if (root) tc.attach(root); else tc.detach();
  refreshList();
  updatePanel();
}
function removeSelected() {
  if (!selected) return;
  const r = selected;
  select(null);
  models.remove(r);
  placed.splice(placed.indexOf(r), 1);
  removeScreens(r);
  r.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  refreshAnchors();
  refreshList();
  status(`${r.name} removido.`);
}
function refreshList() {
  ui.list.innerHTML = '';
  ui.empty.hidden = placed.length > 0;
  for (const r of placed) {
    const li = document.createElement('li');
    li.className = r === selected ? 'sel' : '';
    const name = document.createElement('span');
    name.textContent = r.name;
    const slot = document.createElement('small');
    slot.textContent = SLOTS[r.userData.slot].label;
    li.append(name, slot);
    li.onclick = () => select(r);
    ui.list.append(li);
  }
}
function updatePanel() {
  dirty = true;
  ui.sel.hidden = !selected;
  if (!selected) return;
  const s = new THREE.Box3().setFromObject(selected).getSize(new V3());
  ui.selName.textContent = selected.name;
  ui.selDim.textContent = `L ${(s.x * 100).toFixed(1)} × A ${(s.y * 100).toFixed(1)} × P ${(s.z * 100).toFixed(1)} cm`;
  if (document.activeElement !== ui.scale) ui.scale.value = selected.scale.x.toFixed(2);
  if (document.activeElement !== ui.rotY) ui.rotY.value = Math.round(THREE.MathUtils.radToDeg(selected.rotation.y));
}
function setMode(mode) {
  tc.setMode(mode);
  $('modoT').classList.toggle('ativo', mode === 'translate');
  $('modoR').classList.toggle('ativo', mode === 'rotate');
  $('modoS').classList.toggle('ativo', mode === 'scale');
}

// Encosta a base do modelo na primeira superfície do cenário abaixo do centro dele.
const ray = new THREE.Raycaster();
function apoiar(root) {
  root.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(root);
  const c = b.getCenter(new V3());
  ray.set(new V3(c.x, c.y, c.z), new V3(0, -1, 0));
  ray.far = Infinity;
  const hit = ray.intersectObject(env, true).find((h) => !h.object.userData.noSupport);
  const y = hit ? hit.point.y : 0;
  root.position.y += y - b.min.y;
  updatePanel();
  invalidateShadows();
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function exportGlb() {
  status('Exportando…');
  try {
    const data = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true });
    download(new Blob([data], { type: 'model/gltf-binary' }), 'escritorio.glb');
    status('escritorio.glb exportado.');
  } catch (err) {
    console.error(err);
    status(`Erro ao exportar: ${err.message || err}`);
  }
}
function exportJson() {
  const data = placed.map((r) => ({
    nome: r.name,
    lugar: r.userData.slot,
    posicao_m: r.position.toArray().map((v) => +v.toFixed(4)),
    rotacao_rad: [r.rotation.x, r.rotation.y, r.rotation.z].map((v) => +v.toFixed(4)),
    escala_no_cenario: r.scale.toArray().map((v) => +v.toFixed(4)),
    escala_final: r.scale.toArray().map((v) => +(v * r.children[0].scale.x).toFixed(6)),
  }));
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'posicoes.json');
}

// ---------------------------------------------------------------- tela dinâmica (slides no monitor e no notebook)
// As texturas de tela incluem moldura (e, no monitor, borda curva e logo). Os slides
// são desenhados num canvas só dentro da área útil da tela, por cima de uma cópia da
// textura original, e esse canvas vira a textura do material.
// Cada perfil diz como reconhecer o material e onde fica a área útil (em px da textura).
const SCREEN_PROFILES = [
  {
    // Monitor Acer (monitor.glb / monitor-nova-tela.glb): topo curvo, seguido pela borda opaca.
    kind: 'monitor', w: 1870, h: 832, left: 21, right: 1848, bottom: 789, bezelTop: 7,
    match: (m) => m.map?.name === 'texture_front_screen' || m.name === 'Tela',
  },
  {
    // Notebook Acer (notebook.glb, material "tela.001"): tela retangular 16:10.
    kind: 'notebook', w: 4096, h: 2805, left: 56, right: 4043, top: 94, bottom: 2590,
    match: (m) => /^tela\.\d+$/i.test(m.name),
  },
];
function screenProfile(m) {
  const w = m.map.image.width, h = m.map.image.height;
  const p = SCREEN_PROFILES.find((pr) => pr.match(m));
  if (!p) return null;
  if (p.w === w && p.h === h) return p;
  // Material reconhecido, mas textura de outro tamanho: usa a textura inteira como tela.
  return { kind: p.kind, left: 0, right: w, top: 0, bottom: h };
}
const IMG_RE = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
const isImageFile = (f) => f.type.startsWith('image/') || IMG_RE.test(f.name);

const screens = [];   // telas encontradas nos modelos carregados
const slides = [];    // { name, bitmap, url }
// notebook: 'acompanhar' (mesmo slide do monitor), 'inicial' (parado no 1º slide)
// ou 'original' (imagem original da tela do notebook).
const show = { index: -1, cover: false, notebook: 'acompanhar' };
try {
  const salvo = localStorage.getItem('cenario3d.notebookModo');
  if (['acompanhar', 'inicial', 'original'].includes(salvo)) show.notebook = salvo;
} catch { /* sem storage */ }

const sui = {
  status: $('telaStatus'), prev: $('slideAnt'), next: $('slideProx'),
  count: $('slideCont'), cover: $('slidePreencher'),
  file: $('slideArquivo'), list: $('slideLista'), restore: $('slideRestaurar'),
  nbWrap: $('notebookModoWrap'), nbMode: $('notebookModo'),
};

function findScreenMaterials(root) {
  const found = new Map();
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m.map?.image || found.has(m.uuid)) continue;
      const p = screenProfile(m);
      if (p) found.set(m.uuid, { mat: m, p });
    }
  });
  return [...found.values()];
}

function setupScreens(root) {
  for (const { mat, p } of findScreenMaterials(root)) {
    const src = mat.map;
    const w = src.image.width, h = src.image.height;

    const base = document.createElement('canvas');
    base.width = w; base.height = h;
    const bctx = base.getContext('2d', { willReadFrequently: true });
    bctx.drawImage(src.image, 0, 0);

    // Topo da área útil: fixo (p.top) ou curvo (primeira linha opaca de cada coluna + moldura).
    const top = new Int32Array(w).fill(p.top ?? 0);
    if (p.bezelTop !== undefined) {
      const scan = Math.min(h, 120);
      const a = bctx.getImageData(0, 0, w, scan).data;
      for (let x = 0; x < w; x++) {
        let y = 0;
        while (y < scan && a[(y * w + x) * 4 + 3] < 200) y++;
        top[x] = y + p.bezelTop;
      }
    }
    const path = new Path2D();
    path.moveTo(p.left, top[p.left]);
    for (let x = p.left; x < p.right; x += 2) path.lineTo(x, top[x]);
    path.lineTo(p.right, top[p.right - 1]);
    path.lineTo(p.right, p.bottom);
    path.lineTo(p.left, p.bottom);
    path.closePath();
    let minTop = h;
    for (let x = p.left; x < p.right; x++) minTop = Math.min(minTop, top[x]);

    const canvasEl = document.createElement('canvas');
    canvasEl.width = w; canvasEl.height = h;
    const tex = new THREE.CanvasTexture(canvasEl);
    tex.name = 'tela-slides';
    tex.flipY = src.flipY;
    tex.colorSpace = src.colorSpace;
    tex.wrapS = src.wrapS; tex.wrapT = src.wrapT;
    tex.channel = src.channel;
    tex.anisotropy = ANISO;

    screens.push({
      root, mat, kind: p.kind, base, canvas: canvasEl, ctx: canvasEl.getContext('2d'), tex, path,
      box: { x: p.left, y: minTop, w: p.right - p.left, h: p.bottom - minTop },
      // Materiais "unlit" (MeshBasicMaterial, como o do notebook) não têm emissão.
      orig: { map: mat.map, emissiveMap: mat.emissiveMap, emissive: mat.emissive?.clone(), color: mat.color.clone() },
      active: false, shown: null,
    });
  }
  if (slides.length && screens.length && show.index < 0) show.index = 0;
  updateScreens();
}

// Decide o que cada tela mostra: o slide atual, o 1º slide (notebook parado) ou a imagem original.
function slideFor(s) {
  if (show.index < 0 || !slides.length) return null;
  if (s.kind !== 'notebook' || show.notebook === 'acompanhar') return slides[show.index];
  if (show.notebook === 'inicial') return slides[0];
  return null;
}
function updateScreens(force = false) {
  for (const s of screens) {
    const slide = slideFor(s);
    if (!slide) { restoreScreen(s); s.shown = null; continue; }
    if (force || slide !== s.shown || !s.active) paint(s, slide);
    s.shown = slide;
  }
  dirty = true;
  refreshSlideUI();
}

function removeScreens(root) {
  for (let i = screens.length - 1; i >= 0; i--) {
    if (screens[i].root !== root) continue;
    restoreScreen(screens[i]);
    screens[i].tex.dispose();
    screens.splice(i, 1);
  }
  refreshSlideUI();
}

// Com slides, a tela se comporta como display: brilho próprio (emissão) e quase nada
// da luz da sala refletida. Somar as duas estourava o branco e apagava o texto.
const SCREEN_EMISSIVE = 0.8, SCREEN_REFLECT = 0.1;
function activateScreen(s) {
  s.mat.map = s.tex;
  if (s.mat.emissive) {
    s.mat.emissiveMap = s.tex;
    s.mat.emissive.setScalar(SCREEN_EMISSIVE);
    s.mat.color.setScalar(SCREEN_REFLECT);
  } else {
    // Material unlit: a cor é o brilho final; 0.8 deixa o branco igual ao do monitor e sem estourar.
    s.mat.color.setScalar(SCREEN_EMISSIVE);
  }
  s.mat.needsUpdate = true;
  s.active = true;
}
function restoreScreen(s) {
  if (!s.active) return;
  s.mat.map = s.orig.map;
  if (s.mat.emissive) {
    s.mat.emissiveMap = s.orig.emissiveMap;
    s.mat.emissive.copy(s.orig.emissive);
  }
  s.mat.color.copy(s.orig.color);
  s.mat.needsUpdate = true;
  s.active = false;
}

function fitRect(img, box, cover) {
  const k = (cover ? Math.max : Math.min)(box.w / img.width, box.h / img.height);
  const w = img.width * k, h = img.height * k;
  return [box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h];
}
// Desenha o slide na área útil da tela (troca direta, sem transição).
function paint(s, slide) {
  const { ctx, box } = s;
  ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
  ctx.drawImage(s.base, 0, 0);
  ctx.save();
  ctx.clip(s.path);
  ctx.fillStyle = '#000';
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.drawImage(slide.bitmap, ...fitRect(slide.bitmap, box, show.cover));
  ctx.restore();
  s.tex.needsUpdate = true;
  if (!s.active) activateScreen(s);
}

function goTo(i) {
  const n = slides.length;
  if (!n) return;
  show.index = ((i % n) + n) % n;
  updateScreens();
}
function restoreAllScreens() {
  show.index = -1;
  updateScreens();
}

async function slideFromBlob(blob, name) {
  const bitmap = await createImageBitmap(blob);
  return { name, bitmap, url: URL.createObjectURL(blob) };
}
async function addSlideFiles(files) {
  const list = [...files].filter(isImageFile);
  for (const f of list) {
    try { slides.push(await slideFromBlob(f, f.name)); } catch (err) { console.warn('Imagem ignorada', f.name, err); }
  }
  if (list.length) {
    if (show.index < 0) goTo(0);
    refreshSlideUI();
    status(`${list.length} imagem(ns) adicionada(s) aos slides.`);
  }
}
// Carrega a pasta slides/: lê a listagem do diretório (funciona com
// python3 -m http.server); se o servidor não listar pastas (ex.: GitHub Pages),
// usa slides/slides.json, um array com os nomes dos arquivos.
async function loadSlidesFolder() {
  let names = [];
  try {
    const r = await fetch('slides/', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('text/html')) {
      const html = await r.text();
      names = [...html.matchAll(/href="([^"?#/]+)"/g)].map((m) => decodeURIComponent(m[1]));
    }
  } catch { /* sem listagem */ }
  if (!names.some((n) => IMG_RE.test(n))) {
    try {
      const r = await fetch('slides/slides.json', { cache: 'no-store' });
      if (r.ok) names = await r.json();
    } catch { /* sem manifesto */ }
  }
  names = [...new Set(names.filter((n) => IMG_RE.test(n)))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  for (const n of names) {
    try {
      const r = await fetch('slides/' + encodeURIComponent(n));
      if (r.ok) slides.push(await slideFromBlob(await r.blob(), n));
    } catch (err) { console.warn('Slide ignorado', n, err); }
  }
  if (slides.length && screens.length && show.index < 0) goTo(0);
  refreshSlideUI();
}

let dragFrom = -1;
function refreshSlideUI() {
  const n = slides.length;
  sui.status.textContent = !screens.length
    ? 'Carregue um monitor ou notebook para mostrar slides na tela.'
    : !n ? 'Tela pronta. Adicione imagens para os slides.'
    : show.index < 0 ? 'Tela original. Clique num slide para voltar a exibir.'
    : `Exibindo "${slides[show.index].name}".`;
  sui.count.textContent = n ? `${show.index + 1 > 0 ? show.index + 1 : '–'} / ${n}` : '';
  for (const b of [sui.prev, sui.next]) b.disabled = n < 1;
  sui.restore.disabled = !screens.some((s) => s.active);
  sui.nbWrap.hidden = !screens.some((s) => s.kind === 'notebook');
  sui.nbMode.value = show.notebook;

  sui.list.textContent = '';
  slides.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = i === show.index ? 'atual' : '';
    li.draggable = true;
    li.title = `${s.name} (arraste para reordenar)`;
    const img = document.createElement('img');
    img.src = s.url;
    img.alt = s.name;
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Remover slide';
    del.onclick = (ev) => { ev.stopPropagation(); removeSlide(i); };
    li.append(img, del);
    li.onclick = () => goTo(i);
    li.addEventListener('dragstart', (ev) => { dragFrom = i; ev.dataTransfer.effectAllowed = 'move'; ev.stopPropagation(); });
    li.addEventListener('dragover', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
    li.addEventListener('drop', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (dragFrom < 0 || dragFrom === i) return;
      const current = slides[show.index];
      const [moved] = slides.splice(dragFrom, 1);
      slides.splice(i, 0, moved);
      if (current) show.index = slides.indexOf(current);
      dragFrom = -1;
      updateScreens(); // o 1º slide pode ter mudado (notebook parado no slide inicial)
    });
    sui.list.append(li);
  });
}
function removeSlide(i) {
  const [s] = slides.splice(i, 1);
  URL.revokeObjectURL(s.url);
  s.bitmap.close?.();
  if (!slides.length) { restoreAllScreens(); return; }
  if (i === show.index) show.index = Math.min(i, slides.length - 1);
  else if (i < show.index) show.index--;
  updateScreens();
}

sui.prev.onclick = () => goTo(show.index - 1);
sui.next.onclick = () => goTo(show.index + 1);
sui.cover.addEventListener('change', () => {
  show.cover = sui.cover.checked;
  updateScreens(true);
});
sui.nbMode.addEventListener('change', () => {
  show.notebook = sui.nbMode.value;
  try { localStorage.setItem('cenario3d.notebookModo', show.notebook); } catch { /* sem storage */ }
  updateScreens();
});
sui.file.addEventListener('change', () => { addSlideFiles(sui.file.files); sui.file.value = ''; });
sui.restore.onclick = restoreAllScreens;
loadSlidesFolder();

// ---------------------------------------------------------------- eventos
ui.file.addEventListener('change', () => { loadFiles(ui.file.files); ui.file.value = ''; });
ui.markers.addEventListener('change', refreshAnchors);
ui.scale.addEventListener('change', () => {
  const v = parseFloat(ui.scale.value);
  if (selected && v > 0) { selected.scale.setScalar(v); updatePanel(); invalidateShadows(); }
});
ui.rotY.addEventListener('change', () => {
  const v = parseFloat(ui.rotY.value);
  if (selected && Number.isFinite(v)) { selected.rotation.y = THREE.MathUtils.degToRad(v); updatePanel(); invalidateShadows(); }
});
$('modoT').onclick = () => setMode('translate');
$('modoR').onclick = () => setMode('rotate');
$('modoS').onclick = () => setMode('scale');
$('apoiar').onclick = () => selected && apoiar(selected);
$('remover').onclick = removeSelected;
$('camFoto').onclick = () => { camera.position.copy(CAM_POS); orbit.target.copy(CAM_TGT); orbit.update(); };
$('exportGlb').onclick = exportGlb;
$('exportJson').onclick = exportJson;

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; ui.drop.classList.add('on'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; ui.drop.classList.remove('on'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  ui.drop.classList.remove('on');
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  const images = files.filter(isImageFile);
  const glbs = files.filter((f) => /\.glb$/i.test(f.name));
  if (images.length) addSlideFiles(images);
  if (glbs.length) loadFiles(glbs);
  if (!images.length && !glbs.length) status('Arraste arquivos .glb (modelos) ou imagens (slides da tela).');
});

let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (gizmoUsed) { gizmoUsed = false; return; }
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new V2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  ray.far = Infinity;
  const hit = ray.intersectObjects(placed, true)[0];
  if (!hit) { select(null); return; }
  let o = hit.object;
  while (o.parent !== models) o = o.parent;
  select(o);
});

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const k = e.key.toLowerCase();
  if (k === 'w') setMode('translate');
  else if (k === 'e') setMode('rotate');
  else if (k === 'r') setMode('scale');
  else if (k === 'escape') select(null);
  else if (k === 'delete' || k === 'backspace') removeSelected();
  else if (k === 'arrowright' && slides.length) { e.preventDefault(); goTo(show.index + 1); }
  else if (k === 'arrowleft' && slides.length) { e.preventDefault(); goTo(show.index - 1); }
});

// ---------------------------------------------------------------- loop
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dirty = true;
}
window.addEventListener('resize', resize);
resize();
refreshAnchors();
refreshList();
function drawOverlay() {
  renderer.autoClear = false;
  renderer.clearDepth();
  renderer.render(overlay, camera);
  renderer.autoClear = true;
}
renderer.setAnimationLoop(() => {
  orbit.update();
  if (!dirty) return;
  dirty = false;
  if (shadowsDirty) { renderer.shadowMap.needsUpdate = true; shadowsDirty = false; }
  composer.render();
  drawOverlay();
});

// Acesso pelo console do navegador, útil para depuração.
window.cena = { scene, camera, orbit, renderer, SLOTS, placed, addModel, loader, composer, invalidate, invalidateShadows, screens, slides, show, goTo };
