import { DIALOGUE, normDialogue } from './scene-batch.js';

// Attribution only. No third-party prompts or runtime code are loaded.
const references = {
  1: { origin: 'adoria111', url: 'https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-logic-chain/SKILL.md', supports: '从阶段结果回看前置条件，分清人物说法与场上事实' },
  2: { origin: 'adoria111', url: 'https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-dialogue/SKILL.md', supports: '先弄清说话意图，再判断每句台词的贡献' },
  5: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-assets/SKILL.md', supports: '区分人物稳定特征与阶段性造型、伤势、持物' },
  6: { origin: 'zenstory-ai', url: 'https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md', supports: '写清动作两端、空间关系和首帧已发生的事实' },
  8: { origin: 'calesthio', url: 'https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/lighting-direction/SKILL.md', supports: '结合场内光源、光向和反差判断连续性' },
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
function adjacent(shots, compare) {
  for (let i = 1; i < shots.length; i++) {
    const a = shots[i - 1], b = shots[i];
    if (!a.scene || a.scene !== b.scene || !a.seq || !b.seq) continue;
    const texts = [a,b].map(s => [s.action, s.light, s.story_evidence].filter(Boolean).join('。'));
    const issue = compare(...texts);
    if (issue) return found('分镜第 '+a.seq+'、'+b.seq+' 镜'+issue+'，请对照原片确认',
      [a,b].map((s,j) => ({ seq: s.seq, quote: texts[j].slice(0,80) })));
  }
  return miss;
}
const action = /交接|递给|接过|交出|递出|签字|交还|按下|接住|开锁|拔出/u;
export const pilots = [
  pilot('K04','反转的前因','编剧',['episode'],[1],'packages/production/scene-batch.js',
    '剧本写明突然改口，附近未写出诱因',/动机.{0,8}(?:谜|隐藏|不揭|不交代)|保留悬念|隐藏.{0,5}动机|故意改口/u,
    '改口的原因要留作谜团', [['改口前留一个能被角色看到的线索','可能提前泄底'],['保留改口的突然性，稍后交代缘由','观众需要多等一场']],
    '盲问角色为什么改口，记录对原因的不同理解', ({script}) => {
      const lines = scriptLines(script);
      for (let i=0;i<lines.length;i++) {
        const line = lines[i];
        if (!/^(?:△|▲|动作[：:])/u.test(line) || !/(?:忽然|突然|猛地|毫无征兆地?)(?:改口|变卦|反悔|改变主意)/u.test(line)) continue;
        if (/看到|看见|听见|听到|瞥见|读到|发现|因为|接到|收到|得知|注意到|目光落|递来|亮出|响起/u.test(lines.slice(Math.max(0,i-2),i+1).join(''))) continue;
        return found('“'+line.slice(0,60)+'”附近没写清是什么促使角色改变主意');
      }
      return miss;
    }),
  pilot('K07','对白重复画面','编剧',['episode'],[2],'packages/production/scene-batch.js#DIALOGUE',
    '动作描述紧接着被台词逐字重复',/锁定.{0,4}(?:对白|台词)|锁词|原话不改|逐字保留|反讽|强调|无障碍|保留原话/u,
    '原话锁定、反讽、强调或无障碍解说', [['只试读表达态度的部分','可能丢掉人物语气'],['保留原话，试着改变重音','节奏仍会稍慢']],
    '盲听两版，核对事实和人物态度是否都能听懂', ({script}) => {
      const lines = scriptLines(script);
      for (let i=1;i<lines.length;i++) {
        const fact = lines[i-1].match(/^(?:△|▲|画面[：:])\s*(.+)$/u)?.[1];
        const dialogue = lines[i].match(DIALOGUE);
        if (!fact || !dialogue || /反讽|强调|嘲讽|旁白|锁定|无障碍|[?？]/u.test(lines[i])) continue;
        if (normDialogue(fact).length >= 4 && normDialogue(fact) === normDialogue(dialogue[2]))
          return found('画面“'+fact.slice(0,50)+'”紧接着被'+dialogue[1]+'重复说出');
      }
      return miss;
    }),
  pilot('K11','交接动作','分镜',['storyboard','shot_prompt'],[5,6],'packages/production/stage-kits.js',
    '相邻同场分镜里同一道具换了持有人',/隐藏.{0,8}(?:交接|偷换|换票)|故意省略|暗中调包|不拍交接/u,
    '刻意隐去偷换过程', [['原片有交接时多留几帧手部动作','反应稍晚出现'],['保留切点，延续道具声','交接细节可能不清楚']],
    '盲问谁把什么给了谁', ({shots}) => adjacent(shots,(a,b)=>{
      if (/递|交给|接过|接住|抢|取走|拿走|偷换|调包|闪回|梦境|跳时/u.test(a+b)) return;
      const held = t => t.match(/(车票|票根|票|信封|钥匙|手机|戒指|合同|手枪|钱包)(?:还|已|已经)?在([\p{Script=Han}]{1,6}?)手(?:中|里)/u);
      const x = held(a), y = held(b);
      if (x && y && x[1]===y[1] && x[2]!==y[2]) return '的'+x[1]+'从'+x[2]+'换到'+y[2]+'手中，未写出交接';
    })),
  pilot('K17','同场光向','分镜',['storyboard','shot_prompt'],[8],'packages/production/stage-kits.js',
    '同场相邻分镜的窗光方向相反',/关灯|开灯|时间变化|风格化|闪光|故意跳光|闪电/u,
    '时间、灯光或表现方式有意变化', [['按场内窗位对照两镜受光面','需要回看两镜'],['保留光变并交代新光源','会分散对表演的注意']],
    '看片时用场内窗位核对，机位翻转本身不算穿帮', ({shots}) => adjacent(shots,(a,b)=>{
      if (/开灯|关灯|闪光|闪电|天亮|入夜|转场|机位翻转|反打|换轴/u.test(a+b)) return;
      const side = t => t.match(/(?:窗光|阳光|主光)(?:从|来自|由)(左|右)(?:侧|边|窗)/u)?.[1];
      if (side(a) && side(b) && side(a)!==side(b)) return '的光向描述换边，可能只是机位变化';
    })),
  pilot('K23','环境声接缝','剪辑',['edit','review'],[11],'apps/service/delivery.js#analyzeAudioSeams',
    '同一空间的切点伴随静音或声源切换',/刻意静默|故意静音|主观听觉|换空间|刻意断声|有意静音/u,
    '主观听觉、换场或有意静默', [['延续已有房间声','可能削弱静默的力量'],['保留硬切并对比盲听','底噪变化可能引人注意']],
    '盲听切点前后，记录能否察觉非剧情断点', ({seams})=>{
      const s = seams.find(x => x.sameSpace && Number.isFinite(x.at) && x.fromSeq!==x.toSeq && x.reason);
      return s ? found(s.at+' 秒处同场声源变化，请听接缝确认底噪是否中断',[{seq:s.toSeq,at:s.at,quote:s.reason}]) : miss;
    }),
  pilot('K27','关键动作与出点','剪辑',['edit','review'],[12,13],'apps/service/edit-trace.js#outputPlan',
    '原片中标记的动作跨过了本版出点',/画外暗示|画外处理|留在画外|故意切走|不露交接/u,
    '动作有意留在画外', [['先试延后出点直到动作结束','下一镜反应会推迟'],['保留出点，核对相邻镜是否补全动作','观众可能需要自己推断']],
    '复看导出片与相邻镜，盲问动作是否完成', ({cuts})=>{
      const c = cuts.find(x => action.test(x.text) && Number.isFinite(x.at) && x.start<x.out && x.out<x.end && !x.continued);
      return c ? found('原片标注“'+c.text.slice(0,50)+'”跨过本版 '+c.at+' 秒切点，请看片确认是否漏动作',
        [{seq:c.seq,at:c.at,quote:c.text.slice(0,80),sourceOut:c.out}]) : miss;
    })
];
