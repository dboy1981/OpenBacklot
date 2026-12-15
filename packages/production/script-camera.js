import {isBatch} from './scene-batch.js';
// Only apply an episode-wide instruction to shot one when the script identifies it as the opening.
export const scriptCameraGuide = '逐镜先定位本集定稿原句。原文明写的起始景别与主体、运镜方向、揭示顺序和镜尾动作，优先于旧分镜与默认模板。把起始构图写入首帧，景别变化写入 framing，移动方向写入 camera，并在动作与视频正文按顺序落实。特写开场只描述镜内局部，后拉后才露出的人物不能提前同框。source_excerpt 摘录本镜所承载的连续剧本原文，保留原字词；story_evidence 用一句可从实片核对的话写出关键结果；连场有多个转折时，把各自的原段内时间码和可见结果配对写在同一字段，纯衔接镜可留空。对照每一场的原文依次检查起因、选择、动作力度、接触与受力后的结果，把每个转折落实到具体镜头。首帧只写起幅景别中可见的内容；后续揭示另写在动作里。交付前反向检查：只读镜头，观众能否看出同一件事为何发生、谁做了什么、结果如何。';

export function cameraConflict(script, seq, shot) {
  const lines = String(script || '').split(/\r?\n/).map(line=>line.trim());
  const first = lines.find(line=>line && !/^(?:【|第.{1,8}[集段]|△?第.{1,6}段[｜|])/.test(line)) || '';
  const opening = seq === 1 && /(?:开场|开篇|开镜|起镜|第一帧)/.test(first.split(/[。！？]/)[0]);
  const evidence = shot.story_evidence?.trim();
  const source = opening ? first.split(/[。！？]/).slice(0,2).join('。') : shot.source_excerpt?.trim() || (evidence && script?.includes(evidence) ? evidence : '');
  const excerpt = shot.source_excerpt?.trim();
  if (excerpt && typeof script === 'string' && !script.includes(excerpt)) {
    return '本镜引用的剧本原句在当前定稿中找不到。请重新定位对应段落并核对镜头。';
  }
  if (!source) return '';
  if (/(?:极近|大)特写[^。；]{0,12}(?:开场|开篇|开镜|起镜)/.test(source)
      && /(?:中远景|中景|全景|远景)/.test(shot.image_prompt?.split(/[。；]/).slice(0,2).join('。'))
      && !/特写/.test(shot.image_prompt?.split(/[。；]/).slice(0,2).join('。'))) {
    return '剧本指定特写开场，首帧却写成了宽景别。请先统一首帧、景别与视频描述。';
  }
  for (const [direction, instruction, pattern] of [
    ['后拉', /(?:镜头|摄影机|机位)(?:迅速|快速|缓慢|缓缓|逐渐|平稳|随即|慢慢|向后)*(?:后拉|拉远|拉开|后移)/, /后拉|拉远|拉开|后移|向后移动/],
    ['推进', /(?:镜头|摄影机|机位)(?:迅速|快速|缓慢|缓缓|逐渐|平稳|随即|慢慢)*(?:推近|推进)/, /推近|推进|向前推/],
  ]) {
    if (instruction.test(source) && /固定|静止/.test(shot.camera) && !pattern.test(shot.camera)) {
      return '剧本指定镜头'+direction+'，运镜仍为固定。请核对原句并同步修正分镜和提示词。';
    }
  }
  return '';
}

export const shotTimingGuide = '合成时先连看相邻镜头，为每镜选择保留区间和播放倍速。节奏合适就用原速；有重复起势或空等先调出入点，动作仍拖沓可局部加速，关键变化一闪而过可适当放慢。对白按原速留全，接触和反应留到观众看清。调整时记录镜号、原片起止秒数和倍率，应用到剪辑副本，再连看切点并核对声画同步。';

