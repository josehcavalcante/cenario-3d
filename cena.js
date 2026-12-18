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

// Ajudantes (o gizmo) ficam numa cena à parte, desenhada por cima,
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
// 2,20 m de lado a lado e 0,85 m de profundidade; o fundo fica a 5,5 cm da parede.
const DESK = { cx: 0.2, cz: 0.48, w: 2.2, d: 0.85, top: 0.76, th: 0.04 };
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

  // Objetos junto à borda direita do tampo (x = 1,3), para deixar o fundo da mesa livre
  // para dois monitores lado a lado: vaso no canto da frente, luminária no canto do fundo.
  // Vaso de cerâmica com galhos de eucalipto
  const VASE = new V3(1.2, T, 0.74);
  const vase = lathe([[0, 0], [0.036, 0], [0.04, 0.004], [0.065, 0.05], [0.06, 0.1], [0.032, 0.155], [0.026, 0.185],
    [0.031, 0.195], [0.024, 0.195], [0.02, 0.18], [0, 0.17]], M.ceramic);
  vase.position.copy(VASE);
  g.add(vase);
  for (let i = 0; i < 5; i++) {
    const base = VASE.clone().setY(T + 0.17);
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
  lamp.position.set(1.2, T, 0.13);
  g.add(lamp);
  const lampBase = lathe([[0, 0], [0.073, 0], [0.075, 0.004], [0.072, 0.018], [0.06, 0.022], [0, 0.022]], M.metal);
  lamp.add(lampBase);
  const P0 = new V3(0, 0.02, 0), P1 = new V3(0.02, 0.43, -0.03), P2 = new V3(-0.1, 0.47, 0.24);
  between(P0, P1, 0.0075, M.metal, lamp);
  between(P1, P2, 0.0065, M.metal, lamp);
  for (const P of [P0, P1]) {
    const j = cyl(0.014, 0.014, 0.022, M.metal, P.x, P.y, P.z, lamp);
    j.rotation.x = Math.PI / 2;
  }
  const lampWorld = lamp.position.clone().add(P2);
  const target = new V3(0.8, T, 0.6);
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
// Fica à direita da mesa, longe o bastante do tampo (borda em x = 1,3) para as folhas
// não atravessarem a mesa. Folhas mais eretas e rígidas, como as da planta real.
{
  const p = pot(0.2, 0.15, 0.42, M.potConcrete);
  p.g.position.set(2.15, 0, 0.5);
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
  monitor:  { label: 'Monitor',  pos: [0.15, T, 0.2],          rotY: 0,              size: 0.86 },
  teclado:  { label: 'Teclado',  pos: [-0.03, T, 0.6],         rotY: 0,              size: 0.44 },
  mouse:    { label: 'Mouse',    pos: [0.3, T, 0.6],           rotY: 0,              size: 0.12 },
  // Mousepad/desk mat: entra no tamanho real do arquivo (cada modelo tem a sua medida).
  mousepad: { label: 'Mousepad', pos: [0.1, T, 0.6],           rotY: 0,              size: null },
  notebook: { label: 'Notebook', pos: [0.72, T, 0.65],         rotY: -0.15,          size: 0.32 },
  cadeira:  { label: 'Cadeira',  pos: [-0.45, 0, 1.4],         rotY: Math.PI + 0.35, size: 1.2 },
  // Gabinete sobre o tampo, no canto esquerdo, com a frente virada para a sala (+Z).
  gabinete: { label: 'Gabinete (CPU)', pos: [-0.54, T, 0.38],        rotY: 0,              size: 0.47 },
  livre:    { label: 'Outro lugar',    pos: [0.2, T, 0.52],          rotY: 0,              size: null },
};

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
tc.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value && !focus.screen && !fly; });
tc.addEventListener('mouseDown', () => { gizmoUsed = true; });
tc.addEventListener('objectChange', () => { updatePanel(); invalidateShadows(); });
tc.addEventListener('change', invalidate);

const $ = (id) => document.getElementById(id);
const ui = {
  slot: $('slot'), auto: $('autoescala'), file: $('arquivo'), list: $('lista'), empty: $('vazio'),
  sel: $('sel'), selName: $('selNome'), selDim: $('selDim'), scale: $('escala'), rotY: $('rotY'),
  status: $('status'), drop: $('drop'),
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
  // Mousepad pequeno fica sob o mouse; desk mat (largo) fica centralizado sob teclado e mouse.
  if (slotKey === 'mousepad' && size.x * k < 0.6) root.position.x = SLOTS.mouse.pos[0] + 0.07;

  models.add(root);
  placed.push(root);
  if (ON_MAT.includes(slotKey)) apoiar(root); // em cima do mousepad, se houver
  if (slotKey === 'mousepad') restOnMat();
  const tela = setupScreens(root);
  invalidateShadows();
  refreshList();
  select(root);
  console.info(`${root.name}: ${why}`); // detalhe técnico do ajuste de tamanho
  status(`${root.name} adicionado (${slot.label}).${tela ? ' ' + tela : ''}`);
}

