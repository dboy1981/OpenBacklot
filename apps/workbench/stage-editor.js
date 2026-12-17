import { msg } from './i18n.js';
// 片场导演工作站（Unified Director Studio · M4/M5/视频精剪/遮罩返修 四合一全屏悬浮工作站）
// 深度参考 open-ai-canvas 悬浮磨砂胶囊 + 左侧竖向工具轨 + 全画幅监视器 + 右侧属性/小影助手 + 底部多轨时间轴设计：
// 1. 舞台 (stage)：3D 世界搭建（天气/古今城池布景/建筑/花木/组件/19骨角色）、主摄影机视锥线框、RGB 三轴 Gizmo、地面右键 A/B/C 标点与走位编排
// 2. 试音 (voice)：角色声优试音台、句级情绪韵律 TTS、正面近景口型同步门控、程序化动作拟音、声纹频谱与本镜画面同屏对戏
// 3. 剪辑 (edit)：全屏剧院监视器、胶片帧条+真实音频波形多轨时间轴、黄柄首尾入出点拖拽、中段删帧、零费用跨版拼镜 (spliceTakes) 与 A/B 同屏对比
// 4. 返修 (mask)：定格画面局部重绘黑白二值遮罩 (Inpaint Mask) + 蓝绿双角色运镜/主体动势画笔 + 一键派发 Agent 返修
// 零第三方依赖、严格遵循 CSP（无任何行内 style 属性）。
import { timelineColors, studioIcon } from './studio-timeline.js';
import { createMaskTracker } from './mask-tracker.js';
import { createDraftBook, studioDraftKey, editRequest, frameStep } from './studio-drafts.js';
import { stageDirectionPanel } from './stage-direction-panel.js';
import { h, icon, opId, toast, mediaUrl, copyText } from './dom.js';
import {
  STAGE_SHOT_SIZES,
  STAGE_ACTOR_ARCHETYPES,
  STAGE_MANNEQUIN_POSES,
  STAGE_CANONICAL_LIMBS,
  STAGE_CAMERA_TECHNIQUES,
  STAGE_PROP_CATALOG,
  STAGE_WEATHER_PRESETS,
  framingDistance,
  resolveOutputSize,
  resolveFixedDepthRange,
  evaluateStageEnvironment,
  evaluateActorSkeletonAt,
  evaluateStageCameraAt,
  evaluateStagePropAt,
  stageKeyTime,
  writeStageKeyframe,
  retimeStageKeyframe,
  stageCameraAt,
  cutStageCamera,
  duplicateStageCamera,
  expandPropToBoxes,
  applyMarkerChoreography,
  reviewStageGeometry,
  groundStageScene
} from '/stage-math.js';
import {
  DEFAULT_VOICE_PRESETS,
  fmtTimecode,
  round2,
  clamp,
  decodeMediaWaveform,
  loadMediaFilmstrip,
  drawMediaNleTimeline,
  drawVoiceVisualizerCanvas,
  renderMaskRepairCanvas,
  exportBinaryInpaintMaskBase64,
  compileRepairStrokesToVectors
} from '/director-studio-panes.js';

// 安全替换子节点（过滤 null / undefined / false，防止原生 replaceChildren 渲染出 "null" 文本节点）
function setChildren(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));
}

const RENDER_MODES = [
  ['beauty', msg('实景彩模')],
  ['clay', msg('素模白模')],
  ['depth', msg('米制深度')],
  ['normal', msg('法线通道')],
  ['pose', msg('19骨姿态')]
];

const FOCAL_PRESETS = [18, 24, 35, 50, 85, 135];

const LIMB_COLORS = {
  head: '#f43f5e',
  spine: '#3b82f6',
  leftArm: '#10b981',
  rightArm: '#f59e0b',
  leftLeg: '#8b5cf6',
  rightLeg: '#ec4899'
};

function hexToRgb01(hex) {
  const clean = String(hex || '#94a3b8').replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean, 16);
  if (!Number.isFinite(n)) return [0.58, 0.64, 0.72];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// ── 轻量三维矩阵与射线逆投影运算 ───────────────────────────────────────────
function mat4Perspective(fovDeg, aspect, near, far) {
  const f = 1.0 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}

function mat4Ortho(left, right, bottom, top, near, far) {
  const lr = 1 / (left - right), bt = 1 / (bottom - top), nf = 1 / (near - far);
  return new Float32Array([
    -2 * lr, 0, 0, 0,
    0, -2 * bt, 0, 0,
    0, 0, 2 * nf, 0,
    (left + right) * lr, (top + bottom) * bt, (far + near) * nf, 1
  ]);
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-6) { zz = 1; len = 1; }
  zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) { xx = 1; xy = 0; xz = 0; } else { xx /= len; xy /= len; xz /= len; }
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function mat4Invert(m) {
  const inv = new Float32Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (Math.abs(det) < 1e-8) return null;
  det = 1.0 / det;
  for (let i = 0; i < 16; i++) inv[i] *= det;
  return inv;
}

function unprojectPoint(invVP, ndcX, ndcY, ndcZ) {
  const x = invVP[0] * ndcX + invVP[4] * ndcY + invVP[8] * ndcZ + invVP[12];
  const y = invVP[1] * ndcX + invVP[5] * ndcY + invVP[9] * ndcZ + invVP[13];
  const z = invVP[2] * ndcX + invVP[6] * ndcY + invVP[10] * ndcZ + invVP[14];
  const w = invVP[3] * ndcX + invVP[7] * ndcY + invVP[11] * ndcZ + invVP[15];
  if (Math.abs(w) < 1e-7) return null;
  return [x / w, y / w, z / w];
}

function screenRayToPlaneY(projMat, viewMat, screenX, screenY, width, height, planeY = 0) {
  const vp = mat4Multiply(projMat, viewMat);
  const invVP = mat4Invert(vp);
  if (!invVP) return null;
  const ndcX = (screenX / Math.max(1, width)) * 2 - 1;
  const ndcY = 1 - (screenY / Math.max(1, height)) * 2;
  const nearPt = unprojectPoint(invVP, ndcX, ndcY, -1);
  const farPt = unprojectPoint(invVP, ndcX, ndcY, 1);
  if (!nearPt || !farPt) return null;
  const dy = farPt[1] - nearPt[1];
  if (Math.abs(dy) < 1e-5) return null;
  const t = (planeY - nearPt[1]) / dy;
  if (t < 0 || t > 1.5) return null;
  return [round2(clamp(nearPt[0] + (farPt[0] - nearPt[0]) * t, -45, 45)), planeY, round2(clamp(nearPt[2] + (farPt[2] - nearPt[2]) * t, -45, 45))];
}

function transformVec3(m, [x, y, z]) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14]
  ];
}

function projectToScreen(projMat, viewMat, pt, width, height) {
  const v = transformVec3(viewMat, pt);
  const clipX = projMat[0] * v[0] + projMat[4] * v[1] + projMat[8] * v[2] + projMat[12];
  const clipY = projMat[1] * v[0] + projMat[5] * v[1] + projMat[9] * v[2] + projMat[13];
  const clipW = projMat[3] * v[0] + projMat[7] * v[1] + projMat[11] * v[2] + projMat[15];
  if (clipW <= 0.04) return null;
  return {
    x: ((clipX / clipW) * 0.5 + 0.5) * width,
    y: (0.5 - (clipY / clipW) * 0.5) * height,
    viewZ: -v[2]
  };
}

// ── 原生 WebGL 大气雾效 + 多通道 Z-Buffer 渲染器 ───────────────────────────────
function buildOrientedBoxTriangles(center, size, rgb, flag = 0, yawDeg = 0) {
  const [cx, cy, cz] = center;
  const hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
  const rad = (Number(yawDeg) || 0) * (Math.PI / 180);
  const ca = Math.cos(rad), sa = Math.sin(rad);
  const rot = ([x, y, z]) => [x * ca + z * sa, y, -x * sa + z * ca];
  const faces = [
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] }
  ];
  const out = [];
  for (const f of faces) {
    const rn = rot(f.n);
    const p = f.v.map(pt => { const r = rot(pt); return [cx + r[0], cy + r[1], cz + r[2]]; });
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      out.push(p[idx][0], p[idx][1], p[idx][2], rn[0], rn[1], rn[2], rgb[0], rgb[1], rgb[2], flag);
    }
  }
  return out;
}

function buildLimbPrism(a, b, radius, rgb) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return [];
  const ux = dx / len, uy = dy / len, uz = dz / len;
  const ref = Math.abs(uy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let rx = uy * ref[2] - uz * ref[1], ry = uz * ref[0] - ux * ref[2], rz = ux * ref[1] - uy * ref[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  const sx = ry * uz - rz * uy, sy = rz * ux - rx * uz, sz = rx * uy - ry * ux;
  const sides = 6;
  const ringA = [], ringB = [], norms = [];
  for (let i = 0; i < sides; i++) {
    const ang = (i / sides) * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const nx = rx * ca + sx * sa, ny = ry * ca + sy * sa, nz = rz * ca + sz * sa;
    norms.push([nx, ny, nz]);
    ringA.push([a[0] + nx * radius, a[1] + ny * radius, a[2] + nz * radius]);
    ringB.push([b[0] + nx * radius, b[1] + ny * radius, b[2] + nz * radius]);
  }
  const out = [];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const n = norms[i];
    const quad = [ringA[i], ringA[j], ringB[j], ringB[i]];
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      out.push(quad[idx][0], quad[idx][1], quad[idx][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], 1);
    }
  }
  return out;
}

