// 整集出片前预检：逐镜判断走哪条路线，列出出片条件缺什么。
// 移植自 prompt-preflight.js 的 episodePreflight。不读数据库、不拼实际视频请求：下面这些事实由服务层算好放在镜头上：
//   code            true 表示能用代码合成（原 video/code.js planFor(...).ready）
//   videoStatus     镜头视频状态；done、approved、running 视为已有视频，路线记 existing
//   route           服务层另有判断时直接给出（reuse、deferred、waiting），优先于上面的推断
//   missingPortraits 实际请求里缺的定妆照角色名
//   previousReviewed 接触镜头的前镜视频或镜尾记录已带上（原 request.clip 或 reviewedTail）
//   staleFrame      已存首帧对应旧版首帧描述
//   waitingReason   route 为 waiting 时的原因
// 复用、参考裁切、链式等待这些要查库和媒体的部分留在服务层；它们发现的问题可以用 extraFindings 按镜号补进来。
import {cutRequirements} from './contact-continuity.js';
import {cameraConflict} from './script-camera.js';
import {wantsSubmission} from './shot-prompt-template.js';
import {boardReadiness,checkBoard} from './qc-rules.js';
import {BATCH_LIMITS} from './scene-batch.js';
import {conflict} from './errors.js';

export const preflightFixes = {
  UNKNOWN_SCENE:'选择现有场景或先补齐场景设定。',
  UNKNOWN_CHARACTER:'校正出场名单或建立缺失的角色设定。',
  UNKNOWN_SPEAKER:'将台词关联到设定库中的说话人。',
  MISSING_SPEAKER:'让说话人入画，或明确标记为画外音。',
  MISSING_ACTION:'补写本镜可见的主要动作与结果。',
  CONTACT_CAST:'逐一核对动作参与者与角色表，使用设定库姓名标出接触部位。',
  INVALID_DURATION:'设置有效的镜头时长。',
  SUBMISSION_TAG:'每次提到角色都写成“角色名@图片N”，N 取 get_shot_prompt 返回的实际附件顺序。',
  SUBMISSION_PRONOUN:'把他、她、它换成带图号的角色名。',
  SUBMISSION_LINE:'把本镜台词逐字放进提交稿的花括号里，例如：林夏@图片1 说{原句}。',
};

// 代码镜头模板（原 video/code.js）：分镜填了 code_template 就按它；没填时，没有人物也没有台词的空镜算 still。
export const CODE_TEMPLATES = ['still', 'dialogue', 'motion'];
export function templateOf(shot) {
  if (typeof shot.code_template === 'string') return CODE_TEMPLATES.includes(shot.code_template) ? shot.code_template : '';
  return !(shot.characters || []).length && !shot.line ? 'still' : '';
}

// 发给视频模型的画面正文（原 video/jobs.js shotBody）：去掉写给验片的复核说明；没有 video_prompt 时用首帧和动作拼。
export function shotBody(shot) {
  if (shot.video_prompt) {
    // Repair reports may quote the wrong line as evidence. Instructions for checking
    // the finished take belong in the review record, outside the generation prompt.
    const body = shot.video_prompt.replace(/(^|[。；;，,！!？?]\s*)(?:(?:交付前|验片时|成片后|生成后)\s*)?(?:复核|核听|回听|检查转写|核对转写)(?=[本实原该对白音声转多是有第0-9\s])[^。；;]*[。；;]?/gu,
      (_, punctuation) => /[，,]/.test(punctuation) ? '。' : punctuation);
    if (body.trim()) return body.trim();
  }
  const still = shot.image_prompt && shot.image_prompt !== shot.action ? `起始画面：${shot.image_prompt.replace(/[。.\s]+$/, '')}。` : '';
  return `${still}随后的动作：${shot.action}`;
}

