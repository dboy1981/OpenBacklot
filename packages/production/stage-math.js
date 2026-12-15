// 3D 导演预演舞台数学与几何内核（深度借鉴 ddcat-ai/open-ai-canvas previs 子系统，MIT 兼容，零第三方依赖）
// Node 服务端（inspect_stage / Blender previz.py 桥接 / 单测）与浏览器工作台（/stage-math.js）同源共用。

export const STAGE_SENSOR_WIDTH_MM = 36; // Super35 / 全画幅水平基准宽度，恒定水平视场语义
export const STAGE_GROUND_Y = 0;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = v => Math.round((Number(v) || 0) * 1000) / 1000;
const deg2rad = d => (d * Math.PI) / 180;
const rad2deg = r => (r * 180) / Math.PI;

export const STAGE_ASPECT_RATIOS = Object.freeze({
  '9:16': 9 / 16,
  '3:4': 3 / 4,
  '1:1': 1,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  '21:9': 21 / 9,
  '2.39:1': 2.39
});

export const STAGE_SHOT_SIZES = Object.freeze({
  extreme_close_up: { code: 'ECU', label: '大特写', extent: 0.18, aimRatio: 0.92, eyeRatio: 0.92, defaultLens: 85 },
  close_up: { code: 'CU', label: '近景特写', extent: 0.34, aimRatio: 0.88, eyeRatio: 0.90, defaultLens: 65 },
  medium: { code: 'MS', label: '中景', extent: 0.66, aimRatio: 0.74, eyeRatio: 0.86, defaultLens: 50 },
  full: { code: 'FS', label: '全景', extent: 1.35, aimRatio: 0.52, eyeRatio: 0.82, defaultLens: 35 },
  wide: { code: 'WS', label: '远景', extent: 3.2, aimRatio: 0.50, eyeRatio: 0.95, defaultLens: 28 },
  extreme_wide: { code: 'EWS', label: '大远景', extent: 8.5, aimRatio: 0.50, eyeRatio: 2.20, defaultLens: 24 }
});

export const STAGE_VIEW_MODES = Object.freeze([
  { mode: 'free', label: '3D', orbit: true, framed: false, projection: 'perspective', hint: '自由环绕摆场视角' },
  { mode: 'camera', label: 'CAM', orbit: false, framed: true, projection: 'perspective', hint: '锁定当前镜头摄影机（所见即成片）' },
  { mode: 'top', label: 'TOP', orbit: false, framed: false, projection: 'orthographic', hint: '正交战术俯视盘' },
  { mode: 'front', label: 'FRONT', orbit: false, framed: false, projection: 'orthographic', hint: '正交正视图' },
  { mode: 'left', label: 'SIDE', orbit: false, framed: false, projection: 'orthographic', hint: '正交侧视图' }
]);

// ── 1. Super35 36mm 镜头光学真源 ──────────────────────────────────────────────

export function aspectRatioValue(aspect = '9:16', fallbackViewport = 9 / 16) {
  if (typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0) return aspect;
  return STAGE_ASPECT_RATIOS[aspect] ?? (Number.isFinite(fallbackViewport) && fallbackViewport > 0 ? fallbackViewport : 9 / 16);
}

export function horizontalFov(focalLengthMm = 50) {
  const f = Number.isFinite(Number(focalLengthMm)) ? Math.max(8, Number(focalLengthMm)) : 50;
  return rad2deg(2 * Math.atan(STAGE_SENSOR_WIDTH_MM / (2 * f)));
}

export function verticalFov(focalLengthMm = 50, aspect = 9 / 16) {
  const a = aspectRatioValue(aspect);
  const halfH = deg2rad(horizontalFov(focalLengthMm)) / 2;
  return rad2deg(2 * Math.atan(Math.tan(halfH) / a));
}

/**
 * 景别取景物距：画面短边恰好框住 extentMeters 米时，摄影机到主体的物理距离（下限 0.35m 防穿模）。
 */
export function framingDistance(extentMeters = 0.66, focalLengthMm = 50, aspect = 9 / 16) {
  const a = aspectRatioValue(aspect);
  const halfH = deg2rad(horizontalFov(focalLengthMm)) / 2;
  const halfShort = a >= 1 ? Math.tan(halfH) / a : Math.tan(halfH);
  const ext = Number.isFinite(Number(extentMeters)) && Number(extentMeters) > 0 ? Number(extentMeters) : 1;
  return round3(Math.max(0.35, ext / (2 * halfShort)));
}

export function resolveSafeFrame(container = { width: 540, height: 960 }, aspect = '9:16') {
  const w = Math.max(1, Number(container.width) || 540);
  const h = Math.max(1, Number(container.height) || 960);
  const a = aspectRatioValue(aspect, w / h);
  const fitW = Math.min(w, h * a);
  const fitH = fitW / a;
  return {
    width: Math.round(fitW),
    height: Math.round(fitH),
    left: Math.round((w - fitW) / 2),
    top: Math.round((h - fitH) / 2)
  };
}

export function resolveOutputSize(aspect = '9:16', longEdge = 1280) {
  const edge = clamp(Number(longEdge) || 1280, 64, 4096);
  const a = aspectRatioValue(aspect);
  const even = v => Math.max(2, Math.round(v / 2) * 2);
  return a >= 1
    ? { width: even(edge), height: even(edge / a) }
    : { width: even(edge * a), height: even(edge) };
}

/**
 * 整镜锁定固定米制深度区间 [near, far]（禁止逐帧自动归一化，彻底消除深度控制视频闪烁）。
 */
export function resolveFixedDepthRange({ cameraPositions = [], objectPositions = [], maxFar = 80 } = {}) {
  const dists = [];
  for (const c of cameraPositions) {
    for (const o of objectPositions) {
      const d = Math.hypot((o[0] || 0) - (c[0] || 0), (o[1] || 0) - (c[1] || 0), (o[2] || 0) - (c[2] || 0));
      if (Number.isFinite(d)) dists.push(d);
    }
  }
  const cap = Math.max(4, Number(maxFar) || 80);
  if (!dists.length) return { near: 0.2, far: Math.min(25, cap) };
  const nearest = Math.min(...dists);
  const farthest = Math.max(...dists);
  const near = round3(Math.min(cap - 2, Math.max(0.1, nearest - 1.2)));
  const far = round3(Math.min(cap, Math.max(near + 2, farthest + 3)));
  return { near, far };
}

/**
 * 保留荷兰角（rollDeg）并防止正俯视/正仰视视线与 up 共线导致 lookAt 矩阵 NaN 黑屏。
 */
export function resolveViewUp(viewDirection = [0, 0, -1], rollDeg = 0) {
  const [vx, vy, vz] = viewDirection;
  const vLen = Math.hypot(vx, vy, vz);
  if (vLen < 1e-6) return [0, 1, 0];
  const nx = vx / vLen, ny = vy / vLen, nz = vz / vLen;
  const fallbacks = [[0, 1, 0], [0, 0, -1], [1, 0, 0]];
  let baseUp = [0, 1, 0];
  for (const cand of fallbacks) {
    const cx = cand[1] * nz - cand[2] * ny;
    const cy = cand[2] * nx - cand[0] * nz;
    const cz = cand[0] * ny - cand[1] * nx;
    if (Math.hypot(cx, cy, cz) > 1e-4) {
      baseUp = cand;
      break;
    }
  }
  const rad = deg2rad(Number(rollDeg) || 0);
  if (Math.abs(rad) < 1e-5) return baseUp;
  // Rodrigues' rotation formula around normalized view axis n
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const [ux, uy, uz] = baseUp;
  const dot = ux * nx + uy * ny + uz * nz;
  const crx = ny * uz - nz * uy;
  const cry = nz * ux - nx * uz;
  const crz = nx * uy - ny * ux;
  return [
    round3(ux * cos + crx * sin + nx * dot * (1 - cos)),
    round3(uy * cos + cry * sin + ny * dot * (1 - cos)),
    round3(uz * cos + crz * sin + nz * dot * (1 - cos))
  ];
}

// ── 2. 19 骨规范代理骨架 + 21 种戏剧姿态 + 参数化体型 + 多接触点自动贴地 ────────

export const STAGE_ACTOR_ARCHETYPES = Object.freeze({
  adult: { label: '标准成人', height: 1.78, headRatio: 1.0, shoulderWidth: 1.0, torsoRatio: 1.0 },
  man: { label: '成年男性', height: 1.83, headRatio: 0.98, shoulderWidth: 1.12, torsoRatio: 1.02 },
  woman: { label: '成年女性', height: 1.68, headRatio: 1.02, shoulderWidth: 0.88, torsoRatio: 0.96 },
  child: { label: '儿童', height: 1.24, headRatio: 1.28, shoulderWidth: 0.82, torsoRatio: 0.92 },
  elderly: { label: '长者', height: 1.66, headRatio: 1.02, shoulderWidth: 0.94, torsoRatio: 0.95 },
  monster: { label: '魁梧巨汉/异兽', height: 2.25, headRatio: 0.88, shoulderWidth: 1.45, torsoRatio: 1.15 }
});

export const STAGE_MANNEQUIN_POSES = Object.freeze({
  stand: { label: '自然站立', hipY: 0.52, lean: 0, armL: [8, 0, -10], armR: [8, 0, 10], legL: [0, 0], legR: [0, 0] },
  neutral: { label: '标准静置', hipY: 0.52, lean: 0, armL: [4, 0, -14], armR: [4, 0, 14], legL: [0, 0], legR: [0, 0] },
  t_pose: { label: 'T字校准', hipY: 0.52, lean: 0, armL: [0, 0, -88], armR: [0, 0, 88], legL: [0, 0], legR: [0, 0] },
  walk: { label: '迈步前行', hipY: 0.51, lean: 5, armL: [-24, 18, -8], armR: [22, 15, 8], legL: [24, -14], legR: [-20, -18] },
  run: { label: '疾跑冲刺', hipY: 0.48, lean: 18, armL: [-48, 65, -10], armR: [45, 60, 10], legL: [48, -45], legR: [-38, -55] },
  sit: { label: '端坐', hipY: 0.30, lean: 4, armL: [22, 45, -8], armR: [22, 45, 8], legL: [85, -85], legR: [85, -85] },
  squat: { label: '蹲伏', hipY: 0.24, lean: 24, armL: [35, 50, -12], armR: [35, 50, 12], legL: [105, -115], legR: [105, -115] },
  kneel_single: { label: '单膝跪地', hipY: 0.31, lean: 12, armL: [18, 30, -10], armR: [-10, 20, 12], legL: [82, -82], legR: [-15, -95] },
  kneel_double: { label: '双膝跪地', hipY: 0.28, lean: 16, armL: [15, 25, -8], armR: [15, 25, 8], legL: [10, -115], legR: [10, -115] },
  fight: { label: '格斗戒备', hipY: 0.47, lean: 14, armL: [58, 85, -18], armR: [42, 95, 18], legL: [24, -22], legR: [-24, -18] },
  punch: { label: '挥拳重击', hipY: 0.48, lean: 20, armL: [-20, 75, -15], armR: [88, 8, 5], legL: [32, -26], legR: [-30, -12] },
  kick: { label: '凌空踢击', hipY: 0.50, lean: -12, armL: [35, 45, -28], armR: [-25, 50, 28], legL: [-8, -6], legR: [85, -10] },
  reach: { label: '伸手抓握', hipY: 0.51, lean: 15, armL: [12, 15, -10], armR: [82, 10, 4], legL: [14, -10], legR: [-12, -8] },
  point: { label: '抬手指认', hipY: 0.52, lean: 6, armL: [6, 10, -8], armR: [88, 4, 0], legL: [6, -4], legR: [-6, -4] },
  arms_crossed: { label: '抱臂冷视', hipY: 0.52, lean: -4, armL: [42, 88, 12], armR: [42, 88, -12], legL: [0, 0], legR: [0, 4] },
  hands_hips: { label: '叉腰对峙', hipY: 0.52, lean: -3, armL: [10, 65, -36], armR: [10, 65, 36], legL: [0, 0], legR: [0, 0] },
  phone: { label: '举手机通话', hipY: 0.52, lean: 2, armL: [8, 10, -8], armR: [55, 115, 16], legL: [0, 0], legR: [0, 0] },
  bow: { label: '躬身行礼', hipY: 0.50, lean: 45, armL: [20, 35, -6], armR: [20, 35, 6], legL: [0, 0], legR: [0, 0] },
  lean: { label: '倚靠斜站', hipY: 0.50, lean: -10, armL: [-8, 25, -14], armR: [25, 65, 10], legL: [12, -18], legR: [-6, 0] },
  fall: { label: '倒地受创', hipY: 0.12, lean: 78, armL: [45, 25, -40], armR: [-30, 35, 48], legL: [15, -20], legR: [-10, -35] },
  sword_fly: { label: '御剑凌空', hipY: 0.52, lean: 12, armL: [-18, 35, -24], armR: [55, 65, 8], legL: [14, -12], legR: [-16, -14] }
});

export const STAGE_CANONICAL_LIMBS = Object.freeze([
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'], ['head', 'noseTip'],
  ['chest', 'leftShoulder'], ['leftShoulder', 'leftUpperArm'], ['leftUpperArm', 'leftLowerArm'], ['leftLowerArm', 'leftHand'],
  ['chest', 'rightShoulder'], ['rightShoulder', 'rightUpperArm'], ['rightUpperArm', 'rightLowerArm'], ['rightLowerArm', 'rightHand'],
  ['hips', 'leftUpperLeg'], ['leftUpperLeg', 'leftLowerLeg'], ['leftLowerLeg', 'leftFoot'],
  ['hips', 'rightUpperLeg'], ['rightUpperLeg', 'rightLowerLeg'], ['rightLowerLeg', 'rightFoot']
]);

