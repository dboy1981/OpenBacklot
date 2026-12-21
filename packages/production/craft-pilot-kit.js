// Attribution only. No third-party prompts or runtime code are loaded.
const references = {
  1: { origin: 'adoria111', url: 'https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-logic-chain/SKILL.md', supports: '从阶段结果回看前置条件，分清人物说法与场上事实' },
  2: { origin: 'adoria111', url: 'https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-dialogue/SKILL.md', supports: '先弄清说话意图，再判断每句台词的贡献' },
  3: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-write/SKILL.md', supports: '把上集留下的处境、当集变化与收尾放在一起检查' },
  4: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-breakdown/SKILL.md', supports: '用相同口径看镜长、对白密度和节奏' },
  5: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-assets/SKILL.md', supports: '区分人物稳定特征与阶段性造型、伤势、持物' },
  6: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md', supports: '写清动作两端、空间关系和首帧已发生的事实' },
  7: { origin: 'calesthio', url: 'https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/performance-direction/SKILL.md', supports: '让手势和视线服务人物目的，表演幅度适应景别' },
  8: { origin: 'calesthio', url: 'https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/lighting-direction/SKILL.md', supports: '结合场内光源、光向和反差判断连续性' },
  9: { origin: 'bytedance', url: 'https://github.com/bytedance/agentkit-samples/blob/main/skills/byted-sol-seedance-prompt/SKILL.md', supports: '分时段描述主体、动作、运镜与声音，明确参考素材分工' },
  10: { origin: 'calesthio', url: 'https://github.com/calesthio/generative-media-skills/blob/main/skills/production/post-production/editing-montage/SKILL.md', supports: '从每个切点的叙事作用检查时空、运动和声画衔接' },
  11: { origin: 'xixihhhh', url: 'https://github.com/xixihhhh/ai-short-drama-skill/blob/main/skills/dramake/SKILL.md?plain=1', supports: '同场底噪延续，分开处理对白、音乐与环境声' },
  12: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-edit/SKILL.md', supports: '记录入出点、声音、字幕和选择理由' },
  13: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-review/SKILL.md', supports: '用具体位置和证据定位问题，审查与改稿分离' },
};
function pilot(id, title, domain, stages, refs, local, when, unless, skipWhen, options, verify, evidence) {
  return { id, title, domains: [domain], stages, rev: 1, type: '创作建议', scope: domain + '阶段的本版材料',
    when, unless, skipWhen, options: options.map(([action, cost]) => ({ do: action, cost })), verify, evidence,
    sources: [{ origin: 'openbacklot', ref: local, supports: when }, ...refs.map(n => references[n])]
      .map(source => ({ ...source, checked: '2026-12-21' })), validation: [] };
}

const miss = { hit: false };
const found = (reason, positions = []) => ({ hit: true, reason, positions });
function scriptLines(script) {
  return script.split(/\r?\n/u).map(t => t.trim()).filter(Boolean);
}

export { pilot, miss, found, scriptLines };
