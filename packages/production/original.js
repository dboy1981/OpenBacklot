// 用户原稿：导入的剧本按原有断点切成各集，逐字保留；原稿锁定后 Agent 只能提建议。
// 移植自 author-original.js，去掉了按请求判断来源的 agentRequest（属于服务层）。
// 错误带 code：CONFLICT 对应原先的 409，INVALID 对应 400。
import {conflict,invalid} from './errors.js';

export function protectOriginal(locked,label) {
  if(locked) throw conflict(label+'是用户原稿，已保留。请将创作修改作为建议交给作者。');
}

// create_film 的原文可能只是一段创作要求（“设计一个……短片，要求……”），不是剧本。
// 只有带场景标题、△动作行或多行“角色：台词”的原文才当作要逐字保留的剧本。
export function looksLikeScreenplay(text) {
  const value=String(text ?? '');
  if(/[【\[]\s*场景|^[ \t]*△|^[ \t]*第[ \t]*[\d一二三四五六七八九十百零两]+[ \t]*[场幕]/m.test(value)) return true;
  const lines=value.match(/^[ \t]*[^\s：:，。,]{1,12}[ \t]*(?:[（(][^）)\n]{0,20}[）)])?[ \t]*[：:][ \t]*\S/gm) || [];
  return lines.length>=3;
}

export const EPISODE_HEADING_RE = /^[ \t]*(?:#{1,6}[ \t]+)?(?:[【\[]?第[ \t]*[\d一二三四五六七八九十百零两]+[ \t]*集|(?:EP|Episode)[ \t._-]*0*\d+(?=[^\d]|$))[^\r\n]*/gim;

// Cut only at existing boundaries. Joining the resulting episodes reproduces the exact input.
export function originalEpisodes(script,count) {
  if(count===1) return [script];
  const headings=[...script.matchAll(new RegExp(EPISODE_HEADING_RE.source, 'gim'))];
  let cuts;
  if(headings.length) {
    if(headings.length!==count) throw conflict('原剧本的分集标题数量与制作集数不同，请核对集数。');
    cuts=headings.slice(1).map(m=>m.index);
  } else {
    const boundaries=[...script.matchAll(/(?:\r?\n)+|[。！？!?]+[”」』]?/g)].map(m=>m.index+m[0].length);
    const ends=[0,...new Set(boundaries),script.length];
    const units=[];
    for(let i=1;i<ends.length;i++) if(script.slice(ends[i-1],ends[i]).trim()) units.push(ends[i-1]);
    if(units.length<count) throw conflict('原剧本缺少足够的分集断点，请标明分集位置。');
    cuts=Array.from({length:count-1},(_,i)=>units[Math.ceil((i+1)*units.length/count)]);
  }
  return [0,...cuts].map((start,i)=>script.slice(start,cuts[i]??script.length));
}

const NON_CHAR_LABELS = /^(?:场景\d*|第[\d一二三四五六七八九十]+集|第[\d一二三四五六七八九十]+[场幕]|时间|地点|人物|角色|出场人物|道具|旁白|画外音|字幕|备注|说明|标题|剧名|梗概|大纲|动作|画面|音效|BGM|音乐|镜头\d*|EP\d+)$/iu;

/**
 * 轻量静态预检剧本文本：识别是否为标准剧本、拆出几集、主要角色名与场景名（供开局页实时预演与素材自动匹配）。
 */
export function inspectScriptPreview(text = '') {
  const value = String(text ?? '');
  const isScreenplay = looksLikeScreenplay(value);
  const headings = [...value.matchAll(new RegExp(EPISODE_HEADING_RE.source, 'gim'))].map(m => m[0].trim());
  const episodeCount = headings.length || (value.trim() ? 1 : 0);

  const charCounts = new Map();
  for (const m of value.matchAll(/^[ \t]*([^\s：:，。,【\[#△*>-]{1,10})[ \t]*(?:[（(][^）)\n]{0,16}[）)])?[ \t]*[：:][ \t]*\S/gm)) {
    const name = m[1].trim();
    if (!name || NON_CHAR_LABELS.test(name) || /^\d+$/.test(name)) continue;
    charCounts.set(name, (charCounts.get(name) ?? 0) + 1);
  }
  const characters = [...charCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)
    .slice(0, 20);

  const sceneSet = new Set();
  for (const m of value.matchAll(/^[ \t]*(?:[【\[]\s*场景\s*\d*\s*[】\]]|场景\s*\d+)\s*([^\r\n·•\-—（(\[]+)/gm)) {
    const sc = m[1].trim().replace(/[：:]\s*$/, '');
    if (sc && sc.length <= 24) sceneSet.add(sc);
  }
  for (const m of value.matchAll(/^[ \t]*(?:INT\.|EXT\.|内景|外景)[ \t.：:-]+([^\r\n·•\-—（(\[]+)/gim)) {
    const sc = m[1].trim();
    if (sc && sc.length <= 24) sceneSet.add(sc);
  }
  return {
    isScreenplay,
    charCount: value.replace(/\s+/g, '').length,
    episodeCount,
    episodeTitles: headings.slice(0, 20),
    characters,
    scenes: [...sceneSet].slice(0, 20)
  };
}

// Text attachments are delimited by their UTF-16 length so a final newline belongs to the author.
export function attachedOriginals(content) {
  const files=[];
  const header=/^附件《([^\r\n》]+)》〔(剧本|分镜)原稿 (\d+) 字符〕：\n/gm;
  for(let match;(match=header.exec(content));) {
    const end=header.lastIndex+Number(match[3]);
    if(end>content.length) throw invalid('原稿附件不完整，请重新选择文件');
    files.push({name:match[1],kind:match[2],value:content.slice(header.lastIndex,end)});
    header.lastIndex=end;
  }
  return files;
}

export function boardAttachment(value) {
  let board;
  try {board=JSON.parse(value);} catch {throw conflict('分镜原文已保留。自动导入需要镜头 JSON；请提供逐镜字段映射后再制作。');}
  if(Array.isArray(board)) board={shots:board};
  if(!Array.isArray(board?.shots) || !board.shots.length) throw invalid('原分镜需要非空 shots 镜头列表');
  return {shots:board.shots,blocking:board.blocking};
}