async function loadFiles(files) {
  const list = [...files].filter((f) => /\.glb$/i.test(f.name));
  if (!list.length) { status('Esse arquivo não é um produto 3D (.glb).'); return; }
  let slotKey = ui.slot.value;
  for (const f of list) {
    status(`Carregando ${f.name}…`);
    try {
      const gltf = await loader.parseAsync(await f.arrayBuffer(), '');
      addModel(gltf.scene, f.name, slotKey);
    } catch (err) {
      console.error(err);
      status(`Não foi possível abrir ${f.name}. Confira se é um arquivo .glb válido.`);
    }
    slotKey = 'livre'; // vários arquivos de uma vez: só o primeiro vai para o lugar escolhido
  }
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
  if (r.userData.slot === 'mousepad') restOnMat(); // teclado e mouse voltam para a mesa
  invalidateShadows();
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
  $('ajusteFino').hidden = !selected; // escala e giro (Avançado) só com um produto selecionado
  if (!selected) return;
  const s = new THREE.Box3().setFromObject(selected).getSize(new V3());
  ui.selName.textContent = selected.name;
  const cm = (v) => `${Math.round(v * 100)} cm`;
  ui.selDim.textContent = `Largura ${cm(s.x)} · Altura ${cm(s.y)} · Profundidade ${cm(s.z)}`;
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
// Encosta a base do produto no que estiver logo abaixo: a mesa, o chão ou outro produto
// (por exemplo, o mouse em cima do mousepad).
function apoiar(root) {
  models.updateMatrixWorld(true); // inclui produtos recém-posicionados (ex.: o mousepad)
  const b = new THREE.Box3().setFromObject(root);
  const c = b.getCenter(new V3());
  ray.set(new V3(c.x, c.y, c.z), new V3(0, -1, 0));
  ray.far = Infinity;
  const below = [env, ...placed.filter((p) => p !== root)];
  const hit = ray.intersectObjects(below, true).find((h) => !h.object.userData.noSupport && !h.object.userData.telaOverlay);
  const y = hit ? hit.point.y : 0;
  root.position.y += y - b.min.y;
  updatePanel();
  invalidateShadows();
}

// Produtos que ficam em cima do mousepad quando ele está na mesa.
const ON_MAT = ['teclado', 'mouse'];
function restOnMat() {
  for (const p of placed) if (ON_MAT.includes(p.userData.slot)) apoiar(p);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function exportGlb() {
  status('Exportando a cena…');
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
// Foco da câmera numa tela: guarda a câmera de antes para voltar a ela.
const focus = { screen: null, saved: null };
let fly = null; // voo da câmera em andamento
// Modo Apresentar: tela cheia, só a tela do monitor de perto, sem a interface.
const present = { on: false, fullscreen: false, cursorTimer: 0, indicatorTimer: 0 };
try {
  const salvo = localStorage.getItem('cenario3d.notebookModo');
  if (['acompanhar', 'inicial', 'original'].includes(salvo)) show.notebook = salvo;
} catch { /* sem storage */ }

const sui = {
  status: $('telaStatus'), prev: $('slideAnt'), next: $('slideProx'),
  count: $('slideCont'), cover: $('slidePreencher'),
  file: $('slideArquivo'), list: $('slideLista'), start: $('slideIniciar'),
  nbWrap: $('notebookModoWrap'), nbMode: $('notebookModo'),
  present: $('slideApresentar'), pick: $('telaEscolher'), edgesBtn: $('telaBordasBtn'), edges: $('telaBordas'), edgesTarget: $('bordasAlvo'),
  edgeInputs: { top: $('bTopo'), bottom: $('bBase'), left: $('bEsq'), right: $('bDir') }, edgesAuto: $('bordasAuto'),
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

function makeCanvasTexture(canvasEl, like) {
  const tex = new THREE.CanvasTexture(canvasEl);
  tex.name = 'tela-slides';
  if (like) {
    tex.flipY = like.flipY;
    tex.colorSpace = like.colorSpace;
    tex.wrapS = like.wrapS; tex.wrapT = like.wrapT;
    tex.channel = like.channel;
  } else {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.anisotropy = ANISO;
  return tex;
}
const screenKindOf = (root) => (root.userData.slot === 'notebook' ? 'notebook' : 'monitor');
const ORIENT_ID = { rx: 1, ry: 0, dx: 0, dy: 1 };
const NO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

// Perfis conhecidos (monitor e notebook Acer): área útil medida, com borda curva no monitor.
function addProfileScreens(root) {
  let n = 0;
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
    const box = { x: p.left, y: minTop, w: p.right - p.left, h: p.bottom - minTop };
    screens.push({
      root, mat, kind: screenKindOf(root), how: 'perfil', base, canvas: canvasEl, ctx: canvasEl.getContext('2d'),
      tex: makeCanvasTexture(canvasEl, src), path, rect: box, box, orient: ORIENT_ID, insets: { ...NO_INSETS },
      // Materiais "unlit" (MeshBasicMaterial) não têm emissão.
      orig: { map: mat.map, emissiveMap: mat.emissiveMap, emissive: mat.emissive?.clone(), color: mat.color.clone() },
      active: false, shown: null,
    });
    n++;
  }
  return n;
}

// ---- detecção genérica da tela -------------------------------------------------
// Topologia de uma malha: normal e área de cada triângulo e vizinhos por aresta
// (vértices na mesma posição contam como o mesmo, mesmo com costuras de UV).
const topoCache = new WeakMap();
function topology(mesh) {
  const g = mesh.geometry;
  let T = topoCache.get(g);
  if (T) return T;
  const pos = g.attributes.position, idx = g.index;
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  const vi = idx ? (k) => idx.getX(k) : (k) => k;
  g.computeBoundingBox();
  const eps = Math.max(1e-9, g.boundingBox.getSize(new V3()).length() * 1e-5);
  const ids = new Map();
  const pid = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) / eps)},${Math.round(pos.getY(i) / eps)},${Math.round(pos.getZ(i) / eps)}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    pid[i] = id;
  }
  const nIds = ids.size;
  const tv = new Int32Array(triCount * 3);
  const normals = new Float32Array(triCount * 3);
  const areas = new Float32Array(triCount);
  const matIdx = new Int16Array(triCount);
  for (const gr of g.groups) {
    for (let t = Math.floor(gr.start / 3); t < Math.min(triCount, Math.floor((gr.start + gr.count) / 3)); t++) matIdx[t] = gr.materialIndex ?? 0;
  }
  const nb = Array.from({ length: triCount }, () => []);
  const edges = new Map();
  const a = new V3(), b = new V3(), c = new V3(), e1 = new V3(), e2 = new V3();
  for (let t = 0; t < triCount; t++) {
    const i0 = vi(3 * t), i1 = vi(3 * t + 1), i2 = vi(3 * t + 2);
    tv[3 * t] = i0; tv[3 * t + 1] = i1; tv[3 * t + 2] = i2;
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    e1.subVectors(b, a); e2.subVectors(c, a); e1.cross(e2);
    const len = e1.length();
    areas[t] = len / 2;
    if (len > 0) { normals[3 * t] = e1.x / len; normals[3 * t + 1] = e1.y / len; normals[3 * t + 2] = e1.z / len; }
    for (const [p, q] of [[i0, i1], [i1, i2], [i2, i0]]) {
      let u = pid[p], v = pid[q];
      if (u === v) continue;
      if (u > v) [u, v] = [v, u];
      const key = u * nIds + v;
      const o = edges.get(key);
      if (o === undefined) edges.set(key, t); else { nb[t].push(o); nb[o].push(t); }
    }
  }
  T = { triCount, tv, normals, areas, matIdx, nb };
  topoCache.set(g, T);
  return T;
}