function rotY([x, y, z], yawRad) {
  const c = Math.cos(yawRad), s = Math.sin(yawRad);
  return [x * c + z * s, y, -x * s + z * c];
}

/**
 * 计算单名演员在给定时刻 t 的 19 骨世界坐标骨架，并按最低接触点自动贴地（y = groundY + lift）。
 * 约定：Web 舞台采用右手系米制 Y-up（X 向右，Y 向上，Z 向镜头前方/+Z 为演员正面 0° yaw）。
 */
export function evaluateActorSkeletonAt(actor, time = 0, shotDuration = 5) {
  const arch = STAGE_ACTOR_ARCHETYPES[actor?.archetype] ?? STAGE_ACTOR_ARCHETYPES.adult;
  const h = clamp((Number(actor?.height) > 0.4 ? Number(actor.height) : arch.height) + keyOffset(actor, 'height', time), 0.41, 5);
  const sw = (Number(actor?.shoulderWidth) || arch.shoulderWidth) * (h / 1.78);
  const hr = Number(actor?.headRatio) || arch.headRatio;
  const poseDef = STAGE_MANNEQUIN_POSES[actor?.pose] ?? STAGE_MANNEQUIN_POSES.stand;

  // 走位轨迹求值
  const evalState = evaluateObjectTransformAt(actor, time, shotDuration);
  const [px, basePy, pz] = evalState.position;
  const yawRad = deg2rad(evalState.yawDeg);
  const lift = Math.max(0, Number(evalState.lift) || 0);

  // 动态步态周期叠加（当移动中或 pose=walk/run 时）
  const isMoving = evalState.speed > 0.08;
  const cycleFreq = evalState.speed > 2.4 || actor?.pose === 'run' ? 2.6 : 1.5;
  const swing = isMoving ? Math.sin(time * Math.PI * 2 * cycleFreq) * (evalState.speed > 2.4 ? 32 : 18) : 0;

  const leanRad = deg2rad(poseDef.lean + (Number(actor?.lean) || 0));
  const hipLocalY = poseDef.hipY * h;
  const torsoLen = 0.30 * h * arch.torsoRatio;
  const neckLen = 0.07 * h;
  const headRadius = 0.11 * h * hr;
  const upperArmLen = 0.17 * h;
  const lowerArmLen = 0.16 * h;
  const thighLen = 0.25 * h;
  const shinLen = 0.24 * h;

  const sinL = Math.sin(leanRad), cosL = Math.cos(leanRad);
  const hips = [0, hipLocalY, 0];
  const spine = [0, hipLocalY + torsoLen * 0.45 * cosL, torsoLen * 0.45 * sinL];
  const chest = [0, hipLocalY + torsoLen * cosL, torsoLen * sinL];
  const neck = [0, chest[1] + neckLen * cosL, chest[2] + neckLen * sinL];
  const head = [0, neck[1] + headRadius * 0.95 * cosL, neck[2] + headRadius * 0.95 * sinL];
  const noseTip = [0, head[1], head[2] + headRadius * 1.35];

  const shoulderHalf = 0.19 * sw;
  const hipHalf = 0.10 * sw;
  const leftShoulder = [shoulderHalf, chest[1] - 0.02 * h, chest[2]];
  const rightShoulder = [-shoulderHalf, chest[1] - 0.02 * h, chest[2]];

  const solveArm = (rootPt, [pitchDeg, elbowDeg, splayDeg], sideSign, swingDelta) => {
    const p = deg2rad(pitchDeg + swingDelta);
    const sp = deg2rad(splayDeg);
    const ux = rootPt[0] + Math.sin(sp) * upperArmLen * (-sideSign);
    const uy = rootPt[1] - Math.cos(p) * Math.cos(sp) * upperArmLen;
    const uz = rootPt[2] + Math.sin(p) * upperArmLen;
    const ep = p + deg2rad(elbowDeg);
    const hx = ux + Math.sin(sp) * lowerArmLen * 0.4 * (-sideSign);
    const hy = uy - Math.cos(ep) * lowerArmLen;
    const hz = uz + Math.sin(ep) * lowerArmLen;
    return { upper: rootPt, lower: [ux, uy, uz], hand: [hx, hy, hz] };
  };

  const solveLeg = (hipX, [thighDeg, kneeDeg], swingDelta) => {
    const rootPt = [hipX, hips[1], hips[2]];
    const tp = deg2rad(thighDeg + swingDelta);
    const kx = hipX;
    const ky = rootPt[1] - Math.cos(tp) * thighLen;
    const kz = rootPt[2] + Math.sin(tp) * thighLen;
    const kp = tp + deg2rad(kneeDeg);
    const fx = kx;
    const fy = ky - Math.cos(kp) * shinLen;
    const fz = kz + Math.sin(kp) * shinLen;
    return { upper: rootPt, lower: [kx, ky, kz], foot: [fx, fy, fz] };
  };

  const armL = solveArm(leftShoulder, poseDef.armL, -1, -swing * 0.7);
  const armR = solveArm(rightShoulder, poseDef.armR, 1, swing * 0.7);
  const legL = solveLeg(hipHalf, poseDef.legL, swing);
  const legR = solveLeg(-hipHalf, poseDef.legR, -swing);

  const localJoints = {
    hips, spine, chest, neck, head, noseTip,
    leftShoulder, leftUpperArm: armL.upper, leftLowerArm: armL.lower, leftHand: armL.hand,
    rightShoulder, rightUpperArm: armR.upper, rightLowerArm: armR.lower, rightHand: armR.hand,
    leftUpperLeg: legL.upper, leftLowerLeg: legL.lower, leftFoot: legL.foot,
    rightUpperLeg: legR.upper, rightLowerLeg: legR.lower, rightFoot: legR.foot
  };

  // 多接触点最低值自动贴地（防止坐/跪/摔倒悬空或穿地）
  let minContactY = Infinity;
  for (const [name, pt] of Object.entries(localJoints)) {
    if (name === 'noseTip') continue;
    const radius = name === 'head' ? headRadius : 0.03 * h;
    minContactY = Math.min(minContactY, pt[1] - radius);
  }
  const groundShift = (STAGE_GROUND_Y - (Number.isFinite(minContactY) ? minContactY : 0)) + Math.max(STAGE_GROUND_Y, basePy) + lift;

  const worldJoints = {};
  for (const [name, pt] of Object.entries(localJoints)) {
    const r = rotY(pt, yawRad);
    worldJoints[name] = [round3(px + r[0]), round3(r[1] + groundShift), round3(pz + r[2])];
  }

  return {
    height: h,
    headRadius: round3(headRadius),
    position: [round3(px), round3(Math.max(STAGE_GROUND_Y, basePy) + lift), round3(pz)],
    yawDeg: round3(evalState.yawDeg),
    lift: round3(lift),
    joints: worldJoints
  };
}

/**
 * 落地约束：所有演员与道具不允许穿入地下（y < 0），保留桌面/台阶/高台上的正高度。
 */
export function groundStageObject(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const pos = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
  const minFloor = STAGE_GROUND_Y;
  const nextY = Number.isFinite(Number(pos[1])) && Number(pos[1]) >= minFloor - 0.005 ? Number(pos[1]) : minFloor;
  return {
    ...obj,
    position: [round3(pos[0]), round3(nextY), round3(pos[2])],
    ...(obj.motionPath?.points ? {
      motionPath: {
        ...obj.motionPath,
        points: obj.motionPath.points.map(pt => [round3(pt[0]), round3(Math.max(STAGE_GROUND_Y, Number(pt[1]) || 0)), round3(pt[2])])
      }
    } : {})
  };
}

export function groundStageScene(scene) {
  const markers = Array.isArray(scene?.markers)
    ? scene.markers.filter(m => m && Array.isArray(m.position)).map((m, idx) => {
        const lbl = String(m.label || m.id || String.fromCharCode(65 + idx)).slice(0, 8);
        return {
          id: String(m.id || lbl),
          label: lbl,
          color: m.color || (idx % 2 === 0 ? '#ef4444' : '#f97316'),
          position: [round3(m.position[0]), STAGE_GROUND_Y, round3(m.position[2])]
        };
      })
    : [];
  const env = scene?.environment && typeof scene.environment === 'object'
    ? {
        weather: ['sunny', 'rain', 'mist', 'dusk', 'night'].includes(scene.environment.weather) ? scene.environment.weather : 'sunny',
        sunHour: clamp(Number.isFinite(Number(scene.environment.sunHour)) ? Number(scene.environment.sunHour) : 15.5, 5, 23),
        fogDensity: clamp(Number.isFinite(Number(scene.environment.fogDensity)) ? Number(scene.environment.fogDensity) : 0.24, 0, 1)
      }
    : { weather: 'sunny', sunHour: 15.5, fogDensity: 0.24 };
  return {
    ...scene,
    environment: env,
    markers,
    actors: (scene?.actors || []).map(groundStageObject),
    props: (scene?.props || []).map(groundStageObject)
  };
}

// ── 3. Catmull-Rom 停留走位轨迹（PrevisMotionPath）与时间轴求值 ──────────────

// 关键帧按通道保存相对原走位、跟拍和道具位置的偏移，编辑一个通道不会抹去其余动画。
export const stageKeyTime = (time, duration) => Math.min(duration, Math.max(0, Math.round((Number(time) || 0) * 24) / 24));
const angularDelta = d => ((d + 180) % 360 + 360) % 360 - 180;
const isVector = channel => channel === 'position' || channel === 'target';
function keyOffset(obj, channel, time) {
  const zero = isVector(channel) ? [0, 0, 0] : 0;
  let left, right;
  for (const k of obj?.keyframes || []) {
    if (k.offsets?.[channel] == null) continue;
    if (k.time <= time) left = k;
    else { right = k; break; }
  }
  if (!left && !right) return zero;
  if (!right) return left.offsets[channel];
  if (!left) return right.offsets[channel];
  const u = clamp((time - left.time) / (right.time - left.time), 0, 1);
  const a = left.offsets[channel], b = right.offsets[channel];
  return isVector(channel) ? a.map((v, i) => v + (b[i] - v) * u)
    : a + (channel === 'yawDeg' ? angularDelta(b - a) : b - a) * u;
}

function offsetVector(value, obj, channel, time) {
  const delta = keyOffset(obj, channel, time);
  return value.map((v, i) => round3(v + delta[i]));
}

export function evaluateStagePropAt(prop, time) {
  if (!prop?.keyframes?.length) return prop;
  const position = offsetVector(prop.position, prop, 'position', time);
  position[1] = Math.max(0, position[1]);
  return { ...prop, position, yawDeg: (prop.yawDeg || 0) + keyOffset(prop, 'yawDeg', time),
    scale: clamp((prop.scale || 1) + keyOffset(prop, 'scale', time), 0.05, 10) };
}

export function stageCameraAt(stage, time = 0) {
  const cuts = stage?.cameraCuts || [];
  const id = cuts.findLast(c => c.time <= time + 1e-7)?.cameraId;
  return (id && stage.cameraBank?.find(c => c.id === id)) || stage?.camera;
}

export function cutStageCamera(stage, time, cameraId) {
  if (cameraId !== 'main_camera' && !stage.cameraBank?.some(c => c.id === cameraId)) return false;
  const t = stageKeyTime(time, stage.duration || 5);
  stage.cameraCuts = [...(stage.cameraCuts || []).filter(k => k.time !== t), { time: t, cameraId }].sort((a, b) => a.time - b.time);
  return true;
}

export function duplicateStageCamera(stage, time, name) {
  stage.cameraBank ??= [];
  let n = 2;
  while (stage.cameraBank.some(c => c.id === 'camera_' + n)) n++;
  const camera = { ...structuredClone(stageCameraAt(stage, time)), name: name?.trim().slice(0, 30) || '机位 ' + n, id: 'camera_' + n };
  stage.cameraBank.push(camera);
  cutStageCamera(stage, time, camera.id);
  return camera;
}

// 新增帧时保存当前求值，直接编辑时只替换指定通道。首次在中间落帧会保留第 0 帧。
export function writeStageKeyframe(stage, obj, kind, time, values = null) {
  const t = stageKeyTime(time, stage.duration || 5);
  const original = { ...obj, keyframes: [] };
  const read = item => kind === 'camera' ? evaluateStageCameraAt({ ...stage, camera: item, cameraCuts: [] }, t)
    : kind === 'actor' ? evaluateActorSkeletonAt(item, t, stage.duration) : evaluateStagePropAt(item, t);
  const base = read(original);
  const current = values || read(obj);
  const channels = kind === 'camera' ? ['position', 'target', 'focalLength', 'rollDeg']
    : ['position', 'yawDeg', kind === 'actor' ? 'height' : 'scale'];
  obj.keyframes ??= [];
  const frameAt = at => {
    const exists = obj.keyframes.find(k => k.time === at);
    if (exists) return exists;
    const k = { time: at, offsets: {} };
    obj.keyframes.push(k);
    return k;
  };
  const key = frameAt(t);
  for (const ch of channels) {
    const fallback = ch === 'scale' ? 1 : 0;
    if (values && values[ch] == null) continue;
    if (t > 0 && !obj.keyframes.some(k => k.offsets[ch] != null)) frameAt(0).offsets[ch] = isVector(ch) ? [0, 0, 0] : 0;
    key.offsets[ch] = isVector(ch) ? current[ch].map((v, i) => round3(v - base[ch][i]))
      : round3((current[ch] ?? fallback) - (base[ch] ?? fallback));
  }
  obj.keyframes.sort((a, b) => a.time - b.time);
  return key;
}

