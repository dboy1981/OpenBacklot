import { compileShotTiers, requiredChange } from './shot-tier-compiler.js';
import { isBatch } from './scene-batch.js';

// Keep authored actions, cadence and speech in the video path. The cost compiler
// already protects hooks, reversals and streaks of more than two stills.
export function comicRoutes(shots, sources, director = null) {
  // Keep previously rendered stills in the streak when resuming mid-episode.
  const acceptedShotIds = shots.filter((_, i) => sources[i].video && sources[i].video.source !== 'local-static-25d').map(s => s.id);
  const tiers = compileShotTiers(shots, { director, acceptedShotIds }).shots;
  return shots.map((shot, i) => {
    const { video, frame, voice, failed } = sources[i];
    const { tierId, reason } = tiers[i];
    const base = { seq: shot.seq, id: shot.id };
    if (video) return { ...base, route: 'reuse', reason: '复用本版可用视频' };
    const videoRoute = why => ({ ...base, route: tierId === 'hero_premium' ? 'hero' : 'video', reason: why });
    if (tierId !== 'static_25d') return videoRoute(reason);
    if (isBatch(shot.video_prompt) || ['previous_tail', 'previous_reference'].includes(shot.first_frame_source)
        || requiredChange(shot) || shot.code || shot.code_template)
      return videoRoute('保留动作变化、连场或接戏');
    if (/抬头|转头|回头|转身|走向|跑向|站起|跪下|落泪|流泪|眨眼|睁眼|闭眼|张嘴|点头|摇头|伸手|挥手|起飞|驶过|消失|变成|逐渐|突然|\b(?:turns?|walks?|runs?|blinks?|nods?|reaches?|falls?)\b/iu.test(shot.action ?? ''))
      return videoRoute('需要看见主体动作或状态变化，保留视频');
    if (shot.line?.trim() && (shot.speech_mode !== 'voiceover' || !voice))
      return videoRoute('画内对白或尚无正式旁白，保留视频');
    if (failed) return videoRoute('已有退回记录，按审片意见返修');
    if (!frame) return videoRoute('缺可用原画，不能用占位卡出片');
    if (shot.duration < 0.8 || shot.duration > 30) return videoRoute('超出本机运镜时长范围');
    const reaction = shot.characters?.length && !/推|拉|摇|移|pan|push|pull/i.test(shot.camera ?? '');
    return { ...base, route: reaction ? 'micro' : 'still', reason,
      motionPreset: reaction ? 'breathe' : 'auto', frameId: frame.id, voiceId: voice?.id ?? null };
  });
}

export function speechTiming(shot, seconds, source, offset = 0) {
  const planned = Number(shot.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) return { seq: shot.seq, planned, source: 'unmeasured' };
  const end = seconds + offset;
  return { seq: shot.seq, planned, source, seconds: +seconds.toFixed(3), offset,
    suggested: Math.max(planned, Math.ceil((end + 0.25) * 10) / 10),
    overrun: end > planned + 0.001 };
}

export function comicChecks(shots, sources) {
  const slates = [], continuity = [], repeats = [];
  for (const [i, shot] of shots.entries()) {
    const src = sources[i];
    if (!src.frame && !src.video) slates.push(shot.seq);
    if (['previous_tail', 'previous_reference'].includes(shot.first_frame_source)) continuity.push(shot.seq);
    const prev = shots[i - 1];
    if (!prev || src.video || sources[i - 1].video) continue;
    if (src.frame?.digest && src.frame.digest === sources[i - 1].frame?.digest)
      repeats.push({ from: prev.seq, to: shot.seq, reason: 'same_image' });
    else if (shot.scene && shot.scene === prev.scene && shot.framing && shot.framing === prev.framing && shot.camera === prev.camera)
      repeats.push({ from: prev.seq, to: shot.seq, reason: 'similar_setup' });
  }
  return { slates, continuity, repeats, visualReview: '联看实际画面，核对人物造型、空间、视线、情绪和信息揭示。场记卡只供核对节奏。' };
}