// Cresce a região da tela a partir de um triângulo: vizinhos do mesmo material, com
// superfície contínua (até 15° entre vizinhos) e sem dobrar mais de 75° em relação ao início.
// Aceita telas curvas e para nas quinas da moldura/carcaça.
function growRegion(mesh, seed) {
  const T = topology(mesh);
  if (seed < 0 || seed >= T.triCount) return null;
  const n = T.normals;
  const COS_ADJ = Math.cos(THREE.MathUtils.degToRad(15)), COS_SEED = Math.cos(THREE.MathUtils.degToRad(75));
  const dot = (p, q) => n[3 * p] * n[3 * q] + n[3 * p + 1] * n[3 * q + 1] + n[3 * p + 2] * n[3 * q + 2];
  const inR = new Uint8Array(T.triCount);
  const queue = [seed];
  inR[seed] = 1;
  const tris = [];
  let area = 0;
  const avg = new V3();
  while (queue.length) {
    const t = queue.pop();
    tris.push(t);
    const w = T.areas[t];
    area += w;
    const s = dot(t, seed) < 0 ? -1 : 1; // triângulos com a face invertida contam do mesmo lado
    avg.x += s * n[3 * t] * w; avg.y += s * n[3 * t + 1] * w; avg.z += s * n[3 * t + 2] * w;
    for (const o of T.nb[t]) {
      if (inR[o] || T.matIdx[o] !== T.matIdx[t]) continue;
      if (T.areas[o] === 0 || (Math.abs(dot(t, o)) > COS_ADJ && Math.abs(dot(seed, o)) > COS_SEED)) {
        inR[o] = 1;
        queue.push(o);
      }
    }
  }
  if (avg.lengthSq() === 0) return null;
  return { mesh, seed, tris, area, normal: avg.normalize(), matIndex: T.matIdx[seed] };
}

function meshesOf(root) {
  const list = [];
  root.traverse((o) => { if (o.isMesh && !o.userData.telaOverlay) list.push(o); });
  return list;
}
function regionMaterial(region) {
  const m = region.mesh.material;
  return Array.isArray(m) ? m[region.matIndex] ?? m[0] : m;
}
// Área (m²) e normal da região no mundo.
function regionWorld(region) {
  const { mesh } = region;
  mesh.updateMatrixWorld(true);
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const normal = region.normal.clone().applyMatrix3(nm).normalize();
  const s = new V3();
  mesh.matrixWorld.decompose(new V3(), new THREE.Quaternion(), s);
  const k = Math.abs(s.x * s.y * s.z) ** (2 / 3);
  return { normal, area: region.area * k };
}

// Detecção automática: "olha" o modelo de frente (direção do lugar) em vários pontos
// da metade de cima e fica com a maior superfície lisa voltada para a frente.
function autoDetectRegion(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new V3()), center = box.getCenter(new V3());
  const rotY = SLOTS[root.userData.slot]?.rotY ?? root.rotation.y;
  const front = new V3(Math.sin(rotY), 0, Math.cos(rotY));
  const side = new V3(front.z, 0, -front.x);
  const span = Math.max(size.x, size.z);
  const meshes = meshesOf(root);
  const rc = new THREE.Raycaster();
  let best = null;
  const tried = new Set();
  for (const hf of [0.5, 0.62, 0.74, 0.86]) {
    for (const sf of [-0.2, 0, 0.2]) {
      const p = center.clone().addScaledVector(side, sf * span);
      p.y = box.min.y + hf * size.y;
      const origin = p.clone().addScaledVector(front, size.length() * 2);
      rc.set(origin, front.clone().negate());
      const hit = rc.intersectObjects(meshes, false)[0];
      if (!hit) continue;
      const key = hit.object.uuid + ':' + hit.faceIndex;
      if (tried.has(key)) continue;
      tried.add(key);
      const region = growRegion(hit.object, hit.faceIndex);
      if (!region) continue;
      const w = regionWorld(region);
      if (Math.abs(w.normal.dot(front)) < 0.3) continue; // não está virada para a frente
      if (!best || w.area > best.worldArea) best = { region, worldArea: w.area, viewDir: front.clone().negate() };
    }
  }
  // Uma tela ocupa boa parte da frente do aparelho; regiões pequenas são botões, logos etc.
  if (!best || best.worldArea < 0.12 * size.x * size.y) return null;
  return best;
}

// Retângulo da textura coberto pela região e orientação (para onde aponta "direita" e
// "baixo" da tela, vista de frente, em pixels da textura).
function regionTextureRect(region, map, viewDir) {
  const uv = region.mesh.geometry.attributes.uv;
  if (!uv || !map?.image?.width) return null;
  const T = topology(region.mesh);
  const pos = region.mesh.geometry.attributes.position;
  const W = map.image.width, H = map.image.height;
  const { U, V } = screenAxes(region, viewDir);
  const mw = region.mesh.matrixWorld;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  // Regressão simples: como u e v variam com a direita (U) e o alto (V) da tela.
  let suU = 0, suV = 0, svU = 0, svV = 0;
  const p = new V3(), c = new V3();
  const pts = [];
  for (const t of region.tris) for (let k = 0; k < 3; k++) {
    const i = T.tv[3 * t + k];
    const u = uv.getX(i), v = uv.getY(i);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    p.fromBufferAttribute(pos, i).applyMatrix4(mw);
    pts.push([p.dot(U), p.dot(V), u, v]);
    c.x += p.dot(U); c.y += p.dot(V);
  }
  if (!(u1 > u0 && v1 > v0)) return null;
  const mU = c.x / pts.length, mV = c.y / pts.length;
  const mu = pts.reduce((s, q) => s + q[2], 0) / pts.length, mv = pts.reduce((s, q) => s + q[3], 0) / pts.length;
  for (const [a, b, u, v] of pts) {
    suU += (u - mu) * (a - mU); suV += (u - mu) * (b - mV);
    svU += (v - mv) * (a - mU); svV += (v - mv) * (b - mV);
  }
  const flip = map.flipY ? -1 : 1; // glTF: v cresce para baixo na imagem (flipY = false)
  // Direção, em pixels, de "direita" (R) e "baixo" (D) da tela.
  const along = (du, dv) => (Math.abs(du) >= Math.abs(dv * flip) ? [Math.sign(du) || 1, 0] : [0, Math.sign(dv * flip) || 1]);
  const [rx, ry] = along(suU, svU);
  const [dx, dy] = along(-suV, -svV);
  if (rx === dx && ry === dy) return null; // mapeamento degenerado
  const toY = (v) => (map.flipY ? (1 - v) * H : v * H);
  const ya = toY(v0), yb = toY(v1);
  const rect = { x: Math.floor(u0 * W), y: Math.floor(Math.min(ya, yb)), w: 0, h: 0 };
  rect.w = Math.ceil(u1 * W) - rect.x;
  rect.h = Math.ceil(Math.max(ya, yb)) - rect.y;
  return { rect, orient: { rx, ry, dx, dy } };
}

// Eixos da tela no mundo: N para o observador, V para cima, U para a direita.
function screenAxes(region, viewDir) {
  const { normal } = regionWorld(region);
  const N = normal.clone();
  if (viewDir && N.dot(viewDir) > 0) N.negate();
  let V = new V3(0, 1, 0).addScaledVector(N, -N.y);
  if (V.lengthSq() < 1e-4) V = new V3(0, 0, -1).addScaledVector(N, -N.z); // tela deitada
  V.normalize();
  const U = new V3().crossVectors(V, N).normalize();
  return { N, U, V };
}