export function retimeStageKeyframe(keys, from, to, duration) {
  const key = keys?.find(k => k.time === from);
  const time = stageKeyTime(to, duration);
  if (!key || keys.some(k => k !== key && k.time === time)) return false;
  key.time = time;
  keys.sort((a, b) => a.time - b.time);
  return true;
}

export const STAGE_PATH_SPEEDS = Object.freeze({
  slow: 0.7,
  walk: 1.4,
  run: 3.5,
  dash: 6.5,
  vehicle: 12.0,
  sword_fly: 25.0
});

export function pathEase(easing = 'linear', u = 0) {
  const w = clamp(u, 0, 1);
  if (easing === 'ease_in') return w * w;
  if (easing === 'ease_out') return 1 - (1 - w) * (1 - w);
  if (easing === 'smooth') return w * w * (3 - 2 * w);
  return w;
}

export function buildCatmullRomVertices(points = [], curve = true) {
  const n = points.length;
  if (!curve || n < 3) {
    return {
      vertices: points.map(p => [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0]),
      waypointIndices: points.map((_, i) => i)
    };
  }
  const subdiv = clamp(Math.floor(120 / (n - 1)), 2, 8);
  const vertices = [];
  const waypointIndices = [];
  for (let seg = 0; seg < n - 1; seg++) {
    const p0 = points[Math.max(0, seg - 1)];
    const p1 = points[seg];
    const p2 = points[seg + 1];
    const p3 = points[Math.min(n - 1, seg + 2)];
    waypointIndices.push(vertices.length);
    for (let s = 0; s < subdiv; s++) {
      const t = s / subdiv;
      const t2 = t * t, t3 = t2 * t;
      const axis = k => 0.5 * (
        2 * p1[k] +
        (-p0[k] + p2[k]) * t +
        (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
        (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3
      );
      vertices.push(s === 0 ? [p1[0], p1[1], p1[2]] : [axis(0), axis(1), axis(2)]);
    }
  }
  waypointIndices.push(vertices.length);
  vertices.push([...points[n - 1]]);
  return { vertices, waypointIndices };
}

export function planStageMotionPath(path, shotDuration = 5) {
  const pts = Array.isArray(path?.points) ? path.points : [];
  if (pts.length < 2) return { stationary: true, start: 0, end: 0, length: 0, segments: [] };
  const { vertices, waypointIndices } = buildCatmullRomVertices(pts, path.curve !== false);
  const baseSpeed = Number(path.metersPerSecond) > 0
    ? clamp(Number(path.metersPerSecond), 0.1, 80)
    : (STAGE_PATH_SPEEDS[path.speed] ?? STAGE_PATH_SPEEDS.walk);
  const startDelay = Math.max(0, Number(path.startDelay) || 0);
  const holds = Array.isArray(path.holds) ? path.holds.map(v => Math.max(0, Number(v) || 0)) : [];

  const edges = [];
  let totalLen = 0;
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i], b = vertices[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    totalLen += len;
    edges.push({ a, b, len });
  }
  if (totalLen < 0.01) return { stationary: true, start: startDelay, end: startDelay, length: 0, segments: [] };

  let moveDuration = Number(path.duration) > 0 ? Number(path.duration) : totalLen / baseSpeed;
  const holdAtVertex = new Map();
  waypointIndices.forEach((vIdx, wpIdx) => {
    if (wpIdx < pts.length - 1 && holds[wpIdx] > 0) holdAtVertex.set(vIdx, holds[wpIdx]);
  });
  let totalHold = 0;
  for (const h of holdAtVertex.values()) totalHold += h;

  let scale = 1;
  const maxDur = Math.max(0.5, Number(shotDuration) || 5);
  if (startDelay + moveDuration + totalHold > maxDur) {
    const avail = Math.max(0.2, maxDur - Math.min(startDelay, maxDur * 0.5));
    scale = avail / Math.max(0.01, moveDuration + totalHold);
  }

  let cursor = Math.min(startDelay, maxDur * 0.6);
  const segments = [];
  for (let i = 0; i < edges.length; i++) {
    if (holdAtVertex.has(i)) {
      const hd = holdAtVertex.get(i) * scale;
      segments.push({ kind: 'hold', start: cursor, end: cursor + hd, a: edges[i].a, b: edges[i].a, len: 0 });
      cursor += hd;
    }
    const dt = (edges[i].len / totalLen) * moveDuration * scale;
    segments.push({ kind: 'move', start: cursor, end: cursor + dt, a: edges[i].a, b: edges[i].b, len: edges[i].len });
    cursor += dt;
  }

  return {
    stationary: false,
    start: round3(segments[0]?.start ?? 0),
    end: round3(cursor),
    length: round3(totalLen),
    compressed: scale < 0.999,
    easing: path.easing || 'smooth',
    orientToPath: path.orientToPath !== false,
    segments
  };
}

export function evaluateObjectTransformAt(obj, time = 0, shotDuration = 5) {
  if (obj?.keyframes?.length) {
    const base = evaluateObjectTransformAt({ ...obj, keyframes: [] }, time, shotDuration);
    const [x, y, z] = offsetVector([base.position[0], base.lift, base.position[2]], obj, 'position', time);
    const d = 1 / 48, t0 = Math.max(0, time - d), t1 = Math.min(shotDuration, time + d);
    const speed = pointDistance(keyOffset(obj, 'position', t0), keyOffset(obj, 'position', t1)) / Math.max(0.001, t1 - t0);
    return { position: [x, 0, z], lift: Math.max(0, y), yawDeg: base.yawDeg + keyOffset(obj, 'yawDeg', time), speed: Math.max(speed, base.speed) };
  }
  const basePos = Array.isArray(obj?.position) ? obj.position.map(Number) : [0, 0, 0];
  const baseYaw = Number(obj?.yawDeg ?? obj?.facing ?? 0) || 0;
  const baseLift = Number(obj?.lift) || 0;
  if (!obj?.motionPath?.points || obj.motionPath.points.length < 2) {
    return { position: [basePos[0], 0, basePos[2]], yawDeg: baseYaw, lift: baseLift + Math.max(0, basePos[1]), speed: 0 };
  }
  const plan = planStageMotionPath(obj.motionPath, shotDuration);
  if (plan.stationary || !plan.segments.length) {
    return { position: [basePos[0], 0, basePos[2]], yawDeg: baseYaw, lift: baseLift, speed: 0 };
  }
  const t = clamp(Number(time) || 0, 0, shotDuration);
  if (t <= plan.start) {
    const p0 = plan.segments[0].a;
    const firstMove = plan.segments.find(s => s.kind === 'move');
    const yaw = plan.orientToPath && firstMove ? rad2deg(Math.atan2(firstMove.b[0] - firstMove.a[0], firstMove.b[2] - firstMove.a[2])) : baseYaw;
    return { position: [p0[0], 0, p0[2]], yawDeg: yaw, lift: Math.max(0, p0[1]) + baseLift, speed: 0 };
  }
  if (t >= plan.end) {
    const last = plan.segments.at(-1);
    const lastMove = [...plan.segments].reverse().find(s => s.kind === 'move');
    const yaw = plan.orientToPath && lastMove ? rad2deg(Math.atan2(lastMove.b[0] - lastMove.a[0], lastMove.b[2] - lastMove.a[2])) : baseYaw;
    return { position: [last.b[0], 0, last.b[2]], yawDeg: yaw, lift: Math.max(0, last.b[1]) + baseLift, speed: 0 };
  }
  const totalMoveSpan = Math.max(0.01, plan.end - plan.start);
  const easedTime = plan.start + pathEase(plan.easing, (t - plan.start) / totalMoveSpan) * totalMoveSpan;
  const seg = plan.segments.find(s => easedTime >= s.start && easedTime <= s.end + 1e-6) || plan.segments.at(-1);
  if (seg.kind === 'hold' || seg.end <= seg.start + 1e-6) {
    return { position: [seg.a[0], 0, seg.a[2]], yawDeg: baseYaw, lift: Math.max(0, seg.a[1]) + baseLift, speed: 0 };
  }
  const u = clamp((easedTime - seg.start) / (seg.end - seg.start), 0, 1);
  const x = seg.a[0] + (seg.b[0] - seg.a[0]) * u;
  const y = seg.a[1] + (seg.b[1] - seg.a[1]) * u;
  const z = seg.a[2] + (seg.b[2] - seg.a[2]) * u;
  const yaw = plan.orientToPath ? rad2deg(Math.atan2(seg.b[0] - seg.a[0], seg.b[2] - seg.a[2])) : baseYaw;
  const speed = seg.len / Math.max(0.05, seg.end - seg.start);
  return { position: [round3(x), 0, round3(z)], yawDeg: round3(yaw), lift: round3(Math.max(0, y) + baseLift), speed: round3(speed) };
}

// ── 4. 分层导演运镜配方与求值（follow / blend / dolly_zoom / handheld / shake）─

export const STAGE_FOLLOW_SIDES = Object.freeze({
  behind: { label: '后方跟拍', yawOffsetDeg: 180, distance: 3.8, heightRatio: 0.96 },
  front: { label: '倒退前跟', yawOffsetDeg: 0, distance: 3.4, heightRatio: 0.88 },
  left: { label: '人物左侧跟拍', yawOffsetDeg: 90, distance: 3.6, heightRatio: 0.85 },
  right: { label: '人物右侧跟拍', yawOffsetDeg: -90, distance: 3.6, heightRatio: 0.85 },
  shoulder: { label: '过肩跟拍', yawOffsetDeg: 158, distance: 1.25, heightRatio: 0.94 },
  above: { label: '高空俯跟', yawOffsetDeg: 180, distance: 1.4, heightRatio: 3.2 },
  pov: { label: '主观视角 POV', yawOffsetDeg: 0, distance: 0.25, heightRatio: 0.92 }
});

export const STAGE_CAMERA_TECHNIQUES = Object.freeze({
  static: { label: '固定机位', group: 'dolly', layer: false },
  push_in: { label: '缓慢推近', group: 'dolly', layer: false },
  pull_out: { label: '缓慢拉远', group: 'dolly', layer: false },
  dolly_zoom: { label: '希区柯克变焦', group: 'dolly', layer: false },
  pan_left: { label: '向左横摇', group: 'pan', layer: false },
  pan_right: { label: '向右横摇', group: 'pan', layer: false },
  tilt_up: { label: '向上仰摇', group: 'pan', layer: false },
  tilt_down: { label: '向下俯摇', group: 'pan', layer: false },
  orbit_left: { label: '左环绕', group: 'crane', layer: false },
  orbit_right: { label: '右环绕', group: 'crane', layer: false },
  crane_up: { label: '摇臂升起', group: 'crane', layer: false },
  follow: { label: '主体跟拍', group: 'follow', layer: false, subjectRequired: true },
  look_at: { label: '定点跟摇', group: 'follow', layer: false, subjectRequired: true },
  handheld: { label: '手持呼吸感', group: 'texture', layer: true },
  shake: { label: '撞击震屏', group: 'texture', layer: true }
});

export function evaluateStageCameraAt(stageScene, time = 0) {
  const dur = Math.max(0.5, Number(stageScene?.duration) || 5);
  const aspect = stageScene?.aspectRatio || '9:16';
  const cam = stageCameraAt(stageScene, time) || {};
  let pos = Array.isArray(cam.position) ? [...cam.position.map(Number)] : [0, 1.55, 4.2];
  let target = Array.isArray(cam.target) ? [...cam.target.map(Number)] : [0, 1.35, 0];
  let focalLength = Number(cam.focalLength) > 0 ? Number(cam.focalLength) : 50;
  const aperture = Number(cam.aperture) > 0 ? Number(cam.aperture) : 2.8;
  let rollDeg = Number(cam.rollDeg) || 0;

  if (cam.motionPath?.points?.length >= 2) {
    const pState = evaluateObjectTransformAt({ position: pos, motionPath: cam.motionPath }, time, dur);
    pos = [pState.position[0], pState.lift, pState.position[2]];
  }

  const moves = Array.isArray(cam.moves) ? [...cam.moves].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0)) : [];
  const actors = stageScene?.actors || [];
  const findSubject = id => actors.find(a => a.id === id || a.name === id) || actors[0] || null;

  const computeFollowFrame = (move, evalT) => {
    const subj = findSubject(move.subjectId);
    if (!subj) return null;
    const lag = clamp(Number(move.params?.lag ?? 0.18), 0, 1.5);
    const skel = evaluateActorSkeletonAt(subj, Math.max(0, evalT - lag), dur);
    const sideSpec = STAGE_FOLLOW_SIDES[move.params?.side] ?? STAGE_FOLLOW_SIDES.behind;
    const shotSpec = STAGE_SHOT_SIZES[move.params?.shotSize] ?? null;
    const dist = Number(move.params?.distance) > 0
      ? Number(move.params.distance)
      : (shotSpec ? framingDistance(shotSpec.extent * (skel.height / 1.78), focalLength, aspect) : sideSpec.distance);
    const aimY = skel.position[1] + skel.height * (shotSpec?.aimRatio ?? 0.82);
    const eyeY = skel.position[1] + skel.height * (shotSpec?.eyeRatio ?? sideSpec.heightRatio);
    const totalYaw = deg2rad(skel.yawDeg + sideSpec.yawOffsetDeg);
    const cx = skel.position[0] + Math.sin(totalYaw) * dist;
    const cz = skel.position[2] + Math.cos(totalYaw) * dist;
    const tgt = move.params?.side === 'pov'
      ? [skel.position[0] + Math.sin(deg2rad(skel.yawDeg)) * 5, aimY, skel.position[2] + Math.cos(deg2rad(skel.yawDeg)) * 5]
      : [skel.position[0], aimY, skel.position[2]];
    return { pos: [cx, eyeY, cz], target: tgt };
  };

  let prevFollow = null;
  for (const move of moves) {
    const tech = STAGE_CAMERA_TECHNIQUES[move.technique];
    if (!tech || tech.layer) continue;
    const mStart = Math.max(0, Number(move.start) || 0);
    const mDur = Math.max(0.1, Number(move.duration) || (dur - mStart));
    if (time < mStart) continue;
    const u = pathEase(move.easing || 'smooth', clamp((time - mStart) / mDur, 0, 1));

    if (move.technique === 'push_in' || move.technique === 'pull_out') {
      const delta = (Number(move.params?.distance) || 1.4) * (move.technique === 'push_in' ? 1 : -1) * u;
      const dx = target[0] - pos[0], dy = target[1] - pos[1], dz = target[2] - pos[2];
      const len = Math.max(0.4, Math.hypot(dx, dy, dz));
      const step = Math.min(len - 0.35, delta);
      pos = [pos[0] + (dx / len) * step, pos[1] + (dy / len) * step, pos[2] + (dz / len) * step];
    } else if (move.technique === 'dolly_zoom') {
      const startLens = focalLength;
      const endLens = clamp(Number(move.params?.targetFocalLength) || (startLens >= 50 ? 24 : 85), 14, 135);
      const baseDist = Math.max(0.5, Math.hypot(pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]));
      const nextLens = startLens + (endLens - startLens) * u;
      const ratio = Math.tan(deg2rad(horizontalFov(startLens)) / 2) / Math.tan(deg2rad(horizontalFov(nextLens)) / 2);
      const nextDist = Math.max(0.35, baseDist * ratio);
      const dx = pos[0] - target[0], dy = pos[1] - target[1], dz = pos[2] - target[2];
      const len = Math.max(0.01, Math.hypot(dx, dy, dz));
      pos = [target[0] + (dx / len) * nextDist, target[1] + (dy / len) * nextDist, target[2] + (dz / len) * nextDist];
      focalLength = nextLens;
    } else if (move.technique === 'orbit_left' || move.technique === 'orbit_right') {
      const deg = (Number(move.params?.angle) || 45) * (move.technique === 'orbit_left' ? -1 : 1) * u;
      const rise = (Number(move.params?.rise) || 0) * u;
      const subj = move.subjectId ? findSubject(move.subjectId) : null;
      if (subj) {
        const sk = evaluateActorSkeletonAt(subj, time, dur);
        target = [sk.position[0], sk.position[1] + sk.height * 0.8, sk.position[2]];
      }
      const off = rotY([pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]], deg2rad(deg));
      pos = [target[0] + off[0], target[1] + off[1] + rise, target[2] + off[2]];
    } else if (move.technique === 'pan_left' || move.technique === 'pan_right') {
      const deg = (Number(move.params?.angle) || 25) * (move.technique === 'pan_left' ? 1 : -1) * u;
      const view = rotY([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]], deg2rad(deg));
      target = [pos[0] + view[0], pos[1] + view[1], pos[2] + view[2]];
    } else if (move.technique === 'tilt_up' || move.technique === 'tilt_down') {
      const shift = (Number(move.params?.height) || 0.8) * (move.technique === 'tilt_up' ? 1 : -1) * u;
      target = [target[0], target[1] + shift, target[2]];
    } else if (move.technique === 'crane_up') {
      const rise = (Number(move.params?.rise) || 1.8) * u;
      pos = [pos[0], pos[1] + rise, pos[2]];
    } else if (move.technique === 'look_at') {
      const subj = findSubject(move.subjectId);
      if (subj) {
        const sk = evaluateActorSkeletonAt(subj, time, dur);
        target = [sk.position[0], sk.position[1] + sk.height * 0.82, sk.position[2]];
      }
    } else if (move.technique === 'follow') {
      const curF = computeFollowFrame(move, time);
      if (curF) {
        const blendSec = Math.max(0, Number(move.params?.blend ?? (prevFollow ? 1.2 : 0)));
        if (prevFollow && blendSec > 0.05 && time - mStart < blendSec) {
          const w = pathEase('smooth', (time - mStart) / blendSec);
          pos = prevFollow.pos.map((v, k) => v + (curF.pos[k] - v) * w);
          target = prevFollow.target.map((v, k) => v + (curF.target[k] - v) * w);
        } else {
          pos = curF.pos;
          target = curF.target;
        }
        prevFollow = curF;
      }
    }
  }

  // 质感叠加层（handheld 呼吸晃动 / shake 撞击震屏）
  for (const move of moves) {
    const tech = STAGE_CAMERA_TECHNIQUES[move.technique];
    if (!tech?.layer) continue;
    const mStart = Math.max(0, Number(move.start) || 0);
    const mDur = Math.max(0.1, Number(move.duration) || (move.technique === 'shake' ? 0.6 : dur - mStart));
    if (time < mStart || time > mStart + mDur) continue;
    const intensity = clamp(Number(move.params?.intensity ?? 1), 0.1, 3);
    if (move.technique === 'handheld') {
      const swayX = (Math.sin(time * 1.7) * 0.018 + Math.sin(time * 3.9) * 0.007) * intensity;
      const swayY = (Math.cos(time * 1.3) * 0.015 + Math.sin(time * 2.8) * 0.006) * intensity;
      target = [target[0] + swayX, target[1] + swayY, target[2]];
      rollDeg += Math.sin(time * 1.1) * 0.7 * intensity;
    } else if (move.technique === 'shake') {
      const elapsed = time - mStart;
      const decay = Math.exp(-4.5 * (elapsed / mDur));
      const jx = Math.sin(elapsed * 47) * 0.06 * intensity * decay;
      const jy = Math.cos(elapsed * 61) * 0.05 * intensity * decay;
      pos = [pos[0] + jx, pos[1] + jy, pos[2]];
      rollDeg += Math.sin(elapsed * 53) * 2.2 * intensity * decay;
    }
  }

  if (cam.keyframes?.length) {
    pos = offsetVector(pos, cam, 'position', time);
    target = offsetVector(target, cam, 'target', time);
    focalLength = clamp(focalLength + keyOffset(cam, 'focalLength', time), 8, 250);
    rollDeg += keyOffset(cam, 'rollDeg', time);
  }
  const viewDir = [target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]];
  const up = resolveViewUp(viewDir, rollDeg);
  return {
    position: pos.map(round3),
    target: target.map(round3),
    up,
    focalLength: round3(focalLength),
    aperture: round3(aperture),
    rollDeg: round3(rollDeg),
    vFov: round3(verticalFov(focalLength, aspect)),
    hFov: round3(horizontalFov(focalLength))
  };
}

