// One input, four ordinary editable drafts. No invented cast, implicit consent or model calls.
import { ProjectError } from '../../packages/project/index.js';

const requireTrial = (ok, message) => { if (!ok) throw new ProjectError('INVALID', message); };
const present = s => typeof s === 'string' && s.trim().length > 0;

export function trialDrafts(input, title) {
  const { shot, cast, style, setting } = input.value ?? {};
  requireTrial(input.expectedBase === null && (input.episode == null || input.episode === 1)
    && present(input.operationId), '单镜试拍仅用于新作品第 1 集，须传 expectedBase=null 和 operationId');
  requireTrial(shot && typeof shot === 'object' && !Array.isArray(shot) && !input.value.shots &&
    (shot.seq == null || shot.seq === 1) && !shot.id && !shot.reuse_of && !shot.prop_refs?.length &&
    (!shot.first_frame_source || shot.first_frame_source === 'independent'),
    '只支持一条独立起幅的镜头。多镜、复用、道具库或依赖上镜时请按常规流程写稿');
  requireTrial([shot.action, shot.scene, shot.image_prompt, shot.video_prompt, shot.framing, shot.camera].every(present),
    'shot 须提供场景、动作、景别、运镜、起幅和视频提示词');
  requireTrial(Array.isArray(cast) && cast.length && cast.every(c => present(c?.name) && present(c.description)),
    'cast 须列出入画角色的 name 和 description，无人空镜请走常规流程');
  const characters = cast.map(c => ({ name: c.name.trim(), description: c.description.trim(), role: c.role || '出镜角色' }));
  const names = characters.map(c => c.name);
  requireTrial(!shot.characters || JSON.stringify(shot.characters) === JSON.stringify(names),
    '试拍的 shot.characters 与 cast 须一致，也可以省略 shot.characters');
  requireTrial((!shot.line && !shot.speaker) || (present(shot.line) && names.includes(shot.speaker)),
    '有对白时请同时提供 line 和 cast 中的 speaker');
  requireTrial((style == null || present(style)) && (setting == null || present(setting)), 'style 和 setting 须为非空文字');
  const scene = shot.scene.trim();
  const action = shot.action.trim();
  const script = '【场景1】' + scene + '\n△' + action + (shot.line ? '\n' + shot.speaker + '：' + shot.line : '');
  const outline = { logline: action, hook: shot.story_evidence || action, selling_points: [], characters,
    episodes: [{ title, summary: action, cliffhanger: shot.end_state || '' }] };
  const assets = [{ type: 'style', name: '整体画风', description: style || '' },
    ...characters.map(({ name, description }) => ({ type: 'character', name, description })),
    { type: 'scene', name: scene, description: setting || shot.image_prompt }];
  const first = { ...shot, scene, characters: names, first_frame_source: 'independent',
    source_excerpt: shot.source_excerpt || action, id: 's001' };
  return [
    { kind: 'outline', value: outline }, { kind: 'assets', value: assets },
    { kind: 'episode', episode: 1, text: script },
    { kind: 'storyboard', episode: 1, value: { shots: [first] } }
  ];
}