// Lado da textura (em pixels) que corresponde a cada lado da tela vista de frente.
function pixelSide(orient, side) {
  const v = { top: [-orient.dx, -orient.dy], bottom: [orient.dx, orient.dy], left: [-orient.rx, -orient.ry], right: [orient.rx, orient.ry] }[side];
  return v[0] === -1 ? 'l' : v[0] === 1 ? 'r' : v[1] === -1 ? 't' : 'b';
}
function boxFromInsets(rect, orient, insets) {
  const px = { l: 0, r: 0, t: 0, b: 0 };
  for (const side of ['top', 'bottom', 'left', 'right']) {
    const ps = pixelSide(orient, side);
    px[ps] = (insets[side] || 0) * (ps === 'l' || ps === 'r' ? rect.w : rect.h);
  }
  return { x: rect.x + px.l, y: rect.y + px.t, w: Math.max(4, rect.w - px.l - px.r), h: Math.max(4, rect.h - px.t - px.b) };
}

// Estima a moldura desenhada na textura. A partir de cada borda, procura a primeira
// mudança forte de tom ou de granulado, depois de uma faixa homogênea (a moldura, lisa
// ou granulada, ou o queixo com logo). Sem faixa assim, considera que não há moldura.
function guessInsets(base, rect, orient) {
  const S = 256;
  const sw = rect.w >= rect.h ? S : Math.max(16, Math.round(S * rect.w / rect.h));
  const sh = rect.w >= rect.h ? Math.max(16, Math.round(S * rect.h / rect.w)) : S;
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(base, rect.x, rect.y, rect.w, rect.h, 0, 0, sw, sh);
  const d = g.getImageData(0, 0, sw, sh).data;
  const lum = (x, y) => { const i = (y * sw + x) * 4; return (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; };
  const lineStats = (side, k) => {
    const vals = [];
    const horiz = side === 't' || side === 'b';
    const n = horiz ? sw : sh;
    for (let j = Math.floor(n * 0.2); j < Math.ceil(n * 0.8); j++) {
      const x = horiz ? j : (side === 'l' ? k : sw - 1 - k);
      const y = horiz ? (side === 't' ? k : sh - 1 - k) : j;
      vals.push(lum(x, y));
    }
    vals.sort((p, q) => p - q);
    const q = (f) => vals[Math.min(vals.length - 1, Math.floor(f * vals.length))];
    return { mid: q(0.5), spread: q(0.9) - q(0.1) };
  };
  const px = {};
  for (const side of ['t', 'b', 'l', 'r']) {
    const dim = side === 't' || side === 'b' ? sh : sw;
    const K = Math.round(dim * 0.18);
    const st = [];
    for (let k = 0; k <= K + 4 && k < dim; k++) st.push(lineStats(side, k));
    const start = 1; // a linha 0 costuma ser o contorno serrilhado da peça
    const ref = st[start];
    let edge = 0;
    for (let k = start + 1; k <= K; k++) {
      if (Math.abs(st[k].mid - ref.mid) > 0.1 || Math.abs(st[k].spread - ref.spread) > 0.12) {
        const band = st.slice(start, k).map((x) => x.mid);
        const mean = band.reduce((a, b) => a + b, 0) / band.length;
        const sd = Math.sqrt(band.reduce((a, b) => a + (b - mean) ** 2, 0) / band.length);
        if (sd < 0.06) {
          edge = k;
          // Recua enquanto as linhas antes da mudança já não têm o tom da moldura
          // (conteúdo escuro e liso logo depois dela, como uma barra de tarefas).
          // Só vale para faixa lisa (queixo); moldura granulada varia de linha a linha.
          const med = [...band].sort((a, b) => a - b)[Math.floor(band.length / 2)];
          const spreads = st.slice(start, k).map((x) => x.spread).sort((a, b) => a - b);
          const smooth = spreads[Math.floor(spreads.length / 2)] < 0.06;
          const minEdge = Math.max(start + 1, k - Math.round(dim * 0.03));
          while (smooth && edge - 1 >= minEdge && Math.abs(st[edge - 1].mid - med) > 0.012) edge--;
          // Atravessa o degradê da transição (no máximo 2 linhas, para não entrar no conteúdo).
          const e0 = edge;
          while (edge < e0 + 2 && edge >= k && Math.abs(st[edge].mid - st[edge + 1].mid) > 0.03) edge++;
        }
        break;
      }
    }
    // A linha "edge" já é conteúdo: cortar ali não deixa sobrar imagem original entre moldura e slide.
    px[side] = edge ? (edge - 0.5) / dim : 0;
  }
  const insets = {};
  for (const side of ['top', 'bottom', 'left', 'right']) insets[side] = Math.round(px[pixelSide(orient, side)] * 1000) / 1000;
  return insets;
}

// Camada própria sobre a superfície (telas sem textura): cópia dos triângulos da região,
// um pouco à frente, com UV projetado no plano da tela.
function buildOverlay(region, viewDir) {
  const { mesh, tris } = region;
  const T = topology(mesh);
  const pos = mesh.geometry.attributes.position;
  const { N, U, V } = screenAxes(region, viewDir);
  mesh.updateMatrixWorld(true);
  const mw = mesh.matrixWorld, inv = mw.clone().invert();
  const p = new V3();
  const worldPts = [];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const t of tris) for (let k = 0; k < 3; k++) {
    p.fromBufferAttribute(pos, T.tv[3 * t + k]).applyMatrix4(mw);
    worldPts.push(p.clone());
    const a = p.dot(U), b = p.dot(V);
    minU = Math.min(minU, a); maxU = Math.max(maxU, a); minV = Math.min(minV, b); maxV = Math.max(maxV, b);
  }
  const ru = Math.max(1e-6, maxU - minU), rv = Math.max(1e-6, maxV - minV);
  const positions = new Float32Array(worldPts.length * 3);
  const uvs = new Float32Array(worldPts.length * 2);
  worldPts.forEach((w, i) => {
    uvs[2 * i] = (w.dot(U) - minU) / ru;
    uvs[2 * i + 1] = (w.dot(V) - minV) / rv;
    w.addScaledVector(N, 0.0006).applyMatrix4(inv); // 0,6 mm à frente da superfície
    positions.set([w.x, w.y, w.z], 3 * i);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();

  const cw = 2048, ch = Math.max(128, Math.min(2048, Math.round(cw * rv / ru)));
  const canvasEl = document.createElement('canvas');
  canvasEl.width = cw; canvasEl.height = ch;
  const tex = makeCanvasTexture(canvasEl, null);
  const mat = new THREE.MeshBasicMaterial({
    map: tex, color: new THREE.Color().setScalar(SCREEN_EMISSIVE), transparent: true, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const overlay = new THREE.Mesh(geo, mat);
  overlay.name = 'tela-slides';
  overlay.userData.telaOverlay = true;
  overlay.raycast = () => {};
  overlay.visible = false;
  mesh.add(overlay);
  return { overlay, canvasEl, tex, rect: { x: 0, y: 0, w: cw, h: ch } };
}

// Monta a tela genérica a partir de uma região: no próprio material (se tiver textura
// mapeada na região) ou numa camada própria.
function addGenericScreen(root, region, viewDir, insets) {
  const mat = regionMaterial(region);
  const kind = screenKindOf(root);
  const tr = regionTextureRect(region, mat.map, viewDir);
  let s;
  if (tr) {
    const src = mat.map, w = src.image.width, h = src.image.height;
    const base = document.createElement('canvas');
    base.width = w; base.height = h;
    base.getContext('2d').drawImage(src.image, 0, 0);
    const canvasEl = document.createElement('canvas');
    canvasEl.width = w; canvasEl.height = h;
    s = {
      root, mat, kind, how: 'textura', base, canvas: canvasEl, ctx: canvasEl.getContext('2d'),
      tex: makeCanvasTexture(canvasEl, src), rect: tr.rect, orient: tr.orient,
      orig: { map: mat.map, emissiveMap: mat.emissiveMap, emissive: mat.emissive?.clone(), color: mat.color.clone() },
    };
    s.insets = insets || guessInsets(base, tr.rect, tr.orient);
  } else {
    const ov = buildOverlay(region, viewDir);
    s = {
      root, mat: ov.overlay.material, overlay: ov.overlay, kind, how: 'camada', base: null,
      canvas: ov.canvasEl, ctx: ov.canvasEl.getContext('2d'), tex: ov.tex, rect: ov.rect, orient: ORIENT_ID,
    };
    s.insets = insets || { ...NO_INSETS };
  }
  Object.assign(s, {
    region: { meshIndex: meshesOf(root).indexOf(region.mesh), face: region.seed },
    viewDir: viewDir?.clone().normalize() ?? null, // direção do observador para a tela
    active: false, shown: null,
  });
  applyInsets(s);
  screens.push(s);
  return s;
}
function applyInsets(s) {
  s.box = boxFromInsets(s.rect, s.orient, s.insets);
  s.path = new Path2D();
  s.path.rect(s.box.x, s.box.y, s.box.w, s.box.h);
}

// Escolhas salvas por arquivo de modelo (tela escolhida à mão e bordas ajustadas).
const telaKey = (root) => 'cenario3d.tela.' + root.name;
function loadTelaSalva(root) {
  try { return JSON.parse(localStorage.getItem(telaKey(root)) || 'null'); } catch { return null; }
}
function saveTela(s) {
  try {
    localStorage.setItem(telaKey(s.root), JSON.stringify({ mesh: s.region.meshIndex, face: s.region.face, insets: s.insets }));
  } catch { /* sem storage */ }
}

// Configura as telas de um modelo recém-carregado. Devolve um texto para o status.
function setupScreens(root) {
  let msg = '';
  const saved = loadTelaSalva(root);
  const front = (() => { const r = SLOTS[root.userData.slot]?.rotY ?? 0; return new V3(-Math.sin(r), 0, -Math.cos(r)); })();
  if (saved) {
    const mesh = meshesOf(root)[saved.mesh];
    const region = mesh && growRegion(mesh, saved.face);
    if (region) { addGenericScreen(root, region, front, saved.insets); msg = 'ok'; }
  }
  if (!msg && addProfileScreens(root)) msg = 'ok';
  if (!msg && (root.userData.slot === 'monitor' || root.userData.slot === 'notebook')) {
    const found = autoDetectRegion(root);
    if (found) {
      addGenericScreen(root, found.region, found.viewDir, null);
      msg = 'ok';
    } else {
      msg = 'A tela dele não foi reconhecida; para mostrar imagens nela, use Avançado › Escolher tela.';
    }
  }
  updateScreens();
  return msg === 'ok' ? '' : msg; // só avisa quando o cliente precisa agir
}

// Escolha manual: clique na tela de um modelo.
const telaPick = { active: false };
function setPickMode(on) {
  telaPick.active = on;
  canvas.style.cursor = on ? 'crosshair' : '';
  sui.pick.classList.toggle('ativo', on);
  refreshSlideUI();
}
function pickScreenAt(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new V2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), camera);
  const meshes = placed.flatMap(meshesOf);
  const hit = rc.intersectObjects(meshes, false)[0];
  setPickMode(false);
  if (!hit) { status('Nenhum produto nesse ponto. Clique em "Escolher tela" de novo e depois na tela do aparelho.'); return; }
  let root = hit.object;
  while (root.parent !== models) root = root.parent;
  const region = growRegion(hit.object, hit.faceIndex);
  if (!region) { status('Não foi possível usar essa parte como tela. Tente clicar no meio da tela.'); return; }
  removeScreens(root);
  const s = addGenericScreen(root, region, rc.ray.direction.clone(), null);
  saveTela(s);
  updateScreens(true);
  status(`Tela de ${root.name} definida. Se a imagem passar da moldura, ajuste em Bordas.`);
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
    const s = screens[i];
    if (s.root !== root) continue;
    if (focus.screen === s) { endPresentation({ instant: true }); endFocus({ instant: true }); }
    restoreScreen(s);
    s.tex.dispose();
    if (s.overlay) {
      s.overlay.removeFromParent();
      s.overlay.geometry.dispose();
      s.overlay.material.dispose();
    }
    screens.splice(i, 1);
  }
  refreshSlideUI();
}

// Com slides, a tela se comporta como display: brilho próprio (emissão) e quase nada
// da luz da sala refletida. Somar as duas estourava o branco e apagava o texto.
const SCREEN_EMISSIVE = 0.8, SCREEN_REFLECT = 0.1;
function activateScreen(s) {
  s.active = true;
  if (s.overlay) { s.overlay.visible = true; return; }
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
}
function restoreScreen(s) {
  if (!s.active) return;
  s.active = false;
  if (s.overlay) { s.overlay.visible = false; return; }
  s.mat.map = s.orig.map;
  if (s.mat.emissive) {
    s.mat.emissiveMap = s.orig.emissiveMap;
    s.mat.emissive.copy(s.orig.emissive);
  }
  s.mat.color.copy(s.orig.color);
  s.mat.needsUpdate = true;
}

function fitRect(img, box, cover) {
  const k = (cover ? Math.max : Math.min)(box.w / img.width, box.h / img.height);
  const w = img.width * k, h = img.height * k;
  return [box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h];
}
// Desenha o slide na área útil da tela (troca direta, sem transição).
// A orientação (s.orient) diz para onde ficam a direita e o baixo da tela na textura,
// para o slide não sair girado ou espelhado quando o UV do modelo é invertido.
function paint(s, slide) {
  const { ctx, box } = s;
  const o = s.orient || ORIENT_ID;
  const k = s.scale || 1; // > 1 na apresentação: mesma área, mais pixels (ver setScreenScale)
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, s.canvas.width / k, s.canvas.height / k);
  if (s.base) ctx.drawImage(s.base, 0, 0);
  ctx.save();
  ctx.clip(s.path);
  ctx.fillStyle = '#000';
  ctx.fillRect(box.x, box.y, box.w, box.h);
  const sideways = o.rx === 0; // "direita" da tela corre na vertical da textura
  const bw = sideways ? box.h : box.w, bh = sideways ? box.w : box.h;
  ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
  ctx.transform(o.rx, o.ry, o.dx, o.dy, 0, 0);
  ctx.drawImage(slide.bitmap, ...fitRect(slide.bitmap, { x: -bw / 2, y: -bh / 2, w: bw, h: bh }, show.cover));
  ctx.restore();
  s.tex.needsUpdate = true;
  if (!s.active) activateScreen(s);
}

