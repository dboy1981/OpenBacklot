// 谁开口：视频模型会让离台词最近的那个人开口。
// 提交稿按原文发给视频模型，所以台词前最近出现的角色名必须是说话人。
import {submissionMark} from './shot-prompt-template.js';
import {bracedDialogue} from './scene-batch.js';

const SPOKEN = /\{([^{}]+)\}/gu;
export const speakerFix = '把说话人的名字紧贴台词：前一句提到了别人就另起一句，以说话人的名字开头再接台词，例如“……伸向酋长夫人@图片3，睁大眼睛。阿烈@图片1使用英语急促地喊{…}”';

// 在 text 里找最后出现的角色名；同一位置有长短两个名字（酋长、酋长夫人）时取长的。
function nearestName(text, names) {
  let found = null;
  for (const name of names) {
    const at = text.lastIndexOf(name);
    if (at < 0) continue;
    if (!found || at + name.length > found.end || (at + name.length === found.end && name.length > found.name.length)) found = {name, end: at + name.length};
  }
  return found?.name || null;
}

// 返回这一镜里说话人写得不贴台词的句子：{line, nearest, excerpt}。
// names 是设定库里的全部角色名；只检查提交稿，按字段交稿的台词由平台另行拼接。
export function speakerFindings(shot, names = []) {
  const raw = String(shot?.video_prompt || ''), speaker = String(shot?.speaker || '').trim();
  if (!speaker || !raw.startsWith(submissionMark)) return [];
  // 旧稿用引号写台词，发出前才换成花括号：按发出去的样子检查。
  const body = bracedDialogue(raw, shot.line);
  const known = [...new Set([...names, ...(shot.characters || []), speaker].filter(Boolean))];
  const found = [];
  let from = 0;
  for (const match of body.matchAll(SPOKEN)) {
    // 只看上一句台词之后、这句台词之前的文字。
    const before = body.slice(from, match.index);
    from = match.index + match[0].length;
    const nearest = nearestName(before, known);
    if (nearest === speaker) continue;
    found.push({line: match[1], nearest, excerpt: before.slice(-40).replace(/\s+/g, ' ')});
  }
  return found;
}

export const speakerDetail = finding => finding.nearest
  ? '台词「' + finding.line.slice(0, 30) + '」前最近的角色名是' + finding.nearest + '，模型容易让' + finding.nearest + '开口'
  : '台词「' + finding.line.slice(0, 30) + '」前没有写说话人';
