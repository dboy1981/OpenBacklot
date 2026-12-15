// 角色的声音样本：一段 2–15 秒的 MP3 或 WAV。
// 审核通过后，该角色说台词的镜头会把它作为音色参考交给视频模型，让同一个角色在不同镜头里声音一致。
// 移植自 voice.js 的校验规则，以及 video/jobs.js 里“这一镜带不带音色参考”的判断。
// 移植说明：写文件、ffprobe 量时长、改库、记账、上传都留在服务层。
// 时长由服务层量好传入；量不出来（服务器没装 ffmpeg）就传 null，跳过时长检查，和原来一样。
import {invalid} from './errors.js';
import {audioExtension} from './media-format.js';

export const VOICE_MIN_SECONDS = 2;
export const VOICE_MAX_SECONDS = 15;

// 上传前：只有角色能有声音样本，只收 MP3 或 WAV。返回扩展名（'.mp3' 或 '.wav'）。
export function voiceSampleFormat(asset, bytes) {
  if (asset?.type !== 'character') throw invalid('只有角色可以设置声音样本');
  if (!bytes?.length) throw invalid('没有收到音频文件');
  const extension = audioExtension(bytes);
  if (!extension) throw invalid('只支持 MP3 或 WAV 格式的音频');
  return extension;
}

// 量出时长之后：不在 2–15 秒之间就退回。换了声音会影响全片，存下后设定要重新审核（status 回到 draft）。
export function voiceSampleDuration(duration) {
  if (duration == null) return { status: 'draft' };
  if (!(duration >= VOICE_MIN_SECONDS && duration <= VOICE_MAX_SECONDS))
    throw invalid(`声音样本需要在 ${VOICE_MIN_SECONDS}–${VOICE_MAX_SECONDS} 秒之间，这段音频是 ${Number(duration).toFixed(1)} 秒`);
  return { status: 'draft', seconds: duration };
}

// 这一镜带谁的音色参考：有台词的镜头，说话人有审核通过的声音样本才带。
// Seedance 2.0 不接受只有音频没有画面参考的请求，所以至少要有一张参考图时才带上；首帧模式下不能带。
// shot：分镜数据（line、speaker）；assets：设定（type、name、status、voice_file）；
// useImages：这次是否带参考图；firstFrame：是否首帧模式；imageCount：实际带的参考图张数。
export function voiceReference(shot, assets, { useImages = true, firstFrame = false, imageCount = 0 } = {}) {
  const speaker = shot?.line ? assets.find((a) => a.type === 'character' && a.name === shot.speaker) : null;
  return useImages && !firstFrame && imageCount && speaker?.voice_file && speaker.status === 'approved' ? speaker : null;
}

// ── M5 表演级声画闭环：角色试音台预设、句级情绪韵律编译与正脸近景按需 Lip-Sync ──

export const VOICE_AUDITION_PRESETS = Object.freeze([
  { id: 'ceo_baritone', label: '沉稳霸总 / 冷峻男主', edgeVoice: 'zh-CN-YunzeNeural', macVoice: 'Eddy (中文（中国大陆）)', cloudHint: 'male_deep_calm', sampleLine: '这件事到此为止，剩下的代价，我来替你承担。' },
  { id: 'aloof_heroine', label: '清冷御姐 / 决绝女主', edgeVoice: 'zh-CN-XiaomoNeural', macVoice: 'Tingting', cloudHint: 'female_cool_firm', sampleLine: '从你松开手的那一刻起，我们之间就已经两清了。' },
  { id: 'passionate_youth', label: '热血少年 / 剑客', edgeVoice: 'zh-CN-YunxiNeural', macVoice: 'Reed (中文（中国大陆）)', cloudHint: 'male_youth_heroic', sampleLine: '只要我手里这把剑还没断，谁也别想跨过这道门！' },
  { id: 'sweet_girl', label: '灵动少女 / 元气甜妹', edgeVoice: 'zh-CN-XiaoyiNeural', macVoice: 'Flo (中文（中国大陆）)', cloudHint: 'female_bright_young', sampleLine: '我就知道你肯定不会丢下我不管的，快看那边！' },
  { id: 'gentle_scholar', label: '古风温润公子', edgeVoice: 'zh-CN-YunjianNeural', macVoice: 'Rocko (中文（中国大陆）)', cloudHint: 'male_gentle_warm', sampleLine: '风雪夜归人，既然来了，不如先喝杯热茶再走。' },
  { id: 'stern_elder', label: '威严长者 / 掌门家主', edgeVoice: 'zh-CN-YunyangNeural', macVoice: 'Grandpa (中文（中国大陆）)', cloudHint: 'male_elder_authoritative', sampleLine: '百年基业岂容儿戏，跪下，把话说清楚！' },
  { id: 'villain_cold', label: '阴冷反派 / 压迫质问', edgeVoice: 'zh-CN-XiaohanNeural', macVoice: 'Shelley (中文（中国大陆）)', cloudHint: 'villain_restrained_cold', sampleLine: '你以为逃到天涯海角，就能抹掉当年的真相吗？' },
  { id: 'narrator_epic', label: '电影感沉稳旁白', edgeVoice: 'zh-CN-XiaoxiaoNeural', macVoice: 'Tingting', cloudHint: 'narrator_cinematic', sampleLine: '那一年冬天的第一场雪，掩盖了整座城所有的秘密。' }
]);