// A apresentação só começa com um clique (▶ Iniciar ou numa miniatura); até lá,
// show.index fica em -1 e as telas mostram a imagem original.
function goTo(i) {
  const n = slides.length;
  if (!n) return;
  show.index = ((i % n) + n) % n;
  updateScreens();
  flashIndicator();
}
function step(delta) {
  if (show.index < 0) return; // setas não iniciam a apresentação
  const next = show.index + delta;
  // No modo Apresentar, para no último (e no primeiro) slide; fora dele, dá a volta.
  if (present.on && (next < 0 || next >= slides.length)) { flashIndicator(); return; }
  goTo(next);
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
    refreshSlideUI();
    status(list.length === 1 ? '1 imagem adicionada.' : `${list.length} imagens adicionadas.`);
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
  refreshSlideUI();
}

let dragFrom = -1;
function refreshSlideUI() {
  const n = slides.length;
  sui.status.textContent = !screens.length
    ? 'Coloque um monitor ou notebook para mostrar imagens na tela dele.'
    : !n ? 'Adicione imagens para mostrar na tela.'
    : show.index < 0 ? 'A tela está com a imagem original. Clique em ▶ Mostrar na tela.'
    : `Mostrando "${slides[show.index].name}".`;
  sui.count.textContent = n ? `${show.index + 1 > 0 ? show.index + 1 : '–'} / ${n}` : '';
  const running = show.index >= 0;
  for (const b of [sui.prev, sui.next]) b.disabled = !running;
  sui.start.textContent = running ? '■ Parar' : '▶ Mostrar na tela';
  sui.start.title = running ? 'Parar e voltar a imagem original das telas'
    : 'Mostrar as imagens na tela, a partir da primeira';
  sui.start.classList.toggle('primario', !running);
  sui.start.disabled = !running && (!n || !screens.length);
  sui.nbWrap.hidden = !screens.some((s) => s.kind === 'notebook');
  sui.nbMode.value = show.notebook;
  if (telaPick.active) sui.status.textContent = 'Clique na tela de um monitor ou notebook (Esc cancela).';
  sui.pick.disabled = !placed.length;
  refreshEdgesUI();
  refreshPresentUI();

  sui.list.textContent = '';
  slides.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = i === show.index ? 'atual' : '';
    li.draggable = true;
    li.title = `${s.name} (clique para mostrar; arraste para mudar a ordem)`;
    const img = document.createElement('img');
    img.src = s.url;
    img.alt = s.name;
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Remover imagem';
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

sui.prev.onclick = () => step(-1);
sui.next.onclick = () => step(1);
sui.start.onclick = () => (show.index < 0 ? goTo(0) : restoreAllScreens());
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

// Bordas da área útil (telas genéricas): % de cada lado, vistos de frente.
const adjustable = () => screens.filter((s) => s.how !== 'perfil');
function refreshEdgesUI() {
  const list = adjustable();
  sui.edgesBtn.disabled = !list.length;
  if (!list.length) { sui.edges.hidden = true; sui.edgesBtn.classList.remove('ativo'); return; }
  const prev = sui.edgesTarget.value;
  sui.edgesTarget.textContent = '';
  list.forEach((s, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = `${s.kind === 'notebook' ? 'Notebook' : 'Monitor'} – ${s.root.name}`;
    sui.edgesTarget.append(opt);
  });
  sui.edgesTarget.value = list[+prev] ? prev : '0';
  const s = list[+sui.edgesTarget.value];
  for (const [side, input] of Object.entries(sui.edgeInputs)) {
    if (document.activeElement !== input) input.value = (s.insets[side] * 100).toFixed(1);
  }
}
function setInsets(s, insets) {
  s.insets = insets;
  applyInsets(s);
  saveTela(s);
  updateScreens(true);
}
sui.edgesBtn.onclick = () => {
  sui.edges.hidden = !sui.edges.hidden;
  sui.edgesBtn.classList.toggle('ativo', !sui.edges.hidden);
  refreshEdgesUI();
};
sui.edgesTarget.addEventListener('change', refreshEdgesUI);
for (const [side, input] of Object.entries(sui.edgeInputs)) {
  input.addEventListener('input', () => {
    const s = adjustable()[+sui.edgesTarget.value];
    const v = parseFloat(input.value);
    if (!s || !Number.isFinite(v)) return;
    setInsets(s, { ...s.insets, [side]: THREE.MathUtils.clamp(v, 0, 45) / 100 });
  });
}
sui.edgesAuto.onclick = () => {
  const s = adjustable()[+sui.edgesTarget.value];
  if (!s) return;
  setInsets(s, s.base ? guessInsets(s.base, s.rect, s.orient) : { ...NO_INSETS });
};
sui.pick.onclick = () => setPickMode(!telaPick.active);

// ---- foco na tela ----------------------------------------------------------------
// Tela usada no foco: a do lugar Monitor; sem ela, outro monitor; sem monitor, o notebook.
function focusTarget() {
  return screens.find((s) => s.root.userData.slot === 'monitor')
    ?? screens.find((s) => s.kind === 'monitor') ?? screens[0] ?? null;
}

// Triângulos da superfície da tela, em coordenadas do mundo.
function screenTriangles(s) {
  const tris = [];
  const push = (mesh, a, b, c) => {
    const p = mesh.geometry.attributes.position;
    tris.push([a, b, c].map((i) => new V3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld)));
  };
  if (s.region) { // telas genéricas: a região detectada ou escolhida
    const mesh = meshesOf(s.root)[s.region.meshIndex];
    const region = mesh && growRegion(mesh, s.region.face);
    if (!region) return tris;
    mesh.updateMatrixWorld(true);
    const T = topology(mesh);
    for (const t of region.tris) push(mesh, T.tv[3 * t], T.tv[3 * t + 1], T.tv[3 * t + 2]);
    return tris;
  }
  // Modelos conhecidos: as faces que usam o material da tela.
  s.root.updateMatrixWorld(true);
  s.root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (!mats.includes(s.mat)) return;
    const g = o.geometry, idx = g.index;
    const count = idx ? idx.count : g.attributes.position.count;
    const vi = idx ? (k) => idx.getX(k) : (k) => k;
    const groups = Array.isArray(o.material) && g.groups.length
      ? g.groups.filter((gr) => mats[gr.materialIndex] === s.mat) : [{ start: 0, count }];
    for (const gr of groups) {
      for (let k = gr.start; k + 2 < gr.start + gr.count; k += 3) push(o, vi(k), vi(k + 1), vi(k + 2));
    }
  });
  return tris;
}