function initWebGLPipeline(canvas) {
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: true });
  if (!gl) return null;
  const vsSrc = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec3 aCol;
    attribute float aActor;
    uniform mat4 uView;
    uniform mat4 uProj;
    varying vec3 vViewNorm;
    varying vec3 vWorldNorm;
    varying vec3 vCol;
    varying float vViewZ;
    varying float vActor;
    void main() {
      vec4 viewPos = uView * vec4(aPos, 1.0);
      vViewZ = viewPos.z;
      vWorldNorm = aNorm;
      vViewNorm = normalize((uView * vec4(aNorm, 0.0)).xyz);
      vCol = aCol;
      vActor = aActor;
      gl_Position = uProj * viewPos;
    }
  `;
  const fsSrc = `
    precision mediump float;
    varying vec3 vViewNorm;
    varying vec3 vWorldNorm;
    varying vec3 vCol;
    varying float vViewZ;
    varying float vActor;
    uniform int uMode;
    uniform float uDepthNear;
    uniform float uDepthFar;
    uniform vec3 uLightDir;
    uniform float uAmbient;
    uniform vec3 uFogColor;
    uniform float uFogNear;
    uniform float uFogFar;
    void main() {
      if (uMode == 2) {
        float d = 1.0 - clamp((-vViewZ - uDepthNear) / max(0.01, uDepthFar - uDepthNear), 0.0, 1.0);
        gl_FragColor = vec4(d, d, d, 1.0);
        return;
      }
      if (uMode == 3) {
        vec3 n = normalize(vViewNorm) * 0.5 + 0.5;
        gl_FragColor = vec4(n, 1.0);
        return;
      }
      if (uMode == 4) {
        if (vActor < 0.5 || vActor > 1.5) discard;
        gl_FragColor = vec4(vCol, 1.0);
        return;
      }
      if (uMode == 0 && vActor > 1.5) {
        float fogE = clamp((-vViewZ - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 0.65);
        gl_FragColor = vec4(mix(vCol * 1.12, uFogColor, fogE), 1.0);
        return;
      }
      vec3 base = (uMode == 1 && (vActor < 0.5 || vActor > 1.5))
        ? vec3(0.84, 0.85, 0.87)
        : (uMode == 1 ? mix(vCol, vec3(0.86), 0.55) : vCol);
      float diff = max(dot(normalize(vWorldNorm), normalize(uLightDir)), 0.0);
      float hemi = 0.5 + 0.5 * normalize(vWorldNorm).y;
      float rim = pow(1.0 - max(normalize(vViewNorm).z, 0.0), 2.3) * 0.14;
      vec3 lit = base * (uAmbient * (0.78 + 0.28 * hemi) + (1.0 - uAmbient * 0.72) * diff) + vec3(rim);
      if (uMode == 0) {
        float fog = clamp((-vViewZ - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 0.86);
        lit = mix(lit, uFogColor, fog);
      }
      gl_FragColor = vec4(clamp(lit, 0.0, 1.0), 1.0);
    }
  `;
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc), fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  return {
    gl, prog, vbo: gl.createBuffer(),
    locs: {
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aNorm: gl.getAttribLocation(prog, 'aNorm'),
      aCol: gl.getAttribLocation(prog, 'aCol'),
      aActor: gl.getAttribLocation(prog, 'aActor'),
      uView: gl.getUniformLocation(prog, 'uView'),
      uProj: gl.getUniformLocation(prog, 'uProj'),
      uMode: gl.getUniformLocation(prog, 'uMode'),
      uDepthNear: gl.getUniformLocation(prog, 'uDepthNear'),
      uDepthFar: gl.getUniformLocation(prog, 'uDepthFar'),
      uLightDir: gl.getUniformLocation(prog, 'uLightDir'),
      uAmbient: gl.getUniformLocation(prog, 'uAmbient'),
      uFogColor: gl.getUniformLocation(prog, 'uFogColor'),
      uFogNear: gl.getUniformLocation(prog, 'uFogNear'),
      uFogFar: gl.getUniformLocation(prog, 'uFogFar')
    }
  };
}

function renderStageToCanvas({ canvas, pipeline, stageScene, viewMode = 'orbit', orbitState, playhead = 0, renderMode = 'beauty', depthRange = { near: 0.3, far: 30 } }) {
  const w = Math.max(2, canvas.width), h = Math.max(2, canvas.height);
  const dur = Math.max(0.5, Number(stageScene.duration) || 5);
  const camEval = evaluateStageCameraAt(stageScene, playhead);
  const envEval = evaluateStageEnvironment(stageScene.environment);
  const pivot = orbitState?.target || [0, 1.1, 0];

  let viewMat, projMat;
  if (viewMode === 'camera') {
    viewMat = mat4LookAt(camEval.position, camEval.target, camEval.up);
    projMat = mat4Perspective(camEval.vFov, w / h, 0.12, 160);
  } else if (viewMode === 'top') {
    const span = orbitState?.orthoSpan || 10.5, asp = w / h;
    viewMat = mat4LookAt([pivot[0], 34, pivot[2] + 0.001], [pivot[0], 0, pivot[2]], [0, 0, -1]);
    projMat = mat4Ortho(-span * asp, span * asp, -span, span, 0.1, 100);
  } else if (viewMode === 'front') {
    const span = orbitState?.orthoSpan || 6.5, asp = w / h;
    viewMat = mat4LookAt([pivot[0], 1.8, pivot[2] + 28], [pivot[0], 1.8, pivot[2]], [0, 1, 0]);
    projMat = mat4Ortho(-span * asp, span * asp, -span + 1.8, span + 1.8, 0.1, 100);
  } else {
    const r = orbitState?.radius || 11.5;
    const yaw = ((orbitState?.yawDeg ?? 24) * Math.PI) / 180;
    const pitch = ((orbitState?.pitchDeg ?? 21) * Math.PI) / 180;
    viewMat = mat4LookAt([pivot[0] + Math.sin(yaw) * Math.cos(pitch) * r, Math.max(0.45, pivot[1] + Math.sin(pitch) * r), pivot[2] + Math.cos(yaw) * Math.cos(pitch) * r], pivot, [0, 1, 0]);
    projMat = mat4Perspective(46, w / h, 0.15, 180);
  }

  const verts = [];
  if (renderMode !== 'pose') verts.push(...buildOrientedBoxTriangles([0, -0.06, 0], [88, 0.12, 88], envEval.ground, 0, 0));
  for (const prop of stageScene.props || []) {
    if (prop.visible === false) continue;
    for (const b of expandPropToBoxes(evaluateStagePropAt(prop, playhead))) {
      verts.push(...buildOrientedBoxTriangles(b.center, b.size, hexToRgb01(b.color), b.emissive ? 2 : 0, b.yawDeg || 0));
    }
  }
  if (viewMode !== 'camera' && renderMode === 'beauty') {
    const camYaw = Math.atan2(camEval.target[0] - camEval.position[0], camEval.target[2] - camEval.position[2]) * (180 / Math.PI);
    verts.push(...buildOrientedBoxTriangles(camEval.position, [0.34, 0.24, 0.46], [0.15, 0.18, 0.23], 0, camYaw));
  }

  const actorSkeletons = [];
  for (const actor of stageScene.actors || []) {
    if (actor.visible === false) continue;
    const sk = evaluateActorSkeletonAt(actor, playhead, dur);
    actorSkeletons.push({ actor, sk });
    const actorRgb = hexToRgb01(actor.color || '#3b82f6');
    const headCol = renderMode === 'pose' ? hexToRgb01(LIMB_COLORS.head) : actorRgb;
    verts.push(...buildOrientedBoxTriangles(sk.joints.head, [sk.headRadius * 1.75, sk.headRadius * 1.95, sk.headRadius * 1.85], headCol, 1, sk.yawDeg));
    for (const [b0, b1] of STAGE_CANONICAL_LIMBS) {
      const p0 = sk.joints[b0], p1 = sk.joints[b1];
      if (!p0 || !p1) continue;
      let col = actorRgb;
      if (renderMode === 'pose') {
        col = hexToRgb01(b0.includes('left') && b0.includes('Arm') ? LIMB_COLORS.leftArm : b0.includes('right') && b0.includes('Arm') ? LIMB_COLORS.rightArm : b0.includes('left') ? LIMB_COLORS.leftLeg : b0.includes('right') ? LIMB_COLORS.rightLeg : LIMB_COLORS.spine);
      } else if (b1 === 'noseTip') col = [0.98, 0.78, 0.22];
      const rad = (b0 === 'hips' || b0 === 'spine') ? 0.095 * (sk.height / 1.78) : b1 === 'noseTip' ? 0.032 : 0.05 * (sk.height / 1.78);
      verts.push(...buildLimbPrism(p0, p1, rad, col));
    }
  }

  if (pipeline) {
    const { gl, prog, vbo, locs } = pipeline;
    gl.viewport(0, 0, w, h);
    gl.enable(gl.DEPTH_TEST);
    const bg = renderMode === 'depth' || renderMode === 'pose' ? [0, 0, 0] : renderMode === 'clay' ? [0.85, 0.87, 0.89] : envEval.skyHorizon;
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (verts.length) {
      const arr = new Float32Array(verts);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      const stride = 10 * 4;
      gl.enableVertexAttribArray(locs.aPos); gl.vertexAttribPointer(locs.aPos, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(locs.aNorm); gl.vertexAttribPointer(locs.aNorm, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(locs.aCol); gl.vertexAttribPointer(locs.aCol, 3, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(locs.aActor); gl.vertexAttribPointer(locs.aActor, 1, gl.FLOAT, false, stride, 36);
      gl.uniformMatrix4fv(locs.uView, false, viewMat);
      gl.uniformMatrix4fv(locs.uProj, false, projMat);
      gl.uniform1i(locs.uMode, renderMode === 'clay' ? 1 : renderMode === 'depth' ? 2 : renderMode === 'normal' ? 3 : renderMode === 'pose' ? 4 : 0);
      gl.uniform1f(locs.uDepthNear, depthRange.near);
      gl.uniform1f(locs.uDepthFar, depthRange.far);
      gl.uniform3fv(locs.uLightDir, new Float32Array(envEval.lightDir));
      gl.uniform1f(locs.uAmbient, envEval.ambient);
      gl.uniform3fv(locs.uFogColor, new Float32Array(envEval.skyHorizon));
      gl.uniform1f(locs.uFogNear, envEval.fogNear);
      gl.uniform1f(locs.uFogFar, envEval.fogFar);
      gl.drawArrays(gl.TRIANGLES, 0, arr.length / 10);
    }
  }
  return { viewMat, projMat, camEval, envEval, actorSkeletons };
}

function drawRoundedPill(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawStudioHudOverlay({ overlay, stageScene, renderInfo, selection, viewMode, toolMode, pinCandidate, showGuides = true, playhead = 0 }) {
  const ctx = overlay.getContext('2d');
  const w = overlay.width, h = overlay.height;
  ctx.clearRect(0, 0, w, h);
  if (!renderInfo) return { gizmoHandles: [], entityHits: [] };
  const { projMat, viewMat, camEval, envEval, actorSkeletons } = renderInfo;
  const gizmoHandles = [], entityHits = [];

  if (envEval?.rain && showGuides) {
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.34)';
    ctx.lineWidth = 1.15;
    const seedShift = Math.floor(playhead * 24) * 37;
    for (let i = 0; i < 64; i++) {
      const rx = ((i * 173 + seedShift) % (w + 120)) - 60;
      const ry = ((i * 251 + seedShift * 3) % (h + 80)) - 40;
      ctx.beginPath(); ctx.moveTo(rx, ry); ctx.lineTo(rx - 9, ry + 34); ctx.stroke();
    }
    ctx.restore();
  }

  if (viewMode === 'camera') {
    if (!showGuides) return { gizmoHandles, entityHits };
    ctx.save();
    const targetAspect = stageScene.aspectRatio === '16:9' ? 16 / 9 : stageScene.aspectRatio === '21:9' ? 21 / 9 : stageScene.aspectRatio === '1:1' ? 1 : 9 / 16;
    let fx = 0, fy = 0, fw = w, fh = h;
    if (w / h > targetAspect * 1.02) {
      fw = h * targetAspect; fx = (w - fw) / 2;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.56)'; ctx.fillRect(0, 0, fx, h); ctx.fillRect(fx + fw, 0, fx, h);
    } else if (w / h < targetAspect * 0.98) {
      fh = w / targetAspect; fy = (h - fh) / 2;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.56)'; ctx.fillRect(0, 0, w, fy); ctx.fillRect(0, fy + fh, w, fy);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'; ctx.lineWidth = 1.5; ctx.strokeRect(fx + 1, fy + 1, fw - 2, fh - 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)'; ctx.lineWidth = 1;
    for (const frac of [1 / 3, 2 / 3]) {
      ctx.beginPath(); ctx.moveTo(fx + fw * frac, fy); ctx.lineTo(fx + fw * frac, fy + fh); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(fx, fy + fh * frac); ctx.lineTo(fx + fw, fy + fh * frac); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.48)'; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(fx + fw * 0.06, fy + fh * 0.80); ctx.lineTo(fx + fw * 0.94, fy + fh * 0.80); ctx.stroke();
    ctx.restore();
    return { gizmoHandles, entityHits };
  }

  // 地面辅助网格
  ctx.save();
  for (let g = -12; g <= 12; g += 2) {
    const a1 = projectToScreen(projMat, viewMat, [g, 0.01, -12], w, h), a2 = projectToScreen(projMat, viewMat, [g, 0.01, 12], w, h);
    ctx.strokeStyle = g === 0 ? 'rgba(59, 130, 246, 0.26)' : 'rgba(15, 23, 42, 0.08)';
    if (a1 && a2) { ctx.beginPath(); ctx.moveTo(a1.x, a1.y); ctx.lineTo(a2.x, a2.y); ctx.stroke(); }
    const b1 = projectToScreen(projMat, viewMat, [-12, 0.01, g], w, h), b2 = projectToScreen(projMat, viewMat, [12, 0.01, g], w, h);
    ctx.strokeStyle = g === 0 ? 'rgba(239, 68, 68, 0.26)' : 'rgba(15, 23, 42, 0.08)';
    if (b1 && b2) { ctx.beginPath(); ctx.moveTo(b1.x, b1.y); ctx.lineTo(b2.x, b2.y); ctx.stroke(); }
  }
  ctx.restore();

  // 演员与机位走位轨迹
  for (const actor of stageScene.actors || []) {
    if (actor.motionPath?.points?.length >= 2) {
      ctx.save();
      ctx.strokeStyle = actor.color || '#3b82f6'; ctx.lineWidth = 2.5; ctx.setLineDash([6, 4]);
      ctx.beginPath();
      actor.motionPath.points.forEach((pt, idx) => {
        const sp = projectToScreen(projMat, viewMat, [pt[0], 0.06, pt[2]], w, h);
        if (sp) { if (idx === 0) ctx.moveTo(sp.x, sp.y); else ctx.lineTo(sp.x, sp.y); }
      });
      ctx.stroke(); ctx.setLineDash([]);
      for (const pt of actor.motionPath.points) {
        const sp = projectToScreen(projMat, viewMat, [pt[0], 0.06, pt[2]], w, h);
        if (sp) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      }
      ctx.restore();
    }
  }

  // 主摄影机青色视锥四棱锥线框 + 悬浮标牌
  const camSp = projectToScreen(projMat, viewMat, camEval.position, w, h);
  if (camSp) {
    entityHits.push({ kind: 'camera', id: 'main_camera', x: camSp.x, y: camSp.y, r: 22 });
    const fx = camEval.target[0] - camEval.position[0], fy = camEval.target[1] - camEval.position[1], fz = camEval.target[2] - camEval.position[2];
    const fLen = Math.hypot(fx, fy, fz) || 1;
    const fwd = [fx / fLen, fy / fLen, fz / fLen], up = camEval.up || [0, 1, 0];
    let rx = fwd[1] * up[2] - fwd[2] * up[1], ry = fwd[2] * up[0] - fwd[0] * up[2], rz = fwd[0] * up[1] - fwd[1] * up[0];
    const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * fwd[2] - rz * fwd[1], uy = rz * fwd[0] - rx * fwd[2], uz = rx * fwd[1] - ry * fwd[0];
    const coneLen = 2.15, halfV = Math.tan((camEval.vFov * Math.PI) / 360) * coneLen;
    const asp = stageScene.aspectRatio === '16:9' ? 16 / 9 : stageScene.aspectRatio === '21:9' ? 21 / 9 : stageScene.aspectRatio === '1:1' ? 1 : 9 / 16;
    const halfH = halfV * asp;
    const cC = [camEval.position[0] + fwd[0] * coneLen, camEval.position[1] + fwd[1] * coneLen, camEval.position[2] + fwd[2] * coneLen];
    const corners2d = [
      [cC[0] - rx * halfH + ux * halfV, cC[1] - ry * halfH + uy * halfV, cC[2] - rz * halfH + uz * halfV],
      [cC[0] + rx * halfH + ux * halfV, cC[1] + ry * halfH + uy * halfV, cC[2] + rz * halfH + uz * halfV],
      [cC[0] + rx * halfH - ux * halfV, cC[1] + ry * halfH - uy * halfV, cC[2] + rz * halfH - uz * halfV],
      [cC[0] - rx * halfH - ux * halfV, cC[1] - ry * halfH - uy * halfV, cC[2] - rz * halfH - uz * halfV]
    ].map(pt => projectToScreen(projMat, viewMat, pt, w, h));
    ctx.save();
    ctx.strokeStyle = selection?.kind === 'camera' ? '#22d3ee' : 'rgba(103, 232, 249, 0.88)';
    ctx.lineWidth = selection?.kind === 'camera' ? 2.1 : 1.5;
    for (const c2 of corners2d) if (c2) { ctx.beginPath(); ctx.moveTo(camSp.x, camSp.y); ctx.lineTo(c2.x, c2.y); ctx.stroke(); }
    if (corners2d.every(Boolean)) {
      ctx.beginPath(); corners2d.forEach((c2, i) => i === 0 ? ctx.moveTo(c2.x, c2.y) : ctx.lineTo(c2.x, c2.y)); ctx.closePath();
      ctx.fillStyle = 'rgba(103, 232, 249, 0.10)'; ctx.fill(); ctx.stroke();
    }
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    const camText = `🎥 ${stageCameraAt(stageScene, playhead)?.name || msg('主摄影机')}`;
    const tw = ctx.measureText(camText).width + 18;
    drawRoundedPill(ctx, camSp.x - tw / 2, camSp.y - 30, tw, 22, 7);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)'; ctx.fill();
    ctx.strokeStyle = selection?.kind === 'camera' ? '#0ea5e9' : 'rgba(15, 23, 42, 0.14)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = '#0f172a'; ctx.fillText(camText, camSp.x - tw / 2 + 9, camSp.y - 15);
    ctx.restore();
  }

  // A / B / C 空间标记点胶囊标牌
  for (const mk of stageScene.markers || []) {
    const sp = projectToScreen(projMat, viewMat, [mk.position[0], 0.15, mk.position[2]], w, h);
    if (!sp) continue;
    entityHits.push({ kind: 'marker', id: mk.id, x: sp.x, y: sp.y - 10, r: 22 });
    ctx.save();
    ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    const coordStr = `${mk.position[0].toFixed(1)}, ${mk.position[2].toFixed(1)}`;
    const pillW = 40 + ctx.measureText(coordStr).width;
    const px = sp.x - pillW / 2, py = sp.y - 24;
    drawRoundedPill(ctx, px, py, pillW, 26, 13);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'; ctx.fill();
    ctx.strokeStyle = selection?.kind === 'marker' && selection?.id === mk.id ? '#ef4444' : 'rgba(15, 23, 42, 0.12)';
    ctx.lineWidth = 1.3; ctx.stroke();
    ctx.fillStyle = mk.color || '#ef4444'; ctx.beginPath(); ctx.arc(px + 13, py + 13, 9.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 11px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(mk.label, px + 13, py + 17);
    ctx.textAlign = 'left'; ctx.fillStyle = '#1e293b'; ctx.font = '600 11.5px ui-monospace, SFMono-Regular, Menlo, monospace'; ctx.fillText(coordStr, px + 27, py + 17);
    ctx.restore();
  }

  // 演员头顶角色名牌
  for (const { actor, sk } of actorSkeletons) {
    const headSp = projectToScreen(projMat, viewMat, [sk.joints.head[0], sk.joints.head[1] + 0.25, sk.joints.head[2]], w, h);
    const feetSp = projectToScreen(projMat, viewMat, sk.position, w, h);
    if (feetSp) entityHits.push({ kind: 'actor', id: actor.id, x: feetSp.x, y: (feetSp.y + (headSp?.y ?? feetSp.y)) / 2, r: 26 });
    if (!headSp) continue;
    const isSel = selection?.kind === 'actor' && selection?.id === actor.id;
    ctx.save();
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    const tw = ctx.measureText(actor.name).width + 18;
    drawRoundedPill(ctx, headSp.x - tw / 2, headSp.y - 24, tw, 21, 10.5);
    ctx.fillStyle = isSel ? (actor.color || '#2563eb') : 'rgba(15, 23, 42, 0.76)'; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(actor.name, headSp.x - tw / 2 + 9, headSp.y - 9.5);
    ctx.restore();
  }

  for (const prop of stageScene.props || []) {
    if (prop.visible === false || (STAGE_PROP_CATALOG[prop.catalogId]?.category === 'set' && stageScene.props.length > 1)) continue;
    const at = evaluateStagePropAt(prop, playhead).position;
    const sp = projectToScreen(projMat, viewMat, [at[0], at[1] + 0.8, at[2]], w, h);
    if (sp) entityHits.push({ kind: 'prop', id: prop.id, x: sp.x, y: sp.y, r: 24 });
  }

  // 选中对象 RGB XYZ 三轴操作手柄
  let gizmoOrigin = null;
  if (selection?.kind === 'camera') gizmoOrigin = [...camEval.position];
  else if (selection?.kind === 'actor') {
    const hit = actorSkeletons.find(x => x.actor.id === selection.id);
    if (hit) gizmoOrigin = [hit.sk.position[0], hit.sk.position[1] + 0.15, hit.sk.position[2]];
  } else if (selection?.kind === 'prop') {
    const p = evaluateStagePropAt((stageScene.props || []).find(x => x.id === selection.id), playhead);
    if (p) gizmoOrigin = [p.position?.[0] || 0, (p.position?.[1] || 0) + 0.2, p.position?.[2] || 0];
  } else if (selection?.kind === 'marker') {
    const m = (stageScene.markers || []).find(x => x.id === selection.id);
    if (m) gizmoOrigin = [m.position[0], 0.1, m.position[2]];
  }

  if (gizmoOrigin) {
    const o2 = projectToScreen(projMat, viewMat, gizmoOrigin, w, h);
    const axisLen = clamp((o2?.viewZ || 8) * 0.14, 0.8, 2.4);
    if (o2) {
      ctx.save();
      for (const ax of [
        { axis: 'x', end: [gizmoOrigin[0] + axisLen, gizmoOrigin[1], gizmoOrigin[2]], color: '#ef4444' },
        { axis: 'y', end: [gizmoOrigin[0], gizmoOrigin[1] + axisLen, gizmoOrigin[2]], color: '#22c55e' },
        { axis: 'z', end: [gizmoOrigin[0], gizmoOrigin[1], gizmoOrigin[2] + axisLen], color: '#3b82f6' }
      ]) {
        const e2 = projectToScreen(projMat, viewMat, ax.end, w, h);
        if (!e2) continue;
        ctx.strokeStyle = ax.color; ctx.fillStyle = ax.color; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(o2.x, o2.y); ctx.lineTo(e2.x, e2.y); ctx.stroke();
        const ang = Math.atan2(e2.y - o2.y, e2.x - o2.x);
        ctx.beginPath();
        ctx.moveTo(e2.x, e2.y);
        ctx.lineTo(e2.x - 10 * Math.cos(ang - 0.38), e2.y - 10 * Math.sin(ang - 0.38));
        ctx.lineTo(e2.x - 10 * Math.cos(ang + 0.38), e2.y - 10 * Math.sin(ang + 0.38));
        ctx.closePath(); ctx.fill();
        gizmoHandles.push({ axis: ax.axis, o2, e2 });
      }
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(o2.x, o2.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
  }

  if (pinCandidate) {
    const pSp = projectToScreen(projMat, viewMat, [pinCandidate[0], 0.05, pinCandidate[2]], w, h);
    if (pSp) {
      ctx.save(); ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(pSp.x, pSp.y, 10, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(pSp.x, pSp.y, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
  return { gizmoHandles, entityHits };
}

function drawStage3dTimeline(canvas, stage, playhead, selection, activeVoice, shotMeta) {
  const { dark, bg, rulerBg, trackBg, lineCol, textCol, mutedCol, activeCol } = timelineColors();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || 960;
  const dur = Math.max(0.5, Number(stage.duration) || 5);
  const camera = stageCameraAt(stage, playhead);
  const cameraName = camera?.name || msg('主摄影机');
  const rows = [
    { kind: 'master', id: 'master', icon: '◆', label: msg('镜头总轨'), clipText: `${stage.title?.split('·').pop()?.trim() || msg('当前镜头')} · ${dur.toFixed(2)}s`, tint: '#dbeafe', textCol: '#1e3a8a', keys: [0, dur] },
    { kind: 'cut', id: 'cut', icon: '▤', label: msg('机位切换'), clipText: '', tint: '#e0e7ff', textCol: '#312e81', frames: stage.cameraCuts },
    { kind: 'camera', id: 'main_camera', icon: '◎', label: cameraName, clipText: `${Math.round(evaluateStageCameraAt(stage, playhead).focalLength)}mm · ${(camera?.moves || []).map(m => STAGE_CAMERA_TECHNIQUES[m.technique]?.label || m.technique).join('+') || msg('机位参数')}`, tint: '#e0f2fe', textCol: '#0c4a6e', frames: camera?.keyframes }
  ];
  for (const act of stage.actors || []) {
    const pts = act.motionPath?.points || [];
    const moveEnd = Number(act.motionPath?.duration) > 0 ? Math.min(dur, Number(act.motionPath.duration)) : dur;
    rows.push({
      kind: 'actor', id: act.id, icon: '›', label: act.name,
      clipText: pts.length >= 2 ? msg`${STAGE_MANNEQUIN_POSES[act.pose]?.label || msg('移动')} · ${pts.length} 关键点 (0 → ${moveEnd.toFixed(1)}s)` : msg`${STAGE_MANNEQUIN_POSES[act.pose]?.label || msg('站立')} · 静态站位`,
      tint: pts.length >= 2 ? '#dcfce7' : '#f1f5f9', textCol: '#14532d', spanEnd: pts.length >= 2 ? moveEnd : dur,
      frames: act.keyframes
    });
  }
  if (activeVoice || shotMeta?.line) {
    rows.push({
      kind: 'voice', id: 'voice_ref', icon: '🎙', label: shotMeta?.speaker ? msg`${shotMeta.speaker}配音` : msg('对白参考轨'),
      clipText: activeVoice ? msg`已同步配音 v${activeVoice.number} · ${activeVoice.inputs?.text || msg('外部配音')}` : msg`台词参考：${shotMeta?.line || ''}`,
      tint: '#fef3c7', textCol: '#92400e', keys: [0]
    });
  }
  for (const prop of stage.props || []) {
    rows.push({
      kind: 'prop', id: prop.id, icon: '▫', label: prop.name || STAGE_PROP_CATALOG[prop.catalogId]?.label || msg('布景组件'),
      clipText: `${STAGE_PROP_CATALOG[prop.catalogId]?.label || prop.catalogId}`, tint: '#f8fafc', textCol: textCol, frames: prop.keyframes
    });
  }

  const headerH = 24, rowH = 27;
  const cssH = headerH + rows.length * rowH + 6;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.save(); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, cssW, cssH);

  const labelColW = cssW < 500 ? 92 : 164, trackW = Math.max(100, cssW - labelColW - 20);
  const timeToX = t => labelColW + (clamp(t, 0, dur) / dur) * trackW;

  ctx.fillStyle = bg; ctx.fillRect(0, 0, cssW, cssH);
  ctx.fillStyle = rulerBg; ctx.fillRect(0, 0, labelColW, cssH);
  ctx.fillStyle = mutedCol; ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'; ctx.fillText(msg('轨道'), 14, 16);
  ctx.strokeStyle = lineCol; ctx.beginPath(); ctx.moveTo(0, headerH); ctx.lineTo(cssW, headerH); ctx.stroke();

  const stepSec = dur <= 6 ? 1 : dur <= 15 ? 2 : 5;
  for (let s = 0; s <= dur + 0.001; s += stepSec * 0.25) {
    const x = timeToX(s), isMajor = Math.abs(s % stepSec) < 0.01 || Math.abs((s % stepSec) - stepSec) < 0.01;
    ctx.strokeStyle = isMajor ? mutedCol : lineCol;
    ctx.beginPath(); ctx.moveTo(x, isMajor ? 13 : 19); ctx.lineTo(x, cssH); ctx.stroke();
    if (isMajor) { ctx.fillStyle = mutedCol; ctx.font = '500 10.5px ui-monospace, Menlo, monospace'; ctx.fillText(`${Math.round(s)}s`, x + 3, 14); }
  }

  rows.forEach((r, idx) => {
    const y = headerH + idx * rowH;
    const isSel = selection && selection.kind === r.kind && (r.kind === 'camera' || selection.id === r.id);
    if (isSel) { ctx.fillStyle = 'rgba(245, 179, 43, 0.12)'; ctx.fillRect(0, y, cssW, rowH); }
    ctx.strokeStyle = lineCol; ctx.beginPath(); ctx.moveTo(0, y + rowH); ctx.lineTo(cssW, y + rowH); ctx.stroke();
    ctx.fillStyle = isSel ? activeCol : textCol;
    ctx.font = (isSel ? '600' : '500') + ' 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    const t = `${r.icon}  ${r.label}`;
    ctx.fillText(t.length > 14 ? t.slice(0, 14) + '…' : t, 12, y + 18);

    const bx = timeToX(0), bw = Math.max(24, timeToX(r.spanEnd ?? dur) - bx);
    drawRoundedPill(ctx, bx, y + 4, bw, rowH - 8, 5);
    ctx.fillStyle = dark ? (r.kind === 'actor' ? '#254843' : r.kind === 'camera' ? '#303d4b' : trackBg) : r.tint; ctx.fill();
    ctx.strokeStyle = isSel ? activeCol : lineCol; ctx.stroke();
    ctx.fillStyle = dark ? textCol : r.textCol; ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    if (r.kind === 'cut') {
      const starts = [0, ...(r.frames || []).map(k => k.time).filter(t => t > 0 && t < dur)];
      starts.forEach((t, i) => {
        const x = timeToX(t), w = timeToX(starts[i + 1] ?? dur) - x;
        ctx.save(); ctx.beginPath(); ctx.rect(x, y + 4, w, rowH - 8); ctx.clip();
        if (i % 2) { ctx.fillStyle = dark ? '#393d50' : '#c7d2fe'; ctx.fillRect(x, y + 4, w, rowH - 8); }
        ctx.fillStyle = dark ? textCol : r.textCol; ctx.fillText(stageCameraAt(stage, t)?.name || msg('主摄影机'), x + 9, y + 17.5); ctx.restore();
      });
    } else {
      ctx.fillText(r.frames?.length ? msg`${r.frames.length} 关键帧 · 拖动菱形改时` : r.clipText.slice(0, 52), bx + 8, y + 17.5);
    }
    for (const kt of r.frames?.map(k => k.time) || r.keys || []) {
      const kx = timeToX(kt), ky = y + rowH / 2;
      ctx.fillStyle = Math.abs(kt - playhead) < 1 / 48 ? '#ea580c' : '#2563eb'; ctx.beginPath(); ctx.moveTo(kx, ky - 5.5); ctx.lineTo(kx + 5.5, ky); ctx.lineTo(kx, ky + 5.5); ctx.lineTo(kx - 5.5, ky); ctx.closePath(); ctx.fill();
    }
  });

  ctx.strokeStyle = lineCol; ctx.beginPath(); ctx.moveTo(labelColW, 0); ctx.lineTo(labelColW, cssH); ctx.stroke();
  const px = timeToX(playhead);
  ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, cssH); ctx.stroke();
  ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.moveTo(px - 5, 0); ctx.lineTo(px + 5, 0); ctx.lineTo(px, 8); ctx.closePath(); ctx.fill();
  ctx.restore();
  return { rows, labelColW, trackW, headerH, rowH, dur };
}

/**
 * 打开四合一片场导演工作站（舞台 · 试音 · 剪辑 · 返修）。
 */
export function openStageEditorDialog({
  projectId,
  episode,
  shot,
  initialStage,
  shotMeta: initShotMeta = null,
  voiceCast: initVoiceCast = {},
  voicePresets = null,
  voiceDirection: initVoiceDir = null,
  postLipSync: initLipSync = null,
  autoFoleyCues: initFoley = [],
  episodeShots = [],
  projectCharacters = [],
  hasBlender = false,
  initialWorkspace = 'stage', // 'stage' | 'voice' | 'edit' | 'mask'
  initialMediaId = null,
  initialTime = 0,
  fromEpisodeTimeline = false,
  embedInto = null,
  onWorkspaceChange = null,
  onShotChange = null,
  api,
  onUpdated
}) {
  let currentSeq = Number(shot?.seq) || 1;
  let currentShotId = shot?.id || `s${String(currentSeq).padStart(3, '0')}`;
  let stage = groundStageScene(structuredClone(initialStage));
  let shotMeta = initShotMeta || { seq: currentSeq, id: currentShotId, scene: stage.sceneName || '', duration: stage.duration || 5, speaker: '', line: '', characters: [] };
  let voiceCast = { ...initVoiceCast };
  let voiceDirection = initVoiceDir || { emotion: 'neutral', cleanLine: shotMeta.line || '', speed: 1, pauseBeforeMs: 0 };
  let postLipSync = initLipSync || { needed: false, reason: '' };
  let autoFoleyCues = Array.isArray(initFoley) ? initFoley : [];

  // 四大融合子工作区：'stage' (舞台) | 'voice' (试音) | 'edit' (剪辑) | 'mask' (返修)
  let workspace = ['stage', 'voice', 'edit', 'mask'].includes(initialWorkspace) ? initialWorkspace : 'stage';

  // 本镜媒体版本状态（video / first_frame / voice）
  let shotMediaData = null;
  let activeVideoId = initialMediaId || null;
  let compareVideoBId = null;
  let abCompare = false;
  let grayscaleCheck = false;
  let filmstripData = null;
  let videoWaveData = null;
  let voiceWaveData = null;

  // 视频精剪草稿（含跨版本拼镜 spliceTakes）
  const editDraft = {
    headCut: 0,
    tailCut: 0,
    cutRanges: [],
    pendingCutStart: null,
    speed: 1,
    zoomEnd: 1,
    sharpen: 0,
    colorAnchor: false,
    keepCandidate: true,
    skipPreview: true,
    spliceEnabled: false,
    spliceEndingMediaId: '',
    spliceCutSeconds: 2.0,
    spliceEndingStart: 2.0
  };

  // 角色试音与配音状态
  const defaultVoiceState = () => ({
    subPanel: 'cast', // 'cast' | 'line' | 'lipsync' | 'foley'
    character: shotMeta.speaker || stage.actors?.[0]?.name || projectCharacters?.[0] || msg('主角'),
    presetId: 'aloof_heroine',
    auditionText: '',
    dialogueText: shotMeta.line || '',
    previewId: '',
    speed: '',
    pauseBeforeMs: '',
    gainDb: 0,
    auditionPlaying: false,
    auditionProgress: 0
  });
  const voiceState = defaultVoiceState();
  let voiceRequest = 0;
  let voiceRender = 0;
  let voiceWaveRequest = 0;
  let loadedVoiceId = '';
  let auditionSample = null;
  let voicePlayBlocked = false;
  let bindingInProgress = false;

  // 局部重绘遮罩与运镜画板状态
  const maskState = {
    brushTool: 'inpaint', // 'inpaint' | 'cam_vec' | 'sub_vec' | 'note_box'
    brushSize: 34,
    showGoldenGuides: true,
    strokes: [],
    prompt: '仅重绘白色遮罩区域内的手部或瑕疵细节，严格锁死角色面部神态与背景构图'
  };

  // 3D 舞台状态与 40 步历史栈
  const book = createDraftBook();
  const entries = {};
  const editDefaults = structuredClone(editDraft);
  const defaultMaskPrompt = maskState.prompt;
  let shotLoad = 0, mediaLoad = 0;
  let activeSource = '', loadedShot = '';
  let pendingDraftInput = null;
  let exportPending = false;
  let maskSaving = false;
  let savedFrames = [];
  let maskListRequest = 0;
  const smallScreen = matchMedia('(max-width: 860px)');
  let dirty = false;
  let mainViewMode = 'orbit';
  let renderMode = 'beauty';
  let toolMode = 'move';
  let leftCategory = 'set';
  let editLeftCategory = 'trim';
  let rightTab = 'world'; // 'world' | 'lens' | 'assistant'
  let showSecondScreen = true;
  let showTimeline = true;
  let showInspector = !smallScreen.matches;
  let showReviewPopover = false;
  let autoKeyframe = true;
  let snapGrid = false;

  let playhead = Math.max(0, Number(initialTime) || 0);
  let playing = false;
  let rafId = 0;
  let selection = stage.actors?.[0] ? { kind: 'actor', id: stage.actors[0].id } : { kind: 'camera', id: 'main_camera' };
  let pinCandidate = null;

  const choreoState = { actorId: stage.actors?.[0]?.id || '', routePreset: 'B_to_A', gait: 'run', durationChoice: '3', cameraMode: 'follow', note: '' };
  const directionTexts = new Map();
  const orbitState = { yawDeg: 22, pitchDeg: 18, radius: 11.5, orthoSpan: 9.5, target: [0, 1.2, -1.0] };
  let lastHudMeta = { gizmoHandles: [], entityHits: [] };
  let lastRenderInfo = null;
  let lastStageTlMeta = null;
  let lastMediaTlMeta = null;

  const embedded = Boolean(embedInto);
  let alive = true;
  const dialog = embedded
    ? h('div', { class: 'st-studio-dialog is-embedded' })
    : h('dialog', { class: 'st-studio-dialog' });
  if (embedded) {
    Object.defineProperty(dialog, 'open', { get: () => alive && dialog.isConnected });
  }

  // ── 视口层 A：3D WebGL 舞台 + 2D HUD + 第二屏 PiP ──────────────────────
  const mainGlCanvas = h('canvas', { width: 1280, height: 760, class: 'st-main-gl-canvas' });
  const mainHudCanvas = h('canvas', { width: 1280, height: 760, class: 'st-main-hud-canvas' });
  const mainPipe = initWebGLPipeline(mainGlCanvas);
  const stageViewportLayer = h('div', { class: 'st-viewport-layer' }, mainGlCanvas, mainHudCanvas);

  const pipGlCanvas = h('canvas', { width: 234, height: 416, class: 'st-pip-gl-canvas' });
  const pipHudCanvas = h('canvas', { width: 234, height: 416, class: 'st-pip-hud-canvas' });
  const pipPipe = initWebGLPipeline(pipGlCanvas);
  const pipTitleLabel = h('span', { class: 'st-pip-title', text: msg('主摄影机 · 9:16') });
  const pipWrap = h('aside', { class: 'st-pip-monitor' },
    h('div', { class: 'st-pip-head' }, pipTitleLabel,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'st-mini-btn', text: msg('切主屏'), onclick: () => { mainViewMode = mainViewMode === 'camera' ? 'orbit' : 'camera'; syncChrome(); repaintAll(); } }),
        h('button', { type: 'button', class: 'st-mini-btn', text: '×', onclick: () => { showSecondScreen = false; syncChrome(); } }))),
    h('div', { class: 'st-pip-stage' }, pipGlCanvas, pipHudCanvas));

  // ── 视口层 B：剧院级视频监视器（供「试音」与「剪辑」共用，支持同屏 A/B 对比与实时声纹条）──
  const primaryVideoEl = h('video', { class: 'st-theater-video', playsinline: true, preload: 'auto' });
  const spliceVideoEl = h('video', { class: 'st-theater-video st-splice-source', playsinline: true, preload: 'auto', hidden: true });
  const compareVideoEl = h('video', { class: 'st-theater-video', playsinline: true, preload: 'auto', muted: true, hidden: true });
  const fallbackPosterImg = h('img', { class: 'st-theater-poster', alt: msg('镜头画面参考'), hidden: true });
  const emptyMediaBanner = h('div', { class: 'st-empty-media-card stack', hidden: true });
  const voiceVisCanvas = h('canvas', { width: 560, height: 86, class: 'st-voice-vis-canvas', hidden: true });
  const auditionAudioEl = new Audio();
  const stageSyncVoiceEl = new Audio();

  const theaterVideoRow = h('div', { class: 'st-theater-row' }, primaryVideoEl, spliceVideoEl, compareVideoEl, fallbackPosterImg, emptyMediaBanner);
  const mediaStageLayer = h('div', { class: 'st-media-stage-layer', hidden: true }, theaterVideoRow, voiceVisCanvas);

  // ── 视口层 C：定格画面局部重绘遮罩与运镜画板（供「返修」使用）────────────────
  const maskCanvas = h('canvas', { width: 540, height: 960, class: 'st-mask-canvas' });
  const maskStageLayer = h('div', { class: 'st-mask-stage-layer', hidden: true }, maskCanvas);

  // 底部统一多轨时间轴画布
  const timelineCanvas = h('canvas', { width: 980, height: 186, class: 'st-timeline-canvas' });

  // ── 媒体查询辅助函数 ──────────────────────────────────────────────────
  const videoVersions = () => shotMediaData?.uses?.video?.versions ?? [];
  const voiceVersions = () => shotMediaData?.uses?.voice?.versions ?? [];
  const firstFrameVersions = () => shotMediaData?.uses?.first_frame?.versions ?? [];
  const activeVideoObj = () => {
    const list = videoVersions();
    return list.find(v => v.id === activeVideoId)
      || list.find(v => v.id === shotMediaData?.uses?.video?.accepted)
      || list.at(-1) || null;
  };
  const secondary = id => videoVersions().find(v => v.id === id && v.id !== activeVideoId);
  const secondVideoObj = () => secondary(compareVideoBId);
  const endingVideo = () => secondary(editDraft.spliceEndingMediaId);
  const displayedPoster = () => firstFrameVersions().find(v => v.id === shotMediaData?.uses?.first_frame?.accepted) || firstFrameVersions().at(-1);
  const maskSource = () => activeVideoObj() || displayedPoster();
  const sourceFps = () => Number(filmstripData?.fps || activeVideoObj()?.fps || activeVideoObj()?.inputs?.fps) || 24;
  const activeVoiceObj = () => {
    if (voiceState.previewId === 'original') return null;
    const list = voiceVersions();
    return list.find(v => v.id === voiceState.previewId)
      || list.find(v => v.id === shotMediaData?.uses?.voice?.accepted)
      || list.findLast(v => v.state === 'candidate') || null;
  };
  function resetVoicePreview() {
    ++voiceRequest; ++voiceRender; ++voiceWaveRequest;
    Object.assign(voiceState, defaultVoiceState());
    loadedVoiceId = '';
    voiceWaveData = null;
    auditionSample = null;
    stageSyncVoiceEl.pause();
    stageSyncVoiceEl.removeAttribute('src');
    auditionAudioEl.pause();
    auditionAudioEl.removeAttribute('src');
    primaryVideoEl.muted = false;
    voicePlayBlocked = false;
  }

  function onVoiceDecision(mediaItem, verdict) {
    if (!voiceVersions().some(v => v.id === mediaItem.id)) return;
    if (verdict === 'approve') voiceState.previewId = mediaItem.id;
    else if (verdict === 'clear') voiceState.previewId = 'original';
    else if (verdict === 'reject' && voiceState.previewId === mediaItem.id) voiceState.previewId = '';
    recordDraft('voice');
  }

  function refreshVoicePreview() {
    const id = activeVoiceObj()?.id || '';
    if (loadedVoiceId !== id) {
      const request = ++voiceWaveRequest;
      loadedVoiceId = id;
      voicePlayBlocked = false;
      voiceWaveData = null;
      stageSyncVoiceEl.pause();
      if (id) {
        stageSyncVoiceEl.src = mediaUrl(id);
        decodeMediaWaveform(id).then(wave => {
          if (request !== voiceWaveRequest || !dialog.open || id !== activeVoiceObj()?.id) return;
          voiceWaveData = wave;
          repaintAll();
        });
      } else stageSyncVoiceEl.removeAttribute('src');
    }
    syncVoicePreview(playhead, playing, workspace === 'voice' && activeVideoObj() ? primaryVideoEl.playbackRate : 1);
  }

  function syncVoicePreview(seconds, isPlaying, rate = 1) {
    const useVoice = !!loadedVoiceId && (workspace === 'stage' || workspace === 'voice');
    primaryVideoEl.muted = useVoice && workspace === 'voice';
    if (!isPlaying) voicePlayBlocked = false;
    if (!useVoice) { stageSyncVoiceEl.pause(); return; }
    const audio = stageSyncVoiceEl;
    const t = Math.max(0, Number(seconds) || 0);
    if (Number.isFinite(audio.duration) && t >= audio.duration) { audio.pause(); return; }
    if (!isPlaying) audio.pause();
    if (audio.playbackRate !== rate) audio.playbackRate = rate;
    if (Math.abs(audio.currentTime - t) > (isPlaying && !audio.paused ? 0.09 : 0.01)) {
      try { audio.currentTime = t; } catch {}
    }
    if (!isPlaying || voicePlayBlocked || !audio.paused) return;
    if (!auditionAudioEl.paused) auditionAudioEl.pause();
    const id = loadedVoiceId;
    audio.play().catch(err => {
      if (err.name === 'AbortError' || id !== loadedVoiceId || !dialog.open) return;
      voicePlayBlocked = true;
      toast(msg('配音播放失败，请暂停后再试或切回原声。'));
    });
  }

  function selectVoicePreview(id, fromStart = false) {
    if (id !== 'original' && !voiceVersions().some(v => v.id === id)) return;
    ++voiceRequest; ++voiceRender;
    auditionAudioEl.pause();
    voiceState.auditionProgress = 0;
    auditionSample = null;
    if (fromStart) stopAllPlayback();
    voiceState.previewId = id;
    recordDraft('voice');
    refreshVoicePreview();
    syncChrome();
    if (fromStart) { seekMediaOrStage(0); toggleUnifiedPlay(true); }
    else repaintAll();
  }

  function voiceMonitorControls() {
    const active = activeVoiceObj();
    const accepted = voiceVersions().find(v => v.id === shotMediaData?.uses?.voice?.accepted);
    const candidate = active?.state === 'candidate' ? active : voiceVersions().findLast(v => v.state === 'candidate');
    const monitorButton = (label, id, disabled) => {
      const selected = id === (active?.id || 'original');
      return h('button', { type: 'button', class: 'st-chip-pill' + (selected ? ' active' : ''), 'aria-pressed': String(selected),
        text: label, disabled, onclick: () => selectVoicePreview(id) });
    };
    return h('div', { class: 'st-prop-card stack' },
      h('div', { class: 'row between' },
        h('b', { text: msg('同步对听') }),
        h('button', { type: 'button', class: 'st-mini-btn', text: msg('从头试听'), disabled: !active && !activeVideoObj(),
          onclick: () => selectVoicePreview(active?.id || 'original', true) })),
      h('div', { class: 'st-chip-wrap' },
        monitorButton(msg('原声'), 'original', !activeVideoObj()),
        monitorButton(accepted ? msg`已采纳 v${accepted.number}` : msg('已采纳'), accepted?.id, !accepted),
        monitorButton(candidate ? msg`候选 v${candidate.number}` : msg('候选'), candidate?.id, !candidate)),
      h('span', { class: 'small muted', text: active ? msg`正在对听 v${active.number} · ${active.inputs?.voice || msg('导入配音')}。切换保留播放位置，不更改采纳结果。`
        : activeVideoObj() ? msg('当前对听视频原声，切换不会更改采纳结果。') : msg('暂无视频，可先合成配音试听。') }));
  }

  function voiceAdjustmentControls() {
    const slider = (key, label, min, max, step, unit, fallback) => {
      const current = () => voiceState[key] === '' ? msg('自动') : voiceState[key] + unit;
      const readout = h('output', { class: 'small', text: current() });
      const input = h('input', { type: 'range', min, max, step, 'aria-label': label,
        value: String(voiceState[key] === '' ? fallback : voiceState[key]) });
      input.oninput = () => {
        voiceState[key] = Number(input.value);
        readout.textContent = current();
        recordDraft('voice', pendingDraftInput === input);
        pendingDraftInput = input;
      };
      input.onchange = () => { pendingDraftInput = null; };
      return h('label', { class: 'row between small' }, h('span', { text: label }), input, readout);
    };
    return h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('b', { class: 'small', text: msg('生成参数') }),
        h('button', { type: 'button', class: 'st-mini-btn', text: msg('恢复自动'), onclick: () => {
          Object.assign(voiceState, { speed: '', pauseBeforeMs: '', gainDb: 0 });
          recordDraft('voice'); syncChrome();
        } })),
      slider('speed', msg('语速'), 0.5, 2, 0.01, '×', voiceDirection.speed || 1),
      slider('pauseBeforeMs', msg('起句停顿'), 0, 3000, 10, ' ms', voiceDirection.pauseBeforeMs ?? 120),
      slider('gainDb', msg('音量'), -24, 12, 0.5, ' dB', 0),
      h('span', { class: 'muted small', text: msg('自动值跟随台词情绪，调节后在下一版配音中生效。') }));
  }
  function useSplice() { return workspace === 'edit' && editDraft.spliceEnabled && editDraft.skipPreview && !!endingVideo(); }
  function previewAt(t) {
    const ending = useSplice() && t >= editDraft.spliceCutSeconds;
    return {
      el: ending ? spliceVideoEl : primaryVideoEl,
      seconds: ending ? t - editDraft.spliceCutSeconds + editDraft.spliceEndingStart : t,
      ending
    };
  }
  function showPreviewSource() {
    const ending = useSplice() && endingVideo();
    if (ending && spliceVideoEl.getAttribute('src') !== mediaUrl(ending.id)) {
      spliceVideoEl.src = mediaUrl(ending.id);
      spliceVideoEl.currentTime = Math.max(0, editDraft.spliceEndingStart);
    }
    const next = previewAt(playhead);
    if (workspace === 'edit') {
      next.el.playbackRate = editDraft.speed;
      if (abCompare) compareVideoEl.playbackRate = editDraft.speed;
    }
    const changed = spliceVideoEl.hidden === next.ending;
    spliceVideoEl.hidden = !next.ending;
    primaryVideoEl.hidden = !activeVideoObj() || next.ending;
    if (changed && activeVideoObj()) {
      (next.ending ? primaryVideoEl : spliceVideoEl).pause();
      next.el.currentTime = next.seconds;
      next.el.playbackRate = editDraft.speed;
      if (playing) playOrStop(next.el);
    }
    return next;
  }
  function playOrStop(el) {
    el.play().catch(err => {
      if (err.name !== 'AbortError' && playing && el === previewAt(playhead).el) {
        stopAllPlayback();
        toast(msg('无法播放当前素材，请检查视频格式或重新加载'));
      }
    });
  }
  function useVideoSource(id) {
    stopAllPlayback();
    activeVideoId = id;
    if (id === compareVideoBId) compareVideoBId = null;
    restoreSourceDrafts(id, videoVersions().find(v => v.id !== id));
    return refreshShotMedia();
  }
  const activeMediaDuration = () => {
    if (useSplice() && Number.isFinite(spliceVideoEl.duration) && spliceVideoEl.duration > editDraft.spliceEndingStart)
      return editDraft.spliceCutSeconds + spliceVideoEl.duration - editDraft.spliceEndingStart;
    if (workspace !== 'stage' && Number.isFinite(primaryVideoEl.duration) && primaryVideoEl.duration > 0) return primaryVideoEl.duration;
    if (filmstripData?.duration > 0 && workspace !== 'stage') return filmstripData.duration;
    return Math.max(0.5, Number(stage.duration || shotMeta.duration) || 5);
  };

  async function refreshShotMedia() {
    const request = ++mediaLoad;
    const stale = () => !dialog.open || request !== mediaLoad;
    try {
      const data = await api(`/projects/${projectId}/media/episodes/${episode}/shots/${encodeURIComponent(currentShotId)}`);
      if (stale()) return;
      shotMediaData = data;
    } catch (err) {
      if (stale()) return;
      toast(msg('读取本镜素材失败：') + err.message);
      if (shotMediaData) return;
    }
    const vid = activeVideoObj();
    activeVideoId = vid?.id || null;
    const altVid = videoVersions().find(v => v.id !== activeVideoId);
    if (!secondVideoObj()) compareVideoBId = altVid?.id || null;
    restoreSourceDrafts(vid?.id || displayedPoster()?.id || '', altVid);

    if (vid) {
      const targetSrc = mediaUrl(vid.id);
      if (!primaryVideoEl.src.endsWith(targetSrc)) {
        primaryVideoEl.src = targetSrc;
        primaryVideoEl.currentTime = playhead;
      }
      primaryVideoEl.hidden = false;
      fallbackPosterImg.hidden = true;
      emptyMediaBanner.hidden = true;
      loadMediaFilmstrip(api, projectId, vid.id).then(fs => { if (!stale()) { filmstripData = fs; repaintAll(); } });
      decodeMediaWaveform(vid.id).then(wv => { if (!stale()) { videoWaveData = wv; repaintAll(); } });
    } else {
      primaryVideoEl.pause();
      primaryVideoEl.removeAttribute('src');
      primaryVideoEl.hidden = true;
      filmstripData = null;
      videoWaveData = null;
      const ff = displayedPoster();
      if (ff) {
        fallbackPosterImg.src = mediaUrl(ff.id);
        fallbackPosterImg.hidden = false;
        emptyMediaBanner.hidden = true;
      } else {
        fallbackPosterImg.hidden = true;
        emptyMediaBanner.hidden = false;
        setChildren(emptyMediaBanner,
          h('b', { text: msg`镜头 ${currentSeq} 尚未生成实拍视频` }),
          h('p', { class: 'muted small', text: msg('您可以先切到「舞台」摆好机位导出白模，或点击下方按钮直接让 Agent 生成本镜视频；也可切到「试音」提前试听角色配音。') }),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('← 去 3D 舞台摆机位'), onclick: () => switchWorkspace('stage') }),
            h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('+ 派发 Agent 生成本镜视频'), onclick: () => dispatchShotGeneration('video') }))
        );
      }
    }

    const sec = secondVideoObj();
    if (abCompare && sec && vid) {
      const secSrc = mediaUrl(sec.id);
      if (!compareVideoEl.src.endsWith(secSrc)) compareVideoEl.src = secSrc;
      compareVideoEl.hidden = false;
    } else {
      compareVideoEl.pause();
      compareVideoEl.hidden = true;
    }

    refreshVoicePreview();
    syncMaskCanvasAspect();
    syncChrome();
    repaintAll();
  }

  function syncMaskCanvasAspect() {
    const w = activeVideoObj() ? primaryVideoEl.videoWidth : fallbackPosterImg.naturalWidth;
    const h = activeVideoObj() ? primaryVideoEl.videoHeight : fallbackPosterImg.naturalHeight;
    const dim = w && h ? { width: Math.round(760 * w / Math.max(w, h)), height: Math.round(760 * h / Math.max(w, h)) }
      : resolveOutputSize(stage.aspectRatio || '9:16', 760);
    if (maskCanvas.width !== dim.width || maskCanvas.height !== dim.height) {
      maskCanvas.width = dim.width;
      maskCanvas.height = dim.height;
    }
  }

  async function dispatchShotGeneration(useKind = 'video', repairId = null, noteText = '', repairMaskId = null) {
    try {
      await api(`/projects/${projectId}/media/dispatch`, {
        method: 'POST',
        body: {
          episode,
          shot: currentShotId,
          use: useKind,
          ...(repairId ? { repairMediaId: repairId } : {}),
          ...(repairMaskId ? { repairMaskId } : {}),
          ...(noteText ? { note: noteText } : {}),
          operationId: opId()
        }
      });
      toast(repairId ? msg('已向宿主 Agent 派发局部遮罩返修任务') : msg`已向宿主 Agent 派发本镜${useKind === 'video' ? msg('视频') : msg('首帧')}生成任务`);
      onUpdated?.();
    } catch (err) {
      toast(err.message || String(err));
    }
  }

  // Local edits never approve media, change the script or write a project-wide voice binding.
  const keyFor = (area, media, frame) => studioDraftKey(projectId, episode, currentShotId, area, media, frame);
  const voiceSnapshot = () => {
    const { auditionProgress, auditionPlaying, ...settings } = voiceState;
    return settings;
  };
  function restoreShotDrafts() {
    entries.stage = book.open(keyFor('stage'), stage);
    stage = groundStageScene(book.read(entries.stage));
    dirty = entries.stage.base !== entries.stage.stack[entries.stage.index];
    entries.voice = book.open(keyFor('voice'), voiceSnapshot());
    Object.assign(voiceState, book.read(entries.voice));
    selection = stage.actors?.[0] ? { kind: 'actor', id: stage.actors[0].id } : { kind: 'camera', id: 'main_camera' };
    choreoState.actorId = stage.actors?.[0]?.id || '';
  }
  function maskTime() {
    if (!activeVideoObj()) return 0;
    return Math.round(playhead * 1000000) / 1000000;
  }
  function restoreMaskFrame() {
    const at = maskTime();
    const key = keyFor('mask', activeSource, at);
    if (entries.mask?.key === key) return;
    activeMaskStroke = null;
    entries.mask = book.open(key, { at, prompt: defaultMaskPrompt, strokes: [] });
    Object.assign(maskState, book.read(entries.mask));
    hydrateMaskFrame();
  }
  async function hydrateMaskFrame() {
    const entry = entries.mask;
    const at = maskState.at;
    if (entry.index || entry.stack.length > 1 || !savedFrames.includes(at) || entry.hydrated || entry.loading) return;
    entry.loading = true;
    try {
      const { frame } = await api(`/projects/${projectId}/media/${activeSource}/mask?at=${at}`);
      if (!frame || !dialog.open || entry !== entries.mask || entry.stack.length > 1 || activeMaskStroke) return;
      entry.hydrated = true;
      entry.base = entry.stack[0] = JSON.stringify({ at, strokes: frame.strokes || [], prompt: frame.prompt || '' });
      Object.assign(maskState, book.read(entry)); syncChrome(); repaintAll();
    } catch (err) { if (entry === entries.mask) toast(msg('读取本帧笔迹失败：') + err.message); }
    finally { entry.loading = false; }
  }
  const maskTracker = createMaskTracker({
    h, toast, api, projectId,
    current: () => ({
      id: activeSource, at: maskState.at, prompt: maskState.prompt, strokes: maskState.strokes,
      video: !!activeVideoObj(), ready: !playing && !activeMaskStroke && !maskSaving && maskFrameReady(),
      active: dialog.open && workspace === 'mask', duration: activeMediaDuration(),
      marked: () => [...savedFrames, ...book.frames(keyFor('mask', activeSource, 0).slice(0, -2))]
    }),
    refresh: () => { if (dialog.open && workspace === 'mask') { syncChrome(); repaintAll(); } },
    jump: at => { stopAllPlayback(); seekMediaOrStage(at); },
    encode: strokes => exportBinaryInpaintMaskBase64(maskCanvas.width, maskCanvas.height, strokes),
    syncSaved: (frames,prompt) => {
      ++maskListRequest;
      for (const { at, strokes } of frames) {
        if (!savedFrames.includes(at)) savedFrames.push(at);
        const entry = book.open(keyFor('mask',activeSource,at), { at, strokes:[], prompt:defaultMaskPrompt });
        if (entry.stack.length === 1) {
          entry.hydrated = true;
          entry.base = entry.stack[0] = JSON.stringify({ at, strokes, prompt });
          if (entry === entries.mask) Object.assign(maskState, book.read(entry));
        }
      }
    },
    skipLocal: ({start,end}) => {
      const duration = activeMediaDuration();
      if (end-start < 0.05 || end-start > duration-0.15 || start < editDraft.headCut ||
        end > duration-editDraft.tailCut || editDraft.cutRanges.some(c => start < c.end && end > c.start) ||
        (editDraft.spliceEnabled && end > editDraft.spliceCutSeconds))
        return toast(msg('请缩短区间，避开已裁切或拼镜的片段，并保留可播放内容'));
      editDraft.cutRanges.push({start,end});
      editDraft.skipPreview = true; recordDraft('edit');
      switchWorkspace('edit'); seekMediaOrStage(Math.max(0,start-0.6));
      toast(msg('已加入剪辑草稿，可试播或撤销，原视频保持不变'));
    }
  });
  function maskFrameList() {
    const prefix = keyFor('mask', activeSource, 0).slice(0, -2);
    const times = [...new Set([...book.frames(prefix), ...savedFrames])].sort((a, b) => a-b);
    if (!times.length) return null;
    return h('div', { class: 'st-chip-wrap st-mask-frame-list' }, h('b', { class: 'small', text: msg('已标注帧') }),
      times.map(t => h('button', { type: 'button', class: 'st-chip-pill' + (maskState.at === t ? ' active' : ''),
        text: t.toFixed(3) + 's', onclick: () => seekMediaOrStage(t) })));
  }
  async function readMaskList() {
    const ticket = ++maskListRequest;
    if (!activeSource || workspace !== 'mask') return;
    try {
      const { frames, tracks = [] } = await api(`/projects/${projectId}/media/${activeSource}/mask`);
      if (ticket !== maskListRequest || !dialog.open || !Array.isArray(frames)) return;
      savedFrames = frames; maskTracker.setTracks(tracks);
      hydrateMaskFrame();
      if (workspace === 'mask') renderInspectorContent();
    } catch (err) { if (ticket === maskListRequest && workspace === 'mask') toast(msg('读取已标注帧失败：') + err.message); }
  }
  function restoreSourceDrafts(source, altVid) {
    if (loadedShot === currentShotId && activeSource === source) return;
    activeSource = source;
    savedFrames = []; ++maskListRequest; maskTracker.reset();
    loadedShot = currentShotId;
    entries.edit = book.open(keyFor('edit', source), { ...editDefaults, spliceEndingMediaId: altVid?.id || '' });
    Object.assign(editDraft, book.read(entries.edit));
    filmstripData = videoWaveData = null;
    restoreMaskFrame(); readMaskList();
  }
  function updateDraftButtons() {
    const e = entries[workspace];
    const failed = book.failed();
    saveStateSpan.textContent = failed ? msg('未保存 · 重试') : e && e.stack[e.index] !== e.base ? msg('草稿已存') : msg('无修改');
    saveStateSpan.title = failed ? msg('本机存储失败，点击重试') : msg('草稿仅保存在当前浏览器。回写或采纳后才应用到作品');
    saveStateSpan.classList.toggle('dirty', failed);
    undoBtn.disabled = !e || e.index === 0;
    redoBtn.disabled = !e || e.index === e.stack.length - 1;
  }
  function recordDraft(area, merge = false) {
    const e = entries[area];
    if (!e) return;
    const data = area === 'stage' ? stage : area === 'voice' ? voiceSnapshot() :
      area === 'edit' ? editDraft : { at: maskState.at, strokes: maskState.strokes, prompt: maskState.prompt };
    book.record(e, data, merge);
    updateDraftButtons();
  }
  function pushHistory() {
    stage = groundStageScene(stage);
    dirty = true;
    recordDraft('stage');
    syncChrome();
  }
  function restoreHistory(delta) {
    if (workspace === 'mask' && maskTracker.pending()) return toast(msg('请先保存或取消跟踪预览'));
    const entry = entries[workspace];
    if (!entry) return;
    const snapshot = book.move(entry, delta);
    if (!snapshot) return;
    stopAllPlayback();
    if (workspace === 'stage') { stage = groundStageScene(snapshot); dirty = true; }
    else if (workspace === 'mask') Object.assign(maskState, snapshot);
    else if (workspace === 'voice') { Object.assign(voiceState, snapshot); refreshVoicePreview(); }
    else Object.assign(editDraft, snapshot);
    syncChrome(); repaintAll();
  }
  const undo = () => restoreHistory(-1);
  const redo = () => restoreHistory(1);
  function committedStage(entry, saved) {
    entry.base = saved;
    book.write(entry);
    if (entry === entries.stage) dirty = saved !== JSON.stringify(stage);
    syncChrome();
  }
  function canLeave() {
    return book.retry() || window.confirm(msg('草稿未能保存到本机。现在关闭将丢失未保存的修改，仍要关闭吗？'));
  }

  function nextMarkerLabel() {
    const used = new Set((stage.markers || []).map(m => m.label));
    for (let code = 65; code <= 90; code++) { const ch = String.fromCharCode(code); if (!used.has(ch)) return ch; }
    return `P${(stage.markers?.length || 0) + 1}`;
  }

  function computeDepthBounds() {
    const dur = Math.max(0.5, Number(stage.duration) || 5);
    const c0 = evaluateStageCameraAt(stage, 0).position, c1 = evaluateStageCameraAt(stage, dur).position;
    const objPts = (stage.actors || []).flatMap(a => [evaluateActorSkeletonAt(a, 0, dur).position, evaluateActorSkeletonAt(a, dur, dur).position]);
    return resolveFixedDepthRange({ cameraPositions: [c0, c1], objectPositions: objPts });
  }

  function captureHighResFramePngBase64(mode = 'clay', atSec = playhead) {
    const outDim = resolveOutputSize(stage.aspectRatio || '9:16', 720);
    const off = document.createElement('canvas');
    off.width = outDim.width; off.height = outDim.height;
    renderStageToCanvas({ canvas: off, pipeline: initWebGLPipeline(off), stageScene: stage, viewMode: 'camera', orbitState, playhead: atSec, renderMode: mode, depthRange: computeDepthBounds() });
    return off.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  }

  // ── 顶栏三组悬浮胶囊（左上跨镜切换+撤销，居中四合一工作区切换，右上上下文主动作） ──
  const saveStateSpan = h('button', { type: 'button', class: 'st-save-status', text: msg('无修改'), onclick: () => {
    if (book.failed()) { toast(book.retry() ? msg('草稿已重新保存') : msg('存储空间不足，草稿仍在当前窗口，请勿关闭')); updateDraftButtons(); }
    else toast(msg('草稿保存在当前浏览器，回写或采纳后才应用到作品'));
  } });
  const undoBtn = h('button', { type: 'button', class: 'st-icon-btn', title: msg('撤销 (Cmd/Ctrl+Z)'), onclick: undo }, icon('undo'));
  const redoBtn = h('button', { type: 'button', class: 'st-icon-btn', title: msg('重做'), onclick: redo }, icon('redo'));

  const shotChoices = episodeShots.length ? episodeShots : [{ seq: currentSeq, id: currentShotId, scene: stage.sceneName || '' }];
  const topShotSelect = h('select', { class: 'st-shot-select', title: msg('无缝切换本集镜头') },
    shotChoices.map(s => h('option', { value: String(s.seq), selected: Number(s.seq) === currentSeq, text: msg`镜头 ${s.seq}${s.scene ? ' · ' + s.scene : ''}` })));
  const timelineShotSelect = h('select', { class: 'st-tl-shot-select' },
    shotChoices.map(s => h('option', { value: String(s.seq), selected: Number(s.seq) === currentSeq, text: msg`${s.seq}. 镜头 ${s.seq}${s.scene ? ' · ' + s.scene : ''}` })));

  async function switchEpisodeShot(targetSeq) {
    const nextSeq = Number(targetSeq);
    if (!nextSeq) return;
    if (nextSeq === currentSeq) { ++shotLoad; topShotSelect.value = timelineShotSelect.value = String(currentSeq); return; }
    stopAllPlayback();
    const ticket = ++shotLoad;
    try {
      const info = await api(`/projects/${projectId}/episodes/${episode}/shots/${nextSeq}/stage`);
      if (ticket !== shotLoad || !dialog.open) return;
      ++mediaLoad;
      stopAllPlayback();
      currentSeq = nextSeq;
      currentShotId = info.shotId || `s${String(nextSeq).padStart(3, '0')}`;
      stage = groundStageScene(structuredClone(info.stage));
      shotMeta = info.shotMeta || { seq: currentSeq, id: currentShotId, scene: stage.sceneName || '', duration: stage.duration || 5, speaker: '', line: '', characters: [] };
      voiceCast = { ...(info.voiceCast || {}) };
      voiceDirection = info.voiceDirection || { emotion: 'neutral', cleanLine: shotMeta.line || '', speed: 1, pauseBeforeMs: 0 };
      postLipSync = info.postLipSync || { needed: false, reason: '' };
      autoFoleyCues = info.autoFoleyCues || [];
      resetVoicePreview();
      playhead = 0; pinCandidate = null;
      activeVideoId = compareVideoBId = null;
      shotMediaData = null;
      abCompare = false;
      tlDragMode = null;
      activeMaskStroke = null;
      Object.assign(editDraft, structuredClone(editDefaults));
      Object.assign(maskState, { strokes: [], prompt: defaultMaskPrompt, at: 0 });
      entries.edit = entries.mask = null;
      restoreShotDrafts();
      topShotSelect.value = String(currentSeq);
      timelineShotSelect.value = String(currentSeq);
      await refreshShotMedia();
      if (ticket === shotLoad) {
        onShotChange?.(currentSeq);
        if (!embedded) toast(msg`已切换至第 ${currentSeq} 镜`);
      }
    } catch (err) {
      if (ticket !== shotLoad) return;
      topShotSelect.value = timelineShotSelect.value = String(currentSeq);
      toast(err.message || String(err));
    }
  }
  topShotSelect.onchange = () => switchEpisodeShot(topShotSelect.value);
  timelineShotSelect.onchange = () => switchEpisodeShot(timelineShotSelect.value);

  function stopAllPlayback() {
    playing = false;
    cancelAnimationFrame(rafId);
    try { primaryVideoEl.pause(); spliceVideoEl.pause(); compareVideoEl.pause(); auditionAudioEl.pause(); stageSyncVoiceEl.pause(); } catch {}
    playToggleBtn.textContent = '▶';
    if (dialog.open && workspace !== 'stage') renderBottomDockAndTimelineBar();
    syncVoicePreview(playhead, false);
  }
  const close = () => { if (canLeave()) { stopAllPlayback(); dialog.close(); } };

  const mobileInspector = h('button', { class: 'st-mobile-inspector', type: 'button', text: msg('属性'),
    onclick: () => { showInspector = !showInspector; syncChrome(); repaintAll(); } });
  const topLeftPill = h('div', { class: 'st-pill st-top-left' },
    embedded ? null : h('button', { type: 'button', class: 'st-icon-btn', title: msg('关闭导演工作站'), text: '×', onclick: close }),
    embedded ? null : topShotSelect,
    embedded ? null : h('span', { class: 'st-divider' }),
    undoBtn, redoBtn, saveStateSpan, mobileInspector);

  const weatherChipBtn = h('button', { type: 'button', class: 'st-chip-btn', onclick: () => {
    switchWorkspace('stage'); leftCategory = 'weather'; rightTab = 'world'; showInspector = true; syncChrome();
  } });

  const wsTabButtons = new Map();
  function switchWorkspace(nextWs) {
    if (workspace === nextWs) return;
    stopAllPlayback();
    const prior = previewAt(playhead);
    rightTab = 'world';
    workspace = nextWs;
    if (smallScreen.matches) showInspector = false;
    if (workspace === 'mask' && prior.ending) {
      playhead = prior.seconds;
      useVideoSource(endingVideo().id);
    }
    if (workspace === 'mask') { restoreMaskFrame(); readMaskList(); }
    if (workspace !== 'edit') primaryVideoEl.playbackRate = 1;
    syncVoicePreview(playhead, false);
    if (workspace !== 'stage' && activeVideoObj() && primaryVideoEl.readyState >= 2) {
      try { primaryVideoEl.currentTime = playhead; } catch {}
    }
    syncChrome();
    repaintAll();
    onWorkspaceChange?.(workspace);
  }

  const wsTabsBar = h('div', { class: 'st-seg-group' },
    ...[
      ['stage', msg('舞台 · 走位')],
      ['voice', msg('试音 · 配音')],
      ['edit', msg('剪辑 · 精修')],
      ['mask', msg('返修 · 遮罩')]
    ].map(([k, lbl]) => {
      const b = h('button', { type: 'button', class: 'st-seg-btn', text: lbl, onclick: () => switchWorkspace(k) });
      wsTabButtons.set(k, b);
      return b;
    }));

  const topCenterPill = h('div', { class: 'st-pill st-top-center' }, weatherChipBtn, h('span', { class: 'st-divider' }), wsTabsBar);
  const topRightPill = h('div', { class: 'st-pill st-top-right' });
  const reviewFloatingToast = h('div', { class: 'st-review-popover', hidden: true });
  let lastReviewedStage = null;
  const leftDock = h('aside', { class: 'st-left-rail' });
  const pinPopover = h('div', { class: 'st-pin-popover', hidden: true });
  const bottomActionDock = h('div', { class: 'st-bottom-dock' });

  // ── 试音与剪辑核心动作 ─────────────────────────────────────────────────
  async function runCharacterAudition(action = 'listen') {
    const bindToCast = action === 'bind';
    const attachAsSample = action === 'sample';
    if ((bindToCast || attachAsSample) && bindingInProgress) return;
    if (bindToCast || attachAsSample) bindingInProgress = true;
    const request = ++voiceRequest;
    const shotId = currentShotId;
    const charName = voiceState.character || msg('主角');
    const presetId = voiceState.presetId;
    stopAllPlayback();
    try {
      const res = await api(`/projects/${projectId}/assets/${encodeURIComponent(charName)}/voice-audition`, {
        method: 'POST',
        body: { presetId, sampleText: voiceState.auditionText.trim(), bindToCast, attachAsSample }
      });
      if (!dialog.open || currentShotId !== shotId) return;
      if (res.boundToVoiceCast) voiceCast[charName] = res.voice;
      if (bindToCast || attachAsSample) {
        onUpdated?.(res);
        syncChrome();
        toast(bindToCast ? msg`已为「${charName}」绑定 ${res.voice}` : msg`已保存「${charName}」的声音样本候选`);
        return;
      }
      if (request !== voiceRequest || workspace !== 'voice' || charName !== voiceState.character || presetId !== voiceState.presetId || playing) return;
      auditionSample = { speaker: charName, line: res.sampleText };
      voiceState.auditionProgress = 0;
      auditionAudioEl.src = res.dataUrl;
      await auditionAudioEl.play();
      toast(msg`试听「${charName}」· ${res.voice}，角色绑定未改变`);
    } catch (err) {
      if (dialog.open && currentShotId === shotId && request === voiceRequest && err.name !== 'AbortError') toast(err.message || String(err));
    } finally {
      if (bindToCast || attachAsSample) bindingInProgress = false;
    }
  }

  async function synthesizeShotDialogueVoice() {
    const line = voiceState.dialogueText.trim() || shotMeta.line?.trim();
    if (!line) return toast(msg('请先输入本镜要朗读的台词内容'));
    const shotId = currentShotId;
    const request = ++voiceRender;
    const valid = () => dialog.open && currentShotId === shotId && request === voiceRender;
    ++voiceRequest;
    stopAllPlayback();
    try {
      toast(msg('正在按情绪韵律合成配音候选…'));
      const res = await api(`/projects/${projectId}/voice`, {
        method: 'POST',
        body: { episode, shot: shotId, text: line, force: true, operationId: opId(),
          ...(voiceState.speed !== '' && { speed: Number(voiceState.speed) }),
          ...(voiceState.pauseBeforeMs !== '' && { pauseBeforeMs: Number(voiceState.pauseBeforeMs) }),
          gainDb: Number(voiceState.gainDb) }
      });
      if (!valid()) return;
      if (!res.media?.id) throw new Error(msg('未获得配音版本，请重新加载音轨。'));
      await refreshShotMedia();
      if (!valid()) return;
      const vox = voiceVersions().find(v => v.id === res.media.id);
      if (!vox) throw new Error(msg('配音已生成，音轨列表尚未更新，请重新打开本镜。'));
      if (workspace === 'voice') selectVoicePreview(vox.id, true);
      toast(msg`${res.duplicate ? msg('已找到相同') : msg('已生成')}配音 v${vox.number}${res.warning ? ' · ' + res.warning : ''}`);
      onUpdated?.(res);
    } catch (err) { if (valid()) toast(err.message || String(err)); }
  }

  async function decideMediaItem(mediaItem, verdict, note = '') {
    if (!mediaItem?.id) return;
    const decisionShot = currentShotId;
    try {
      await api(`/projects/${projectId}/media/${mediaItem.id}/decide`, {
        method: 'POST',
        body: { verdict, ...(note ? { note } : {}), ...(verdict === 'clear' || mediaItem.state === 'accepted' ? { expectedCurrent: mediaItem.id } : {}), operationId: opId() }
      });
      if (!dialog.open || currentShotId !== decisionShot) return;
      onVoiceDecision(mediaItem, verdict);
      toast(verdict === 'approve' ? msg`已采纳第 ${mediaItem.number} 版` : verdict === 'clear' ? msg('已恢复原声') : msg`已退回第 ${mediaItem.number} 版`);
      await refreshShotMedia();
      onUpdated?.();
    } catch (err) { toast(err.message || String(err)); }
  }

  async function runAutoTrimDetect() {
    const vid = activeVideoObj();
    if (!vid) return toast(msg('当前没有可检测的视频版本'));
    try {
      toast(msg('正在用 FFmpeg 检测首尾黑帧、冻帧与色差漂移…'));
      const insp = await api(`/projects/${projectId}/review`, { method: 'POST', body: { mediaId: vid.id } });
      if (vid.id !== activeVideoId || !dialog.open) return;
      const sug = insp?.suggestedLocalRepair;
      if (!sug || (!sug.headCut && !sug.tailCut && !sug.colorAnchor)) {
        return toast(msg('首尾画面干净连贯，未检出需要裁切的黑帧或冻帧'));
      }
      if (sug.headCut) editDraft.headCut = Number(sug.headCut);
      if (sug.tailCut) editDraft.tailCut = Number(sug.tailCut);
      if (sug.colorAnchor) editDraft.colorAnchor = true;
      syncChrome();
      repaintAll();
      toast(msg`已自动填入微创修补建议（去头 ${editDraft.headCut}s · 去尾 ${editDraft.tailCut}s${editDraft.colorAnchor ? msg(' · 尾端拉色') : ''}）`);
    } catch (err) { toast(err.message || String(err)); }
  }

  async function exportEditedVideoVersion() {
    const vid = activeVideoObj();
    if (!vid) return toast(msg('本镜尚无视频可剪辑'));
    if (exportPending) return;
    const context = entries.edit;
    const sourceState = JSON.stringify(editDraft);
    try {
      const operations = editRequest(editDraft, endingVideo());
      if (!Object.keys(operations).length) return toast(msg('请先设置裁切、删段、拼镜、变速或调色'));
      exportPending = true;
      stopAllPlayback();
      toast(operations.spliceTakes ? msg`正在拼接 v${vid.number} 和 v${endingVideo().number} 并应用剪辑参数…` : msg('正在生成剪辑候选…'));
      const res = await api(`/projects/${projectId}/media/${vid.id}/repair-local`, {
        method: 'POST', body: { ...operations, keepCandidate: true, operationId: opId() }
      });
      if (dialog.open && context === entries.edit && sourceState === JSON.stringify(editDraft)) {
        if (res.media?.id) { playhead = 0; await useVideoSource(res.media.id); }
        else await refreshShotMedia();
        toast(msg`已生成第 ${res.media?.number ?? msg('新')} 版候选，原版和草稿已保留`);
      }
      onUpdated?.(res);
    } catch (err) { toast(err.message || String(err)); }
    finally { exportPending = false; }
  }

  async function saveMaskAndOptionallyDispatch(dispatchToAgent = false) {
    const targetMedia = maskSource();
    if (maskSaving) return;
    if (maskTracker.pending()) return toast(msg('请先保存或取消跟踪预览'));
    const track = maskTracker.currentTrack();
    const context = entries.mask;
    const mark = maskState.at, prompt = maskState.prompt.trim();
    if (!targetMedia) return toast(msg('请先生成至少一版视频或首帧，再使用局部遮罩返修'));
    if (!maskState.strokes.length) return toast(msg('请先在画面上涂抹需要局部重绘的区域或绘制运镜箭头'));
    try {
      if (!maskFrameReady()) return toast(msg('底片还在定位，请等画面载入后再保存'));
      maskSaving = true;
      const hasInpaint = maskState.strokes.some(s => s.kind === 'inpaint' || s.kind === 'note_box');
      const maskBase64 = hasInpaint ? exportBinaryInpaintMaskBase64(maskCanvas.width, maskCanvas.height, maskState.strokes) : null;
      const overlayBase64 = maskCanvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
      const vectors = compileRepairStrokesToVectors(maskState.strokes);
      const { repairMaskId } = await api(`/projects/${projectId}/media/${targetMedia.id}/mask`, {
        method: 'POST',
        body: {
          mode: hasInpaint ? 'inpaint_mask' : 'motion_vector',
          ...(maskBase64 ? { maskBase64 } : {}),
          overlayBase64,
          ...(vectors.cameraVectors.length || vectors.subjectVectors.length ? { motionVectors: vectors } : {}),
          trackId: track?.id, snapshot: dispatchToAgent, at: mark, strokes: structuredClone(maskState.strokes), prompt
        }
      });
      if (context !== entries.mask || !dialog.open || workspace !== 'mask') {
        if (dialog.open) toast(msg('已保存原帧标注。底片或位置已切换，未派发返修'));
        return;
      }
      if (!savedFrames.includes(mark)) savedFrames.push(mark);
      syncChrome();
      toast(msg`已保存 v${targetMedia.number} · ${mark.toFixed(3)}s 标注`);
      if (dispatchToAgent) {
        const versions = targetMedia.kind === 'image' ? firstFrameVersions() : videoVersions();
        if (versions.at(-1)?.id !== targetMedia.id || !['candidate','rejected'].includes(targetMedia.state))
          return toast(msg('标注已保存。仅最新待审或退回版可派发返修，请切换底片'));
        if (targetMedia.state === 'candidate') {
          const text = (prompt || msg('按当前帧的画面标注返修')).slice(0, 600);
          const notes = shotMediaData.notes ||= [];
          if (!notes.some(n => n.mediaId === targetMedia.id && !n.resolved && n.at === mark && n.text === text)) {
            const result = await api(`/projects/${projectId}/media/${targetMedia.id}/notes`, {
              method: 'POST', body: { at: mark, text }
            });
            if (result.note) notes.push(result.note);
          }
          if (context !== entries.mask || !dialog.open || workspace !== 'mask') return;
        }
        await dispatchShotGeneration(targetMedia.kind === 'image' ? 'first_frame' : 'video', targetMedia.id, msg`源帧 ${mark}s · ${track ? msg('仅区间 ') + track.start + '–' + track.end + 's · ' : ''}${prompt}`, repairMaskId);
      } else onUpdated?.();
    } catch (err) { toast(err.message || String(err)); }
    finally { maskSaving = false; }
  }

  // ── 统一播放引擎（自动适配 3D 舞台预演+同步配音 / 剪辑跳删试播 / 试音联播） ───
  const playToggleBtn = h('button', { type: 'button', class: 'st-tl-play-btn', text: '▶' });
  const timeReadout = h('span', { class: 'st-tl-time', text: '0.00s / 5.00s · 24fps' });

  function seekMediaOrStage(targetSec) {
    playhead = clamp(Number(targetSec) || 0, 0, activeMediaDuration());
    if (workspace !== 'stage' && activeVideoObj()) {
      const { el, seconds } = showPreviewSource();
      try { el.currentTime = seconds; } catch {}
      if (abCompare && !compareVideoEl.hidden) { try { compareVideoEl.currentTime = playhead; } catch {} }
    }
    if (workspace === 'mask') { restoreMaskFrame(); syncChrome(); }
    syncVoicePreview(playhead, playing, workspace === 'edit' ? editDraft.speed : 1);
    repaintAll();
  }

  function toggleUnifiedPlay(forcePlay = null) {
    if (workspace === 'mask') return toast(msg('返修已定格，请用逐帧键或时间轴定位'));
    if (!(forcePlay ?? !playing)) { stopAllPlayback(); repaintAll(); return; }
    stopAllPlayback();
    const hasVideo = workspace !== 'stage' && activeVideoObj();
    const edit = workspace === 'edit';
    const skip = edit && editDraft.skipPreview;
    const end = activeMediaDuration() - (skip ? editDraft.tailCut : 0);
    if (skip && (end <= editDraft.headCut || (editDraft.spliceEnabled && !endingVideo())))
      return toast(msg('请检查入出点和后段素材'));
    if (playhead >= end - 0.005 || (skip && playhead < editDraft.headCut)) seekMediaOrStage(skip ? editDraft.headCut : 0);
    playing = true;
    playToggleBtn.textContent = '⏸';
    if (workspace !== 'stage') renderBottomDockAndTimelineBar();
    const rate = edit ? editDraft.speed : 1;
    if (hasVideo) {
      const { el, seconds } = showPreviewSource();
      el.playbackRate = rate;
      if (Math.abs(el.currentTime - seconds) > 0.005) el.currentTime = seconds;
      playOrStop(el);
      if (abCompare && !compareVideoEl.hidden) {
        compareVideoEl.playbackRate = rate;
        compareVideoEl.currentTime = playhead;
        compareVideoEl.play().catch(() => {});
      }
    }
    syncVoicePreview(playhead, true, rate);
    let lastTs = performance.now();
    const tick = ts => {
      if (!playing) return;
      const prev = previewAt(playhead);
      const now = hasVideo ? prev.el.currentTime + (prev.ending ? editDraft.spliceCutSeconds - editDraft.spliceEndingStart : 0)
        : playhead + (ts - lastTs) / 1000;
      lastTs = ts;
      const limit = activeMediaDuration() - (skip ? editDraft.tailCut : 0);
      if (now >= limit || (hasVideo && prev.el.ended && prev.ending === previewAt(now).ending)) {
        if (workspace === 'stage') seekMediaOrStage(0);
        else { stopAllPlayback(); seekMediaOrStage(limit); return; }
      } else {
        const cut = skip && editDraft.cutRanges.find(c => now >= c.start && now < c.end - 0.0001);
        if (cut) seekMediaOrStage(Math.min(cut.end, limit));
        else if (hasVideo && prev.ending !== previewAt(now).ending) seekMediaOrStage(now);
        else playhead = now;
        if (hasVideo && abCompare && Math.abs(compareVideoEl.currentTime - playhead) > 0.12 && !compareVideoEl.ended)
          compareVideoEl.currentTime = playhead;
        syncVoicePreview(playhead, true, rate);
        repaintAll();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }
  playToggleBtn.onclick = () => toggleUnifiedPlay();

  auditionAudioEl.addEventListener('timeupdate', () => {
    const d = auditionAudioEl.duration || 1;
    voiceState.auditionProgress = clamp(auditionAudioEl.currentTime / d, 0, 1);
    if (workspace === 'voice') repaintAll();
  });
  auditionAudioEl.addEventListener('pause', () => { voiceState.auditionProgress = 0; if (dialog.open && workspace === 'voice') repaintAll(); });

  // ── 底部多轨时间轴抽屉（3D 轨道与视频帧条/波形轨道无缝切换，支持黄柄入出点直接拖拽）──
  const tlRightTools = h('div', { class: 'row' });
  const timelineDrawer = h('section', { class: 'st-timeline-drawer' },
    h('div', { class: 'st-timeline-bar' },
      h('div', { class: 'row' }, playToggleBtn, timeReadout, timelineShotSelect),
      tlRightTools),
    h('div', { class: 'st-timeline-scroll' }, timelineCanvas));

  let tlDragMode = null; // 'scrub' | 'in' | 'out' | 'splice'
  timelineCanvas.addEventListener('pointerdown', e => {
    timelineCanvas.setPointerCapture?.(e.pointerId);
    const rect = timelineCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (playing) stopAllPlayback();

    if (workspace === 'stage' && lastStageTlMeta) {
      const { rows, labelColW, trackW, headerH, rowH, dur } = lastStageTlMeta;
      if (y > headerH) {
        const hit = rows[Math.floor((y - headerH) / rowH)];
        if (hit && ['actor', 'prop', 'camera'].includes(hit.kind)) { selection = { kind: hit.kind, id: hit.id }; syncChrome(); }
        if (hit?.kind === 'cut') { selection = { kind: 'camera', id: 'main_camera' }; rightTab = 'lens'; showInspector = true; }
        const k = hit?.frames?.find(f => Math.abs(x - labelColW - trackW * f.time / dur) <= 7);
        if (k) {
          tlDragMode = { kind: 'key', frames: hit.frames, start: k.time, current: k.time };
          seekMediaOrStage(k.time); syncChrome(); return;
        }
      }
      tlDragMode = 'scrub';
      if (x >= labelColW - 8) seekMediaOrStage(((x - labelColW) / Math.max(1, trackW)) * dur);
      else repaintAll();
      return;
    }

    if (lastMediaTlMeta) {
      const { labelColW, trackW, dur, handles } = lastMediaTlMeta;
      const near = (hd, pad = 10) => hd && Math.abs(x - hd.x) <= pad && y >= hd.yTop && y <= hd.yBot;
      if (workspace === 'edit' && near(handles?.inHandle)) tlDragMode = 'in';
      else if (workspace === 'edit' && near(handles?.outHandle)) tlDragMode = 'out';
      else if (workspace === 'edit' && near(handles?.spliceHandle)) tlDragMode = 'splice';
      else {
        tlDragMode = 'scrub';
        if (x >= labelColW - 8) seekMediaOrStage(((x - labelColW) / Math.max(1, trackW)) * dur);
      }
    }
  });
  timelineCanvas.addEventListener('pointermove', e => {
    if (!tlDragMode) return;
    const rect = timelineCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const meta = workspace === 'stage' ? lastStageTlMeta : lastMediaTlMeta;
    if (!meta) return;
    const sec = clamp(((x - meta.labelColW) / Math.max(1, meta.trackW)) * meta.dur, 0, meta.dur);
    if (workspace === 'stage' && tlDragMode.kind === 'key') {
      if (retimeStageKeyframe(tlDragMode.frames, tlDragMode.current, sec, meta.dur)) {
        tlDragMode.current = stageKeyTime(sec, meta.dur);
        seekMediaOrStage(tlDragMode.current);
      }
      return;
    }
    if (tlDragMode === 'in') {
      editDraft.headCut = round2(clamp(sec, 0, Math.max(0, meta.dur - editDraft.tailCut - 0.25)));
      seekMediaOrStage(editDraft.headCut);
      syncChrome();
    } else if (tlDragMode === 'out') {
      const outPos = clamp(sec, editDraft.headCut + 0.25, meta.dur);
      editDraft.tailCut = round2(Math.max(0, meta.dur - outPos));
      seekMediaOrStage(outPos);
      syncChrome();
    } else if (tlDragMode === 'splice') {
      editDraft.spliceCutSeconds = round2(clamp(sec, 0.2, meta.dur - 0.2));
      editDraft.spliceEndingStart = editDraft.spliceCutSeconds;
      syncChrome();
      repaintAll();
    } else {
      seekMediaOrStage(sec);
    }
  });
  function endTimelineDrag() {
    if (workspace === 'stage') {
      if (tlDragMode?.kind === 'key' && tlDragMode.start !== tlDragMode.current) pushHistory();
      else syncChrome();
    }
    if (['in','out','splice'].includes(tlDragMode)) recordDraft('edit');
    tlDragMode = null;
  }
  timelineCanvas.addEventListener('pointerup', endTimelineDrag);
  timelineCanvas.addEventListener('pointercancel', endTimelineDrag);

  // ── 地面空间标记点浮卡 ────────────────────────────────────────────────
  function rebuildPinPopover() {
    if (!pinCandidate || workspace !== 'stage') { pinPopover.hidden = true; return; }
    pinPopover.hidden = false;
    const [gx, , gz] = pinCandidate;
    const nextLbl = nextMarkerLabel();
    const activeActor = (stage.actors || []).find(a => selection?.kind === 'actor' && a.id === selection.id) || stage.actors?.[0] || null;
    const existingLabels = (stage.markers || []).map(m => m.label).join('、');

    setChildren(pinPopover,
      h('div', { class: 'row between st-pin-head' },
        h('b', { class: 'st-pin-coord', text: `📍 X ${gx.toFixed(2)} · Z ${gz.toFixed(2)}` }),
        h('button', { type: 'button', class: 'st-icon-btn', text: '×', onclick: () => { pinCandidate = null; rebuildPinPopover(); repaintAll(); } })),
      h('button', { type: 'button', class: 'st-pin-row', onclick: () => {
        stage.markers ??= [];
        const colors = ['#ef4444', '#f97316', '#eab308', '#10b981', '#8b5cf6'];
        const added = { id: nextLbl, label: nextLbl, color: colors[stage.markers.length % colors.length], position: [gx, 0, gz] };
        stage.markers.push(added);
        selection = { kind: 'marker', id: added.id };
        pinCandidate = null; pushHistory(); rebuildPinPopover(); repaintAll();
        toast(msg`已标记为点 ${nextLbl}`);
      } }, h('span', { class: 'st-pin-badge', text: nextLbl }), h('span', { text: msg`标记为点 ${nextLbl}` }), h('span', { class: 'muted small st-pin-hint', text: msg('可说「从 A 到 B」') })),
      h('button', { type: 'button', class: 'st-pin-row', onclick: async () => {
        const snippet = `@舞台点(X=${gx.toFixed(2)}, Z=${gz.toFixed(2)})`;
        if (await copyText(snippet)) toast(msg`已复制坐标：${snippet}`);
      } }, h('span', { text: msg('📋 复制坐标') })),
      h('button', { type: 'button', class: 'st-pin-row', onclick: () => {
        editTransform(currentCamera(), 'camera', { position: [gx, evaluateStageCameraAt(stage, playhead).position[1], gz] });
        selection = { kind: 'camera', id: 'main_camera' };
        pinCandidate = null; pushHistory(); rebuildPinPopover(); repaintAll();
      } }, h('span', { text: msg`→ 把「${currentCamera()?.name || msg('主摄影机')}」放到这里` })),
      activeActor ? h('div', { class: 'st-pin-actor-actions' },
        h('div', { class: 'small muted', text: msg`让「${activeActor.name}」移动到这里：` }),
        h('div', { class: 'row' },
          [['walk', msg('步行')], ['run', msg('跑步')], ['sword_fly', msg('轻功')]].map(([gaitKey, lbl]) =>
            h('button', { type: 'button', class: 'st-chip-pill', text: lbl, onclick: () => {
              stage = applyMarkerChoreography(stage, { actorId: activeActor.id, fromPoint: activeActor.position, toPoint: [gx, 0, gz], gait: gaitKey, moveSeconds: Math.min(3.2, Number(stage.duration) || 5), cameraMode: 'follow' });
              pinCandidate = null; pushHistory(); rebuildPinPopover(); toggleUnifiedPlay(true);
            } })))) : null,
      stage.markers?.length ? h('button', { type: 'button', class: 'st-pin-row danger', onclick: () => {
        stage.markers = []; pinCandidate = null; pushHistory(); rebuildPinPopover(); repaintAll();
      } }, h('span', { text: msg`🗑 清除全部标记点（${existingLabels}）` })) : null
    );
  }

  // ── 右侧三栏检视面板（自动适配 舞台 / 试音 / 剪辑 / 返修） ──────────────────
  function selectRightTab(nextTab) {
    rightTab = nextTab;
    if (workspace === 'stage') {
      if (nextTab === 'world' && !['weather', 'set', 'building', 'foliage', 'prop', 'actor'].includes(leftCategory)) leftCategory = 'set';
      else if (nextTab === 'lens' && !['camera', 'lens'].includes(leftCategory)) leftCategory = 'camera';
      else if (nextTab === 'assistant') leftCategory = 'anim';
    }
    syncChrome();
  }
  const rightTabBtn1 = h('button', { type: 'button', role: 'tab', class: 'st-rtab-btn', onclick: () => selectRightTab('world') });
  const rightTabBtn2 = h('button', { type: 'button', role: 'tab', class: 'st-rtab-btn', onclick: () => selectRightTab('lens') });
  const rightTabBtn3 = h('button', { type: 'button', role: 'tab', class: 'st-rtab-btn', text: msg('小影助手'), onclick: () => selectRightTab('assistant') });
  const inspectorBody = h('div', { class: 'st-inspector-body' });
  const rightInspector = h('aside', { class: 'st-right-inspector' },
    h('div', { class: 'st-rtab-bar', role: 'tablist' }, rightTabBtn1, rightTabBtn2, rightTabBtn3),
    inspectorBody);

  function addWorldProp(catalogId) {
    const spec = STAGE_PROP_CATALOG[catalogId];
    if (!spec) return;
    if (spec.category === 'set') {
      const rest = (stage.props || []).filter(p => STAGE_PROP_CATALOG[p.catalogId]?.category !== 'set');
      stage.props = [{ id: 'prop_set', name: spec.label, catalogId, position: [0, 0, 0], size: [...spec.defaultSize], yawDeg: 0, scale: 1 }, ...rest];
      selection = { kind: 'prop', id: 'prop_set' };
    } else {
      const idx = stage.props?.length || 1;
      const item = { id: `prop_${Date.now().toString(36)}_${idx}`, name: spec.label, catalogId, position: [round2(((idx % 3) - 1) * 2.2), 0, round2(-1.5 + (idx % 2) * 2.0)], size: [...spec.defaultSize], yawDeg: 0, scale: 1 };
      stage.props ??= []; stage.props.push(item); selection = { kind: 'prop', id: item.id };
    }
    pushHistory(); repaintAll();
  }

  function addActorToStage(name, archetype = 'man') {
    const palette = ['#2563eb', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];
    const idx = stage.actors?.length || 0;
    const actor = { id: `actor_${Date.now().toString(36)}_${idx + 1}`, name: name || msg`演员${idx + 1}`, archetype, pose: 'stand', color: palette[idx % palette.length], position: [round2((idx % 2 === 0 ? 1 : -1) * (0.8 + idx * 0.4)), 0, 0.4], yawDeg: 0, visible: true };
    stage.actors ??= []; stage.actors.push(actor); selection = { kind: 'actor', id: actor.id }; choreoState.actorId = actor.id;
    pushHistory(); repaintAll();
  }

  function renderTopRightActions() {
    if (workspace === 'stage') {
      const revBtn = h('button', { type: 'button', class: 'st-action-btn', text: msg('预演'), onclick: () => { showReviewPopover = !showReviewPopover; repaintAll(); } });
      const snapBtn = h('button', { type: 'button', class: 'st-action-btn', text: msg('截图'), onclick: async e => {
        const button = e.currentTarget;
        const entry = entries.stage, saved = JSON.stringify(stage);
        button.disabled = true;
        try {
          const mode = renderMode === 'beauty' ? 'clay' : renderMode;
          const res = await api(`/projects/${projectId}/episodes/${episode}/shots/${currentSeq}/stage/capture`, { method: 'POST', body: { stage, use: 'previz_still', renderMode: mode, pngBase64: captureHighResFramePngBase64(mode, playhead) } });
          committedStage(entry, saved); toast(msg('已导出白模构图静帧并挂载到本镜')); onUpdated?.(res);
        } catch (err) { toast(err.message || String(err)); } finally { button.disabled = false; }
      } });
      const recBtn = h('button', { type: 'button', class: 'st-action-btn', text: msg('录屏'), onclick: async e => {
        const button = e.currentTarget;
        const entry = entries.stage, saved = JSON.stringify(stage);
        button.disabled = true;
        try {
          const dur = Math.max(2, Number(stage.duration) || 5), sampleFps = 12, total = Math.min(180, Math.max(12, Math.round(dur * sampleFps)));
          const mode = renderMode === 'beauty' ? 'clay' : renderMode;
          toast(msg`正在采样 ${total} 帧合成 24fps 动态预演 MP4…`);
          const framesBase64 = Array.from({ length: total }, (_, i) => captureHighResFramePngBase64(mode, (dur * i) / Math.max(1, total - 1)));
          const res = await api(`/projects/${projectId}/episodes/${episode}/shots/${currentSeq}/stage/capture`, { method: 'POST', body: { stage, use: 'previz_video', renderMode: mode, sampleFps, duration: dur, framesBase64 } });
          committedStage(entry, saved); toast(msg`已合成 ${dur.toFixed(1)}s 预演 MP4 并挂载`); onUpdated?.(res);
        } catch (err) { toast(err.message || String(err)); } finally { button.disabled = false; }
      } });
      const pipBtn = h('button', { type: 'button', class: 'st-action-btn' + (showSecondScreen ? ' active' : ''), text: msg('第二屏'), onclick: () => { showSecondScreen = !showSecondScreen; syncChrome(); repaintAll(); } });
      const wbBtn = h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('回写构图'), onclick: async e => {
        const button = e.currentTarget;
        const entry = entries.stage, saved = JSON.stringify(stage);
        button.disabled = true;
        try {
          const res = await api(`/projects/${projectId}/episodes/${episode}/shots/${currentSeq}/stage`, { method: 'POST', body: { stage, syncBlocking: true, syncShotPrompt: true } });
          committedStage(entry, saved); toast([msg('舞台已保存'), res.compiled?.blockingSynced ? msg('调度已回写') : msg('调度未回写'), res.compiled?.promptSynced ? msg('提示词已回写') : msg('提示词未回写'),
            ...Object.values(res.compiled?.syncErrors || {})].join(' · ')); onUpdated?.(res);
        } catch (err) { toast(err.message || String(err)); } finally { button.disabled = false; }
      } });
      setChildren(topRightPill, revBtn, snapBtn, recBtn, pipBtn, wbBtn);
      return;
    }

    if (workspace === 'voice') {
      const vox = activeVoiceObj();
      setChildren(topRightPill,
        h('button', { type: 'button', class: 'st-action-btn', text: msg('试听声线'), onclick: () => runCharacterAudition() }),
        vox && ['candidate', 'superseded'].includes(vox.state) ? h('button', { type: 'button', class: 'st-action-btn', text: msg`✓ 采纳配音 v${vox.number}`, onclick: () => decideMediaItem(vox, 'approve') }) : null,
        h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('生成本镜配音'), onclick: synthesizeShotDialogueVoice })
      );
      return;
    }

    if (workspace === 'edit') {
      const vid = activeVideoObj();
      setChildren(topRightPill,
        !fromEpisodeTimeline && !embedded ? h('button', { type: 'button', class: 'st-action-btn', text: msg('整集时间轴'), onclick: async () => {
          if (!canLeave()) return;
          try {
            const { openEpisodeTimeline } = await import('./episode-timeline.js');
            stopAllPlayback();
            await openEpisodeTimeline({ projectId, episode, seq: currentSeq });
            dialog.close();
          } catch (err) { toast(err.message); }
        } }) : null,
        h('button', { type: 'button', class: 'st-action-btn', text: msg('智能裁冻帧'), onclick: runAutoTrimDetect }),
        h('button', { type: 'button', class: 'st-action-btn' + (abCompare ? ' active' : ''), text: msg('A/B 对比'), onclick: () => {
          if (videoVersions().length < 2) return toast(msg('至少需要 2 个视频版本才可开启同屏 A/B 对比'));
          abCompare = !abCompare; refreshShotMedia();
        } }),
        vid && vid.state !== 'accepted' ? h('button', { type: 'button', class: 'st-action-btn', text: msg`✓ 采纳 v${vid.number}`, onclick: () => decideMediaItem(vid, 'approve') }) : null,
        h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('生成剪辑版'), onclick: exportEditedVideoVersion })
      );
      return;
    }

    // workspace === 'mask'
    setChildren(topRightPill,
      h('button', { type: 'button', class: 'st-action-btn', text: msg('清空画布'), disabled: maskTracker.pending(), onclick: () => { maskState.strokes = []; syncChrome(); repaintAll(); } }),
      h('button', { type: 'button', class: 'st-action-btn', text: msg('保存遮罩批注'), onclick: () => saveMaskAndOptionallyDispatch(false) }),
      h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('保存并派发返修'), onclick: () => saveMaskAndOptionallyDispatch(true) })
    );
  }

  function renderLeftRail() {
    const mkBtn = (active, iconTxt, lbl, onClick) => h('button', {
      type: 'button', class: 'st-rail-btn' + (active ? ' active' : ''), onclick: onClick
    }, studioIcon(iconTxt), h('span', { class: 'st-rail-lbl', text: lbl }));

    if (workspace === 'stage') {
      setChildren(leftDock,
        h('div', { class: 'st-rail-group-title', text: msg('搭世界') }),
        ...[
          ['weather', 'sun', msg('天气'), 'world'],
          ['set', 'assets', msg('布景'), 'world'],
          ['building', 'home', msg('建筑'), 'world'],
          ['foliage', 'tree', msg('花木'), 'world'],
          ['prop', 'models', msg('组件'), 'world'],
          ['actor', 'person', msg('角色'), 'world']
        ].map(([id, ic, lbl, tab]) => mkBtn(leftCategory === id, ic, lbl, () => { leftCategory = id; rightTab = tab; showInspector = true; syncChrome(); })),
        h('div', { class: 'st-rail-group-title', text: msg('拍戏') }),
        ...[
          ['camera', 'director', msg('机位'), 'lens'],
          ['lens', 'final', msg('镜头'), 'lens'],
          ['anim', 'studio', msg('动画'), 'assistant']
        ].map(([id, ic, lbl, tab]) => mkBtn(leftCategory === id, ic, lbl, () => { leftCategory = id; rightTab = tab; showInspector = true; syncChrome(); })),
        h('div', { class: 'st-rail-group-title', text: msg('出片') }),
        mkBtn(renderMode === 'clay', 'models', msg('白模'), () => { renderMode = renderMode === 'clay' ? 'beauty' : 'clay'; syncChrome(); repaintAll(); }),
        mkBtn(renderMode === 'depth', 'layers', msg('深度'), () => { renderMode = renderMode === 'depth' ? 'beauty' : 'depth'; syncChrome(); repaintAll(); })
      );
      return;
    }

    if (workspace === 'voice') {
      setChildren(leftDock,
        h('div', { class: 'st-rail-group-title', text: msg('声优坊') }),
        mkBtn(voiceState.subPanel === 'cast', 'volume', msg('试音台'), () => { voiceState.subPanel = 'cast'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        mkBtn(voiceState.subPanel === 'line', 'mic', msg('配音'), () => { voiceState.subPanel = 'line'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        h('div', { class: 'st-rail-group-title', text: msg('声场') }),
        mkBtn(voiceState.subPanel === 'lipsync', 'captions', msg('口型'), () => { voiceState.subPanel = 'lipsync'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        mkBtn(voiceState.subPanel === 'foley', 'music', msg('拟音'), () => { voiceState.subPanel = 'foley'; rightTab = 'world'; showInspector = true; syncChrome(); })
      );
      return;
    }

    if (workspace === 'edit') {
      setChildren(leftDock,
        h('div', { class: 'st-rail-group-title', text: msg('精剪台') }),
        mkBtn(editLeftCategory === 'trim', 'scissors', msg('裁切'), () => { editLeftCategory = 'trim'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        mkBtn(editLeftCategory === 'splice', 'layers', msg('拼镜'), () => { editLeftCategory = 'splice'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        mkBtn(editLeftCategory === 'speed', 'clock', msg('变速'), () => { editLeftCategory = 'speed'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        mkBtn(editLeftCategory === 'color', 'sliders', msg('调色'), () => { editLeftCategory = 'color'; rightTab = 'world'; showInspector = true; syncChrome(); }),
        h('div', { class: 'st-rail-group-title', text: msg('监看') }),
        mkBtn(grayscaleCheck, 'contrast', msg('灰度'), () => {
          grayscaleCheck = !grayscaleCheck;
          theaterVideoRow.classList.toggle('is-grayscale', grayscaleCheck);
          syncChrome();
        }),
        mkBtn(abCompare, 'panel', msg('对比'), () => {
          if (videoVersions().length < 2) return toast(msg('至少有 2 个视频版本时可开启左右同屏对比'));
          abCompare = !abCompare; refreshShotMedia();
        })
      );
      return;
    }

    // workspace === 'mask'
    setChildren(leftDock,
      h('div', { class: 'st-rail-group-title', text: msg('返修笔') }),
      mkBtn(maskState.brushTool === 'inpaint', 'brush', msg('遮罩'), () => { maskState.brushTool = 'inpaint'; syncChrome(); }),
      mkBtn(maskState.brushTool === 'cam_vec', 'forward', msg('运镜'), () => { maskState.brushTool = 'cam_vec'; syncChrome(); }),
      mkBtn(maskState.brushTool === 'sub_vec', 'person', msg('动势'), () => { maskState.brushTool = 'sub_vec'; syncChrome(); }),
      mkBtn(maskState.brushTool === 'note_box', 'focus', msg('框选'), () => { maskState.brushTool = 'note_box'; syncChrome(); }),
      h('div', { class: 'st-rail-group-title', text: msg('辅助') }),
      mkBtn(maskState.showGoldenGuides, 'grid', msg('黄金线'), () => { maskState.showGoldenGuides = !maskState.showGoldenGuides; syncChrome(); repaintAll(); })
    );
  }

  function renderBottomDockAndTimelineBar() {
    const tlToggle = h('button', { type: 'button', class: 'st-dock-btn' + (showTimeline ? ' active' : ''), onclick: () => { showTimeline = !showTimeline; syncChrome(); repaintAll(); } }, icon('studio'), h('span', { text: msg('时间轴') }));
    const propToggle = h('button', { type: 'button', class: 'st-dock-btn' + (showInspector ? ' active' : ''), onclick: () => { showInspector = !showInspector; syncChrome(); } }, icon('sliders'), h('span', { text: msg('属性') }));

    if (workspace === 'stage') {
      const mkTool = (k, ic, lbl) => h('button', { type: 'button', class: 'st-dock-btn' + (toolMode === k ? ' active' : ''), onclick: () => { toolMode = k; syncChrome(); repaintAll(); } }, h('span', { class: 'st-dock-ic', text: ic }), h('span', { text: lbl }));
      const mkView = (k, lbl) => h('button', { type: 'button', class: 'st-dock-view-btn' + (mainViewMode === k ? ' active' : ''), text: lbl, onclick: () => { mainViewMode = k; syncChrome(); repaintAll(); } });
      setChildren(bottomActionDock,
        mkTool('select', '↖', msg('选择')), mkTool('move', '✥', msg('移动')), mkTool('rotate', '↻', msg('旋转')), mkTool('scale', '⤢', msg('缩放')),
        h('span', { class: 'st-divider' }),
        mkTool('draw_path', '〰', msg('画运镜')), mkTool('pin', '📍', msg('标点')),
        h('span', { class: 'st-divider' }),
        mkView('orbit', '3D'), mkView('camera', msg('机位')), mkView('top', msg('俯视')), mkView('front', msg('正视')),
        h('span', { class: 'st-divider' }),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => {
          const a = (stage.actors || []).find(x => selection?.kind === 'actor' && x.id === selection.id) || stage.actors?.[0];
          orbitState.target = a ? [a.position[0], 1.1, a.position[2]] : [0, 1.2, 0]; orbitState.radius = 6.8; mainViewMode = 'orbit'; syncChrome(); repaintAll();
        } }, h('span', { class: 'st-dock-ic', text: '⌖' }), h('span', { text: msg('聚焦') })),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => { orbitState.target = [0, 1.3, -1.5]; orbitState.radius = 15.5; orbitState.yawDeg = 22; orbitState.pitchDeg = 20; mainViewMode = 'orbit'; syncChrome(); repaintAll(); } }, h('span', { class: 'st-dock-ic', text: '⛶' }), h('span', { text: msg('全景') })),
        h('span', { class: 'st-divider' }),
        tlToggle, propToggle
      );
      setChildren(tlRightTools,
        h('button', { type: 'button', class: 'st-tl-chip' + (autoKeyframe ? ' active' : ''), text: msg('◎ 自动关键帧'), title: msg('开启后变换会在当前时刻落帧，关闭后可用加帧手动记录'), onclick: () => { autoKeyframe = !autoKeyframe; syncChrome(); } }),
        h('button', { type: 'button', class: 'st-tl-chip', text: msg('＋关键帧'), onclick: () => manualStageKey(false) }),
        h('button', { type: 'button', class: 'st-tl-chip', text: msg('删当前帧'), title: msg('删除选中对象在播放头处的关键帧'), onclick: () => manualStageKey(true) }),
        h('button', { type: 'button', class: 'st-tl-chip' + (snapGrid ? ' active' : ''), text: msg('吸附'), onclick: () => { snapGrid = !snapGrid; syncChrome(); } }),
        h('button', { type: 'button', class: 'st-tl-chip', text: msg('清轨迹'), onclick: () => {
          const obj = selectedObjRef();
          if (!obj || selection.kind === 'marker') return;
          delete obj.motionPath; delete obj.keyframes;
          if (selection.kind === 'camera') obj.moves = [];
          pushHistory(); repaintAll();
        } })
      );
      return;
    }

    // 试音 / 剪辑 / 返修 共享专业 NLE 走带与入出点悬浮坞
    const stepFrame = dir => { stopAllPlayback(); seekMediaOrStage(frameStep(playhead, dir, sourceFps())); };
    const setInPoint = () => {
      const dur = activeMediaDuration();
      editDraft.headCut = round2(clamp(playhead, 0, Math.max(0, dur - editDraft.tailCut - 0.25)));
      syncChrome(); repaintAll(); toast(msg`已设入点 ${editDraft.headCut.toFixed(2)}s`);
    };
    const setOutPoint = () => {
      const dur = activeMediaDuration();
      const outPos = clamp(playhead, editDraft.headCut + 0.25, dur);
      editDraft.tailCut = round2(Math.max(0, dur - outPos));
      syncChrome(); repaintAll(); toast(msg`已设出点 ${outPos.toFixed(2)}s（去尾 ${editDraft.tailCut.toFixed(2)}s）`);
    };
    const markCutRange = () => {
      if (editDraft.pendingCutStart == null) {
        editDraft.pendingCutStart = round2(playhead);
        syncChrome(); toast(msg`已记删段起点 ${editDraft.pendingCutStart}s，移动红线后再点「删止」即可剔除该段`);
      } else {
        const s = Math.min(editDraft.pendingCutStart, playhead), en = Math.max(editDraft.pendingCutStart, playhead);
        editDraft.pendingCutStart = null;
        if (en - s >= 0.05) editDraft.cutRanges.push({ start: round2(s), end: round2(en) });
        syncChrome(); repaintAll();
      }
    };

    if (workspace === 'voice') {
      const transport = (title, label, action) => h('button', { type: 'button', class: 'st-dock-btn', text: label, title, onclick: action });
      setChildren(bottomActionDock, transport(msg('前一帧'), msg('◀ 上一帧'), () => stepFrame(-1)),
        transport(msg('声画对听'), playing ? msg('暂停') : msg('▶ 对听'), () => toggleUnifiedPlay()),
        transport(msg('后一帧'), msg('下一帧 ▶'), () => stepFrame(1)), tlToggle, propToggle);
    } else if (workspace === 'mask') {
      setChildren(bottomActionDock,
        ...[
          ['inpaint', '🖌', msg('重绘遮罩')],
          ['cam_vec', '🔵', msg('镜头运镜')],
          ['sub_vec', '🟢', msg('主体动势')],
          ['note_box', '⭕', msg('问题红框')]
        ].map(([k, ic, lbl]) => h('button', { type: 'button', class: 'st-dock-btn' + (maskState.brushTool === k ? ' active' : ''), onclick: () => { maskState.brushTool = k; syncChrome(); } }, h('span', { class: 'st-dock-ic', text: ic }), h('span', { text: lbl }))),
        h('span', { class: 'st-divider' }),
        ...[[18, msg('细笔')], [34, msg('中笔')], [58, msg('粗笔')]].map(([sz, lbl]) => h('button', { type: 'button', class: 'st-dock-view-btn' + (maskState.brushSize === sz ? ' active' : ''), text: lbl, onclick: () => { maskState.brushSize = sz; syncChrome(); } })),
        h('span', { class: 'st-divider' }),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => stepFrame(-1) }, h('span', { class: 'st-dock-ic', text: '◀' }), h('span', { text: msg('上一帧') })),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => stepFrame(1) }, h('span', { class: 'st-dock-ic', text: '▶' }), h('span', { text: msg('下一帧') })),
        h('span', { class: 'st-divider' }),
        tlToggle, propToggle
      );
    } else {
      setChildren(bottomActionDock,
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => toggleUnifiedPlay() }, h('span', { class: 'st-dock-ic', text: playing ? '⏸' : '▶' }), h('span', { text: playing ? msg('暂停') : msg('播放') })),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => stepFrame(-1) }, h('span', { class: 'st-dock-ic', text: '◀' }), h('span', { text: msg('-1帧') })),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: () => stepFrame(1) }, h('span', { class: 'st-dock-ic', text: '▶' }), h('span', { text: msg('+1帧') })),
        h('span', { class: 'st-divider' }),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: setInPoint }, h('span', { class: 'st-dock-ic', text: '[' }), h('span', { text: msg('入点 I') })),
        h('button', { type: 'button', class: 'st-dock-btn', onclick: setOutPoint }, h('span', { class: 'st-dock-ic', text: ']' }), h('span', { text: msg('出点 O') })),
        h('button', { type: 'button', class: 'st-dock-btn' + (editDraft.pendingCutStart != null ? ' active' : ''), onclick: markCutRange }, h('span', { class: 'st-dock-ic', text: '✂' }), h('span', { text: editDraft.pendingCutStart != null ? msg('记删止') : msg('中段删帧') })),
        h('span', { class: 'st-divider' }),
        ...[0.75, 1, 1.25, 1.5].map(sp => h('button', {
          type: 'button', class: 'st-dock-view-btn' + (Math.abs(editDraft.speed - sp) < 0.02 ? ' active' : ''), text: `${sp}x`,
          onclick: () => { editDraft.speed = sp; previewAt(playhead).el.playbackRate = sp; syncChrome(); }
        })),
        h('span', { class: 'st-divider' }),
        tlToggle, propToggle
      );
    }

    if (workspace !== 'edit') {
      setChildren(tlRightTools, h('span', { class: 'small muted', text: workspace === 'voice' ? msg('对听 · 原始时间') : msg('定格 · 源片时间') }));
      return;
    }
    setChildren(tlRightTools,
      h('button', { type: 'button', class: 'st-tl-chip' + (editDraft.skipPreview ? ' active' : ''), text: msg('跳删试播'), onclick: () => { editDraft.skipPreview = !editDraft.skipPreview; syncChrome(); } }),
      editDraft.cutRanges.length ? h('button', { type: 'button', class: 'st-tl-chip', text: msg`清删段(${editDraft.cutRanges.length})`, onclick: () => { editDraft.cutRanges = []; syncChrome(); repaintAll(); } }) : null,
      (editDraft.headCut > 0 || editDraft.tailCut > 0) ? h('button', { type: 'button', class: 'st-tl-chip', text: msg('重置入出点'), onclick: () => { editDraft.headCut = 0; editDraft.tailCut = 0; syncChrome(); repaintAll(); } }) : null
    );
  }

  function renderInspectorContent() {
    rightTabBtn1.classList.toggle('active', rightTab === 'world');
    rightTabBtn2.classList.toggle('active', rightTab === 'lens');
    rightTabBtn3.classList.toggle('active', rightTab === 'assistant');
    rightTabBtn1.setAttribute('aria-selected', String(rightTab === 'world'));
    rightTabBtn2.setAttribute('aria-selected', String(rightTab === 'lens'));
    rightTabBtn3.setAttribute('aria-selected', String(rightTab === 'assistant'));
    inspectorBody.classList.toggle('mask-mode', workspace === 'mask');
    rightInspector.classList.toggle('dark-assistant', rightTab === 'assistant');

    // 设置顶栏 3 个页签名
    if (workspace === 'stage') { rightTabBtn1.textContent = msg('世界'); rightTabBtn2.textContent = msg('镜头'); rightTabBtn3.textContent = msg('小影助手'); }
    else if (workspace === 'voice') { rightTabBtn1.textContent = msg('试音与配音'); rightTabBtn2.textContent = msg`音轨(${voiceVersions().length})`; rightTabBtn3.textContent = msg('小影声导'); }
    else if (workspace === 'edit') { rightTabBtn1.textContent = msg('精剪参数'); rightTabBtn2.textContent = msg`版本(${videoVersions().length})`; rightTabBtn3.textContent = msg('小影剪辑'); }
    else { rightTabBtn1.textContent = msg('遮罩画笔'); rightTabBtn2.textContent = msg('返修源版'); rightTabBtn3.textContent = msg('小影返修'); }

    // ══════════ 1. 舞台 (stage) 检视器 ══════════
    if (workspace === 'stage') {
      if (rightTab === 'world') {
        const env = stage.environment || { weather: 'sunny', sunHour: 15.5, fogDensity: 0.24 };
        let catBody;
        if (leftCategory === 'weather') {
          const hourSlider = h('input', { type: 'range', min: '5.5', max: '22.5', step: '0.25', value: String(env.sunHour ?? 15.5) });
          const fogSlider = h('input', { type: 'range', min: '0', max: '0.9', step: '0.05', value: String(env.fogDensity ?? 0.24) });
          hourSlider.oninput = () => { stage.environment = { ...env, sunHour: Number(hourSlider.value) }; syncChrome(); repaintAll(); };
          hourSlider.onchange = () => pushHistory();
          fogSlider.oninput = () => { stage.environment = { ...stage.environment, fogDensity: Number(fogSlider.value) }; repaintAll(); };
          fogSlider.onchange = () => pushHistory();
          catBody = h('div', { class: 'stack' },
            h('div', { class: 'st-chip-wrap' }, Object.entries(STAGE_WEATHER_PRESETS).map(([k, sp]) =>
              h('button', { type: 'button', class: 'st-chip-pill' + (env.weather === k ? ' active' : ''), text: `${sp.icon} ${sp.label}`, onclick: () => { stage.environment = { ...env, weather: k, fogDensity: k === 'rain' || k === 'mist' ? 0.42 : 0.22 }; pushHistory(); repaintAll(); } }))),
            h('label', { class: 'small muted', text: msg`日照时刻：${evaluateStageEnvironment(stage.environment).timeText}` }), hourSlider,
            h('label', { class: 'small muted', text: msg('远景雾浓度') }), fogSlider);
        } else if (leftCategory === 'actor') {
          const uncast = (projectCharacters || []).filter(n => !(stage.actors || []).some(a => a.name === n));
          catBody = h('div', { class: 'stack' },
            h('div', { class: 'st-chip-wrap' }, (stage.actors || []).map(a =>
              h('button', { type: 'button', class: 'st-chip-pill' + (selection?.kind === 'actor' && selection?.id === a.id ? ' active' : ''), text: `🧍 ${a.name}`, onclick: () => { selection = { kind: 'actor', id: a.id }; syncChrome(); repaintAll(); } }))),
            uncast.length ? h('div', { class: 'st-chip-wrap' }, uncast.map(n => h('button', { type: 'button', class: 'st-chip-pill', text: `+ ${n}`, onclick: () => addActorToStage(n, 'woman') }))) : null,
            h('div', { class: 'st-chip-wrap' }, [[msg('通用成人'), 'man'], [msg('女演员'), 'woman'], [msg('少年儿童'), 'child'], [msg('威严长者'), 'elderly']].map(([l, ar]) =>
              h('button', { type: 'button', class: 'st-chip-pill', text: `+ ${l}`, onclick: () => addActorToStage(`${l}${(stage.actors?.length || 0) + 1}`, ar) }))));
        } else {
          const targetCat = ['set', 'building', 'foliage', 'prop'].includes(leftCategory) ? leftCategory : 'set';
          catBody = h('div', { class: 'st-catalog-grid' },
            Object.entries(STAGE_PROP_CATALOG).filter(([, sp]) => sp.category === targetCat).map(([id, sp]) =>
              h('button', { type: 'button', class: 'st-catalog-card', onclick: () => addWorldProp(id) }, h('b', { class: 'small', text: sp.label }), h('span', { class: 'muted small', text: `${sp.defaultSize[0]}×${sp.defaultSize[1]}m` }))));
        }

        const act = selection?.kind === 'actor' ? (stage.actors || []).find(a => a.id === selection.id) : null;
        const prop = selection?.kind === 'prop' ? (stage.props || []).find(p => p.id === selection.id) : null;
        let selCard = null;
        if (act) {
          const poseSel = h('select', { class: 'small' }, Object.entries(STAGE_MANNEQUIN_POSES).map(([k, v]) => h('option', { value: k, text: msg`姿态：${v.label}`, selected: (act.pose || 'stand') === k })));
          poseSel.onchange = () => { act.pose = poseSel.value; pushHistory(); repaintAll(); };
          const actorYaw = Math.round(currentTransform(act, 'actor').yawDeg);
          const yawIn = h('input', { type: 'range', min: '-180', max: '180', step: '5', value: String(actorYaw) });
          yawIn.oninput = () => { editTransform(act, 'actor', { yawDeg: Number(yawIn.value) }); repaintAll(); };
          yawIn.onchange = () => pushHistory();
          selCard = h('div', { class: 'st-prop-card stack' },
            h('div', { class: 'row between' }, h('b', { class: 'small', text: msg`选中角色 · ${act.name}` }),
              h('button', { type: 'button', class: 'st-mini-btn', text: msg('去试音 →'), onclick: () => { voiceState.character = act.name; switchWorkspace('voice'); } })),
            poseSel, h('label', { class: 'small muted', text: msg`朝向 ${actorYaw}°` }), yawIn);
        } else if (prop) {
          const at = evaluateStagePropAt(prop, playhead);
          const yawIn = h('input', { type: 'range', min: '-180', max: '180', step: '5', value: String(Math.round(at.yawDeg || 0)) });
          const scIn = h('input', { type: 'range', min: '0.4', max: '2.5', step: '0.1', value: String(Number(at.scale) || 1) });
          yawIn.oninput = () => { editTransform(prop, 'prop', { yawDeg: Number(yawIn.value) }); repaintAll(); }; yawIn.onchange = () => pushHistory();
          scIn.oninput = () => { editTransform(prop, 'prop', { scale: Number(scIn.value) }); repaintAll(); }; scIn.onchange = () => pushHistory();
          selCard = h('div', { class: 'st-prop-card stack' },
            h('div', { class: 'row between' }, h('b', { class: 'small', text: msg`组件 · ${prop.name}` }),
              h('button', { type: 'button', class: 'st-mini-btn danger', text: msg('删除'), onclick: () => { stage.props = stage.props.filter(x => x.id !== prop.id); pushHistory(); repaintAll(); } })),
            h('label', { class: 'small muted', text: msg('旋转 / 缩放') }), yawIn, scIn);
        }
        setChildren(inspectorBody, h('div', { class: 'stack' }, catBody, selCard));
        return;
      }

      if (rightTab === 'lens') {
        const cam = currentCamera();
        const curFocal = Math.round(evaluateStageCameraAt(stage, playhead).focalLength);
        const curTech = cam?.moves?.find(m => !STAGE_CAMERA_TECHNIQUES[m.technique]?.layer)?.technique || 'static';
        const hasHandheld = (cam?.moves || []).some(m => m.technique === 'handheld');
        const hasShake = (cam?.moves || []).some(m => m.technique === 'shake');
        const nameInput = h('input', { type: 'text', class: 'small', placeholder: msg('新机位名称（可选）'), maxlength: '30' });
        const switchCamera = action => {
          stopAllPlayback();
          const at = stageKeyTime(playhead, stage.duration);
          action(at);
          selection = { kind: 'camera', id: 'main_camera' };
          seekMediaOrStage(at); pushHistory();
        };
        const toggleLayer = layerKey => {
          const dur = Math.max(1, Number(stage.duration) || 5);
          const camera = currentCamera();
          const exists = (camera?.moves || []).some(m => m.technique === layerKey);
          camera.moves = exists
            ? (camera.moves || []).filter(m => m.technique !== layerKey)
            : [...(camera?.moves || []), { id: 'mv_' + layerKey, technique: layerKey, start: 0, duration: layerKey === 'shake' ? 0.8 : dur, params: { intensity: 1.0 } }];
          pushHistory(); repaintAll();
        };
        setChildren(inspectorBody, h('div', { class: 'stack' },
          h('b', { text: msg('机位库 · 点击机位在播放头处切换') }),
          h('div', { class: 'st-chip-wrap' }, [stage.camera, ...(stage.cameraBank || [])].map(c => h('button', {
            type: 'button', class: 'st-chip-pill' + (cam === c ? ' active' : ''), text: c?.name || msg('主摄影机'),
            onclick: () => switchCamera(t => cutStageCamera(stage, t, c === stage.camera ? 'main_camera' : c.id))
          }))),
          nameInput,
          h('div', { class: 'st-chip-wrap' },
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('复制并切到新机位'), onclick: () => switchCamera(t => duplicateStageCamera(stage, t, nameInput.value)) }),
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('移除当前切点'), onclick: () => {
              const t = stageKeyTime(playhead, stage.duration);
              if (!stage.cameraCuts?.some(k => k.time === t)) return toast(msg('请先点击机位切换轨上的菱形'));
              switchCamera(() => { stage.cameraCuts = stage.cameraCuts.filter(k => k.time !== t); });
            } })),
          h('b', { text: msg('Super35 摄影机焦段（恒定水平视场）') }),
          h('div', { class: 'st-chip-wrap' }, FOCAL_PRESETS.map(mm => h('button', { type: 'button', class: 'st-chip-pill' + (Math.abs(curFocal - mm) <= 3 ? ' active' : ''), text: `${mm}mm`, onclick: () => { editTransform(currentCamera(), 'camera', { focalLength: mm }); pushHistory(); repaintAll(); } }))),
          h('b', { text: msg('标准景别一键架机') }),
          h('div', { class: 'st-chip-wrap' }, Object.entries(STAGE_SHOT_SIZES).map(([k, sp]) => h('button', { type: 'button', class: 'st-chip-pill' + (stage.shotSize === k ? ' active' : ''), text: sp.code ? `${sp.code} ${sp.label}` : sp.label, onclick: () => {
            stage.shotSize = k;
            const d = framingDistance(sp.extent, sp.defaultLens, stage.aspectRatio || '9:16');
            const sub = stage.actors?.[0] && currentTransform(stage.actors[0], 'actor');
            const [tx, ty, tz] = sub?.position || [0, 0, 0], height = sub?.height || 1.75;
            editTransform(currentCamera(), 'camera', { focalLength: sp.defaultLens, target: [tx, round2(ty + height * sp.aimRatio), tz], position: [tx, round2(ty + height * sp.eyeRatio), round2(tz + d)] });
            pushHistory(); repaintAll();
          } }))),
          h('b', { text: msg('机位快速方位') }),
          h('div', { class: 'st-chip-wrap' }, [
            [msg('正面主轴'), [0, 1.55, 4.2], [0, 1.35, 0]],
            [msg('左过肩反打'), [-1.25, 1.58, 2.5], [0.45, 1.38, -0.3]],
            [msg('右过肩反打'), [1.25, 1.58, 2.5], [-0.45, 1.38, -0.3]],
            [msg('低机位英雄仰拍'), [0, 0.58, 3.2], [0, 1.45, 0]],
            [msg('城楼俯瞰大景'), [0, 6.2, 10.5], [0, 1.2, -3.5]]
          ].map(([lbl, pos, tgt]) => h('button', { type: 'button', class: 'st-chip-pill', text: lbl, onclick: () => { editTransform(currentCamera(), 'camera', { position: pos, target: tgt }); pushHistory(); repaintAll(); } }))),
          h('b', { text: msg('运镜技法与手持质感') }),
          h('div', { class: 'st-chip-wrap' }, Object.entries(STAGE_CAMERA_TECHNIQUES).filter(([, v]) => !v.layer).map(([k, v]) => h('button', {
            type: 'button', class: 'st-chip-pill' + (curTech === k ? ' active' : ''), text: v.label,
            onclick: () => {
              const dur = Math.max(1, Number(stage.duration) || 5);
              const camera = currentCamera();
              const layers = (camera?.moves || []).filter(m => STAGE_CAMERA_TECHNIQUES[m.technique]?.layer);
              camera.moves = k === 'static' ? layers : [{ id: 'mv_main', technique: k, start: 0, duration: dur, subjectId: stage.actors?.[0]?.id, params: { side: 'behind', shotSize: stage.shotSize || 'medium', distance: 1.4, angle: 42 } }, ...layers];
              pushHistory(); repaintAll();
            }
          }))),
          h('div', { class: 'st-chip-wrap' },
            h('button', { type: 'button', class: 'st-chip-pill' + (hasHandheld ? ' active' : ''), text: msg('+ 手持呼吸感'), onclick: () => toggleLayer('handheld') }),
            h('button', { type: 'button', class: 'st-chip-pill' + (hasShake ? ' active' : ''), text: msg('+ 撞击震屏'), onclick: () => toggleLayer('shake') })),
          h('b', { text: msg('渲染通道') }),
          h('div', { class: 'st-chip-wrap' }, RENDER_MODES.map(([k, l]) => h('button', { type: 'button', class: 'st-chip-pill' + (renderMode === k ? ' active' : ''), text: l, onclick: () => { renderMode = k; syncChrome(); repaintAll(); } }))),
          hasBlender ? h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('后台 Blender 物理精渲'), onclick: async e => {
            const button = e.currentTarget;
            const entry = entries.stage, saved = JSON.stringify(stage);
            button.disabled = true;
            try { toast(msg('正在调用 Blender 渲染物理白模…')); const res = await api(`/projects/${projectId}/episodes/${episode}/shots/${currentSeq}/stage/blender`, { method: 'POST', body: { stage } }); committedStage(entry, saved); toast(msg('Blender 白模已挂载')); onUpdated?.(res); }
            catch (err) { toast(err.message || String(err)); } finally { button.disabled = false; }
          } }) : null));
        return;
      }

      // 舞台 · 小影走位助手
      const actors = stage.actors || [];
      if (!actors.some(a => a.id === choreoState.actorId) && actors[0]) choreoState.actorId = actors[0].id;
      const chosen = actors.find(a => a.id === choreoState.actorId) || actors[0];
      const mA = (stage.markers || []).find(m => m.label === 'A') || stage.markers?.[0];
      const mB = (stage.markers || []).find(m => m.label === 'B') || stage.markers?.[1];
      const routeOpts = [['B_to_A', msg('从 B 点 → A 点')], ['A_to_B', msg('从 A 点 → B 点')], ['cur_to_A', msg('从原位 → A 点')], ['cur_to_cam', msg('走向机位特写')]];
      const bubble = msg`将「${chosen?.name || msg('主角')}」${routeOpts.find(r => r[0] === choreoState.routePreset)?.[1] || msg('从 B 点移到 A 点')}`;
      const directionShot = currentShotId || currentSeq;
      const directionStage = stage;
      setChildren(inspectorBody, h('div', { class: 'st-assistant-wrap stack' },
        stageDirectionPanel({
          stage, shot: shotMeta, actorId: chosen?.id, api, projectId, episode, seq: currentSeq,
          text: directionTexts.get(directionShot) || '', remember: value => directionTexts.set(directionShot, value),
          active: () => dialog.open && workspace === 'stage' && stage === directionStage && directionShot === (currentShotId || currentSeq),
          stop: stopAllPlayback, init: initWebGLPipeline, render: renderStageToCanvas,
          apply: plan => {
            stage = plan.stage;
            choreoState.actorId = plan.actorId;
            mainViewMode = 'camera';
            pushHistory();
            seekMediaOrStage(0);
            toast(msg('已应用到本镜舞台草稿，可撤销'));
          }
        }),
        h('div', { class: 'st-user-bubble', text: bubble }),
        h('div', { class: 'st-dark-card stack' },
          h('b', { class: 'small', text: msg('确认角色 A/B 点走位与跟拍设定') }),
          h('div', { class: 'st-chip-wrap' }, actors.map(a => h('button', { type: 'button', class: 'st-dark-pill' + (choreoState.actorId === a.id ? ' active' : ''), text: a.name, onclick: () => { choreoState.actorId = a.id; renderInspectorContent(); } }))),
          h('div', { class: 'st-chip-wrap' }, routeOpts.map(([k, l]) => h('button', { type: 'button', class: 'st-dark-pill' + (choreoState.routePreset === k ? ' active' : ''), text: l, onclick: () => { choreoState.routePreset = k; renderInspectorContent(); } }))),
          h('div', { class: 'st-chip-wrap' }, [['run', msg('跑步(推荐)')], ['walk', msg('步行')], ['dash', msg('疾冲')], ['sword_fly', msg('轻功')]].map(([k, l]) => h('button', { type: 'button', class: 'st-dark-pill' + (choreoState.gait === k ? ' active' : ''), text: l, onclick: () => { choreoState.gait = k; renderInspectorContent(); } }))),
          h('div', { class: 'st-chip-wrap' }, [['follow', msg('主摄影机跟拍')], ['look_at', msg('定点跟摇')], ['static', msg('固定机位')]].map(([k, l]) => h('button', { type: 'button', class: 'st-dark-pill' + (choreoState.cameraMode === k ? ' active' : ''), text: l, onclick: () => { choreoState.cameraMode = k; renderInspectorContent(); } }))),
          h('div', { class: 'row between' },
            h('button', { type: 'button', class: 'st-dark-btn', text: msg('复制 @ 走位指令'), onclick: async () => { if (await copyText(`@第${episode}集第${currentSeq}镜 ${bubble}`)) toast(msg('已复制走位指令')); } }),
            h('button', { type: 'button', class: 'st-dark-primary-btn', text: msg('确认并生成走位'), onclick: () => {
              if (!chosen) return;
              const camP = evaluateStageCameraAt(stage, 0).position;
              const fp = choreoState.routePreset === 'B_to_A' ? (mB?.position || [1.2, 0, 1.2]) : choreoState.routePreset === 'A_to_B' ? (mA?.position || [-1.8, 0, -3.2]) : chosen.position;
              const tp = choreoState.routePreset === 'B_to_A' ? (mA?.position || [-1.8, 0, -3.2]) : choreoState.routePreset === 'A_to_B' ? (mB?.position || [1.2, 0, 1.2]) : choreoState.routePreset === 'cur_to_A' ? (mA?.position || [-1.8, 0, -3.2]) : [round2(camP[0] * 0.35), 0, round2(camP[2] - 1.65)];
              stage = applyMarkerChoreography(stage, { actorId: chosen.id, fromPoint: fp, toPoint: tp, gait: choreoState.gait, moveSeconds: 3, cameraMode: choreoState.cameraMode });
              pushHistory(); toggleUnifiedPlay(true);
            } })))));
      return;
    }

    // ══════════ 2. 试音与配音 (voice) 检视器 ══════════
    if (workspace === 'voice') {
      const selectedVoice = activeVoiceObj();
      const selectedDirection = selectedVoice?.inputs?.voiceDirection;
      const selectedLipSync = selectedVoice?.inputs?.postLipSync ?? postLipSync;
      if (rightTab === 'world') {
        const allChars = [...new Set([shotMeta.speaker, ...(shotMeta.characters || []), ...(stage.actors || []).map(a => a.name), ...(projectCharacters || []), msg('主角')].filter(Boolean))];
        const presetsList = Array.isArray(voicePresets) && voicePresets.length
          ? voicePresets.map(p => [p.id, `${p.label}`])
          : DEFAULT_VOICE_PRESETS;
        const audInput = h('input', { type: 'text', class: 'small', placeholder: msg('试音台词（留空使用角色性格默认试音词）'), value: voiceState.auditionText });
        audInput.oninput = () => { voiceState.auditionText = audInput.value; recordDraft('voice', pendingDraftInput === audInput); pendingDraftInput = audInput; };

        const lineArea = h('textarea', { rows: 3, class: 'small', placeholder: msg('输入本镜对白，支持加（冷笑）（怒吼）（哽咽）自动控制语速气口'), value: voiceState.dialogueText });
        lineArea.oninput = () => { voiceState.dialogueText = lineArea.value; recordDraft('voice', pendingDraftInput === lineArea); pendingDraftInput = lineArea; };

        setChildren(inspectorBody, h('div', { class: 'stack' },
          voiceMonitorControls(),
          h('div', { class: 'st-prop-card stack' + (voiceState.subPanel === 'cast' ? ' is-focused' : '') },
            h('b', { text: msg('1. 角色声线') }),
            h('span', { class: 'muted small', text: msg`${voiceState.character} · ${voiceCast[voiceState.character] || msg('尚未绑定')}。试听不改变全剧声线。` }),
            h('div', { class: 'st-chip-wrap' }, allChars.map(c => h('button', {
              type: 'button', class: 'st-chip-pill' + (voiceState.character === c ? ' active' : ''),
              text: `${c}${voiceCast[c] ? ' ✓' : ''}`,
              onclick: () => { ++voiceRequest; auditionAudioEl.pause(); voiceState.character = c; voiceState.subPanel = 'cast'; recordDraft('voice'); syncChrome(); }
            }))),
            h('div', { class: 'st-catalog-grid' }, presetsList.map(([pid, lbl]) => h('button', {
              type: 'button', class: 'st-catalog-card' + (voiceState.presetId === pid ? ' selected' : ''),
              onclick: () => { voiceState.presetId = pid; voiceState.subPanel = 'cast'; recordDraft('voice'); syncChrome(); runCharacterAudition(); }
            }, h('b', { class: 'small', text: lbl }), h('span', { class: 'muted small', text: voiceState.presetId === pid ? msg('当前选中 · 点击试听') : msg('点击试听') })))),
            audInput,
            h('div', { class: 'row between' },
              h('button', { type: 'button', class: 'st-chip-pill', text: msg('仅存为声音样本'), onclick: () => runCharacterAudition('sample') }),
              h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('绑定到角色'), onclick: () => runCharacterAudition('bind') }))),
          h('div', { class: 'st-prop-card stack' + (voiceState.subPanel === 'line' ? ' is-focused' : '') },
            h('b', { text: msg`2. 镜头 ${currentSeq} · ${shotMeta.speaker || msg('本镜')}配音` }),
            h('span', { class: 'muted small', text: msg`本镜使用 ${voiceCast[shotMeta.speaker] || msg('默认音色')}。改词仅用于生成配音。` }),
            h('div', { class: 'st-chip-wrap' }, ['（冷笑）', '（怒吼）', '（哽咽）', '（低语）', '（急促）', '（坚定）'].map(tag => h('button', {
              type: 'button', class: 'st-chip-pill', text: `+ ${msg(tag)}`,
              onclick: () => { voiceState.subPanel = 'line'; voiceState.dialogueText = tag + voiceState.dialogueText.replace(/^（[^）]+）/, ''); lineArea.value = voiceState.dialogueText; recordDraft('voice'); syncChrome(); }
            }))),
            lineArea,
            voiceAdjustmentControls(),
            h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('🎙 生成本镜情绪配音'), onclick: synthesizeShotDialogueVoice })),
          h('div', { class: 'st-prop-card small stack' + ((voiceState.subPanel === 'lipsync' || voiceState.subPanel === 'foley') ? ' is-focused' : '') },
            h('b', { class: 'small', text: msg('3. 口型同步门控与自动拟音') }),
            selectedDirection ? h('span', { text: msg`试听版 v${selectedVoice.number} · ${selectedDirection.speed}× · 停顿 ${selectedDirection.pauseBeforeMs} ms · ${selectedDirection.gainDb ?? 0} dB` }) : null,
            h('span', { class: 'muted', text: selectedLipSync.reason || (selectedLipSync.needed ? msg('建议校准口型') : msg('无需校准口型')) }),
            autoFoleyCues.length ? h('span', { class: 'ok-text', text: msg`自动拟音：成片合成将自动叠入 ${autoFoleyCues.map(c => c.kind.replace('foley_', '')).join('、')}` }) : h('span', { class: 'muted', text: msg('自动拟音：按镜头动作词在合成时自动叠入环境/交锋音效') }))));
        return;
      }

      if (rightTab === 'lens') {
        const list = [...voiceVersions()].reverse();
        setChildren(inspectorBody, h('div', { class: 'stack' },
          voiceMonitorControls(),
          h('b', { text: msg`本镜配音版本（${list.length}）` }),
          list.length ? list.map(v => h('div', { class: 'st-prop-card stack' + (selectedVoice?.id === v.id ? ' is-focused' : '') },
            h('div', { class: 'row between' },
              h('b', { class: 'small', text: msg`配音 v${v.number} · ${v.state === 'accepted' ? msg('已采纳 ✓') : v.state === 'rejected' ? msg('已退回') : v.state === 'superseded' ? msg('历史版') : msg('待审候选')}` }),
              h('div', { class: 'row' },
                h('button', { type: 'button', class: 'st-mini-btn', text: selectedVoice?.id === v.id ? msg('从头听') : msg('对听'), onclick: () => selectVoicePreview(v.id, !playing || selectedVoice?.id === v.id) }),
                v.state === 'rejected' ? null : v.state !== 'accepted' ? h('button', { type: 'button', class: 'st-mini-btn', text: msg('采纳'), onclick: () => decideMediaItem(v, 'approve') }) : h('button', { type: 'button', class: 'st-mini-btn danger', text: msg('改回原声'), onclick: () => decideMediaItem(v, 'clear') }))),
            h('span', { class: 'small', text: v.inputs?.text || msg('外部配音') }),
            h('span', { class: 'small muted', text: v.inputs?.voiceDirection ? `${v.inputs.voice} · ${v.inputs.voiceDirection.speed}× · ${v.inputs.voiceDirection.pauseBeforeMs} ms · ${v.inputs.voiceDirection.gainDb ?? 0} dB` : msg('未记录生成参数') })))
            : h('p', { class: 'muted small', text: msg('本镜尚未生成外挂配音，默认保留视频原声。') })));
        return;
      }

      setChildren(inspectorBody, h('div', { class: 'st-assistant-wrap stack' },
        h('div', { class: 'st-user-bubble', text: msg`为镜头 ${currentSeq} 配音并对戏` }),
        h('div', { class: 'st-dark-card stack' },
          h('b', { class: 'small', text: msg('舞台 · 试音 · 剪辑已同轨打通') }),
          h('span', { class: 'st-dark-sub', text: msg('在此生成或采纳配音后，切回「舞台」点击播放即可听着真实台词调角色走位；切到「剪辑」即可对照波形卡准切点。') }),
          h('button', { type: 'button', class: 'st-dark-primary-btn', text: msg('一键合成并试听本镜台词'), onclick: synthesizeShotDialogueVoice }))));
      return;
    }

    // ══════════ 3. 视频精剪 (edit) 检视器 ══════════
    if (workspace === 'edit') {
      const vid = activeVideoObj();
      const others = videoVersions().filter(v => v.id !== vid?.id);

      if (rightTab === 'world') {
        const headIn = h('input', { type: 'number', min: '0', step: '0.05', class: 'small', value: String(editDraft.headCut) });
        const tailIn = h('input', { type: 'number', min: '0', step: '0.05', class: 'small', value: String(editDraft.tailCut) });
        headIn.oninput = () => { editDraft.headCut = Math.max(0, Number(headIn.value) || 0); recordDraft('edit', pendingDraftInput === headIn); pendingDraftInput = headIn; repaintAll(); };
        tailIn.oninput = () => { editDraft.tailCut = Math.max(0, Number(tailIn.value) || 0); recordDraft('edit', pendingDraftInput === tailIn); pendingDraftInput = tailIn; repaintAll(); };

        const zoomSlider = h('input', { type: 'range', min: '1', max: '1.45', step: '0.05', value: String(editDraft.zoomEnd) });
        zoomSlider.oninput = () => { editLeftCategory = 'speed'; editDraft.zoomEnd = Number(zoomSlider.value); syncChrome(); };

        setChildren(inspectorBody, h('div', { class: 'stack' },
          h('div', { class: 'row between' },
            h('b', { text: vid ? msg`当前剪辑源 · 第 ${vid.number} 版` : msg('等待视频素材') }),
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('智能裁冻帧'), onclick: runAutoTrimDetect })),
          h('div', { class: 'st-prop-card stack' + (editLeftCategory === 'trim' ? ' is-focused' : '') },
            h('b', { class: 'small', text: msg('首尾精确裁切（也可直接拖底部黄色手柄）') }),
            h('div', { class: 'row between small' }, h('span', { text: msg('裁掉开头(s)') }), headIn),
            h('div', { class: 'row between small' }, h('span', { text: msg('裁掉结尾(s)') }), tailIn)),
          h('div', { class: 'st-prop-card stack' + (editLeftCategory === 'splice' ? ' is-focused' : '') },
            h('div', { class: 'row between' },
              h('b', { class: 'small', text: msg('🔀 跨版本拼镜（救活两版半截好戏）') }),
              h('input', { type: 'checkbox', checked: editDraft.spliceEnabled, onchange: e => {
                if (e.currentTarget.checked && !others.length) { e.currentTarget.checked = false; return toast(msg('本镜至少需要 2 个视频版本才能跨版拼镜')); }
                editLeftCategory = 'splice';
                editDraft.spliceEnabled = e.currentTarget.checked;
                if (others[0] && !editDraft.spliceEndingMediaId) editDraft.spliceEndingMediaId = others[0].id;
                syncChrome(); repaintAll();
              } })),
            editDraft.spliceEnabled && others.length ? h('div', { class: 'stack small' },
              h('div', { class: 'st-chip-wrap' }, others.map(o => h('button', {
                type: 'button', class: 'st-chip-pill' + (editDraft.spliceEndingMediaId === o.id ? ' active' : ''),
                text: msg`后段接 v${o.number}`, onclick: () => { editLeftCategory = 'splice'; editDraft.spliceEndingMediaId = o.id; syncChrome(); repaintAll(); }
              }))),
              h('div', { class: 'row between' },
                h('span', { text: msg`切换点：${editDraft.spliceCutSeconds.toFixed(2)}s` }),
                h('button', { type: 'button', class: 'st-chip-pill', text: msg('取当前播放头'), onclick: () => {
                  editLeftCategory = 'splice';
                  editDraft.spliceCutSeconds = round2(clamp(playhead, 0.2, activeMediaDuration() - 0.2));
                  editDraft.spliceEndingStart = editDraft.spliceCutSeconds;
                  syncChrome(); repaintAll();
                } }))) : h('span', { class: 'muted small', text: msg('前段用当前版，后段无缝接另一版（零 Token 本地合成）') })),
          h('div', { class: 'st-prop-card stack' + (editLeftCategory === 'speed' ? ' is-focused' : '') },
            h('b', { class: 'small', text: msg`变速与尾段推镜（当前 ${editDraft.speed}x · 推镜 ${editDraft.zoomEnd.toFixed(2)}x）` }),
            h('div', { class: 'st-chip-wrap' }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(sp => h('button', {
              type: 'button', class: 'st-chip-pill' + (Math.abs(editDraft.speed - sp) < 0.02 ? ' active' : ''),
              text: `${sp}x`, onclick: () => { editLeftCategory = 'speed'; editDraft.speed = sp; previewAt(playhead).el.playbackRate = sp; syncChrome(); }
            }))),
            zoomSlider),
          h('div', { class: 'st-prop-card stack' + (editLeftCategory === 'color' ? ' is-focused' : '') },
            h('b', { class: 'small', text: msg('色差拉齐与画面监看') }),
            h('label', { class: 'row small' },
              h('input', { type: 'checkbox', checked: editDraft.colorAnchor, onchange: e => { editLeftCategory = 'color'; editDraft.colorAnchor = e.currentTarget.checked; syncChrome(); } }),
              h('span', { text: msg('首尾色差自动拉齐（消除段尾色偏漂移）') })),
            h('label', { class: 'row small' },
              h('input', { type: 'checkbox', checked: grayscaleCheck, onchange: e => { editLeftCategory = 'color'; grayscaleCheck = e.currentTarget.checked; theaterVideoRow.classList.toggle('is-grayscale', grayscaleCheck); syncChrome(); } }),
              h('span', { text: msg('开启画面灰度预检（核查明暗层次对比）') }))),
          h('div', { class: 'row between' },
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('去局部遮罩返修 →'), onclick: () => switchWorkspace('mask') }),
            h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('FFmpeg 生成剪辑版'), onclick: exportEditedVideoVersion }))));
        return;
      }

      if (rightTab === 'lens') {
        const list = [...videoVersions()].reverse();
        setChildren(inspectorBody, h('div', { class: 'stack' },
          h('b', { text: msg`本镜视频版本库（${list.length}）` }),
          list.length ? list.map(v => h('div', { class: 'st-prop-card stack' + (activeVideoId === v.id ? ' is-focused' : '') },
            h('div', { class: 'row between' },
              h('b', { class: 'small', text: msg`第 ${v.number} 版 · ${v.state === 'accepted' ? msg('已采纳 ✓') : v.state === 'rejected' ? msg('已退回') : msg('待审候选')}` }),
              h('span', { class: 'muted small', text: activeVideoId === v.id ? msg('主屏预览中') : '' })),
            h('div', { class: 'st-chip-wrap' },
              h('button', { type: 'button', class: 'st-chip-pill' + (activeVideoId === v.id ? ' active' : ''), text: msg('主屏加载'), onclick: () => { useVideoSource(v.id); } }),
              v.id !== activeVideoId ? h('button', { type: 'button', class: 'st-chip-pill' + (abCompare && compareVideoBId === v.id ? ' active' : ''), text: msg('设为 B 对照'), onclick: () => { compareVideoBId = v.id; abCompare = true; refreshShotMedia(); } }) : null,
              v.state !== 'accepted' ? h('button', { type: 'button', class: 'st-chip-pill', text: msg('✓ 采纳'), onclick: () => decideMediaItem(v, 'approve') }) : null,
              v.state !== 'rejected' ? h('button', { type: 'button', class: 'st-chip-pill', text: msg('退回'), onclick: () => decideMediaItem(v, 'reject', msg('工作站退回重修')) }) : null)))
            : h('p', { class: 'muted small', text: msg('暂无视频版本。') })));
        return;
      }

      setChildren(inspectorBody, h('div', { class: 'st-assistant-wrap stack' },
        h('div', { class: 'st-user-bubble', text: msg`对镜头 ${currentSeq} 进行精剪或重拍` }),
        h('div', { class: 'st-dark-card stack' },
          h('b', { class: 'small', text: msg('小影 · 零费用修补优先策略') }),
          h('span', { class: 'st-dark-sub', text: msg('首尾冻帧、节奏拖沓或两版各好一半时，优先用「智能裁冻帧」或「跨版拼镜」零费用秒出成片；只有主体穿帮时再切到「返修 · 遮罩」修手不换脸。') }),
          h('div', { class: 'row between' },
            h('button', { type: 'button', class: 'st-dark-btn', text: msg('智能检测冻帧'), onclick: runAutoTrimDetect }),
            h('button', { type: 'button', class: 'st-dark-primary-btn', text: msg('+ 派发 AI 新拍一版'), onclick: () => dispatchShotGeneration('video') })))));
      return;
    }

    // ══════════ 4. 返修与遮罩 (mask) 检视器 ══════════
    if (rightTab === 'world') {
      const sizeSlider = h('input', { type: 'range', min: '12', max: '80', step: '2', value: String(maskState.brushSize) });
      sizeSlider.oninput = () => { maskState.brushSize = Number(sizeSlider.value); syncChrome(); };
      const lightPrompt = h('textarea', { rows: 4, class: 'small', value: maskState.prompt, placeholder: msg('描述白色遮罩区域要如何修改（如：把右手多余手指重绘为握紧长剑，保持人物脸部与背景不动）…') });
      lightPrompt.disabled = maskTracker.pending();
      lightPrompt.oninput = () => { maskState.prompt = lightPrompt.value; recordDraft('mask', pendingDraftInput === lightPrompt); pendingDraftInput = lightPrompt; };

      setChildren(inspectorBody, h('div', { class: 'stack' },
        h('div', { class: 'st-prop-card stack is-focused' },
          h('b', { class: 'small', text: msg('1. 选择返修画笔类型') }),
          h('div', { class: 'st-chip-wrap' }, [
            ['inpaint', msg('🖌 重绘遮罩')],
            ['cam_vec', msg('🔵 镜头运镜')],
            ['sub_vec', msg('🟢 主体轨迹')],
            ['note_box', msg('⭕ 问题红框')]
          ].map(([k, l]) => h('button', { type: 'button', class: 'st-chip-pill' + (maskState.brushTool === k ? ' active' : ''), text: l, onclick: () => { maskState.brushTool = k; syncChrome(); } }))),
          h('div', { class: 'row between small' },
            h('span', { class: 'muted', text: msg`画笔粗细：${maskState.brushSize}px` }),
            h('div', { class: 'st-chip-wrap' }, [[18, msg('细')], [34, msg('中')], [58, msg('粗')]].map(([sz, l]) =>
              h('button', { type: 'button', class: 'st-chip-pill' + (maskState.brushSize === sz ? ' active' : ''), text: l, onclick: () => { maskState.brushSize = sz; syncChrome(); } })))),
          sizeSlider),
        h('div', { class: 'st-prop-card stack' },
          h('div', { class: 'row between' },
            h('b', { class: 'small', text: msg`2. 当前帧 ${playhead.toFixed(2)}s · 已绘 ${maskState.strokes.length} 笔` }),
            h('div', { class: 'row' },
              h('button', { type: 'button', class: 'st-mini-btn', text: msg('撤回一笔'), disabled: maskTracker.pending() || !maskState.strokes.length, onclick: () => { maskState.strokes.pop(); syncChrome(); repaintAll(); } }),
              h('button', { type: 'button', class: 'st-mini-btn danger', text: msg('清空'), disabled: maskTracker.pending() || !maskState.strokes.length, onclick: () => { maskState.strokes = []; syncChrome(); repaintAll(); } }))),
          maskTracker.panel(),
          maskFrameList(),
          h('span', { class: 'small muted', text: maskSource() ? msg`底片 v${maskSource().number} · 第 ${Math.round(playhead * sourceFps())} 帧` : msg('请先选择底片') }),
          lightPrompt,
          h('div', { class: 'row between' },
            h('button', { type: 'button', class: 'st-chip-pill', text: msg('仅保存遮罩'), onclick: () => saveMaskAndOptionallyDispatch(false) }),
            h('button', { type: 'button', class: 'st-primary-pill-btn', text: msg('保存并派发返修'), onclick: () => saveMaskAndOptionallyDispatch(true) })))));
      return;
    }

    if (rightTab === 'lens') {
      const list = [...videoVersions()].reverse();
      const dur = activeMediaDuration();
      setChildren(inspectorBody, h('div', { class: 'stack' },
        maskFrameList(),
        h('b', { text: msg('定格取样时刻（快速跳帧画遮罩）') }),
        h('div', { class: 'st-chip-wrap' }, [
          [0, msg('首帧 0.0s')],
          [round2(dur * 0.5), msg`中段 ${round2(dur * 0.5)}s`],
          [round2(Math.max(0, dur - 0.08)), msg`尾帧 ${round2(Math.max(0, dur - 0.08))}s`]
        ].map(([t, l]) => h('button', { type: 'button', class: 'st-chip-pill' + (Math.abs(playhead - t) < 0.08 ? ' active' : ''), text: l, onclick: () => { stopAllPlayback(); seekMediaOrStage(t); syncChrome(); } }))),
        h('b', { text: msg`切换返修底片版本（${list.length}）` }),
        list.length ? list.map(v => h('div', { class: 'st-prop-card stack' + (activeVideoId === v.id ? ' is-focused' : '') },
          h('div', { class: 'row between' },
            h('b', { class: 'small', text: msg`第 ${v.number} 版 · ${v.state === 'accepted' ? msg('已采纳 ✓') : msg('候选版')}` }),
            h('button', { type: 'button', class: 'st-chip-pill' + (activeVideoId === v.id ? ' active' : ''), text: activeVideoId === v.id ? msg('当前底片') : msg('选为底片'), onclick: () => { useVideoSource(v.id); } })),
          activeVideoId !== v.id ? h('button', { type: 'button', class: 'st-chip-pill', text: msg('与当前底片同步对比'), onclick: () => {
            const at = maskState.at;
            compareVideoBId = v.id; abCompare = true;
            switchWorkspace('edit'); refreshShotMedia(); seekMediaOrStage(at);
          } }) : null))
          : h('p', { class: 'muted small', text: msg('当前无视频版本，正在以首帧或 3D 舞台帧作为返修底片。') })));
      return;
    }

    const promptBox = h('textarea', { rows: 4, class: 'st-dark-textarea', value: maskState.prompt, placeholder: msg('描述白色遮罩区域要如何修改…') });
    promptBox.disabled = maskTracker.pending();
    promptBox.oninput = () => { maskState.prompt = promptBox.value; recordDraft('mask', pendingDraftInput === promptBox); pendingDraftInput = promptBox; };
    setChildren(inspectorBody, h('div', { class: 'st-assistant-wrap stack' },
      h('div', { class: 'st-user-bubble', text: msg('局部重绘遮罩 + 手绘运镜返修') }),
      h('div', { class: 'st-dark-card stack' },
        h('b', { class: 'small', text: msg('白色涂抹区重绘 · 黑色背景锁脸锁构图') }),
        h('span', { class: 'st-dark-sub', text: msg`当前停在第 ${playhead.toFixed(2)}s 帧 · 已绘制 ${maskState.strokes.length} 笔` }),
        h('div', { class: 'st-chip-wrap' }, [
          ['inpaint', msg('🖌 重绘遮罩')],
          ['cam_vec', msg('🔵 镜头运镜')],
          ['sub_vec', msg('🟢 主体轨迹')],
          ['note_box', msg('⭕ 问题红框')]
        ].map(([k, l]) => h('button', { type: 'button', class: 'st-dark-pill' + (maskState.brushTool === k ? ' active' : ''), text: l, onclick: () => { maskState.brushTool = k; syncChrome(); } }))),
        promptBox,
        h('div', { class: 'row between' },
          h('button', { type: 'button', class: 'st-dark-btn', text: msg('仅保存遮罩'), onclick: () => saveMaskAndOptionallyDispatch(false) }),
          h('button', { type: 'button', class: 'st-dark-primary-btn', text: msg('保存并派发返修'), onclick: () => saveMaskAndOptionallyDispatch(true) })))));
  }

  function syncChrome() {
    const envEval = evaluateStageEnvironment(stage.environment);
    weatherChipBtn.textContent = `${envEval.icon} ${envEval.timeText}`;
    if (workspace === 'edit' && !tlDragMode && entries.edit) recordDraft('edit');
    if (workspace === 'mask' && !activeMaskStroke) recordDraft('mask');
    updateDraftButtons();

    for (const [k, btn] of wsTabButtons.entries()) btn.classList.toggle('active', workspace === k);

    stageViewportLayer.hidden = workspace !== 'stage';
    pipWrap.hidden = workspace !== 'stage' || !showSecondScreen || mainViewMode === 'camera';
    mediaStageLayer.hidden = !(workspace === 'voice' || workspace === 'edit');
    voiceVisCanvas.hidden = workspace !== 'voice';
    maskStageLayer.hidden = workspace !== 'mask';
    if (workspace !== 'stage') pinPopover.hidden = true;

    timelineDrawer.hidden = !showTimeline;
    rightInspector.hidden = !showInspector;
    mobileInspector.textContent = showInspector ? msg('收起') : msg('属性');
    mobileInspector.setAttribute('aria-expanded', String(showInspector));
    dialog.dataset.area = workspace;
    dialog.classList.toggle('timeline-collapsed', !showTimeline);
    dialog.classList.toggle('inspector-collapsed', !showInspector);

    showPreviewSource();
    renderTopRightActions();
    renderLeftRail();
    renderBottomDockAndTimelineBar();
    renderInspectorContent();
  }

  function resizeViewportCanvases() {
    const rect = dialog.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(640, Math.round((rect.width || window.innerWidth - 20) * dpr));
    const hPx = Math.max(420, Math.round((rect.height || window.innerHeight - 20) * dpr));
    if (mainGlCanvas.width !== w || mainGlCanvas.height !== hPx) {
      mainGlCanvas.width = mainHudCanvas.width = w;
      mainGlCanvas.height = mainHudCanvas.height = hPx;
    }
    const pipDim = resolveOutputSize(stage.aspectRatio || '9:16', 300);
    if (pipGlCanvas.width !== pipDim.width || pipGlCanvas.height !== pipDim.height) {
      pipGlCanvas.width = pipHudCanvas.width = pipDim.width;
      pipGlCanvas.height = pipHudCanvas.height = pipDim.height;
    }
  }

  function repaintAll() {
    const dur = activeMediaDuration();
    const fps = workspace === 'stage' ? 24 : sourceFps();
    timeReadout.textContent = `${fmtTimecode(playhead)} / ${fmtTimecode(dur)} · ${Math.round(playhead * fps)}/${Math.round(dur * fps)}f`;

    if (workspace === 'stage') {
      resizeViewportCanvases();
      const depthRange = computeDepthBounds();
      lastRenderInfo = renderStageToCanvas({
        canvas: mainGlCanvas, pipeline: mainPipe, stageScene: stage, viewMode: mainViewMode, orbitState, playhead,
        renderMode: mainViewMode === 'camera' ? renderMode : (['depth', 'normal', 'pose'].includes(renderMode) ? renderMode : 'beauty'),
        depthRange
      });
      lastHudMeta = drawStudioHudOverlay({ overlay: mainHudCanvas, stageScene: stage, renderInfo: lastRenderInfo, selection, viewMode: mainViewMode, toolMode, pinCandidate, showGuides: true, playhead });

      if (showSecondScreen && mainViewMode !== 'camera') {
        const pipInfo = renderStageToCanvas({ canvas: pipGlCanvas, pipeline: pipPipe, stageScene: stage, viewMode: 'camera', orbitState, playhead, renderMode, depthRange });
        drawStudioHudOverlay({ overlay: pipHudCanvas, stageScene: stage, renderInfo: pipInfo, selection, viewMode: 'camera', toolMode, pinCandidate: null, showGuides: true, playhead });
        pipTitleLabel.textContent = `${currentCamera()?.name || msg('主摄影机')} · ${Math.round(pipInfo.camEval.focalLength)}mm`;
      }
      if (showTimeline) lastStageTlMeta = drawStage3dTimeline(timelineCanvas, stage, playhead, selection, activeVoiceObj(), shotMeta);

      reviewFloatingToast.hidden = !showReviewPopover;
      if (showReviewPopover) {
        const snapshot = JSON.stringify(stage);
        if (lastReviewedStage !== snapshot) {
          lastReviewedStage = snapshot;
          const geoNotes = reviewStageGeometry(stage);
          setChildren(reviewFloatingToast, geoNotes.length
            ? h('div', { class: 'stack small' }, h('b', { text: msg('全镜几何自检') }),
              geoNotes.map(n => h('div', { class: 'warn-text' }, n.message,
                (n.intervals || []).map(({ start, end }) => h('button', {
                  type: 'button', class: 'st-mini-btn', text: msg`查看 ${start.toFixed(2)}s`,
                  onclick: () => {
                    stopAllPlayback();
                    if (n.actorId) selection = { kind: 'actor', id: n.actorId };
                    mainViewMode = 'camera'; seekMediaOrStage((start + end) / 2); syncChrome();
                  }
                })))))
            : h('div', { class: 'ok-text small', text: msg`全镜几何自检通过 · 深度 [${depthRange.near}m, ${depthRange.far}m]` }));
        }
      }
      return;
    }

    reviewFloatingToast.hidden = true;
    if (workspace === 'voice') {
      const vox = activeVoiceObj();
      const sample = !auditionAudioEl.paused && auditionSample;
      const wave = sample ? null : vox ? voiceWaveData : videoWaveData;
      const total = wave?.duration || dur;
      const direction = vox?.inputs?.voiceDirection;
      drawVoiceVisualizerCanvas(
        voiceVisCanvas,
        wave,
        sample ? voiceState.auditionProgress : clamp(playhead / total, 0, 1),
        sample ? sample.speaker : shotMeta.speaker || voiceState.character,
        sample ? sample.line : vox ? direction?.cleanLine || vox.inputs?.text || msg`配音 v${vox.number}` : voiceDirection.cleanLine || shotMeta.line || '',
        sample ? msg('试听声线') : vox ? `v${vox.number}` : msg('原声')
      );
    }

    if (workspace === 'mask') {
      const bgEl = !primaryVideoEl.hidden && primaryVideoEl.readyState >= 2
        ? primaryVideoEl
        : (!fallbackPosterImg.hidden && fallbackPosterImg.naturalWidth > 0 ? fallbackPosterImg : mainGlCanvas);
      renderMaskRepairCanvas({ canvas: maskCanvas, bgSourceEl: bgEl, strokes: maskTracker.overlay() || maskState.strokes, showGoldenGuides: maskState.showGoldenGuides });
    }

    if (showTimeline) {
      lastMediaTlMeta = drawMediaNleTimeline({
        canvas: timelineCanvas,
        duration: dur,
        playhead,
        fps,
        editDraft,
        filmstrip: filmstripData,
        videoWave: videoWaveData,
        voiceWave: voiceWaveData,
        activeVideo: activeVideoObj(),
        secondVideo: endingVideo(),
        activeVoice: activeVoiceObj(),
        shotMeta,
        autoFoleyCues
      });
    }
  }

  // ── 3D 视口交互 ──────────────────────────────────────────────────────
  let activeDrag = null;
  const canvasCoords = e => {
    const rect = mainHudCanvas.getBoundingClientRect();
    return { cx: (e.clientX - rect.left) * (mainHudCanvas.width / Math.max(1, rect.width)), cy: (e.clientY - rect.top) * (mainHudCanvas.height / Math.max(1, rect.height)) };
  };
  const applySnap = v => snapGrid ? Math.round(v * 2) / 2 : round2(v);
  const selectedObjRef = () => {
    if (selection?.kind === 'actor') return (stage.actors || []).find(a => a.id === selection.id) || null;
    if (selection?.kind === 'prop') return (stage.props || []).find(p => p.id === selection.id) || null;
    if (selection?.kind === 'marker') return (stage.markers || []).find(m => m.id === selection.id) || null;
    if (selection?.kind === 'camera') return currentCamera() || null;
    return null;
  };

  function currentCamera() { return stageCameraAt(stage, playhead); }
  function manualStageKey(remove) {
    stopAllPlayback();
    const obj = selectedObjRef();
    if (!obj || selection.kind === 'marker') return toast(msg('请先选中演员、机位或布景组件'));
    const t = stageKeyTime(playhead, stage.duration);
    if (remove) {
      const index = obj.keyframes?.findIndex(k => k.time === t) ?? -1;
      if (index < 0) return toast(msg('当前帧没有关键帧，点击轨道上的菱形可定位'));
      obj.keyframes.splice(index, 1);
    } else writeStageKeyframe(stage, obj, selection.kind, t);
    pushHistory(); seekMediaOrStage(t);
  }
  function currentTransform(obj, kind) {
    if (kind === 'actor') return evaluateActorSkeletonAt(obj, playhead, stage.duration);
    if (kind === 'camera') return evaluateStageCameraAt(stage, playhead);
    return evaluateStagePropAt(obj, playhead);
  }
  function editTransform(obj, kind, patch) {
    const t = stageKeyTime(playhead, stage.duration);
    if (kind !== 'marker' && (autoKeyframe || obj.keyframes?.some(k => k.time === t))) {
      writeStageKeyframe(stage, obj, kind, t, patch);
    } else {
      // 关闭自动落帧时，非关键帧处的调整平移整条轨迹。
      const evaluated = currentTransform(obj, kind);
      for (const [field, value] of Object.entries(patch)) {
        if (Array.isArray(value)) {
          const delta = value.map((v, i) => v - evaluated[field][i]);
          const shift = pt => pt.map((n, i) => round2(n + delta[i]));
          obj[field] = shift(obj[field] || evaluated[field]);
          if (field === 'position' && obj.motionPath?.points) obj.motionPath.points = obj.motionPath.points.map(shift);
        } else obj[field] = value + ((obj[field] ?? evaluated[field] ?? 0) - (evaluated[field] ?? 0));
      }
    }
  }

  mainHudCanvas.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (!lastRenderInfo || mainViewMode === 'camera') return;
    const { cx, cy } = canvasCoords(e);
    const hit = screenRayToPlaneY(lastRenderInfo.projMat, lastRenderInfo.viewMat, cx, cy, mainHudCanvas.width, mainHudCanvas.height, 0);
    if (hit) { pinCandidate = hit; rebuildPinPopover(); repaintAll(); }
  });

  mainHudCanvas.addEventListener('pointerdown', e => {
    if (e.button === 2) return;
    stopAllPlayback();
    e.preventDefault();
    mainHudCanvas.setPointerCapture?.(e.pointerId);
    const { cx, cy } = canvasCoords(e);
    const hitGround = lastRenderInfo ? screenRayToPlaneY(lastRenderInfo.projMat, lastRenderInfo.viewMat, cx, cy, mainHudCanvas.width, mainHudCanvas.height, 0) : null;

    if (toolMode === 'pin' && hitGround) { pinCandidate = hitGround; rebuildPinPopover(); repaintAll(); return; }
    if (toolMode === 'draw_path' && hitGround) {
      if (selection?.kind === 'camera') currentCamera().motionPath = { points: [[hitGround[0], currentCamera().position?.[1] || 1.6, hitGround[2]]], speed: 'walk', curve: true, orientToPath: false };
      else {
        const act = (stage.actors || []).find(a => selection?.kind === 'actor' && a.id === selection.id) || stage.actors?.[0];
        if (act) { selection = { kind: 'actor', id: act.id }; act.motionPath = { points: [[act.position[0], 0, act.position[2]], [hitGround[0], 0, hitGround[2]]], speed: 'walk', curve: true, orientToPath: true, easing: 'smooth', holds: [] }; }
      }
      activeDrag = { mode: 'draw_path', lastPt: hitGround }; repaintAll(); return;
    }

    const dprScale = mainHudCanvas.width / Math.max(1, mainHudCanvas.clientWidth || 1000);
    const hitAxis = (lastHudMeta.gizmoHandles || []).find(g => Math.hypot(g.e2.x - cx, g.e2.y - cy) < 22 * dprScale);
    if (hitAxis && selectedObjRef()) {
      activeDrag = { mode: 'axis', axis: hitAxis.axis, o2: hitAxis.o2, e2: hitAxis.e2, startX: cx, startY: cy, startPos: [...currentTransform(selectedObjRef(), selection.kind).position] };
      return;
    }

    const hitEnt = (lastHudMeta.entityHits || []).find(it => Math.hypot(it.x - cx, it.y - cy) <= it.r * dprScale);
    if (hitEnt) {
      selection = { kind: hitEnt.kind, id: hitEnt.id };
      pinCandidate = null; rebuildPinPopover(); syncChrome();
      const obj = selectedObjRef();
      if (obj && toolMode !== 'select') {
        const at = currentTransform(obj, hitEnt.kind);
        activeDrag = { mode: toolMode, startX: e.clientX, startY: e.clientY, startPos: [...at.position],
          startYaw: Number(at.yawDeg || at.rollDeg) || 0, startLens: at.focalLength || 35,
          startScale: Number(at.scale) || (at.height ? at.height / 1.75 : 1), planeY: at.position[1] || 0 };
      }
      repaintAll(); return;
    }

    if (e.shiftKey) activeDrag = { mode: 'pan_orbit', startX: e.clientX, startY: e.clientY, startTarget: [...orbitState.target] };
    else if (mainViewMode === 'camera') activeDrag = { mode: 'aim_camera', startX: e.clientX, startY: e.clientY, startTarget: evaluateStageCameraAt(stage, playhead).target };
    else activeDrag = { mode: 'orbit', startX: e.clientX, startY: e.clientY, yaw: orbitState.yawDeg, pitch: orbitState.pitchDeg };
  });

  mainHudCanvas.addEventListener('pointermove', e => {
    if (!activeDrag) return;
    const { cx, cy } = canvasCoords(e);
    if (activeDrag.mode === 'orbit') {
      orbitState.yawDeg = activeDrag.yaw - (e.clientX - activeDrag.startX) * 0.42;
      orbitState.pitchDeg = clamp(activeDrag.pitch + (e.clientY - activeDrag.startY) * 0.34, 4, 84);
      repaintAll(); return;
    }
    if (activeDrag.mode === 'pan_orbit') {
      const yr = (orbitState.yawDeg * Math.PI) / 180;
      const dx = -(e.clientX - activeDrag.startX) * 0.018, dz = -(e.clientY - activeDrag.startY) * 0.018;
      orbitState.target = [activeDrag.startTarget[0] + dx * Math.cos(yr) + dz * Math.sin(yr), activeDrag.startTarget[1], activeDrag.startTarget[2] - dx * Math.sin(yr) + dz * Math.cos(yr)];
      repaintAll(); return;
    }
    if (activeDrag.mode === 'aim_camera') {
      editTransform(currentCamera(), 'camera', { target: [round2(activeDrag.startTarget[0] - (e.clientX - activeDrag.startX) * 0.01), round2(clamp(activeDrag.startTarget[1] + (e.clientY - activeDrag.startY) * 0.01, 0.1, 6)), activeDrag.startTarget[2]] });
      dirty = true; repaintAll(); return;
    }
    const obj = selectedObjRef();
    if (!obj) return;
    if (activeDrag.mode === 'axis') {
      const vx = activeDrag.e2.x - activeDrag.o2.x, vy = activeDrag.e2.y - activeDrag.o2.y;
      const proj = ((cx - activeDrag.startX) * vx + (cy - activeDrag.startY) * vy) / Math.max(16, vx * vx + vy * vy);
      const nextPos = [...activeDrag.startPos];
      const idx = activeDrag.axis === 'x' ? 0 : activeDrag.axis === 'y' ? 1 : 2;
      nextPos[idx] = idx === 1 && selection?.kind !== 'camera' ? Math.max(0, round2(nextPos[idx] + proj * 1.45)) : applySnap(nextPos[idx] + proj * 1.45);
      editTransform(obj, selection.kind, { position: nextPos }); dirty = true; repaintAll(); return;
    }
    if (activeDrag.mode === 'move' && lastRenderInfo) {
      const hit = screenRayToPlaneY(lastRenderInfo.projMat, lastRenderInfo.viewMat, cx, cy, mainHudCanvas.width, mainHudCanvas.height, activeDrag.planeY || 0);
      if (hit) { editTransform(obj, selection.kind, { position: [applySnap(hit[0]), activeDrag.planeY || 0, applySnap(hit[2])] }); dirty = true; repaintAll(); }
      return;
    }
    if (activeDrag.mode === 'rotate') {
      editTransform(obj, selection.kind, { [selection.kind === 'camera' ? 'rollDeg' : 'yawDeg']: ((Math.round(activeDrag.startYaw + (e.clientX - activeDrag.startX) * 0.8) + 540) % 360) - 180 });
      dirty = true; repaintAll(); return;
    }
    if (activeDrag.mode === 'scale') {
      const f = clamp(activeDrag.startScale + (activeDrag.startY - e.clientY) * 0.008, 0.35, 3.0);
      editTransform(obj, selection.kind, selection.kind === 'actor' ? { height: round2(clamp(1.75 * f, 1.1, 2.4)) }
        : selection.kind === 'camera' ? { focalLength: clamp(Math.round(activeDrag.startLens * f), 14, 180) } : { scale: round2(f) });
      dirty = true; repaintAll(); return;
    }
    if (activeDrag.mode === 'draw_path' && lastRenderInfo) {
      const hit = screenRayToPlaneY(lastRenderInfo.projMat, lastRenderInfo.viewMat, cx, cy, mainHudCanvas.width, mainHudCanvas.height, 0);
      if (hit && Math.hypot(hit[0] - activeDrag.lastPt[0], hit[2] - activeDrag.lastPt[2]) >= 0.55) {
        activeDrag.lastPt = hit;
        if (selection?.kind === 'camera') currentCamera().motionPath?.points.push([hit[0], currentCamera().position?.[1] || 1.6, hit[2]]);
        else (stage.actors || []).find(a => a.id === selection.id)?.motionPath?.points.push([hit[0], 0, hit[2]]);
        dirty = true; repaintAll();
      }
    }
  });
  mainHudCanvas.addEventListener('pointerup', () => {
    if (activeDrag && ['axis', 'move', 'rotate', 'scale', 'aim_camera', 'draw_path'].includes(activeDrag.mode)) pushHistory();
    activeDrag = null;
  });
  mainHudCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    const f = e.deltaY > 0 ? 1.1 : 0.91;
    if (mainViewMode === 'orbit') orbitState.radius = clamp(orbitState.radius * f, 2.2, 46);
    else if (mainViewMode === 'camera') {
      editTransform(currentCamera(), 'camera', { focalLength: clamp(Math.round(evaluateStageCameraAt(stage, playhead).focalLength / f), 14, 180) });
      pushHistory();
    }
    else orbitState.orthoSpan = clamp((orbitState.orthoSpan || 9.5) * f, 2.5, 30);
    repaintAll();
  }, { passive: false });

  // ── 返修遮罩画板交互 ──────────────────────────────────────────────────
  function maskFrameReady() {
    if (!maskSource() || maskSource().id !== activeSource || entries.mask?.loading) return false;
    if (!activeVideoObj()) return fallbackPosterImg.naturalWidth > 0 && fallbackPosterImg.getAttribute('src') === mediaUrl(activeSource);
    return primaryVideoEl.getAttribute('src') === mediaUrl(activeSource) && primaryVideoEl.readyState >= 2 &&
      !primaryVideoEl.seeking && Math.abs(primaryVideoEl.currentTime - maskState.at) < Math.max(0.005, 0.51 / sourceFps());
  }
  let activeMaskStroke = null;
  const maskNormPt = e => {
    const r = maskCanvas.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1), clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1)];
  };
  maskCanvas.addEventListener('pointerdown', e => {
    e.preventDefault();
    if (maskTracker.pending()) return toast(msg('请先保存或取消跟踪预览，再修正笔迹'));
    maskCanvas.setPointerCapture?.(e.pointerId);
    if (!maskFrameReady()) return toast(msg('请先载入视频或首帧并等待定位完成'));
    const [nx, ny] = maskNormPt(e);
    activeMaskStroke = maskState.brushTool === 'inpaint'
      ? { kind: 'inpaint', brushSize: maskState.brushSize, pts: [[nx, ny]] }
      : { kind: maskState.brushTool, x1: nx, y1: ny, x2: nx, y2: ny };
    maskState.strokes.push(activeMaskStroke);
    syncChrome(); repaintAll();
  });
  maskCanvas.addEventListener('pointermove', e => {
    if (!activeMaskStroke) return;
    const [nx, ny] = maskNormPt(e);
    if (activeMaskStroke.kind === 'inpaint') activeMaskStroke.pts.push([nx, ny]);
    else { activeMaskStroke.x2 = nx; activeMaskStroke.y2 = ny; }
    repaintAll();
  });
  function finishStroke() {
    if (!activeMaskStroke) return;
    // A single tap needs a non-empty line segment for round canvas caps.
    if (activeMaskStroke.kind === 'inpaint' && activeMaskStroke.pts.length === 1) {
      const [x,y] = activeMaskStroke.pts[0];
      activeMaskStroke.pts.push([x + (x < 0.5 ? 0.0001 : -0.0001),y]);
    }
    activeMaskStroke = null; recordDraft('mask'); syncChrome(); repaintAll();
  }
  maskCanvas.addEventListener('pointerup', finishStroke);
  maskCanvas.addEventListener('pointercancel', finishStroke);

  // ── 全局快捷键（Space 播放 / I 入点 / O 出点 / ←→ 逐帧 / W E R 3D变换 / Cmd+Z 撤销）──
  const onKeyDown = e => {
    if (!dialog.open) return;
    const tag = document.activeElement?.tagName;
    if (!embedded && dialog !== [...document.querySelectorAll('dialog[open]')].at(-1)) return;
    if (embedded && document.querySelector('dialog[open]')) return;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); toggleUnifiedPlay(); }
    else if (e.key === 'ArrowLeft' && workspace !== 'stage') { e.preventDefault(); stopAllPlayback(); seekMediaOrStage(frameStep(playhead, -1, sourceFps())); }
    else if (e.key === 'ArrowRight' && workspace !== 'stage') { e.preventDefault(); stopAllPlayback(); seekMediaOrStage(frameStep(playhead, 1, sourceFps())); }
    else if (k === 'i' && workspace === 'edit') { e.preventDefault(); editDraft.headCut = round2(clamp(playhead, 0, Math.max(0, activeMediaDuration() - editDraft.tailCut - 0.25))); syncChrome(); repaintAll(); }
    else if (k === 'o' && workspace === 'edit') { e.preventDefault(); const outP = clamp(playhead, editDraft.headCut + 0.25, activeMediaDuration()); editDraft.tailCut = round2(Math.max(0, activeMediaDuration() - outP)); syncChrome(); repaintAll(); }
    else if (workspace === 'stage' && k === 'w') { toolMode = 'move'; syncChrome(); repaintAll(); }
    else if (workspace === 'stage' && k === 'e') { toolMode = 'rotate'; syncChrome(); repaintAll(); }
    else if (workspace === 'stage' && k === 'r') { toolMode = 'scale'; syncChrome(); repaintAll(); }
  };
  window.addEventListener('keydown', onKeyDown);
  let wasCompact = smallScreen.matches;
  const onResize = () => {
    if (!dialog.open) return;
    if (smallScreen.matches !== wasCompact) { wasCompact = smallScreen.matches; showInspector = !wasCompact; syncChrome(); }
    repaintAll();
  };
  window.addEventListener('resize', onResize);
  timelineCanvas.addEventListener('studio-theme', repaintAll);
  const hostResize = embedded && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  hostResize?.observe(embedInto);

  dialog.append(
    h('div', { class: 'st-studio-shell' },
      stageViewportLayer,
      mediaStageLayer,
      maskStageLayer,
      embedded
        ? h('div', { class: 'vs-shot-toolbar' }, topLeftPill, topCenterPill, topRightPill)
        : [topLeftPill, topCenterPill, topRightPill],
      reviewFloatingToast,
      leftDock,
      pinPopover,
      pipWrap,
      rightInspector,
      bottomActionDock,
      timelineDrawer)
  );

  const protectDraft = e => { if (book.failed()) { e.preventDefault(); e.returnValue = ''; } };
  const cleanup = () => {
    if (!alive) return;
    alive = false;
    stopAllPlayback();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onResize);
    hostResize?.disconnect();
    window.removeEventListener('beforeunload', protectDraft);
    dialog.remove();
  };
  if (embedded) dialog.close = cleanup;
  else dialog.addEventListener('close', cleanup, { once: true });

  for (const element of [primaryVideoEl, fallbackPosterImg, spliceVideoEl]) {
    for (const event of ['loadedmetadata', 'loadeddata', 'seeked', 'load']) element.addEventListener(event, () => {
      if (dialog.open) { syncMaskCanvasAspect(); repaintAll(); }
    });
  }
  dialog.addEventListener('focusout', () => { pendingDraftInput = null; });
  restoreShotDrafts();
  if (!embedded) dialog.addEventListener('cancel', e => { if (!canLeave()) e.preventDefault(); });
  window.addEventListener('beforeunload', protectDraft);
  if (embedded) {
    setChildren(embedInto, dialog);
  } else {
    document.body.append(dialog);
    dialog.showModal();
  }
  syncChrome();
  repaintAll();
  refreshShotMedia();
  return {
    switchWorkspace,
    switchShot: switchEpisodeShot,
    destroy: cleanup,
    getWorkspace: () => workspace,
    getSeq: () => currentSeq
  };
}

export const openDirectorStudioDialog = openStageEditorDialog;

/**
 * 单图零 WebGL 轻量 3D 球面视角微调仪（水平 ±180° / 俯仰 ±60° / 景别距离）。
 */
export function openCameraAngleGizmoDialog({ initialRotate = 0, initialTilt = 0, initialDistance = 5, onApply }) {
  let rotate = initialRotate, tilt = initialTilt, dist = initialDistance;
  const gizmoCanvas = h('canvas', { width: 280, height: 240, class: 'angle-gizmo-canvas' });
  const summaryText = h('div', { class: 'small' });

  function describeAngle() {
    const hWord = Math.abs(rotate) <= 15 ? msg('正面平对主体') : Math.abs(rotate) >= 155 ? msg('绕至主体正背面（反打/背影）') : rotate > 0 ? msg`向右环绕 ${rotate}°（主体右前/右侧面）` : msg`向左环绕 ${Math.abs(rotate)}°（主体左前/左侧面）`;
    const vWord = Math.abs(tilt) <= 10 ? msg('平视机位') : tilt > 0 ? msg`高机位俯拍 ${tilt}°` : msg`低机位仰拍 ${Math.abs(tilt)}°`;
    const dWord = dist <= 3 ? msg('近景特写') : dist >= 7 ? msg('全景远拉') : msg('中景标准物距');
    return `${dWord}，${hWord}，${vWord}`;
  }

  function paintGizmo() {
    const ctx = gizmoCanvas.getContext('2d'), w = gizmoCanvas.width, ht = gizmoCanvas.height;
    ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, w, ht);
    const cx = w / 2, cy = ht / 2, r = 82;
    ctx.strokeStyle = 'rgba(148,163,184,0.28)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy, r, r * 0.35, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy, r * 0.35, r, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#334155'; ctx.fillRect(cx - 18, cy - 26, 36, 52);
    ctx.strokeStyle = '#94a3b8'; ctx.strokeRect(cx - 18, cy - 26, 36, 52);
    const yaw = (rotate * Math.PI) / 180, pitch = (tilt * Math.PI) / 180;
    const px = cx + Math.sin(yaw) * Math.cos(pitch) * r, py = cy - Math.sin(pitch) * r;
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(cx, cy); ctx.stroke();
    ctx.fillStyle = Math.cos(yaw) >= 0 ? '#38bdf8' : '#f59e0b'; ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
    summaryText.textContent = msg`镜头角度指令：${describeAngle()}`;
  }

  let drag = null;
  gizmoCanvas.addEventListener('pointerdown', e => { gizmoCanvas.setPointerCapture?.(e.pointerId); drag = { x: e.clientX, y: e.clientY, r: rotate, t: tilt }; });
  gizmoCanvas.addEventListener('pointermove', e => { if (!drag) return; rotate = clamp(Math.round(drag.r + (e.clientX - drag.x) / 1.4), -180, 180); tilt = clamp(Math.round(drag.t - (e.clientY - drag.y) / 1.8), -60, 60); paintGizmo(); });
  gizmoCanvas.addEventListener('pointerup', () => { drag = null; });

  const distRange = h('input', { type: 'range', min: '1', max: '10', step: '1', value: String(dist) });
  distRange.oninput = () => { dist = Number(distRange.value) || 5; paintGizmo(); };

  const dlg = h('dialog', { class: 'angle-gizmo-dialog' });
  dlg.append(h('div', { class: 'stack' },
    h('div', { class: 'row between' }, h('h3', { text: msg('3D 球面机位换角微调') }), h('button', { type: 'button', class: 'small', text: msg('关闭'), onclick: () => dlg.close() })),
    h('div', { class: 'small muted', text: msg('拖拽球面蓝色机位点旋转水平/俯仰角度，滑杆调节物距景别：') }),
    gizmoCanvas,
    h('label', { class: 'row small' }, h('span', { text: msg('景别物距（近→远）') }), distRange),
    summaryText,
    h('div', { class: 'row between' },
      h('button', { type: 'button', class: 'small', text: msg('重置正面平视'), onclick: () => { rotate = 0; tilt = 0; dist = 5; distRange.value = '5'; paintGizmo(); } }),
      h('button', { type: 'button', class: 'primary small', text: msg('应用机位角度指令'), onclick: () => { onApply?.({ rotate, tilt, distance: dist, promptDirective: describeAngle() }); dlg.close(); } }))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  paintGizmo();
}