const PARENTHETICAL_RE = /^[（(【\[]([^）)】\]]{1,24})[）)】\]]\s*/u;

/**
 * 句级情绪韵律编译：从分镜台词括号提示、动作描述与戏剧张力 tension 自动推导情绪标签、语速倍率、前置气口停顿与纯净可读台词（防止 TTS 把“（冷笑）”读出声）。
 */
export function compileVoiceDirection(shot = {}, director = null) {
  const rawLine = String(shot?.line ?? '').trim();
  const parenMatch = PARENTHETICAL_RE.exec(rawLine);
  const parenCue = parenMatch ? parenMatch[1].trim() : '';
  const cleanLine = rawLine
    .replace(/^[（(【\[][^）)】\]]{1,24}[）)】\]]\s*/gu, '')
    .replace(/[（(【\[](?:冷笑|低语|耳语|咆哮|怒吼|哭腔|哽咽|喘息|叹气|颤抖|轻声|大喊)[）)】\]]/gu, '')
    .trim() || rawLine;

  const tension = Number(shot?.tension) || 5;
  const cueText = `${parenCue} ${shot?.emotion || ''} ${shot?.action || ''}`;

  let emotion = 'neutral';
  let speed = 1.0;
  let pitchShiftSt = 0;
  let pauseBeforeMs = 120;
  let breathTag = null;

  if (/耳语|低语|轻声|秘密|颤抖小声|whisper/i.test(cueText)) {
    emotion = 'whisper';
    speed = 0.88;
    pitchShiftSt = -0.5;
    pauseBeforeMs = 260;
    breathTag = '[soft_breath]';
  } else if (/怒|咆哮|吼|暴喝|质问|斥责|嘶吼|angry|furious/i.test(cueText) || (tension >= 8.6 && /[！!]/.test(cleanLine))) {
    emotion = 'angry_intense';
    speed = 1.14;
    pitchShiftSt = 0.8;
    pauseBeforeMs = 70;
    breathTag = '[sharp_inhale]';
  } else if (/哭|哽咽|泪|悲痛|绝望|抽泣|心碎|sad|sob/i.test(cueText)) {
    emotion = 'sad_choked';
    speed = 0.85;
    pitchShiftSt = -0.6;
    pauseBeforeMs = 340;
    breathTag = '[tremble_sigh]';
  } else if (/冷笑|嘲讽|阴冷|克制|冰冷|咬牙|cold|sneer/i.test(cueText)) {
    emotion = 'cold_restrained';
    speed = 0.93;
    pitchShiftSt = -0.8;
    pauseBeforeMs = 200;
    breathTag = null;
  } else if (/急促|喘息|奔跑|惊恐|慌张|urgent|panic/i.test(cueText) || tension >= 7.8) {
    emotion = 'urgent_tense';
    speed = 1.12;
    pitchShiftSt = 0.5;
    pauseBeforeMs = 60;
    breathTag = '[quick_breath]';
  } else if (/温柔|欣慰|微笑|轻叹|warm|gentle/i.test(cueText)) {
    emotion = 'warm_gentle';
    speed = 0.95;
    pitchShiftSt = 0.2;
    pauseBeforeMs = 180;
    breathTag = '[gentle_sigh]';
  }

  // 导演总纲节奏微调
  const pacing = String(director?.rhythm?.pacing ?? director?.pacing ?? '');
  if (/快节奏|爽剧|短平快/.test(pacing)) speed = Math.min(1.25, Math.round(speed * 1.05 * 100) / 100);
  else if (/慢节奏|文艺|悬疑沉稳/.test(pacing)) speed = Math.max(0.80, Math.round(speed * 0.96 * 100) / 100);

  return {
    emotion,
    cue: parenCue || null,
    cleanLine,
    speed: Math.round(speed * 100) / 100,
    pitchShiftSt,
    pauseBeforeMs,
    breathTag,
    tension,
    prosodyDirective: `情绪=${emotion}，语速=${speed}x，起句气口留白=${pauseBeforeMs}ms${breathTag ? `（${breathTag}）` : ''}`
  };
}

