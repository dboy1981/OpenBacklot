// Sound effects and music that ship with the global library. Nothing is stored in the package:
// each entry is rendered by the local synthesizers the first time it is played or used.
//
// Tags name the sound itself (what a storyboard would write under sound cues), because auto-cut
// matches cue text against names and tags. Broad words belong in the description, which only
// the library search reads.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { STINGER_PRESETS, renderStingerWav } from './sound-bank.js';
import { renderLocalScoreSync } from './local-score.js';

// Part of every cached file name. Raise it when a sound or a track changes, so old renders are replaced.
export const BUILTIN_AUDIO_REV = 1;

const SFX = [
  // Cuts, hits and builds
  ['whoosh', '转场嗖声', ['转场', '破空', '划过', '挥动', 'whoosh'], '镜头切换、物体飞过'],
  ['swish', '短促嗖声', ['快速划过', '挥手', '甩动', '嗖嗖', 'swish'], '快切、花字飞入'],
  ['hit', '卡点重音', ['卡点', '重音', '定格', '砸落', 'hit'], '节拍落点、定格强调'],
  ['boom', '低频重击', ['重击', '轰鸣', '爆点', '震撼', 'boom'], '反转、揭晓、重磅信息'],
  ['drop', '卡点切入', ['切入', '节拍落点', '高潮进入', 'drop'], '进入高潮段落'],
  ['sub_drop', '低频下坠', ['下坠', '坠落', '沉底', '失重'], '心一沉、情绪急转直下'],
  ['riser', '上升扫频', ['上升', '蓄力', '推进', 'riser'], '高潮前铺垫'],
  ['reverse', '倒吸入场', ['倒放', '吸入', '回溯', '闪回'], '闪回、倒带、吸入式转场'],
  ['braam', '预告片号角', ['号角', '预告片', '压迫感', '大场面', 'braam'], '预告片式重音、强者登场'],
  ['suspense_hit', '悬疑重音', ['悬疑', '惊悚', '咚的一声'], '发现真相、细思极恐'],
  ['swell', '情绪上扬', ['上扬', '温情', '升华', '泪目'], '感动、和解、升华的铺垫'],
  ['shimmer', '闪亮星光', ['闪亮', '星光', '魔法', '梦幻', '亮晶晶'], '变美、变身、好物亮相'],
  ['pop', '弹出提示', ['弹出', '冒泡', '气泡', 'pop'], '花字、贴纸、标签出现'],
  ['glitch', '故障电流', ['故障', '电流声', '信号干扰', 'glitch'], '故障风转场、画面抖动'],
  ['tape_stop', '磁带急停', ['急停', '磁带', '戛然而止'], '突然冷场、打断'],
  ['static', '电视雪花', ['雪花', '白噪', '无信号', '电视噪点'], '信号中断、老电视'],
  ['zap', '能量射线', ['射线', '激光', '技能释放', '科幻'], '游戏技能、科幻特效'],
  // Interface and phone
  ['ding', '提示叮', ['叮的一声', '铃铛', '答对', '灵光一闪'], '重点提示、想到主意'],
  ['message', '消息提示音', ['手机提示音', '微信提示', '短信', '来消息', '通知'], '聊天气泡、手机来消息'],
  ['success', '成功提示', ['通关', '达成', '正确'], '完成、答对、达成目标'],
  ['error', '错误提示', ['答错', '报错', '拒绝'], '错误、失败、被拒'],
  ['click', '点击', ['鼠标', '按钮', '轻点'], '界面操作、录屏教程'],
  ['keypress', '键击', ['按键', '回车', '敲一下'], '单次按键'],
  ['typing', '键盘打字', ['打字声', '键盘声', '敲击键盘', '敲键盘', '码字'], '打字机字幕、办公场景'],
  ['shutter', '相机快门', ['快门声', '拍照', '咔嚓', '截图'], '拍照、定格、截图'],
  ['beep', '消音哔', ['哔的一声', '消音', '打码'], '遮盖不便播出的词'],
  ['countdown', '倒计时三二一', ['倒计时', '读秒', '三二一'], '三声短哔加一声长哔'],
  ['clock', '时钟滴答', ['滴答', '钟表', '秒针', '时间流逝'], '等待、限时、深夜'],
  ['phone_ring', '电话铃', ['电话铃声', '手机铃声', '来电', '铃响'], '来电、无人接听'],
  ['alarm', '警报', ['警报声', '警铃', '危险警报'], '紧急、危险、踩雷提醒'],
  ['cash', '收银叮', ['收银', '到账', '付款', '成交', '下单'], '价格、成交、省钱'],
  ['coin', '金币得分', ['金币', '得分', '加分'], '得分、奖励、福利'],
  ['level_up', '升级解锁', ['升级', '解锁', '进阶'], '升级、解锁新能力'],
  // Comic and everyday
  ['boing', '弹簧', ['弹簧声', '弹跳', '蹦跳', '滑稽'], '搞笑动作、夸张反应'],
  ['womp', '尴尬下滑音', ['尴尬', '泄气', '翻车', '冷笑话'], '翻车、冷场、失落'],
  ['water_drop', '水滴', ['水滴声', '滴水', '滴落', '咕咚'], '水滴、冒出一个念头'],
  ['slate', '场记板', ['打板', '开拍'], '开拍、花絮'],
  ['punch', '打孔咔哒', ['打票', '打孔', '咔哒', '订书机'], '机械咔哒声'],
  ['bell', '电车铃', ['叮铃', '车铃', '到站'], '电车、到站'],
  // Ambience. Auto-cut already lays rain and wind as room tone, so those two are placed by hand only.
  ['rain', '雨声', ['下雨', '雨夜', '淅沥'], '雨天铺底', { roomTone: true }],
  ['wind', '风声', ['寒风', '呼啸', '大风'], '荒野、天台、冬夜铺底', { roomTone: true }],
  ['thunder', '雷声', ['打雷', '惊雷', '雷鸣', '闪电'], '一声炸雷加滚雷'],
  ['drone', '悬疑低鸣', ['低鸣', '压抑', '不安', '暗流'], '悬疑、对峙的氛围铺底'],
  ['hum', '电流嗡鸣', ['嗡鸣', '日光灯', '机房', '变压器'], '审讯室、机房、深夜办公室'],
  ['heartbeat', '心跳', ['心跳声', '心跳加速', '怦怦', '扑通'], '紧张、心动'],
  // Period drama
  ['gong', '锣', ['锣声', '铜锣', '鸣锣', '敲锣'], '登场、开场、宣告'],
  ['guzheng', '古筝刮奏', ['古筝声', '刮奏', '琴声', '仙气'], '古风转场、人物出场'],
  ['war_drum', '战鼓', ['战鼓声', '战鼓擂响', '鼓声', '擂鼓', '出征'], '对决、出征、热血'],
  ['blade', '刀剑出鞘', ['拔剑', '出鞘', '剑鸣', '亮剑'], '拔剑、亮兵器']
];