// ── 5. 天气时间系统与短剧分类参数化世界积木目录（布景 / 建筑 / 花木 / 组件） ─────

export const STAGE_WEATHER_PRESETS = Object.freeze({
  sunny: { label: '晴朗午后', icon: '☀', skyTop: [0.68, 0.78, 0.90], skyHorizon: [0.87, 0.90, 0.94], ground: [0.76, 0.77, 0.78], ambient: 0.44, fogNear: 14, fogFar: 56, rain: false },
  rain: { label: '烟雨连绵', icon: '🌧', skyTop: [0.66, 0.70, 0.75], skyHorizon: [0.80, 0.82, 0.85], ground: [0.46, 0.48, 0.51], ambient: 0.50, fogNear: 9, fogFar: 42, rain: true },
  mist: { label: '薄雾清晨', icon: '🌫', skyTop: [0.76, 0.81, 0.86], skyHorizon: [0.90, 0.92, 0.94], ground: [0.72, 0.75, 0.77], ambient: 0.54, fogNear: 7, fogFar: 34, rain: false },
  dusk: { label: '黄昏残阳', icon: '🌇', skyTop: [0.38, 0.36, 0.52], skyHorizon: [0.91, 0.63, 0.45], ground: [0.58, 0.50, 0.46], ambient: 0.38, fogNear: 12, fogFar: 50, rain: false },
  night: { label: '夜色灯火', icon: '🌙', skyTop: [0.08, 0.11, 0.19], skyHorizon: [0.16, 0.21, 0.32], ground: [0.22, 0.25, 0.30], ambient: 0.28, fogNear: 10, fogFar: 44, rain: false }
});