// 参数是最终的绝对值，留空才使用情绪推导值。0ms 表示立即起句。
export function applyVoiceAdjustments(direction, input = {}) {
  const setting = (key, name, min, max, fallback, precision = 1) => {
    const value = input[key];
    if (value == null || value === '') return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw invalid(`${name}须为 ${min} 至 ${max} 之间的数字`);
    }
    return Math.round(value * precision) / precision;
  };
  const speed = setting('speed', '语速倍率', 0.5, 2, direction.speed, 100);
  const pauseBeforeMs = setting('pauseBeforeMs', '起句停顿（毫秒）', 0, 3000, direction.pauseBeforeMs);
  const gainDb = setting('gainDb', '音量增益（dB）', -24, 12, 0, 10);
  return {
    ...direction, speed, pauseBeforeMs, gainDb,
    prosodyDirective: `情绪=${direction.emotion}，语速=${speed}x，起句气口留白=${pauseBeforeMs}ms，音量=${gainDb}dB${direction.breathTag ? '（' + direction.breathTag + '）' : ''}`
  };
}

export function voiceAudioFilters({ speed, pauseBeforeMs, gainDb }) {
  const filters = [];
  if (speed !== 1) filters.push(`atempo=${speed.toFixed(2)}`);
  if (gainDb) filters.push(`volume=${gainDb.toFixed(1)}dB`);
  if (gainDb > 0) filters.push('alimiter=limit=0.97:level=false:latency=true');
  if (pauseBeforeMs > 0) filters.push(`adelay=${pauseBeforeMs}:all=1`);
  return filters;
}

const TIGHT_FRONTAL_RE = /大特写|极特写|特写|中近景|近景/u;
const WIDE_SHOT_RE = /远景|大远景|全景|航拍/u;
const HIDDEN_MOUTH_RE = /背影|背对|遮住嘴|捂嘴|戴口罩|画外音|不见脸/u;

/**
 * 正脸近景按需后置口型同步（Post Lip-Sync）门禁：
 * 中远景、背影、画外音或 M2 音画感知已确认口型同步的镜头一律 0 费用跳过；
 * 仅对「正脸近景露嘴 + 外挂重配音/多语译制/M2 检出口型错位」的镜头触发 MuseTalk / LatentSync。
 */
export function evaluatePostLipSyncNeed(shot = {}, { voiceMode = 'original', isDubbed = false, perceptualFinding = null } = {}) {
  const line = String(shot?.line ?? '').trim();
  if (!line) return { needed: false, skipZeroCost: true, reason: '无对白镜头，0 费用跳过口型同步' };
  if (shot?.speech_mode === 'voiceover' || shot?.no_face) {
    return { needed: false, skipZeroCost: true, reason: '画外音/无正脸镜头，0 费用跳过口型同步' };
  }
  const framing = String(shot?.framing ?? '');
  const visual = `${shot?.action ?? ''} ${shot?.video_prompt ?? ''}`;
  if (WIDE_SHOT_RE.test(framing) || HIDDEN_MOUTH_RE.test(visual)) {
    return { needed: false, skipZeroCost: true, reason: `景别/姿态（${framing || '非露嘴'}）嘴部不可见或占比极小，0 费用跳过口型同步` };
  }
  const tightFrontal = TIGHT_FRONTAL_RE.test(framing) || !framing;
  const mismatchDetected = Boolean(
    perceptualFinding &&
    ['fail', 'persists'].includes(perceptualFinding.verdict) &&
    /口型|嘴|不同步|lip|sync/i.test(`${perceptualFinding.summary || ''} ${JSON.stringify(perceptualFinding.evidence || [])}`)
  );
  const replacedVoice = isDubbed || voiceMode === 'dubbed' || voiceMode === 'replace';

  if (tightFrontal && (mismatchDetected || replacedVoice)) {
    return {
      needed: true,
      skipZeroCost: false,
      capability: 'lipsync',
      compatibleModels: ['musetalk', 'latentsync', 'wav2lip'],
      reason: mismatchDetected
        ? '正脸近景露嘴且 M2 音画感知检出口型错位，建议触发后置 Lip-Sync 修嘴型'
        : '正脸近景露嘴且使用外挂/译制配音，建议触发后置 Lip-Sync 对齐嘴型'
    };
  }
  return { needed: false, skipZeroCost: true, reason: '原生同期声口型合格或中景容差范围内，0 费用免重绘口型' };
}