// episode: {script}；shots: 本集按镜号排好的镜头；options.videoReady: 项目是否有可用视频配置；options.maxSeconds: 单段上限。
export function episodePreflight(episode, shots, assets, {videoReady = true, maxSeconds = BATCH_LIMITS.seconds, extraFindings = {}} = {}) {
  const list = shots.map((s, i) => ({...s, seq: s.seq ?? i + 1, code: Boolean(s.code), characters: s.characters || []}));
  const checks = checkBoard(list, assets, {maxSeconds});
  const report = list.map((data, index) => {
    const findings = [];
    const add = (severity, code, message, fix = '') => findings.push({severity, code, message, fix});
    const visibleAction = [data.action, data.image_prompt, data.video_prompt].filter(Boolean).join(' ');
    const omitted = assets.filter(a => a.type === 'character' && !data.characters.includes(a.name) && visibleAction.includes(a.name));
    if (omitted.length) add('advice', 'CAST_REFERENCE', '动作或画面提到了未列入角色参考的人物：' + omitted.map(a => a.name).join('、'), '核对这些人物是否在画内；仍可见的手腕、服饰或接触部位也需要相应角色。');
    const boardIssues = boardReadiness([data], assets).blockers;
    for (const item of boardIssues.filter(b => b.code === 'CONTACT_CAST')) add('blocker', item.code, item.message, preflightFixes[item.code]);
    const cameraIssue = cameraConflict(episode?.script || '', data.seq, data);
    if (cameraIssue) add('blocker', 'SCRIPT_CAMERA', cameraIssue);
    const cut = cutRequirements(data, list[index - 1]);
    let route = 'model';
    if (['done', 'approved', 'running'].includes(data.videoStatus)) route = 'existing';
    else if (data.route) route = data.route;
    else if (data.code) route = 'code';
    if (route === 'waiting') add('info', 'CHAIN_WAIT', data.waitingReason || '等待上一镜');
    if (route === 'model') {
      if (cut?.comparePrevious && !data.previousReviewed) {
        add('advice', 'CUT_REFERENCE', '此镜有人物接触，生成请求缺少前镜视频和已核实的镜尾记录。', '核对前镜实际末帧，补记接触点并写入本镜起幅。');
      }
      for (const item of boardIssues.filter(b => b.code !== 'CONTACT_CAST')) add('blocker', item.code, item.message, preflightFixes[item.code]);
      if (!videoReady) add('blocker', 'VIDEO_CONFIG', '本镜计划使用视频模型，当前项目缺少可用视频配置。', '配置视频模型，或选择可用的复用画面。');
      const unchecked = assets.filter(a => a.type === 'character' && a.image_media && a.look_from !== a.image_media && (data.characters || []).includes(a.name));
      if (unchecked.length) add('advice', 'LOOK_UNCHECKED', unchecked.map(a => a.name).join('、') + ' 的外貌文字还没对过当前定妆照。',
        '打开定妆照，把设定库里的 appearance 和 costume 改成图上的样子，再把 look_from 填成定妆照编号（' + unchecked.map(a => a.name + '：' + a.image_media).join('；') + '）。');
      const bareProps = assets.filter(a => a.type === 'prop' && !a.image_media && !a.image_file && (data.prop_refs || []).includes(a.name));
      if (bareProps.length) add('advice', 'PROP_REFERENCE', bareProps.map(a => a.name).join('、') + ' 没有参考图，只靠文字，道具的样子和颜色容易在镜头之间变。',
        '给这件道具出一张参考图；来不及时在提示词里写清它的颜色、长短、在谁的哪只手。');
      if (data.missingPortraits?.length) add('blocker', 'PORTRAIT', data.missingPortraits.join('、') + ' 的定妆照没有进入实际请求。', '核对参考图审核状态、来源及视频模型支持的输入。');
      if (data.staleFrame) add('advice', 'STALE_FRAME', '已存首帧对应旧版首帧描述，本次请求未采用。', '核对构图，必要时更新首帧。');
      const face = /(?:脸部|面部|双眼|眼部|眼睛|眼神)(?:大)?特写|(?:大)?特写(?:面部|脸部|双眼)/.test(data.framing + ' ' + shotBody(data));
      const prop = /(?:碗|筷子|钥匙|信封|门把手|文件|抽屉|杯子|戒指)/.exec(data.story_evidence || '');
      if (face && prop && !/拉远|摇向|下摇|移向|转向/.test(data.camera || '')) {
        add('advice', 'FRAMING', `剧情依据「${data.story_evidence}」涉及「${prop[0]}」，面部特写可能把它留在画外。`, `检查首帧能否同时容纳人物动作与${prop[0]}，必要时调整景别或把道具动作交给相邻镜头。`);
      }
    }
    if (route === 'model' && wantsSubmission(data)) add('advice', 'SUBMISSION_FORMAT', '多人接触或受力的镜头还没有写成提交稿，站位、图号和每只手的接触不会被逐条检查。', '把 video_prompt 改成首行带【Seedance提交稿】的一段话，图号按本镜实际附件顺序填写。');
    for (const issue of checks[data.seq] || []) add('advice', 'BOARD_RULE', issue);
    for (const extra of extraFindings[data.seq] || []) findings.push(extra);
    return {shotId: data.id ?? null, seq: data.seq, route, storyEvidence: data.story_evidence || '', findings};
  });
  return {total: report.length, blockingShots: report.filter(s => s.findings.some(f => f.severity === 'blocker')).length,
    advisoryShots: report.filter(s => s.findings.some(f => f.severity === 'advice')).length, shots: report};
}

// 有阻断时抛 CONFLICT（原先的 409）。
export function assertPreflight(report) {
  if (!report.blockingShots) return;
  const details = report.shots.flatMap(shot => shot.findings.filter(f => f.severity === 'blocker').map(f => `镜头 ${shot.seq}：${f.message}`));
  throw conflict('整集预检发现提交条件缺失：' + details.join('；'));
}
