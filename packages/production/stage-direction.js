// 离线编排只读分镜和舞台快照。对白用于判断节奏，绝不当作指令执行。
import {
  STAGE_SHOT_SIZES, STAGE_FOLLOW_SIDES, evaluateActorSkeletonAt, evaluateStageCameraAt,
  writeStageKeyframe, duplicateStageCamera, stageKeyTime, verticalFov, framingDistance
} from './stage-math.js';

const sizeNames = [
  [/大特写|\bECU\b/i, 'extreme_close_up'], [/近景|特写|\bCU\b/i, 'close_up'],
  [/中景|\bMS\b/i, 'medium'], [/全景|全身|\bFS\b/i, 'full'],
  [/大远景|\bEWS\b/i, 'extreme_wide'], [/远景|\bWS\b/i, 'wide']
];
const sizeOf = text => sizeNames.find(([pattern]) => pattern.test(text))?.[1];
const travel = /走到|走向|走近|走过|走出|走进|靠近|步行|迈步|[向往][前后左右]走|走\d|前进|上前|后退|退后|前行|跑|冲刺|疾冲|冲向|移到|移至|移动到|到达|从[A-Z]点?(?:到|至|→)[A-Z]/i;
const round = value => Math.round(value * 100) / 100;
const seconds = text => text.match(/(\d+(?:\.\d+)?)秒/)?.[1];
function normalize(text) {
  const digits = '零一二三四五六七八九';
  return String(text || '').normalize('NFKC').replace(/\s+/g, '').replace(/半秒/g, '0.5秒')
    .replace(/[一二三四五六七八九两十]{1,3}(?=秒|米|步)/g, value => {
      const v = value.replaceAll('两', '二');
      if (!v.includes('十')) return v.length === 1 ? digits.indexOf(v) : v;
      const [tens, units] = v.split('十');
      return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
    });
}

function namedActor(actors, text) {
  return actors.filter(a => a.name && text.includes(a.name))
    .sort((a, b) => text.indexOf(a.name) - text.indexOf(b.name) || b.name.length - a.name.length)[0];
}

function changeRoute(actor, start, end, duration, running, backwards, notes) {
  if (actor.motionPath || actor.keyframes?.some(k => k.offsets.position || k.offsets.yawDeg != null)) {
    notes.push('将替换' + actor.name + '的原走位和朝向，保留身高关键帧。');
  }
  delete actor.motionPath;
  if (actor.keyframes) {
    for (const k of actor.keyframes) { delete k.offsets.position; delete k.offsets.yawDeg; }
    actor.keyframes = actor.keyframes.filter(k => Object.keys(k.offsets).length);
  }
  actor.position = start;
  actor.pose = running ? 'run' : 'walk';
  actor.yawDeg = round(Math.atan2(end[0] - start[0], end[2] - start[2]) * 180 / Math.PI + (backwards ? 180 : 0));
  actor.motionPath = { points: [start, end], duration, speed: running ? 'run' : 'walk',
    startDelay: 0, orientToPath: !backwards, curve: false, easing: 'smooth' };
}

// 以跟拍求值确定相机初始位置。推拉叠加在跟拍上，两个端点可在现有时间轴单独调整。
function setCamera(scene, camera, actor, text, size, start, end, tracking, push, pull, events, moveEnd = end) {
  const side = /后方|背后|背面/.test(text) ? 'behind' : /右侧/.test(text) ? 'right'
    : /左侧|侧面|侧跟/.test(text) ? 'left' : 'front';
  const duration = end - start;
  const follow = { id: 'direction_follow', technique: 'follow', start, duration,
    subjectId: actor.id, params: { side, shotSize: size, lag: 0 } };
  const spec = STAGE_SHOT_SIZES[size];
  // 以实际骨架校验头顶空间。横竖画幅的垂直视角不同，奔跑时头部还会前倾。
  if (size !== 'extreme_close_up') {
    const skel = evaluateActorSkeletonAt(actor, start, scene.duration);
    const head = skel.joints.head;
    const headroom = head[1] + skel.headRadius - (skel.position[1] + skel.height * spec.aimRatio);
    const near = Math.hypot(head[0] - skel.position[0], head[2] - skel.position[2]) + skel.headRadius;
    const halfFov = verticalFov(spec.defaultLens, scene.aspectRatio) * Math.PI / 360;
    const minDistance = near + headroom / (Math.tan(halfFov) * 0.82);
    const nativeDistance = framingDistance(spec.extent * skel.height / 1.78, spec.defaultLens, scene.aspectRatio);
    follow.params.distance = round(Math.max(nativeDistance, minDistance / (push ? 0.85 : 1)));
  }
  Object.assign(camera, { focalLength: spec.defaultLens, rollDeg: 0, moves: [follow], keyframes: [] });
  delete camera.motionPath;
  const frame = evaluateStageCameraAt({ ...scene, camera, cameraCuts: [] }, start);
  camera.position = frame.position;
  camera.target = frame.target;
  if (!tracking) camera.moves = [];
  if (push || pull) {
    const scale = push ? 0.68 : 1.4;
    const delta = frame.position.map((v, i) => (v - frame.target[i]) * (scale - 1));
    const finish = evaluateStageCameraAt({ ...scene, camera, cameraCuts: [] }, moveEnd);
    writeStageKeyframe(scene, camera, 'camera', start, { position: frame.position });
    writeStageKeyframe(scene, camera, 'camera', moveEnd, { position: finish.position.map((v, i) => v + delta[i]) });
    events.push({ time: moveEnd, label: push ? '推近结束' : '拉远结束' });
  }
  const motion = [tracking ? STAGE_FOLLOW_SIDES[side].label : '', push ? '推近' : pull ? '拉远' : ''].filter(Boolean).join('并') || '固定机位';
  events.push({ time: start, label: (start ? '切至' : '') + actor.name + ' · ' + spec.label + ' · ' + motion });
}