// Posição e alvo da câmera para a tela inteira caber na janela, vista de frente,
// com uma pequena folga (aparece um pouco da moldura).
const FOCUS_MARGIN = 1.06;
function framingFor(s) {
  const tris = screenTriangles(s);
  if (!tris.length) return null;
  // Normal média (ponderada pela área): na tela curva, aponta para o meio dela.
  const N = new V3(), e1 = new V3(), e2 = new V3();
  for (const [a, b, c] of tris) N.add(e1.subVectors(b, a).cross(e2.subVectors(c, a)));
  if (N.lengthSq() < 1e-12) return null;
  N.normalize();
  // Sentido: para o observador (ao contrário da direção em que a tela foi vista).
  const rotY = SLOTS[s.root.userData.slot]?.rotY ?? s.root.rotation.y;
  const toViewer = s.viewDir ? s.viewDir.clone().negate() : new V3(Math.sin(rotY), 0, Math.cos(rotY));
  if (Math.abs(N.dot(toViewer)) < 0.2) toViewer.subVectors(camera.position, tris[0][0]);
  if (N.dot(toViewer) < 0) N.negate();

  let V = new V3(0, 1, 0).addScaledVector(N, -N.y);
  if (V.lengthSq() < 1e-4) V = new V3(0, 0, -1).addScaledVector(N, -N.z); // tela deitada
  V.normalize();
  const U = new V3().crossVectors(V, N).normalize();
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, n1 = -Infinity;
  for (const t of tris) for (const p of t) {
    const u = p.dot(U), v = p.dot(V), n = p.dot(N);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); n1 = Math.max(n1, n);
  }
  // Telas genéricas: tira a moldura estimada (bordas), para enquadrar a área útil.
  const ins = s.region ? s.insets : NO_INSETS;
  const w = u1 - u0, h = v1 - v0;
  u0 += (ins.left || 0) * w; u1 -= (ins.right || 0) * w;
  v0 += (ins.bottom || 0) * h; v1 -= (ins.top || 0) * h;

  const halfW = ((u1 - u0) / 2) * FOCUS_MARGIN, halfH = ((v1 - v0) / 2) * FOCUS_MARGIN;
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const dist = Math.max(halfH / tan, halfW / (tan * camera.aspect));
  // Centro no plano mais à frente da tela (as pontas, na tela curva).
  const target = new V3().addScaledVector(U, (u0 + u1) / 2).addScaledVector(V, (v0 + v1) / 2).addScaledVector(N, n1);
  return { position: target.clone().addScaledVector(N, dist), target };
}