// [style, name, bpm, bars, seed, tags, description]. Whole bars, so a looped track restarts on the beat.
const BGM = [
  ['suspense', '暗流 · 悬疑铺底', 80, 16, 11, ['悬疑', '紧张', '惊悚', '反转'], '低音脉冲与钟声，适合对峙、调查'],
  ['electronic', '疾驰 · 电子卡点', 128, 32, 7, ['电子', '卡点', '快节奏', '科技', '游戏'], '四拍底鼓，适合混剪、开箱、游戏'],
  ['lofi', '午后 · Lo-Fi', 78, 16, 5, ['日常', '治愈', '轻松', 'vlog', '咖啡'], '慢摇电钢琴，适合日常、口播铺底'],
  ['funk', '街角 · 放克律动', 108, 24, 9, ['律动', '街头', '潮流', '探店'], '切分贝斯与鼓，适合探店、穿搭'],
  ['cinematic', '远山 · 电影感', 92, 16, 3, ['电影感', '史诗', '宣传片', '开场'], '铺底弦乐与琶音，适合开场、宣传片'],
  ['guofeng', '青衫 · 古风', 80, 16, 4, ['古风', '国风', '古装', '仙侠', '武侠'], '拨弦与笛声，五声音阶，适合古装短剧'],
  ['piano', '旧信 · 抒情钢琴', 68, 16, 6, ['钢琴', '抒情', '感人', '回忆', '离别'], '钢琴独奏，适合回忆、告别、和解'],
  ['upbeat', '晴天 · 轻快', 118, 24, 2, ['轻快', '活力', '带货', '种草', '教程'], '明亮的流行节奏，适合带货、教程、vlog']
];

const item = fields => Object.freeze({ kind: 'audio', ext: 'wav', mime: 'audio/wav', source: 'builtin', ...fields, tags: Object.freeze(fields.tags) });

export const BUILTIN_AUDIO = Object.freeze([
  ...SFX.map(([stinger, name, tags, description, extra]) => item({
    id: 'builtin-sfx-' + stinger.replaceAll('_', '-'), name, category: 'sfx', tags, description, stinger,
    duration: STINGER_PRESETS[stinger].defaultDuration, volume: STINGER_PRESETS[stinger].defaultVolume, ...extra
  })),
  ...BGM.map(([style, name, bpm, bars, seed, tags, description]) => item({
    id: 'builtin-bgm-' + style, name, category: 'bgm', tags, description,
    score: Object.freeze({ style, bpm, seed }), duration: Math.round(bars * 240 / bpm * 1000) / 1000
  }))
]);

const byId = new Map(BUILTIN_AUDIO.map(entry => [entry.id, entry]));
export const builtinAudio = id => byId.get(id) ?? null;

/**
 * Return the rendered WAV for one built-in entry, synthesizing it into `cacheDir` on first use.
 * Blocks for a few milliseconds per effect and about half a second per music track.
 */
export function builtinAudioFile(id, cacheDir) {
  const entry = byId.get(id);
  if (!entry) return null;
  const file = path.join(cacheDir, `${entry.id}.r${BUILTIN_AUDIO_REV}.wav`);
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  // Render beside the target and rename, so a reader never sees a half-written file.
  const draft = path.join(cacheDir, `.${entry.id}.${randomUUID()}.wav`);
  try {
    if (entry.stinger) renderStingerWav(entry.stinger, draft, { seed: 1337 });
    else renderLocalScoreSync({ file: draft, duration: entry.duration, ...entry.score });
    fs.renameSync(draft, file);
  } finally {
    fs.rmSync(draft, { force: true });
    fs.rmSync(draft + '.part', { force: true });
  }
  for (const name of fs.readdirSync(cacheDir)) {
    if (name.startsWith(entry.id + '.r') && name !== path.basename(file)) fs.rmSync(path.join(cacheDir, name), { force: true });
  }
  return file;
}