export const segmentGuide = [
  '排镜前从定稿摘出时地、人物关系、因果、结果、原对白和指定拍法。遇到冲突，依次保剧情事实、角色与空间连续、动作可执行、摄影机逻辑、视觉强化。连场内按每个切点分别定一个叙事目的和一个视觉重点。例如观众要发现信已拆封，焦点从手指移到断开的封口，人物和机位可以都不动。',
  '对每个切点，把前画面末态与后画面起态并排核对位置、朝向、视线、持物与支撑。两人相距十二米，切后成了十米，须有走近的过程或明确的时间跳跃。双人按视线连线定轴，单人按行进方向定轴。换侧用轴上中性镜头、连续可见的过轴运动或重建方位的全景；单人回头本身不足以重建双人轴线。',
  '检查同一拍里同时变化的主体、动作、接触、机位、遮挡与环境效果。若关键动作难认，保住原定事件、对白和拍法，先移除可省的干扰或错开变化时点，再简化自拟运镜；仍看不清就按原切点调整构图或在允许范围内分拍。复杂度只用于导演审稿，生成次数依实际分段核对。',
  '本项目里的“一镜”指一条分镜，也就是一次视频请求（一个生成段）。用户指定的镜号、时长、一镜到底、揭示顺序与原对白优先。默认一段用一个机位，camera 写一种主运镜或固定。单一机位能看清的一次递接可连续拍完。剧本要求段内切换时，framing 写起幅景别，各拍的景别和实际切点写进 video_prompt。换场、跳时、说话人切换或动作与对白排不下时另开一段。',
  '多人动作先按因果排出观众必须看见的变化，每镜承载一个主要变化、一组关键接触。全景交代方位，主观镜头交代视线和距离，局部特写交代接触，脸部近景承载选择、反应或对白。按剧情选取机位。多人同时受力、前后景互相遮住，或同一构图反复拍错时，优先换视点或拆镜。剧本里的每个关键结果都要有一个镜头拍得到。',
  '拆镜时在 action 写明谁的哪只手仍抓着谁、身体由哪里支撑、朝哪边移动。用岩沿、桌边等固定参照写出间距。局部特写带入能看清接触面的参照，例如脚与水平岩面同时入画。接已有素材时按实际剪出点的姿态、握点和运动方向起幅；新拍的承接动作从前镜已经做到的那一步继续。',
  '例如救援戏可以先拍双人中景交代右手拉住父亲，再用主观俯拍交代母亲在左手够不到的位置。母亲的手指滑离石棱时切出，下一镜从身体正在下坠接起，拍清左手接住母亲的瞬间。威胁或人物反应只在剧情需要时另给一镜。',
  '分镜时预想剪入、剪出的动作点，生成时留足完整动作和剪辑余量。例如伸手试探可在距离已经看懂时切走，滑脱和下坠可压短位移，抓住手腕的一刻留足辨认时间。',
  shotTimingGuide,
].join('\n');
export const insertContinuityGuide = '从全景切入肢体特写时，核对同一人的身体姿态、肢体朝向、接触面和固定地标。只描述机位能看到的部位；切回时交代状态发生了什么变化、哪些接触仍在。看不清的关系标为待核验。';

// A reveal may use the whole cast over time while its first frame shows a single detail.
export function widensFrame(shot) {
  return /后拉|拉远|拉开至|退至|落幅.{0,6}(?:全景|远景)|由近及远/.test([shot.camera, shot.framing].join(' '));
}

export function hasPlannedCut(shot) {
  if (isBatch(shot.video_prompt)) return true;
  const plan=[shot.camera,shot.video_prompt,shot.action].filter(Boolean).join('。');
  if (/一镜到底|全程不切|禁止切镜|不切镜/.test(plan)) return false;
  return plan.split(/[，,。；;！？\n]/).some(clause =>
    !/不要|避免|不可|禁止|不切|无需/.test(clause) &&
    /切回|切至|切到|切入|硬切|插入.{0,8}特写|插镜/.test(clause));
}

// Read explicit beat headings only. An ordinary sentence mentioning a time range is not a timeline.
export function timingIssue(shot) {
  const ranges=[...String(shot.video_prompt || '').matchAll(/(?:^|[；;。\n])\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—~～至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[:：]?/giu)];
  let last=0;
  for(const [,from,to] of ranges){
    const start=Number(from),end=Number(to);
    if(end<=start || start<last || end>shot.duration)
      return '段内时间码 '+from+'–'+to+' 秒与前一段重叠、倒序或超出本镜 '+shot.duration+' 秒，请按动作先后校正。';
    last=end;
  }
  return '';
}