const FLY_MS = 600;
function flyTo(position, target, done, toFocus = false) {
  fly = {
    p0: camera.position.clone(), t0: orbit.target.clone(), p1: position.clone(), t1: target.clone(),
    start: performance.now(), done, toFocus,
  };
  orbit.enabled = false;
  dirty = true;
}
function stepFly(now) {
  const k = Math.min(1, (now - fly.start) / FLY_MS);
  const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; // ease-in-out
  camera.position.lerpVectors(fly.p0, fly.p1, e);
  orbit.target.lerpVectors(fly.t0, fly.t1, e);
  camera.lookAt(orbit.target);
  dirty = true;
  if (k < 1) return;
  const { done } = fly;
  fly = null;
  done?.();
}

function startFocus() {
  const s = focusTarget();
  if (!s) { status('Coloque um monitor ou notebook para ver de perto.'); return false; }
  const f = framingFor(s);
  if (!f) { status('Não foi possível aproximar dessa tela.'); return false; }
  if (!focus.screen) focus.saved = { position: camera.position.clone(), target: orbit.target.clone() };
  focus.screen = s;
  flyTo(f.position, f.target, null, true); // a órbita fica travada enquanto a tela estiver em foco
  return true;
}
function endFocus({ instant = false } = {}) {
  if (!focus.screen) return;
  const { saved } = focus;
  focus.screen = null;
  focus.saved = null;
  const release = () => { orbit.enabled = true; orbit.update(); };
  if (instant || !saved) { fly = null; if (saved) { camera.position.copy(saved.position); orbit.target.copy(saved.target); } release(); }
  else flyTo(saved.position, saved.target, release);
  dirty = true;
}
// Janela mudou de tamanho (inclusive ao entrar em tela cheia): reenquadra. Durante o
// voo de ida, corrige o destino do voo.
function reframeFocus() {
  if (!focus.screen || (fly && !fly.toFocus)) return;
  const f = framingFor(focus.screen);
  if (!f) return;
  if (fly) { fly.p1.copy(f.position); fly.t1.copy(f.target); return; }
  camera.position.copy(f.position);
  orbit.target.copy(f.target);
  camera.lookAt(f.target);
}