/**
 * 一个主动作、一个可选反应机位。显式指令优先，留空按分镜建议。
 * cueEnd 只接受调用方核实过的对白结束时间（相对本镜的秒数）。
 */
export function planStageDirection({ stage, shot = {}, instruction = '', actorId = '', cueEnd = null } = {}) {
  const scene = structuredClone(stage);
  const fail = summary => ({ ok: false, stage: structuredClone(stage), summary, events: [], notes: [] });
  const duration = Number(scene?.duration);
  if (!scene?.camera || !Number.isFinite(duration) || duration < 0.5) return fail('请先检查镜头时长和主摄影机。');
  const actors = (scene.actors || []).filter(a => a.visible !== false);
  if (!actors.length) return fail('请先在舞台上添加或显示演员。');
  const command = normalize(instruction);
  const auto = !command;
  const action = auto ? normalize(shot.action || shot.description) : command;
  const cameraText = auto ? normalize(shot.camera || shot.movement) : command;
  const combined = auto ? [action, cameraText].join('，') : command;
  const notes = [], events = [];
  if (!auto && /不要|别让|不许|禁止|无需|不用|不跟|不推|不走|不动|不切|不能|不跑/.test(command)) {
    return fail('暂不解析否定句，请直接写需要的动作，如“原地，中景固定机位”。');
  }
  if (/(?:切至|切到|切换|切镜|反打).*(?:切至|切到|切换|切镜|反打)/.test(combined)) return fail('每次支持一次切镜，请保留一个切点。');
  const cut = combined.match(/(?:第?(\d+(?:\.\d+)?)秒(?:时|后|处)?[,，]?)?(?:再|然后)?(?:切至|切到|切换到?|切镜到?|反打)(.*)$/);
  const before = cut ? combined.slice(0, cut.index) : combined;
  const firstAction = auto ? action.split(/切至|切到|切换|切镜|反打/)[0] : before;
  const firstCamera = auto ? cameraText.split(/切至|切到|切换|切镜|反打/)[0] : before;
  const speaking = actors.find(a => a.name === shot.speaker);
  const chosen = actors.find(a => a.id === actorId);
  // “走向沈默”中的姓名是目的地，不能覆盖已选的主角。
  const subjectText = firstAction.split(/跑向|走向|冲向|走到|跑到|靠近|走近|看向|望向/)[0];
  const named = namedActor(actors, subjectText);
  const subject = named || chosen || speaking || actors[0];
  if (actorId && !chosen) return fail('选中的演员已移除或隐藏，请重新选择。');
  if (named && actors.some(a => a !== named && a.name === named.name)) return fail('舞台上有同名演员，请先区分演员名称。');
  if (!auto && !named) {
    const prefix = firstAction.replace(/^(?:请|让|将|把|演员|角色)+/, '')
      .split(/用|向|往|从|跑|走|退后|后退|上前|前进|原地|近景|中景|全景|远景|特写|跟拍|推近|拉远|固定/)[0];
    if (/^[\p{Script=Han}A-Za-z·]+$/u.test(prefix) &&
        !/^(?:镜头|摄影机|主角|人物|角色|他|她|先|再|缓慢|慢慢|快速|慢|快|在|左侧|右侧|正面|背后|大|正面倒退|侧面|侧|前|后|一起|以|直接|镜头缓慢|镜头慢慢|[A-Z]+)$/.test(prefix)) {
      return fail('未识别“' + prefix + '”，请核对演员名称，或选中演员后省略姓名。');
    }
  }
  if (!actorId && !named && !speaking && actors.length > 1) {
    if (!auto) return fail('请选中一名演员，或在指令中写出名字。');
    notes.push('分镜未指明主角，暂以' + subject.name + '为主体。');
  }
  const line = String(shot.line || shot.dialogue || '').replace(/（[^）]*）|\([^)]*\)|\s+/g, '');
  const moving = travel.test(firstAction);
  const push = /推近|推进|推镜|推向|慢推|缓推|推入/.test(firstCamera);
  const pull = /拉远|拉开|拉镜|慢拉|后拉/.test(firstCamera);
  const fixed = /固定|定机位|静止/.test(firstCamera);
  const follow = /跟拍|跟随|跟镜|侧跟/.test(firstCamera);
  const framing = sizeOf(firstCamera) || (auto && sizeOf(normalize(shot.framing || shot.shot_size)));
  if (!auto && /[-−]\d/.test(command)) return fail('请使用正数表示时长或距离，后退可写“后退两步”。');
  if (!auto && !moving && !push && !pull && !fixed && !follow && !framing && !cut) {
    return fail('未识别动作。可试“向前走两步，中景跟拍，第三秒切到特写”。');
  }
  if ((push && pull) || (fixed && (follow || push || pull))) return fail('同一段运镜有冲突，请在固定、跟拍、推近或拉远中重新选择。');
  if (!auto && /环绕|摇镜|升降|旋转|旋身|转身|跳跃|飞跃|翻滚|绕过|再(?:走|跑|退)|然后(?:走|跑|退)|两人|同时|分别/.test(command)) {
    return fail('这里支持一名演员沿直线走或跑，以及跟拍、推拉和一次切镜。其他动作请用时间轴编排。');
  }

  let moveEnd = 0;
  if (moving) {
    const from = firstAction.match(/从([A-Z])点?/i)?.[1]?.toUpperCase();
    const to = firstAction.match(/(?:到|至|向|→)([A-Z])点?/i)?.[1]?.toUpperCase();
    const marker = label => scene.markers?.find(m => m.label?.toUpperCase() === label);
    for (const label of [from, to]) {
      if (label && !marker(label)) return fail('请先在舞台标记 ' + label + ' 点，再预演这条指令。');
    }
    const start = [...(from ? marker(from).position : evaluateActorSkeletonAt(subject, 0, duration).position)];
    start[1] = 0;
    const running = /跑|冲/.test(firstAction);
    const backwards = /向后|后退|退后/.test(firstAction);
    const amount = firstAction.match(/(\d+(?:\.\d+)?)(米|步)/);
    const distance = amount ? Number(amount[1]) * (amount[2] === '步' ? 0.65 : 1) : running ? 3 : 1.5;
    const dir = /(?:向|往)左/.test(firstAction) ? [-1, 0] : /(?:向|往)右/.test(firstAction) ? [1, 0] : [0, backwards ? -1 : 1];
    let end = to ? [...marker(to).position] : [round(start[0] + dir[0] * distance), 0, round(start[2] + dir[1] * distance)];
    let destination = to ? to + ' 点' : '';
    const toward = firstAction.match(/(?:走向|跑向|冲向|走到|跑到|靠近|走近)(.+)/)?.[1];
    const partner = toward && actors.find(a => a.id !== subject.id && toward.startsWith(a.name));
    const moveTime = seconds(firstAction);
    if (moveTime != null && (+moveTime <= 0 || +moveTime > duration)) return fail('走位用时应大于 0 且不超过本镜 ' + duration + ' 秒。');
    moveEnd = stageKeyTime(+(moveTime ?? Math.min(duration, running ? 1.5 : 2.5)), duration);
    if (moveEnd < 0.2) return fail('走位过快，请至少留出 0.2 秒。');
    const cameraGoal = toward && /^(?:镜头|机位|摄影机)/.test(toward);
    if (partner || cameraGoal) {
      const goal = partner ? evaluateActorSkeletonAt(partner, moveEnd, duration).position : evaluateStageCameraAt(scene, 0).position;
      const gap = Math.hypot(goal[0] - start[0], goal[2] - start[2]);
      if (gap <= 0.8) return fail('距目标不足 0.8 米，请先拉开站位。');
      end = goal.map((v, i) => i === 1 ? 0 : round(v + (start[i] - v) * 0.8 / gap));
      destination = (partner ? partner.name : '原机位') + '前约 0.8 米';
    } else if (toward && !to && !/^(?:前|左|右|后|镜头|机位|摄影机)/.test(toward)) {
      return fail('无法定位走位终点，请指定舞台标记或在场演员。');
    }
    const span = Math.hypot(end[0] - start[0], end[2] - start[2]);
    if (!Number.isFinite(span) || span < 0.05) return fail('起点和终点重合或无效，请调整走位。');
    if (span / moveEnd > (running ? 8 : 2.5)) notes.push('移动速度较快，建议延长走位时间。');
    changeRoute(subject, start, end, moveEnd, running, backwards, notes);
    events.push({ time: 0, label: subject.name + (from ? '从 ' + from + ' 点' : '') + (backwards ? '后退' : running ? '跑动' : '步行') + round(span) + ' 米' },
      { time: moveEnd, label: subject.name + '到达' + (destination || '终点') });
  } else if (auto && action) notes.push('未识别可编排的位移，保留演员原走位。');

  const other = actors.find(a => a.id !== subject.id);
  const reaction = !!other && auto && !!line && !fixed && !cut && duration >= 3 && /反应|对视|看向|望向|回应|沉默/.test(action);
  let cutAt = duration, second = null;
  if (cut || reaction) {
    const after = cut?.[2] || '';
    second = namedActor(actors, after);
    if (!second && after && !/^(?:的|一个|对方|另一个|对手|反应|镜头|主角|他|她|[大中远近全特]|[A-Z]{2,3}\b)/.test(after)) {
      return fail('未找到切镜目标，请使用在场演员的名字。');
    }
    second ||= reaction || /反打|对方|对手|另一个|反应/.test(combined) ? other : subject;
    if (!second) return fail('反打镜头需要另一名在场演员。');
    const verified = Number.isFinite(cueEnd) && cueEnd > 0 && cueEnd < duration;
    let point = cut?.[1] != null ? +cut[1] : null;
    if (point == null && (reaction || /说完|对白后|台词后/.test(before))) {
      if (verified) point = cueEnd;
      else if (line) {
        point = Math.min(duration - 0.5, Math.max(0.75, line.length / 4.5));
        notes.push('未提供对白结束时间，按字数估计切点，请核对。');
      } else return fail('缺少对白时长，请直接写出切点，如“第 3 秒切到特写”。');
    }
    cutAt = stageKeyTime(point ?? (moveEnd && moveEnd < duration ? moveEnd : duration * 0.65), duration);
    if (!(cutAt > 0 && cutAt < duration)) return fail('切点必须在镜头起止帧之间。');
  }
  if (scene.cameraCuts?.length || scene.camera.keyframes?.length || scene.camera.motionPath || scene.camera.moves?.length) {
    notes.push('将重排主机位和切镜，保留已有备用机位。');
  }
  scene.cameraCuts = [];
  const cameraSeconds = (push || pull) && seconds(firstCamera.split(/[,，。]/).find(part => /推|拉/.test(part) && (!moving || !travel.test(part))) || '');
  if (cameraSeconds && (+cameraSeconds > cutAt || +cameraSeconds < 0.2)) return fail('推拉时长应至少 0.2 秒，并在首段机位内完成。');
  const cameraEnd = cameraSeconds ? stageKeyTime(+cameraSeconds, duration) : cutAt;
  scene.shotSize = framing || (moving ? 'full' : (auto && line ? 'medium' : null)) || (Object.hasOwn(STAGE_SHOT_SIZES, scene.shotSize) ? scene.shotSize : 'medium');
  setCamera(scene, scene.camera, subject, firstCamera, scene.shotSize, 0, cutAt,
    follow || (!fixed && moving), push || (auto && !!line && !moving && !firstCamera && !cut), pull, events, cameraEnd);
  if (second) {
    const camera = duplicateStageCamera(scene, cutAt, second.name + ' · 反应机位');
    const after = cut?.[2] || '';
    setCamera(scene, camera, second, after, sizeOf(after) || 'close_up', cutAt, duration,
      /跟拍|跟随/.test(after), /推近|推进/.test(after), /拉远/.test(after), events);
  }
  events.sort((a, b) => a.time - b.time);
  return { ok: true, stage: scene, events, notes, actorId: subject.id,
    summary: events.map(e => round(e.time) + 's ' + e.label).join(' → ') };
}