export function formatSunTime(sunHour = 15.5) {
  const clamped = clamp(Number(sunHour) || 15.5, 0, 23.99);
  const hh = Math.floor(clamped);
  const mm = Math.round((clamped - hh) * 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function evaluateStageEnvironment(env = {}) {
  const weatherKey = STAGE_WEATHER_PRESETS[env?.weather] ? env.weather : 'sunny';
  const base = STAGE_WEATHER_PRESETS[weatherKey];
  const hour = clamp(Number.isFinite(Number(env?.sunHour)) ? Number(env.sunHour) : 15.5, 5, 23);
  const fogDensity = clamp(Number.isFinite(Number(env?.fogDensity)) ? Number(env.fogDensity) : 0.24, 0, 1);
  // 太阳高度角与方位角（6:00 东升 -> 12:00 正顶 -> 18:30 西落）
  const dayPhase = clamp((hour - 6) / 12.5, 0, 1);
  const elev = weatherKey === 'night' ? 0.45 : Math.max(0.16, Math.sin(dayPhase * Math.PI) * 0.92);
  const azim = (dayPhase - 0.5) * Math.PI * 1.15;
  const lx = Math.sin(azim) * Math.cos(elev);
  const ly = Math.max(0.22, Math.sin(elev));
  const lz = Math.cos(azim) * Math.cos(elev) * 0.65 + 0.25;
  const len = Math.hypot(lx, ly, lz) || 1;
  const isLate = hour >= 17.2 && hour < 19.3 && weatherKey === 'sunny';
  const skyHorizon = isLate ? [0.92, 0.72, 0.56] : base.skyHorizon;
  const skyTop = isLate ? [0.48, 0.54, 0.72] : base.skyTop;
  const fogScale = 1.25 - fogDensity * 0.65;
  return {
    weather: weatherKey,
    label: base.label,
    icon: base.icon,
    timeText: formatSunTime(hour),
    sunHour: hour,
    skyTop,
    skyHorizon,
    ground: base.ground,
    ambient: base.ambient,
    lightDir: [round3(lx / len), round3(ly / len), round3(lz / len)],
    fogNear: round3(base.fogNear * fogScale),
    fogFar: round3(base.fogFar * fogScale),
    rain: Boolean(base.rain)
  };
}

export const STAGE_PROP_CATALOG = Object.freeze({
  // 布景套装 (set)
  ancient_market_city: { label: '古代城池集市（钟楼长街）', category: 'set', defaultSize: [26, 9, 30], color: '#e7e5e4' },
  ancient_hall: { label: '古建殿堂（立柱飞檐）', category: 'set', defaultSize: [10, 4.6, 8], color: '#b45309' },
  courtyard_gate: { label: '四合院门巷口', category: 'set', defaultSize: [10, 2.8, 11], color: '#64748b' },
  open_room: { label: '现代房间（正面敞开）', category: 'set', defaultSize: [6.4, 3.1, 5.4], color: '#cbd5e1' },
  modern_street: { label: '都市商业街口', category: 'set', defaultSize: [22, 10, 26], color: '#94a3b8' },
  cliff_ledge: { label: '江湖悬崖山道', category: 'set', defaultSize: [12, 1.2, 10], color: '#57534e' },
  // 建筑单体 (building)
  ancient_house: { label: '白墙黛瓦民居', category: 'building', defaultSize: [4.2, 3.6, 3.6], color: '#ebe7e0' },
  ancient_pavilion: { label: '双层飞檐楼阁', category: 'building', defaultSize: [5.4, 6.4, 4.8], color: '#991b1b' },
  pagoda_tower: { label: '远景七层古塔', category: 'building', defaultSize: [4.0, 13.5, 4.0], color: '#e5e2dc' },
  city_wall_gate: { label: '古城墙门楼', category: 'building', defaultSize: [18, 4.8, 2.2], color: '#78716c' },
  modern_building: { label: '现代玻璃写字楼', category: 'building', defaultSize: [5.6, 11.0, 4.8], color: '#94a3b8' },
  stairs: { label: '石阶高台', category: 'building', defaultSize: [3.6, 1.6, 2.8], color: '#94a3b8' },
  // 花木山石 (foliage)
  willow_tree: { label: '垂柳绿树', category: 'foliage', defaultSize: [2.4, 3.8, 2.4], color: '#3f7d3a' },
  courtyard_tree: { label: '庭院古槐', category: 'foliage', defaultSize: [3.0, 4.4, 3.0], color: '#366932' },
  bamboo_grove: { label: '翠竹丛', category: 'foliage', defaultSize: [1.5, 3.6, 1.5], color: '#4d8c42' },
  shrub_hedge: { label: '灌木花坛', category: 'foliage', defaultSize: [1.8, 0.85, 0.9], color: '#45803c' },
  rock_formation: { label: '山石假山', category: 'foliage', defaultSize: [2.2, 1.5, 1.8], color: '#6b7280' },
  // 组件道具 (prop)
  lantern_post: { label: '红灯笼立柱', category: 'prop', defaultSize: [0.8, 3.0, 0.8], color: '#ef4444' },
  market_stall: { label: '集市摊位', category: 'prop', defaultSize: [2.2, 2.2, 1.5], color: '#d97706' },
  table_set: { label: '桌案座椅', category: 'prop', defaultSize: [1.6, 0.78, 0.9], color: '#78350f' },
  folding_screen: { label: '古风屏风', category: 'prop', defaultSize: [2.2, 1.95, 0.16], color: '#7c2d12' },
  street_lamp: { label: '现代路灯', category: 'prop', defaultSize: [0.7, 3.8, 0.7], color: '#334155' },
  box: { label: '基础体块', category: 'prop', defaultSize: [1, 1, 1], color: '#94a3b8' }
});

function buildPitchedRoofLocal(lx, baseY, lz, rw, rh, rd, roofCol = '#1f2630', ridgeCol = '#111827') {
  return [
    { name: '下檐', center: [lx, baseY + rh * 0.18, lz], size: [rw * 1.16, rh * 0.34, rd * 1.16], color: roofCol },
    { name: '中坡', center: [lx, baseY + rh * 0.50, lz], size: [rw * 0.82, rh * 0.34, rd * 0.82], color: roofCol },
    { name: '上坡', center: [lx, baseY + rh * 0.78, lz], size: [rw * 0.48, rh * 0.26, rd * 0.54], color: roofCol },
    { name: '正脊', center: [lx, baseY + rh * 0.95, lz], size: [rw * 0.54, rh * 0.14, Math.max(0.16, rd * 0.16)], color: ridgeCol }
  ];
}

function buildHouseLocal(lx, baseY, lz, hw, hh, hd, wallCol = '#ebe7e0', roofCol = '#1f2630') {
  const wallH = hh * 0.62;
  const roofH = hh * 0.38;
  return [
    { name: '民居墙体', center: [lx, baseY + wallH / 2, lz], size: [hw, wallH, hd], color: wallCol },
    { name: '木门窗框', center: [lx, baseY + wallH * 0.46, lz + hd * 0.505], size: [hw * 0.42, wallH * 0.72, 0.08], color: '#4a2518' },
    ...buildPitchedRoofLocal(lx, baseY + wallH, lz, hw, roofH, hd, roofCol)
  ];
}

function buildTreeLocal(lx, baseY, lz, tw, th, canopyCol = '#3f7d3a') {
  const trunkH = th * 0.46;
  return [
    { name: '树干', center: [lx, baseY + trunkH / 2, lz], size: [Math.max(0.18, tw * 0.12), trunkH, Math.max(0.18, tw * 0.12)], color: '#5c3a24' },
    { name: '主树冠', center: [lx, baseY + trunkH + th * 0.26, lz], size: [tw * 0.88, th * 0.42, tw * 0.88], color: canopyCol },
    { name: '顶树冠', center: [lx + tw * 0.08, baseY + trunkH + th * 0.46, lz - tw * 0.06], size: [tw * 0.58, th * 0.28, tw * 0.58], color: '#4d9144' },
    { name: '侧垂枝', center: [lx - tw * 0.24, baseY + trunkH + th * 0.14, lz + tw * 0.16], size: [tw * 0.54, th * 0.32, tw * 0.52], color: '#356b30' }
  ];
}

function buildLanternPostLocal(lx, baseY, lz, lh = 3.0, armDir = 1) {
  return [
    { name: '灯柱', center: [lx, baseY + lh / 2, lz], size: [0.11, lh, 0.11], color: '#3b1d14' },
    { name: '灯挑臂', center: [lx + armDir * 0.24, baseY + lh * 0.92, lz], size: [0.54, 0.08, 0.08], color: '#3b1d14' },
    { name: '红灯笼', center: [lx + armDir * 0.44, baseY + lh * 0.80, lz], size: [0.28, 0.34, 0.28], color: '#ef4444', emissive: true }
  ];
}

/**
 * 将参数化布景展开为长方体列表 [{ name, center:[x,y,z], size:[w,h,d], yawDeg, color, emissive }]，供 WebGL 与 Blender 同源渲染。
 */
export function expandPropToBoxes(prop) {
  const kind = prop?.catalogId || prop?.kind || 'box';
  const [px, py, pz] = Array.isArray(prop?.position) ? prop.position.map(Number) : [0, 0, 0];
  const baseSize = Array.isArray(prop?.size) ? prop.size.map(Number) : (STAGE_PROP_CATALOG[kind]?.defaultSize ?? [1, 1, 1]);
  const rawScale = prop?.scale;
  const [sx, sy, sz] = Array.isArray(rawScale)
    ? rawScale.map(v => Math.max(0.15, Number(v) || 1))
    : [Math.max(0.15, Number(rawScale) || 1), Math.max(0.15, Number(rawScale) || 1), Math.max(0.15, Number(rawScale) || 1)];
  const [w, h, d] = [baseSize[0] * sx, baseSize[1] * sy, baseSize[2] * sz];
  const yawDeg = Number(prop?.yawDeg) || 0;
  const col = prop?.color || STAGE_PROP_CATALOG[kind]?.color || '#94a3b8';

  const finalize = localBoxes => {
    const rad = deg2rad(yawDeg);
    const ca = Math.cos(rad), sa = Math.sin(rad);
    return localBoxes.map(b => {
      const [lx, ly, lz] = b.center;
      const wx = px + lx * ca + lz * sa;
      const wy = py + ly;
      const wz = pz - lx * sa + lz * ca;
      return {
        ...b,
        center: [round3(wx), round3(wy), round3(wz)],
        size: b.size.map(v => round3(Math.max(0.04, v))),
        yawDeg: round3(yawDeg + (Number(b.localYawDeg) || 0))
      };
    });
  };

  if (kind === 'ancient_market_city') {
    const boxes = [
      // 青石主街与街区地基
      { name: '城池石板街', center: [0, 0.03, -2], size: [6.4, 0.06, 28], color: '#73767a' },
      { name: '西坊地坪', center: [-8.2, 0.02, -2], size: [10, 0.05, 28], color: '#5c5f63' },
      { name: '东坊地坪', center: [8.2, 0.02, -2], size: [10, 0.05, 28], color: '#5c5f63' },
      // 中轴远景钟鼓主楼（多层飞檐）
      { name: '钟楼石台基', center: [0, 0.75, -10.5], size: [6.8, 1.5, 5.2], color: '#9ca3af' },
      { name: '钟楼一层白墙', center: [0, 2.5, -10.5], size: [5.4, 2.0, 4.0], color: '#ebe7e0' },
      { name: '钟楼朱红廊柱', center: [0, 2.5, -8.45], size: [4.8, 2.0, 0.22], color: '#7f1d1d' },
      ...buildPitchedRoofLocal(0, 3.5, -10.5, 5.8, 1.15, 4.4, '#1e242c'),
      { name: '钟楼二层阁身', center: [0, 5.4, -10.5], size: [3.9, 1.6, 3.0], color: '#e5e0d8' },
      { name: '钟楼暖窗', center: [0, 5.4, -8.96], size: [1.8, 0.9, 0.1], color: '#f59e0b', emissive: true },
      ...buildPitchedRoofLocal(0, 6.2, -10.5, 4.5, 1.25, 3.5, '#191f26'),
      // 远景古塔与北城墙
      { name: '北城墙', center: [0, 1.9, -17.5], size: [28, 3.8, 1.4], color: '#6b6661' }
    ];
    for (let tier = 0; tier < 6; tier++) {
      const s = 1 - tier * 0.11;
      const by = tier * 1.85;
      boxes.push(
        { name: `古塔${tier + 1}层`, center: [-4.8, by + 0.75, -15.6], size: [2.5 * s, 1.5, 2.5 * s], color: '#ebe7e0' },
        { name: `塔檐${tier + 1}`, center: [-4.8, by + 1.62, -15.6], size: [3.1 * s, 0.34, 3.1 * s], color: '#1f2630' }
      );
    }
    boxes.push({ name: '塔刹尖顶', center: [-4.8, 11.7, -15.6], size: [0.24, 1.4, 0.24], color: '#1f2630' });
    // 街道两侧错落白墙黛瓦坊市房屋、垂柳、红灯笼与市集摊位
    for (const [idx, zPos] of [-7.0, -2.6, 1.8, 6.0].entries()) {
      const hL = 3.2 + (idx % 2) * 0.65;
      const hR = 3.4 + ((idx + 1) % 2) * 0.55;
      boxes.push(...buildHouseLocal(-5.6, 0, zPos, 3.8, hL, 3.4));
      boxes.push(...buildHouseLocal(5.6, 0, zPos, 3.8, hR, 3.4));
      if (idx < 3) {
        boxes.push(...buildHouseLocal(-9.8, 0, zPos - 1.4, 3.6, hR + 0.4, 3.4));
        boxes.push(...buildHouseLocal(9.8, 0, zPos - 1.4, 3.6, hL + 0.4, 3.4));
      }
      boxes.push(...buildLanternPostLocal(-3.1, 0, zPos + 0.9, 2.85, 1));
      boxes.push(...buildLanternPostLocal(3.1, 0, zPos + 0.9, 2.85, -1));
    }
    boxes.push(
      ...buildTreeLocal(-3.9, 0, -4.6, 2.2, 3.6),
      ...buildTreeLocal(4.0, 0, -0.4, 2.3, 3.8),
      ...buildTreeLocal(-4.1, 0, 3.9, 2.0, 3.4),
      { name: '集市摊台', center: [2.2, 0.45, -2.2], size: [1.5, 0.9, 1.0], color: '#92400e' },
      { name: '集市布棚', center: [2.2, 1.85, -2.2], size: [1.8, 0.16, 1.3], color: '#d97706' }
    );
    return finalize(boxes);
  }
  if (kind === 'open_room') {
    const t = 0.14;
    return finalize([
      { name: '木质地板', center: [0, 0.04, 0], size: [w, 0.08, d], color: '#d6ccc2' },
      { name: '后墙', center: [0, h / 2, -d / 2], size: [w, h, t], color: col },
      { name: '落地亮窗', center: [0, h * 0.54, -d / 2 + 0.09], size: [w * 0.42, h * 0.52, 0.05], color: '#bae6fd', emissive: true },
      { name: '左墙', center: [-w / 2, h / 2, 0], size: [t, h, d], color: col },
      { name: '右墙', center: [w / 2, h / 2, 0], size: [t, h, d], color: col }
    ]);
  }
  if (kind === 'modern_street') {
    const boxes = [
      { name: '沥青主路', center: [0, 0.03, 0], size: [7.2, 0.06, 26], color: '#374151' },
      { name: '左人行道', center: [-6.4, 0.08, 0], size: [5.6, 0.16, 26], color: '#9ca3af' },
      { name: '右人行道', center: [6.4, 0.08, 0], size: [5.6, 0.16, 26], color: '#9ca3af' }
    ];
    for (let i = -2; i <= 2; i++) {
      boxes.push({ name: `斑马线${i + 3}`, center: [i * 1.15, 0.07, 2.4], size: [0.55, 0.02, 2.2], color: '#f3f4f6' });
    }
    for (const [idx, zPos] of [-7.5, -1.5, 4.5].entries()) {
      const bh = 7.5 + (idx % 2) * 2.8;
      boxes.push(
        { name: `西侧大厦${idx + 1}`, center: [-7.2, bh / 2, zPos], size: [4.6, bh, 4.4], color: '#64748b' },
        { name: `东侧大厦${idx + 1}`, center: [7.2, (bh + 1.6) / 2, zPos], size: [4.6, bh + 1.6, 4.4], color: '#475569' },
        { name: `橱窗灯带${idx + 1}`, center: [-4.86, 1.3, zPos], size: [0.08, 1.8, 3.2], color: '#fde68a', emissive: true },
        { name: `街灯杆${idx + 1}`, center: [-3.8, 1.9, zPos + 2.1], size: [0.1, 3.8, 0.1], color: '#1e293b' },
        { name: `街灯头${idx + 1}`, center: [-3.45, 3.75, zPos + 2.1], size: [0.6, 0.14, 0.22], color: '#fef08a', emissive: true }
      );
      boxes.push(...buildTreeLocal(3.95, 0.12, zPos + 1.8, 1.8, 3.0));
    }
    return finalize(boxes);
  }
  if (kind === 'courtyard_gate') {
    return finalize([
      { name: '院内青砖地', center: [0, 0.04, 2.4], size: [w, 0.08, 5.2], color: '#64748b' },
      { name: '门外石巷', center: [0, 0.04, -2.6], size: [w, 0.08, 5.2], color: '#94a3b8' },
      { name: '左院墙', center: [-w * 0.32, h * 0.42, 0], size: [w * 0.36, h * 0.84, 0.28], color: '#dedad2' },
      { name: '右院墙', center: [w * 0.32, h * 0.42, 0], size: [w * 0.36, h * 0.84, 0.28], color: '#dedad2' },
      { name: '门槛', center: [0, 0.1, 0], size: [2.6, 0.2, 0.22], color: '#b45309' },
      { name: '左朱门柱', center: [-1.3, h / 2, 0], size: [0.22, h, 0.24], color: '#7f1d1d' },
      { name: '右朱门柱', center: [1.3, h / 2, 0], size: [0.22, h, 0.24], color: '#7f1d1d' },
      ...buildPitchedRoofLocal(0, h, 0, 3.2, 0.9, 1.3, '#1f2630'),
      { name: '左门灯笼', center: [-1.0, h * 0.82, 0.28], size: [0.24, 0.3, 0.24], color: '#ef4444', emissive: true },
      { name: '右门灯笼', center: [1.0, h * 0.82, 0.28], size: [0.24, 0.3, 0.24], color: '#ef4444', emissive: true }
    ]);
  }
  if (kind === 'ancient_hall') {
    const cols = [-w * 0.38, -w * 0.14, w * 0.14, w * 0.38];
    return finalize([
      { name: '汉白玉台基', center: [0, 0.22, 0], size: [w, 0.44, d], color: '#d6d3d1' },
      { name: '后殿朱墙', center: [0, 0.44 + h * 0.38, -d * 0.38], size: [w * 0.84, h * 0.76, 0.24], color: '#7f1d1d' },
      ...cols.map((cx, i) => ({ name: `殿柱${i + 1}`, center: [cx, 0.44 + h * 0.38, d * 0.28], size: [0.28, h * 0.76, 0.28], color: '#991b1b' })),
      ...buildPitchedRoofLocal(0, 0.44 + h * 0.76, -d * 0.04, w * 0.96, h * 0.34, d * 0.86, '#1e242c'),
      ...buildLanternPostLocal(-w * 0.44, 0, d * 0.56, 2.8, 1),
      ...buildLanternPostLocal(w * 0.44, 0, d * 0.56, 2.8, -1)
    ]);
  }
  if (kind === 'cliff_ledge') {
    return finalize([
      { name: '主崖台', center: [0, 0.25, 0.5], size: [w, 0.5, d * 0.75], color: '#57534e' },
      { name: '左危岩', center: [-w * 0.36, 0.95, -d * 0.18], size: [w * 0.26, 1.4, d * 0.32], color: '#44403c' },
      { name: '右危岩', center: [w * 0.38, 0.7, -d * 0.1], size: [w * 0.22, 1.0, d * 0.28], color: '#44403c' },
      ...buildTreeLocal(w * 0.34, 0.45, -d * 0.2, 2.4, 3.5, '#2f5e2e')
    ]);
  }
  if (kind === 'ancient_house') return finalize(buildHouseLocal(0, 0, 0, w, h, d, col));
  if (kind === 'ancient_pavilion') {
    const pH = h * 0.42;
    const offsets = [[-w * 0.38, -d * 0.38], [w * 0.38, -d * 0.38], [-w * 0.38, d * 0.38], [w * 0.38, d * 0.38]];
    return finalize([
      { name: '楼阁基座', center: [0, 0.2, 0], size: [w, 0.4, d], color: '#a8a29e' },
      ...offsets.map(([ox, oz], i) => ({ name: `一层立柱${i + 1}`, center: [ox, 0.4 + pH / 2, oz], size: [0.24, pH, 0.24], color: '#991b1b' })),
      ...buildPitchedRoofLocal(0, 0.4 + pH, 0, w, h * 0.18, d, '#1f2630'),
      { name: '二层阁楼', center: [0, 0.4 + pH + h * 0.28, 0], size: [w * 0.7, h * 0.24, d * 0.7], color: '#ebe7e0' },
      ...buildPitchedRoofLocal(0, 0.4 + pH + h * 0.40, 0, w * 0.8, h * 0.22, d * 0.8, '#191f26')
    ]);
  }
  if (kind === 'pagoda_tower') {
    const tiers = 7;
    const list = [];
    const stepH = h / tiers;
    for (let i = 0; i < tiers; i++) {
      const s = 1 - i * 0.1;
      list.push(
        { name: `塔身${i + 1}`, center: [0, i * stepH + stepH * 0.4, 0], size: [w * 0.65 * s, stepH * 0.8, d * 0.65 * s], color: col },
        { name: `塔檐${i + 1}`, center: [0, i * stepH + stepH * 0.88, 0], size: [w * s, stepH * 0.22, d * s], color: '#1f2630' }
      );
    }
    return finalize(list);
  }
  if (kind === 'city_wall_gate') {
    return finalize([
      { name: '城墙主体', center: [0, h * 0.38, 0], size: [w, h * 0.76, d], color: col },
      ...buildHouseLocal(0, h * 0.76, 0, Math.min(w * 0.34, 5.6), h * 0.56, d * 1.15, '#ebe7e0')
    ]);
  }
  if (kind === 'modern_building') {
    return finalize([
      { name: '楼体', center: [0, h / 2, 0], size: [w, h, d], color: col },
      { name: '玻璃幕墙', center: [0, h * 0.54, d * 0.505], size: [w * 0.82, h * 0.78, 0.08], color: '#bae6fd' }
    ]);
  }
  if (kind === 'willow_tree' || kind === 'courtyard_tree') {
    return finalize(buildTreeLocal(0, 0, 0, w, h, col));
  }
  if (kind === 'bamboo_grove') {
    const offsets = [[0, 0], [-0.32, 0.18], [0.28, -0.2], [-0.18, -0.28], [0.24, 0.26]];
    return finalize([
      ...offsets.map(([ox, oz], i) => ({ name: `竹竿${i + 1}`, center: [ox * sx, h * 0.45, oz * sz], size: [0.09, h * 0.9, 0.09], color: '#4d7c0f' })),
      { name: '竹叶冠', center: [0, h * 0.82, 0], size: [w, h * 0.36, d], color: col }
    ]);
  }
  if (kind === 'shrub_hedge') {
    return finalize([
      { name: '花坛石边', center: [0, 0.12, 0], size: [w * 1.04, 0.24, d * 1.04], color: '#9ca3af' },
      { name: '灌木丛', center: [0, 0.24 + (h * 0.7) / 2, 0], size: [w * 0.94, h * 0.7, d * 0.94], color: col }
    ]);
  }
  if (kind === 'rock_formation') {
    return finalize([
      { name: '主山石', center: [0, h * 0.45, 0], size: [w * 0.72, h * 0.9, d * 0.72], color: col },
      { name: '副山石', center: [w * 0.32, h * 0.28, d * 0.18], size: [w * 0.46, h * 0.56, d * 0.48], color: '#4b5563' }
    ]);
  }
  if (kind === 'lantern_post') {
    return finalize(buildLanternPostLocal(0, 0, 0, h, 1));
  }
  if (kind === 'market_stall') {
    return finalize([
      { name: '摊位木案', center: [0, 0.44, 0], size: [w, 0.88, d], color: '#78350f' },
      { name: '左撑杆', center: [-w * 0.45, h * 0.48, -d * 0.4], size: [0.08, h * 0.96, 0.08], color: '#5c2d16' },
      { name: '右撑杆', center: [w * 0.45, h * 0.48, -d * 0.4], size: [0.08, h * 0.96, 0.08], color: '#5c2d16' },
      { name: '遮阳布棚', center: [0, h * 0.95, 0], size: [w * 1.12, 0.14, d * 1.16], color: col }
    ]);
  }
  if (kind === 'stairs') {
    const steps = Math.max(3, Math.min(16, Number(prop?.steps) || 7));
    const stepH = h / steps, stepD = d / steps;
    return finalize(Array.from({ length: steps }, (_, i) => {
      const curH = stepH * (i + 1);
      return {
        name: `台阶${i + 1}`,
        center: [0, curH / 2, d / 2 - stepD * (i + 0.5)],
        size: [w, curH, stepD],
        color: col
      };
    }));
  }
  if (kind === 'table_set') {
    return finalize([
      { name: '桌面', center: [0, h, 0], size: [w, 0.07, d], color: col },
      { name: '桌底座', center: [0, h / 2, 0], size: [w * 0.72, h, d * 0.6], color: col }
    ]);
  }
  if (kind === 'folding_screen') {
    return finalize([
      { name: '屏风中扇', center: [0, h / 2, 0], size: [w * 0.36, h, d], color: col },
      { name: '屏风左扇', center: [-w * 0.34, h / 2, 0.1], size: [w * 0.32, h * 0.96, d], color: '#9a3412', localYawDeg: 18 },
      { name: '屏风右扇', center: [w * 0.34, h / 2, 0.1], size: [w * 0.32, h * 0.96, d], color: '#9a3412', localYawDeg: -18 }
    ]);
  }
  if (kind === 'street_lamp') {
    return finalize([
      { name: '路灯杆', center: [0, h / 2, 0], size: [0.1, h, 0.1], color: col },
      { name: '灯头', center: [0.24, h * 0.96, 0], size: [0.55, 0.12, 0.2], color: '#fef08a', emissive: true }
    ]);
  }
  return finalize([{ name: prop?.name || '体块', center: [0, h / 2, 0], size: [w, h, d], color: col }]);
}

/**
 * 按空间标记点（如「从 B 点跑步移动到 A 点」）一键编排演员平滑走位轨迹与摄影机跟拍联动。
 */
export function applyMarkerChoreography(stageScene, {
  actorId = null,
  fromPoint = null,
  toPoint = null,
  gait = 'run',
  moveSeconds = null,
  cameraMode = 'follow'
} = {}) {
  const next = groundStageScene(structuredClone(stageScene));
  const dur = Math.max(1, Number(next.duration) || 5);
  const actor = next.actors.find(a => a.id === actorId || a.name === actorId) || next.actors[0];
  if (!actor) return next;

  const findMarker = ref => {
    if (Array.isArray(ref) && ref.length >= 2) return [round3(ref[0]), 0, round3(ref.length >= 3 ? ref[2] : ref[1])];
    if (typeof ref === 'string') {
      const m = (next.markers || []).find(x => x.id === ref || x.label === ref);
      if (m) return [...m.position];
    }
    return null;
  };

  const pStart = findMarker(fromPoint) || [...actor.position];
  const pEnd = findMarker(toPoint) || (next.markers?.[0] ? [...next.markers[0].position] : [actor.position[0], 0, actor.position[2] + 2.5]);
  const midX = round3((pStart[0] + pEnd[0]) / 2);
  const midZ = round3((pStart[2] + pEnd[2]) / 2);
  const effectiveMoveSec = clamp(Number(moveSeconds) > 0 ? Number(moveSeconds) : Math.min(3, dur), 0.5, dur);

  actor.position = [...pStart];
  actor.yawDeg = round3(rad2deg(Math.atan2(pEnd[0] - pStart[0], pEnd[2] - pStart[2])));
  actor.pose = gait === 'run' || gait === 'dash' ? 'run' : gait === 'sword_fly' ? 'sword_fly' : 'walk';
  actor.motionPath = {
    points: [pStart, [midX, 0, midZ], pEnd],
    speed: STAGE_PATH_SPEEDS[gait] ? gait : 'run',
    duration: effectiveMoveSec,
    startDelay: 0,
    curve: true,
    orientToPath: true,
    easing: 'smooth',
    holds: [0, 0, Math.max(0, round3(dur - effectiveMoveSec))]
  };

  next.camera ??= { name: '主摄影机', position: [0, 1.6, 4.2], target: [0, 1.35, 0], focalLength: 35, aperture: 2.8, rollDeg: 0, moves: [] };
  const textureMoves = (next.camera.moves || []).filter(m => STAGE_CAMERA_TECHNIQUES[m.technique]?.layer);
  if (cameraMode === 'follow') {
    next.camera.moves = [
      { id: 'mv_choreo', technique: 'follow', start: 0, duration: dur, subjectId: actor.id, params: { side: 'front', shotSize: next.shotSize || 'medium', blend: 0.9 } },
      ...textureMoves
    ];
  } else if (cameraMode === 'look_at') {
    next.camera.moves = [
      { id: 'mv_choreo', technique: 'look_at', start: 0, duration: dur, subjectId: actor.id, params: {} },
      ...textureMoves
    ];
  } else if (cameraMode === 'push_in') {
    next.camera.moves = [
      { id: 'mv_choreo', technique: 'push_in', start: 0, duration: dur, params: { distance: 1.4 } },
      ...textureMoves
    ];
  }
  return groundStageScene(next);
}

// ── 6. 零 Token 几何运镜自检器（吸收 cloud_agent_previs_review.go） ───────────

function isPointInCameraFrustum(point, camFrame, aspect = '9:16') {
  const [px, py, pz] = point;
  const [cx, cy, cz] = camFrame.position;
  const [tx, ty, tz] = camFrame.target;
  let fx = tx - cx, fy = ty - cy, fz = tz - cz;
  const fLen = Math.hypot(fx, fy, fz);
  if (fLen < 1e-5) return true;
  fx /= fLen; fy /= fLen; fz /= fLen;

  const [ux, uy, uz] = camFrame.up;
  let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen; ry /= rLen; rz /= rLen;
  const tux = ry * fz - rz * fy, tuy = rz * fx - rx * fz, tuz = rx * fy - ry * fx;

  const dx = px - cx, dy = py - cy, dz = pz - cz;
  const zCam = dx * fx + dy * fy + dz * fz;
  if (zCam <= 0.15) return false;
  const xCam = dx * rx + dy * ry + dz * rz;
  const yCam = dx * tux + dy * tuy + dz * tuz;
  const tanHalfV = Math.tan(deg2rad(camFrame.vFov) / 2);
  const tanHalfH = tanHalfV * aspectRatioValue(aspect);
  return Math.abs(xCam / zCam) <= tanHalfH * 1.04 && Math.abs(yCam / zCam) <= tanHalfV * 1.04;
}

// 运镜、姿态和几何校验共用实际时间。把弯道、停留和折返点纳入采样，
// 避免短暂出画或折返刚好落在两次等距采样之间。
function stageSampleTimes(duration, objects, rate = 12) {
  const steps = Math.min(360, Math.ceil(duration * rate));
  const times = new Set(Array.from({ length: steps + 1 }, (_, i) => duration * i / steps));
  for (const obj of objects) {
    if (!obj) continue;
    for (const key of obj.keyframes || []) {
      if (Number.isFinite(key.time)) times.add(clamp(key.time, 0, duration));
    }
    if (!(obj.motionPath?.points?.length >= 2)) continue;
    const plan = planStageMotionPath(obj.motionPath, duration);
    if (plan.stationary) continue;
    const span = plan.end - plan.start;
    if (span <= 0) continue;
    for (const t of [plan.start, ...plan.segments.map(s => s.end)]) {
      const u = clamp((t - plan.start) / span, 0, 1);
      let lo = 0, hi = 1;
      for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2;
        if (pathEase(plan.easing, mid) < u) lo = mid;
        else hi = mid;
      }
      times.add(clamp(round3(plan.start + span * (lo + hi) / 2), 0, duration));
    }
  }
  return [...times].sort((a, b) => a - b);
}

function pointDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function describeActorPath(actor, duration, times, cameras, aspect) {
  let first, last, farthest, distance = 0, excursion = 0, outside = null;
  const intervals = [];
  for (let i = 0; i < times.length; i++) {
    const time = times[i];
    const pose = evaluateActorSkeletonAt(actor, time, duration);
    first ??= pose;
    if (last) distance += pointDistance(last.position, pose.position);
    const delta = pointDistance(first.position, pose.position);
    if (delta > excursion) {
      excursion = delta;
      farthest = { time, position: pose.position };
    }
    last = pose;
    if (!cameras) continue;
    const visible = ['chest', 'head', 'hips'].some(j => pose.joints[j] && isPointInCameraFrustum(pose.joints[j], cameras[i], aspect));
    if (!visible && outside === null) outside = time;
    if (outside !== null && (visible || i === times.length - 1)) {
      intervals.push({ start: round3(outside), end: round3(time) });
      outside = null;
    }
  }
  return { first, last, distance, excursion, farthest, intervals };
}

export function reviewStageGeometry(stageScene) {
  const notes = [];
  const dur = Math.max(0.5, Number(stageScene?.duration) || 5);
  const moves = Array.isArray(stageScene?.camera?.moves) ? stageScene.camera.moves : [];
  const primary = moves
    .filter(m => STAGE_CAMERA_TECHNIQUES[m.technique] && !STAGE_CAMERA_TECHNIQUES[m.technique].layer)
    .sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
  const hasCamPath = Boolean(stageScene?.camera?.motionPath?.points?.length >= 2 || stageScene?.camera?.keyframes?.length > 1 || stageScene?.cameraCuts?.length);

  if (!primary.length && !hasCamPath && dur >= 3) {
    notes.push({ code: 'dead_static_camera', severity: 'warn', message: `${dur.toFixed(1)} 秒镜头全程固定死机位，无任何运镜或呼吸感；建议加推近、跟拍或手持层` });
  } else if (primary.length === 1 && !hasCamPath && dur >= 4.5 && !primary[0].params) {
    notes.push({ code: 'single_default_beat', severity: 'info', message: `${dur.toFixed(1)} 秒长镜仅 1 个默认运镜节拍（${primary[0].technique}），起落幅略显单调` });
  }

  // 跟拍换侧未设 blend 甩镜跳切 & 交接空档检测
  let prevFollow = null;
  for (const m of primary) {
    if (m.technique !== 'follow') continue;
    const start = Number(m.start) || 0;
    if (prevFollow && prevFollow.subjectId === m.subjectId && start > 0.05) {
      const sideChanged = (prevFollow.params?.side || 'behind') !== (m.params?.side || 'behind');
      const sizeChanged = prevFollow.params?.shotSize !== m.params?.shotSize;
      const blend = Number(m.params?.blend);
      if ((sideChanged || sizeChanged) && !(blend >= 0.8)) {
        notes.push({ code: 'whip_jump_cut', severity: 'warn', message: `${start.toFixed(1)}s 处跟拍切换方位/景别未设平滑过渡 blend（建议 1.2–2.5 秒），机位会瞬间甩镜跳切` });
      }
      const prevEnd = (Number(prevFollow.start) || 0) + (Number(prevFollow.duration) || 0);
      if (prevEnd < start - 0.15) {
        notes.push({ code: 'follow_handoff_gap', severity: 'warn', message: `前一段跟拍在 ${prevEnd.toFixed(1)}s 结束，下一段 ${start.toFixed(1)}s 才接上，中间出现停机脱靶空档` });
      }
    }
    prevFollow = m;
  }

  const actors = (stageScene?.actors || []).filter(a => a.visible !== false);
  const times = stageSampleTimes(dur, [stageScene?.camera, ...(stageScene?.cameraBank || []), { keyframes: stageScene?.cameraCuts }, ...actors]);
  const cameras = actors.length ? times.map(t => evaluateStageCameraAt(stageScene, t)) : [];
  for (const actor of actors) {
    const { distance, intervals } = describeActorPath(actor, dur, times, cameras, stageScene?.aspectRatio);
    if (intervals.length && (distance > 0.05 || hasCamPath || primary.length)) {
      const spans = intervals.map(r => `${r.start.toFixed(2)}–${r.end.toFixed(2)}s`).join('、');
      notes.push({ code: 'actor_walks_out_of_frame', actorId: actor.id, intervals, severity: 'fail', message: `角色「${actor.name}」在 ${spans} 出画，请检查走位与取景` });
    } else if (distance < 0.05 && (!actor.pose || actor.pose === 'stand') && dur >= 3.5 && actors.length <= 2) {
      notes.push({ code: 'idle_statue_actor', severity: 'info', message: `角色「${actor.name}」在 ${dur.toFixed(1)} 秒内保持默认站姿且无走位，可切换戏剧姿态或微动线` });
    }
  }

  return notes;
}

// ── 7. 反向编译写回 OB blocking 全场统筹 + 单镜空间调度前缀 + Blender 双向同源 ─

function compassLabel(yawDeg = 0) {
  const norm = ((Number(yawDeg) % 360) + 360) % 360;
  if (norm >= 315 || norm < 45) return '面向前景镜头侧（+Z南侧）';
  if (norm >= 45 && norm < 135) return '面向右侧地标（+X东侧）';
  if (norm >= 135 && norm < 225) return '面向纵深后景（-Z北侧）';
  return '面向左侧地标（-X西侧）';
}

export function compileStageToBlockingAndPrompt(stageScene, shot = {}) {
  const dur = Math.max(0.5, Number(stageScene?.duration || shot?.duration) || 5);
  const sceneName = stageScene?.sceneName || shot?.scene || '主场景';
  const actors = (stageScene?.actors || []).filter(a => a.visible !== false);
  const props = stageScene?.props || [];
  const cam0 = evaluateStageCameraAt(stageScene, 0);
  const cam1 = evaluateStageCameraAt(stageScene, dur);

  const characters = actors.map(actor => {
    const { first: s0, last: s1, distance, excursion, farthest } = describeActorPath(actor, dur, stageSampleTimes(dur, [actor]));
    const poseLabel = STAGE_MANNEQUIN_POSES[actor.pose]?.label ?? '站立';
    const moved = pointDistance(s0.position, s1.position);
    const turn = excursion > moved + 0.1
      ? `，${round3(farthest.time)}s 经 (${farthest.position[0]}m, ${farthest.position[2]}m)${farthest.position[1] ? '、离地' + farthest.position[1] + 'm' : ''} 后折返` : '';
    const sideWord = s0.position[0] < -0.45 ? '左区' : s0.position[0] > 0.45 ? '右区' : '中轴区';
    const depthWord = s0.position[2] > 0.6 ? '前景' : s0.position[2] < -0.6 ? '后景纵深' : '中景位';
    return {
      name: actor.name,
      start: `以「${poseLabel}」姿态位于场地${sideWord}${depthWord}（坐标 ${s0.position[0]}m, ${s0.position[2]}m${s0.lift > 0.05 ? `，离地高度 ${s0.lift}m` : ''}）`,
      facing: compassLabel(s0.yawDeg),
      support: s0.lift > 0.2 ? '凌空悬浮/御空状态' : (/kneel/.test(actor.pose) ? '膝部着地支撑' : actor.pose === 'sit' ? '坐姿支撑' : actor.pose === 'fall' ? '地面倒卧支撑' : '双脚贴地支撑'),
      hands: actor.handsNote || (/phone/.test(actor.pose) ? '右手举手机贴耳，左手自然下垂' : /arms_crossed/.test(actor.pose) ? '双臂交叉抱胸' : /fight|punch/.test(actor.pose) ? '双手握拳格斗架势' : '双手自然配合当前姿态'),
      changes: distance > 0.05
        ? `沿走位轨迹移动约 ${distance.toFixed(1)} 米${turn}，${moved <= 0.05 ? '回到起点' : '到达'} (${s1.position[0]}m, ${s1.position[2]}m)${s1.lift ? '、离地' + s1.lift + 'm' : ''}，镜尾${compassLabel(s1.yawDeg)}`
        : compassLabel(s0.yawDeg) !== compassLabel(s1.yawDeg) ? `原地转向，镜尾${compassLabel(s1.yawDeg)}` : '本镜位置保持全程不变'
    };
  });

  const propSummary = props.length
    ? props.map(p => `${p.name || STAGE_PROP_CATALOG[p.catalogId]?.label || '布景'}位于 (${round3(p.position?.[0])}, ${round3(p.position?.[2])})`).join('；')
    : '标准地面空间无额外遮挡道具';

  const camHeightWord = cam0.position[1] < cam0.target[1] - 0.35 ? '低机位仰拍' : cam0.position[1] > cam0.target[1] + 1.0 ? '高机位俯拍' : '平视机位';
  const camDist = round3(Math.hypot(cam0.position[0] - cam0.target[0], cam0.position[1] - cam0.target[1], cam0.position[2] - cam0.target[2]));
  const movePhrases = (stageCameraAt(stageScene, 0)?.moves || []).map(m => {
    const label = STAGE_CAMERA_TECHNIQUES[m.technique]?.label || m.technique;
    const s = Number(m.start) || 0;
    const e = s + (Number(m.duration) || dur - s);
    return `${s.toFixed(1)}–${e.toFixed(1)}s ${label}${m.subjectId ? `（锁定 ${m.subjectId}）` : ''}`;
  });
  for (const cut of stageScene?.cameraCuts || []) {
    const camera = stageCameraAt(stageScene, cut.time);
    const lens = evaluateStageCameraAt(stageScene, cut.time).focalLength;
    movePhrases.push(`${round3(cut.time)}s 切至${camera?.name || '主摄影机'}（${lens}mm）`);
  }
  for (const camera of [stageScene?.camera, ...(stageScene?.cameraBank || [])]) {
    for (const key of camera?.keyframes || []) {
      if (stageCameraAt(stageScene, key.time) !== camera) continue;
      const at = evaluateStageCameraAt(stageScene, key.time);
      movePhrases.push(`${round3(key.time)}s 机位(${at.position.join(',')})，${at.focalLength}mm`);
    }
  }

  const envEval = evaluateStageEnvironment(stageScene?.environment);
  const markerSummary = Array.isArray(stageScene?.markers) && stageScene.markers.length
    ? `空间标记点：${stageScene.markers.map(m => `${m.label}(${round3(m.position[0])}m, ${round3(m.position[2])}m)`).join('、')}`
    : '';

  const blockingScene = {
    scene: sceneName,
    layout: `3D 舞台实测空间布局（${envEval.timeText} ${envEval.label}）：${propSummary}${markerSummary ? '；' + markerSummary : ''}；在场角色 ${actors.map(a => a.name).join('、') || '无'}。`,
    props: propSummary,
    beats: characters.filter(c => !c.changes.includes('全程不变')).map(c => `${c.name}：${c.changes}`),
    coverage: `${cam0.focalLength}mm 焦段${camHeightWord}（物距 ${camDist}m），${movePhrases.length ? movePhrases.join('，') : '稳固构图'}。`,
    characters
  };
  if (!blockingScene.beats.length) blockingScene.beats = ['保持空间对峙与情绪张力，姿态全程稳定'];

  const spatialPromptPrefix = [
    `【3D 舞台空间锁定】摄影机 ${cam0.focalLength}mm 焦段（f/${cam0.aperture}），${camHeightWord}，物距 ${camDist}m${Math.abs(cam0.rollDeg) > 1 ? `，荷兰角倾斜 ${cam0.rollDeg}°` : ''}，光影天气 ${envEval.timeText} ${envEval.label}`,
    movePhrases.length ? `运镜节拍：${movePhrases.join('；')}` : (Math.hypot(cam1.position[0] - cam0.position[0], cam1.position[2] - cam0.position[2]) > 0.1 ? '摄影机沿预设轨迹平滑推进' : '固定稳固机位'),
    characters.length ? `人物站位与姿态：${characters.map(c => `${c.name}（${c.start}，${c.facing}${c.changes.includes('全程不变') ? '' : '，' + c.changes}）`).join('；')}` : '',
    markerSummary,
    '严格遵循 3D 预演透视遮挡与轴线方向连续。'
  ].filter(Boolean).join('。');

  return { blockingScene, spatialPromptPrefix };
}

/**
 * Web Stage（右手系 Y-up: X右, Y上, Z前） <-> Blender previz.py（右手系 Z-up: X东/右, Y北/深=-Z, Z上=Y）无损双向转换。
 */
export function stageToBlenderSpec(stageScene, { fps = 24 } = {}) {
  const dur = Math.max(1, Number(stageScene?.duration) || 5);
  const outSize = resolveOutputSize(stageScene?.aspectRatio || '9:16', 720);
  const toBlenderPt = ([x, y, z]) => [round3(x), round3(-z), round3(y)];
  const objects = [
    { kind: 'box', name: '舞台地面', at: [0, 0, -0.05], size: [28, 28, 0.1], color: 'cloud' }
  ];

  for (const prop of stageScene?.props || []) {
    if (prop.visible === false) continue;
    const initial = expandPropToBoxes(evaluateStagePropAt(prop, 0));
    const frames = (prop.keyframes || []).map(k => ({ t: k.time, boxes: expandPropToBoxes(evaluateStagePropAt(prop, k.time)) }));
    for (const [i, b] of initial.entries()) {
      objects.push({
        kind: 'box',
        name: `${prop.name || prop.id || '布景'}·${b.name}`,
        at: toBlenderPt(b.center),
        size: [round3(b.size[0]), round3(b.size[2]), round3(b.size[1])],
        color: 'rock',
        rot: [0, 0, round3(b.yawDeg)],
        ...(frames.length ? { keys: frames.map(({ t, boxes }) => {
          const at = boxes[i] || b;
          return { t, at: toBlenderPt(at.center), rot: [0, 0, round3(at.yawDeg)],
            scale: [0, 2, 1].map(axis => round3(at.size[axis] / Math.max(0.0001, b.size[axis]))) };
        }) } : {})
      });
    }
  }

  for (const actor of stageScene?.actors || []) {
    if (actor.visible === false) continue;
    const times = actor.motionPath?.points?.length >= 2 || actor.keyframes?.length ? stageSampleTimes(dur, [actor], 3) : [];
    const s0 = evaluateActorSkeletonAt(actor, 0, dur);
    // Web Stage yaw=0 朝 +Z（对应 Blender -Y，即 -90°）；Web yaw=90 朝 +X（对应 Blender +X，即 0°）
    const toBlenderFacing = yaw => round3(yaw - 90);
    const keys = [];
    if (times.length) {
      for (const t of times) {
        const st = evaluateActorSkeletonAt(actor, t, dur);
        keys.push({
          t,
          at: toBlenderPt(st.position),
          rot: [0, 0, toBlenderFacing(st.yawDeg)],
          ...(st.height !== s0.height || actor.keyframes?.some(k => k.offsets?.height != null)
            ? { scale: Array(3).fill(round3(st.height / s0.height)) } : {}),
          lean: STAGE_MANNEQUIN_POSES[actor.pose]?.lean ?? 0
        });
      }
    }
    objects.push({
      kind: 'figure',
      name: actor.name || actor.id,
      at: toBlenderPt(s0.position),
      height: round3(s0.height),
      facing: toBlenderFacing(s0.yawDeg),
      body: 'white',
      trim: 'gold',
      ...(keys.length ? { keys } : {})
    });
  }

  // Blender 按时间标记切机位。每一段独立采样，避免自动插值把硬切变成快速横移。
  const starts = [0, ...(stageScene?.cameraCuts || []).map(c => c.time).filter(t => t > 0 && t < dur)];
  const cameras = starts.map((from, i) => {
    const camera = stageCameraAt(stageScene, from);
    const single = { ...stageScene, camera, cameraCuts: [] };
    const end = starts[i + 1] ?? dur;
    const at = evaluateStageCameraAt(single, from);
    const keys = [];
    if (camera?.moves?.length || camera?.motionPath?.points?.length >= 2 || camera?.keyframes?.length) {
      const times = stageSampleTimes(dur, [camera, ...(stageScene.actors || [])], 4).filter(t => t > from && t < end);
      for (const t of [from, ...times, end]) {
        const cf = evaluateStageCameraAt(single, t);
        keys.push({ t, at: toBlenderPt(cf.position), look: toBlenderPt(cf.target), lens: cf.focalLength });
      }
    }
    return { name: (camera?.name || '主摄影机') + (i ? ' · ' + (i + 1) : ''), from,
      at: toBlenderPt(at.position), look: toBlenderPt(at.target), lens: at.focalLength,
      dof: { fstop: at.aperture }, ...(keys.length ? { keys } : {}) };
  });

  return {
    fps,
    seconds: dur,
    size: [outSize.width, outSize.height],
    objects,
    cameras
  };
}

export function blenderSpecToStage(spec = {}, { title = '3D 走位舞台', sceneName = '主场景' } = {}) {
  const fromBlenderPt = ([x = 0, y = 0, z = 0]) => [round3(x), round3(Math.max(0, z)), round3(-y)];
  const [w = 720, h = 1280] = Array.isArray(spec.size) ? spec.size : [720, 1280];
  const aspectRatio = w > h * 1.9 ? '21:9' : w > h ? '16:9' : Math.abs(w - h) < 20 ? '1:1' : '9:16';
  const actors = [];
  const props = [];
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];

  for (const obj of spec.objects || []) {
    if (obj.kind === 'figure') {
      const pts = Array.isArray(obj.keys) && obj.keys.some(k => Array.isArray(k.at))
        ? [fromBlenderPt(obj.at || [0, 0, 0]), ...obj.keys.filter(k => Array.isArray(k.at)).map(k => fromBlenderPt(k.at))]
        : null;
      actors.push({
        id: 'actor_' + (actors.length + 1),
        name: obj.name || `角色${actors.length + 1}`,
        archetype: (Number(obj.height) || 1.78) < 1.7 ? 'woman' : 'man',
        height: Number(obj.height) || 1.78,
        pose: 'stand',
        color: palette[actors.length % palette.length],
        position: fromBlenderPt(obj.at || [0, 0, 0]),
        yawDeg: round3((Number(obj.facing) || 0) + 90),
        visible: true,
        ...(pts && pts.length >= 2 ? { motionPath: { points: pts, speed: 'walk', curve: true, orientToPath: true } } : {})
      });
    } else if (obj.kind === 'box' && !/地面/.test(String(obj.name || ''))) {
      const [bx, by, bz] = obj.size || [1, 1, 1];
      const center = fromBlenderPt(obj.at || [0, 0, 0]);
      props.push({
        id: 'prop_' + (props.length + 1),
        name: obj.name || `道具${props.length + 1}`,
        catalogId: 'box',
        position: [center[0], Math.max(0, round3(center[1] - bz / 2)), center[2]],
        size: [round3(bx), round3(bz), round3(by)],
        color: '#94a3b8'
      });
    }
  }

  const bCam = (spec.cameras || [])[0] || { at: [0, -4.2, 1.55], look: [0, 0, 1.35], lens: 50 };
  return {
    version: 1,
    title,
    sceneName,
    aspectRatio,
    duration: Number(spec.seconds) || 5,
    actors,
    props,
    camera: {
      name: bCam.name || '主摄影机',
      position: fromBlenderPt(bCam.at || [0, -4.2, 1.55]),
      target: fromBlenderPt(bCam.look || [0, 0, 1.35]),
      focalLength: Number(bCam.lens) || 50,
      aperture: Number(bCam.dof?.fstop) || 2.8,
      rollDeg: 0,
      moves: []
    }
  };
}