function startPresentation() {
  if (present.on) return;
  if (!focusTarget()) { status('Coloque um monitor ou notebook para ver de perto.'); return; }
  if (telaPick.active) setPickMode(false);
  select(null); // sem gizmo nem seleção
  if (show.index < 0 && slides.length) goTo(0);
  present.on = true;
  document.body.classList.add('apresentando');
  // Tela cheia precisa do clique do usuário; se o navegador recusar, segue na janela.
  const el = document.documentElement;
  if (el.requestFullscreen && !document.fullscreenElement) {
    el.requestFullscreen({ navigationUI: 'hide' })
      .then(() => { present.fullscreen = true; })
      .catch(() => { present.fullscreen = false; });
  }
  if (!startFocus()) { endPresentation(); return; }
  // De perto, a oclusão ambiente só escurecia o slide (uma tela emite luz própria).
  present.gtao = gtao.enabled;
  gtao.enabled = false;
  applyPresentationQuality();
  document.activeElement?.blur?.(); // espaço/Enter não acionam de novo o botão clicado
  flashIndicator();
  wakeCursor();
  dirty = true;
}
function endPresentation({ instant = false } = {}) {
  if (!present.on) return;
  present.on = false;
  document.body.classList.remove('apresentando', 'sem-cursor');
  clearTimeout(present.cursorTimer);
  hideIndicator();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  present.fullscreen = false;
  gtao.enabled = present.gtao ?? true;
  if (focus.screen) setScreenScale(focus.screen, 1);
  endFocus({ instant }); // os slides continuam nas telas da cena
  dirty = true;
  refreshPresentUI();
}
// Saiu da tela cheia pelo navegador (Esc ou F11): encerra a apresentação também.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && present.on && present.fullscreen) endPresentation();
});
// Indicador "3 / 9", que aparece ao trocar de slide e some sozinho.
const indicator = $('indicador');
const INDICATOR_MS = 2000;
function flashIndicator() {
  if (!present.on || !slides.length || show.index < 0) return;
  indicator.textContent = `${show.index + 1} / ${slides.length}`;
  indicator.classList.add('on');
  clearTimeout(present.indicatorTimer);
  present.indicatorTimer = setTimeout(hideIndicator, INDICATOR_MS);
}
function hideIndicator() {
  clearTimeout(present.indicatorTimer);
  indicator.classList.remove('on');
}
// Cursor some depois de 2 s parado e volta ao mexer o mouse.
const CURSOR_MS = 2000;
function wakeCursor() {
  if (!present.on) return;
  document.body.classList.remove('sem-cursor');
  clearTimeout(present.cursorTimer);
  present.cursorTimer = setTimeout(() => present.on && document.body.classList.add('sem-cursor'), CURSOR_MS);
}
window.addEventListener('pointermove', wakeCursor);
// Resolução da tela de perto: a textura da tela é feita para a vista de longe e, em
// monitores QHD/4K, fica com menos de 1 texel por pixel. Na apresentação, a tela em foco
// ganha um canvas maior (mesmo desenho, escala k); ao sair, volta ao tamanho original.
const MAX_SCREEN_SCALE = 4;
function setScreenScale(s, k) {
  if ((s.scale || 1) === k) return;
  s.dim0 ??= { w: s.canvas.width, h: s.canvas.height };
  s.canvas.width = Math.round(s.dim0.w * k);
  s.canvas.height = Math.round(s.dim0.h * k);
  s.scale = k;
  s.tex.dispose(); // o tamanho mudou: a GPU precisa alocar a textura de novo
  if (s.active && s.shown) paint(s, s.shown);
  dirty = true;
}
function presentationScale(s) {
  const db = renderer.getDrawingBufferSize(new V2());
  const sideways = (s.orient?.rx ?? 1) === 0;
  const horiz = sideways ? s.box.h : s.box.w, vert = sideways ? s.box.w : s.box.h;
  const need = Math.min(db.x / horiz, db.y / vert); // pixels da janela por texel da área útil
  const dim0 = s.dim0 ?? { w: s.canvas.width, h: s.canvas.height };
  const cap = Math.min(8192, renderer.capabilities.maxTextureSize) / Math.max(dim0.w, dim0.h);
  return Math.max(1, Math.min(MAX_SCREEN_SCALE, cap, Math.ceil(need * 4) / 4));
}
function applyPresentationQuality() {
  const s = focus.screen;
  if (!present.on || !s) return;
  setScreenScale(s, presentationScale(s));
}
function refreshPresentUI() {
  sui.present.disabled = !screens.length;
}
sui.present.onclick = startPresentation;

loadSlidesFolder();

// ---------------------------------------------------------------- eventos
ui.file.addEventListener('change', () => { loadFiles(ui.file.files); ui.file.value = ''; });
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
$('camFoto').onclick = () => {
  endPresentation({ instant: true });
  endFocus({ instant: true });
  if (fly) { fly = null; orbit.enabled = true; } // corta um voo de volta em andamento
  camera.position.copy(CAM_POS);
  orbit.target.copy(CAM_TGT);
  orbit.update();
};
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
  if (!images.length && !glbs.length) status('Arraste o arquivo do produto (.glb) ou imagens para a tela.');
});

let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (present.on) { // na apresentação, clique avança o slide (não seleciona modelos)
    if (e.button === 0 && downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) <= 4) step(1);
    return;
  }
  if (gizmoUsed) { gizmoUsed = false; return; }
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  if (telaPick.active) { pickScreenAt(e.clientX, e.clientY); return; }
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
  if (present.on) { // na apresentação, só trocar slide e sair
    // Passadores de slide USB mandam PageDown/PageUp.
    const NEXT = ['arrowright', 'arrowdown', 'pagedown', ' ', 'enter'];
    const PREV = ['arrowleft', 'arrowup', 'pageup', 'backspace'];
    if (k === 'escape') endPresentation();
    else if (NEXT.includes(k)) { e.preventDefault(); step(1); }
    else if (PREV.includes(k)) { e.preventDefault(); step(-1); }
    else if (k === 'home') { e.preventDefault(); goTo(0); }
    else if (k === 'end') { e.preventDefault(); goTo(slides.length - 1); }
    return;
  }
  if (k === 'w') setMode('translate');
  else if (k === 'e') setMode('rotate');
  else if (k === 'r') setMode('scale');
  else if (k === 'escape') { if (telaPick.active) setPickMode(false); else select(null); }
  else if (k === 'delete' || k === 'backspace') removeSelected();
  else if (k === 'arrowright' && show.index >= 0) { e.preventDefault(); step(1); }
  else if (k === 'arrowleft' && show.index >= 0) { e.preventDefault(); step(-1); }
});

// ---------------------------------------------------------------- loop
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  reframeFocus();
  applyPresentationQuality();
  dirty = true;
}
window.addEventListener('resize', resize);
resize();
refreshList();
function drawOverlay() {
  renderer.autoClear = false;
  renderer.clearDepth();
  renderer.render(overlay, camera);
  renderer.autoClear = true;
}
renderer.setAnimationLoop(() => {
  if (fly) stepFly(performance.now());
  else if (!focus.screen) orbit.update(); // em foco, a câmera fica parada
  if (!dirty) return;
  dirty = false;
  if (shadowsDirty) { renderer.shadowMap.needsUpdate = true; shadowsDirty = false; }
  composer.render();
  if (!present.on) drawOverlay(); // o gizmo não aparece na apresentação
});

// Acesso pelo console do navegador, útil para depuração.
window.cena = { scene, camera, orbit, renderer, SLOTS, placed, addModel, loader, composer, invalidate, invalidateShadows, screens, slides, show, goTo, growRegion, autoDetectRegion, pickScreenAt, setPickMode, focus, present, startPresentation, endPresentation, framingFor, isFlying: () => !!fly };
