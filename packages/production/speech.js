// 台词原文不在这里改写。估算仅用于排镜，不是实际配音时长或口型验收。
export function estimateSpeech(text, { chinesePerSecond = 4, wordsPerSecond = 2.5 } = {}) {
  const source = String(text || '');
  const wordText = source.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,' ');
  const words = (wordText.match(/\p{L}+(?:['’\-]\p{L}+)*|\d+(?:\.\d+)?/gu) || []).length;
  const characters = (source.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  return { seconds: characters / chinesePerSecond + words / wordsPerSecond, words, characters, estimated: true };
}

export const SPEECH_MODES = ['auto','onscreen','voiceover'];

export function explicitVoiceover(shot) {
  if (shot.speech_mode === 'voiceover') return true;
  if (shot.speech_mode === 'onscreen') return false;
  // 旧分镜允许在 action 里明确标注说话方式；不能只按“角色入画”猜口型。
  const name = String(shot.speaker || '').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const marked = name && new RegExp(`${name}([^，。；;\n]{0,16}?)(?:内心独白|画外音|在画外说话|画外独白|旁白)`).exec(shot.action || '');
  return Boolean((marked && !/不是|并非|不采用|不使用/.test(marked[1])) || /^(?:画外音|内心独白|旁白)[：:（(]/.test(shot.action || ''));
}

export function speechMode(shot) {
  if (shot.speech_mode === 'onscreen') return 'onscreen';
  if (explicitVoiceover(shot)) return 'voiceover';
  return shot.speaker && (shot.characters || []).includes(shot.speaker) ? 'onscreen' : 'voiceover';
}

// 全流程只用这一套估时口径：台词按语速，其余文字按“约 18 个字的画面占 1 秒”，有身体接触的动作每个至少 1 秒。
// 原稿、分集剧本和分镜都用它，三者才能互相对账。不设每行下限，免得写得越碎估得越长。
export const SPOKEN_RATE = { chinesePerSecond: 4, wordsPerSecond: 2.5 };
export const ACTION_CHARS_PER_SECOND = 18;
const SPOKEN_LINE = /^[ \t]*([^\s：:，。,（(]{1,16})(?:@\S+)?[ \t]*(?:[（(][^）)\n]{0,20}[）)])?[ \t]*[：:][ \t]*(\S.*)$/u;
const visible = (text) => String(text || '').replace(/@图片\d+/g, '').replace(/[\s"“”'‘’「」『』…。，,.!！?？、；;：:—\-（）()△|｜]/g, '');

// 有身体接触的动作（打斗、推搡、夺取）字数少但占时间：一个动作要有起势、接触、结果，约 1 秒才看得清。
// 这类文字按动作个数和字数两种算法取大的，免得两行字的打斗只排到两三秒。
export const CONTACT_BEAT_SECONDS = 1;
const CONTACT = /拔[出刀剑枪]|抽出|刺[向中进入穿]|直刺|捅|砍|劈|划[过破伤开]|挡[住开下]|格开|推[开倒搡]|撞[开倒向上]|踹|踢[中开倒飞向]|扑[向倒上过]|摔[倒在向]|砸[向中在下]|挥[拳刀剑棍]|一拳|击[中倒飞退]|掐住|勒住|揪住|拽[住开倒回]|扯[下住开起]|夺[过下走]|按[倒住在]|绊倒|咬住|甩[开飞]|闪[开过身]|躲[开过]|踉跄|倒地|跌倒/g;
export function contactBeats(text) { return (String(text || '').match(CONTACT) || []).length; }

export function actionSeconds(text) {
  return Math.max(visible(text).length / ACTION_CHARS_PER_SECOND, contactBeats(text) * CONTACT_BEAT_SECONDS);
}

// 任意剧本文本（用户原稿或“【场景N】/△/角色：台词”格式）大约要多少秒。标题行和【切至…】这类标记不计。
export function estimateText(text) {
  let speech = 0, action = 0, lines = 0;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || /^[【\[][^】\]]*[】\]]/.test(line) && !/[】\]]\s*\S{12,}/.test(line)) continue;
    if (/^[^：:。，,]{0,24}[／/·][^：:。，,]{0,24}$/.test(line)) continue;
    const talk = !line.startsWith('△') && SPOKEN_LINE.exec(line);
    if (talk) { speech += estimateSpeech(talk[2], SPOKEN_RATE).seconds; lines += 1; }
    else action += actionSeconds(line);
  }
  const round = (n) => Math.round(n * 10) / 10;
  return { seconds: Math.round(speech + action), speechSeconds: round(speech), actionSeconds: round(action), dialogueLines: lines };
}