/**
 * 从 OB 分镜与角色列表一键初始化默认 3D 舞台场景（免手搭空场）。
 */
export function createDefaultStageForShot({ shot = {}, episode = 1, characters = [], aspectRatio = '9:16' } = {}) {
  const names = (Array.isArray(shot.characters) && shot.characters.length ? shot.characters : characters.slice(0, 2).map(c => c.name || c)).filter(Boolean);
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899'];
  const spacing = 1.1;
  const actors = (names.length ? names : ['主角']).map((name, idx, arr) => {
    const x = round3((idx - (arr.length - 1) / 2) * spacing);
    return {
      id: `actor_${idx + 1}`,
      name: String(name),
      archetype: idx % 2 === 1 ? 'woman' : 'man',
      pose: /打|拳|战|斗/.test(String(shot.action || '')) ? 'fight' : /跪/.test(String(shot.action || '')) ? 'kneel_single' : /坐/.test(String(shot.action || '')) ? 'sit' : 'stand',
      color: palette[idx % palette.length],
      position: [x, 0, 0],
      yawDeg: arr.length === 2 ? (idx === 0 ? 35 : -35) : 0,
      visible: true
    };
  });

  const framingText = String(shot.framing || '');
  const shotSizeKey = /大特写/.test(framingText) ? 'extreme_close_up'
    : /特写|近景/.test(framingText) ? 'close_up'
    : /全景/.test(framingText) ? 'full'
    : /远景/.test(framingText) ? 'wide'
    : 'medium';
  const sizeSpec = STAGE_SHOT_SIZES[shotSizeKey];
  const lens = sizeSpec.defaultLens;
  const dist = framingDistance(sizeSpec.extent, lens, aspectRatio);
  const sceneText = `${shot.scene || ''} ${shot.action || ''} ${shot.light || ''}`;
  const defaultCatalog = /城|市|街|镇|坊|江湖|酒楼|客栈/.test(sceneText) ? 'ancient_market_city'
    : /古|殿|宫|庙|堂|府/.test(sceneText) ? 'ancient_hall'
    : /院|巷|门/.test(sceneText) ? 'courtyard_gate'
    : /崖|山|台|林|河/.test(sceneText) ? 'cliff_ledge'
    : /路|公交|车|都市|马路/.test(sceneText) ? 'modern_street'
    : 'open_room';
  const defaultWeather = /雨/.test(sceneText) ? 'rain'
    : /雾|烟/.test(sceneText) ? 'mist'
    : /夜|晚/.test(sceneText) ? 'night'
    : /昏|夕|暮/.test(sceneText) ? 'dusk'
    : 'sunny';
  const defaultHour = defaultWeather === 'night' ? 20.5 : defaultWeather === 'dusk' ? 18.0 : defaultWeather === 'mist' ? 7.5 : 15.5;

  const moves = [];
  const camText = String(shot.camera || '');
  const dur = Math.max(2, Number(shot.duration) || 5);
  if (/推/.test(camText)) moves.push({ id: 'mv_1', technique: 'push_in', start: 0, duration: dur, params: { distance: Math.min(1.5, dist * 0.35) } });
  else if (/拉/.test(camText)) moves.push({ id: 'mv_1', technique: 'pull_out', start: 0, duration: dur, params: { distance: 1.4 } });
  else if (/环绕/.test(camText)) moves.push({ id: 'mv_1', technique: 'orbit_left', start: 0, duration: dur, subjectId: actors[0]?.id, params: { angle: 40 } });
  else if (/跟/.test(camText)) moves.push({ id: 'mv_1', technique: 'follow', start: 0, duration: dur, subjectId: actors[0]?.id, params: { side: 'behind', shotSize: shotSizeKey, blend: 1.0 } });
  if (/手持|呼吸|晃/.test(camText) || Number(shot.tension) >= 8) {
    moves.push({ id: 'mv_layer', technique: 'handheld', start: 0, duration: dur, params: { intensity: 1.0 } });
  }

  return {
    version: 1,
    title: `第 ${episode} 集 · 第 ${shot.seq || 1} 镜 3D 走位舞台`,
    sceneName: shot.scene || '主场景',
    aspectRatio,
    duration: dur,
    shotSize: shotSizeKey,
    environment: {
      weather: defaultWeather,
      sunHour: defaultHour,
      fogDensity: defaultWeather === 'rain' || defaultWeather === 'mist' ? 0.38 : 0.22
    },
    markers: [
      { id: 'A', label: 'A', color: '#ef4444', position: [-1.8, 0, -3.2] },
      { id: 'B', label: 'B', color: '#f97316', position: [0.8, 0, 0.8] }
    ],
    actors,
    props: [
      { id: 'prop_set', name: shot.scene || STAGE_PROP_CATALOG[defaultCatalog].label, catalogId: defaultCatalog, position: [0, 0, 0], size: [...STAGE_PROP_CATALOG[defaultCatalog].defaultSize] }
    ],
    camera: {
      name: '主摄影机',
      position: [0, round3(1.75 * sizeSpec.eyeRatio), dist],
      target: [0, round3(1.75 * sizeSpec.aimRatio), 0],
      focalLength: lens,
      aperture: shotSizeKey === 'close_up' || shotSizeKey === 'extreme_close_up' ? 2.0 : 2.8,
      rollDeg: 0,
      moves
    }
  };
}

/**
 * 将 motion_vector 模式的蓝色镜头运动与绿色主体运动笔画编译为归一化时空轨迹 JSON 与视频提示词指令。
 */
export function compileMotionVectors(strokes = []) {
  const cameraVectors = [];
  const subjectVectors = [];

  for (const s of strokes) {
    const isCamera = s.vectorRole === 'camera' || s.color === '#2563eb';
    const start = s.pts?.length ? s.pts[0] : [s.x1 ?? 0.5, s.y1 ?? 0.5];
    const end = s.pts?.length ? s.pts.at(-1) : [s.x2 ?? 0.5, s.y2 ?? 0.5];
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 0.02 && s.tool !== 'rect') continue;
    const item = {
      role: isCamera ? 'camera' : 'subject',
      tool: s.tool,
      from: [round3(start[0]), round3(start[1])],
      to: [round3(end[0]), round3(end[1])],
      ...(s.pts?.length >= 2 ? { waypoints: s.pts.filter((_, i) => i === 0 || i === s.pts.length - 1 || i % 4 === 0).map(([x, y]) => [round3(x), round3(y)]) } : {})
    };
    if (isCamera) cameraVectors.push(item);
    else subjectVectors.push(item);
  }

  const dirText = (dx, dy) => {
    const hDir = Math.abs(dx) < 0.06 ? '' : (dx > 0 ? '向右' : '向左');
    const vDir = Math.abs(dy) < 0.06 ? '' : (dy > 0 ? '向下' : '向上');
    return (hDir + vDir) || '向画面纵深';
  };

  const camParts = cameraVectors.map(v => {
    if (v.tool === 'rect') return `镜头构图聚焦画框区域 (${v.from[0]}, ${v.from[1]})–(${v.to[0]}, ${v.to[1]}) 缓慢推进`;
    return `摄影机镜头${dirText(v.to[0] - v.from[0], v.to[1] - v.from[1])}平滑推摇`;
  });
  const subjParts = subjectVectors.map((v, i) =>
    `画内主体${subjectVectors.length > 1 ? i + 1 : ''}从 (${v.from[0]}, ${v.from[1]}) 沿轨迹${dirText(v.to[0] - v.from[0], v.to[1] - v.from[1])}移动至 (${v.to[0]}, ${v.to[1]})`
  );

  const promptDirective = [
    camParts.length ? `【手绘运镜指令】${camParts.join('；')}` : '',
    subjParts.length ? `【主体动势轨迹】${subjParts.join('；')}` : ''
  ].filter(Boolean).join('。');

  return { cameraVectors, subjectVectors, promptDirective };
}
