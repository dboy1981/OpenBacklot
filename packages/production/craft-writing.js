import { DIALOGUE, normDialogue } from './scene-batch.js';
import { pilot, miss, found, scriptLines } from './craft-pilot-kit.js';

const episode = 'apps/service/content.js';
const lines = text => scriptLines(text).filter(t => !/^(?:第[一二三四五六七八九十百0-9]+集(?:[：:\s]|$)|【场景[^】]*】|【[^】]*】$|本集完|未完待续)/u.test(t));
const last = text => lines(text).at(-1) ?? '';
const question = text => {
  const end = last(text);
  if (!/[?？][”」]?$/.test(end)) return '';
  return normDialogue(DIALOGUE.exec(end)?.[2] ?? end);
};
const jump = /单元剧|跳时|时间跳跃|多年后|数年后|回忆篇|平行时空/u;
export const writingPilots = [
  pilot('K05','上集承诺','编剧',['episode'],[3],episode,
    '上集结尾提出选择，本集开头又在介绍背景',jump,'独立单元或有意跳时',
    [['从选择后的第一个动作接起','新观众可能缺少背景'],['先展示选择的后果再补背景','会提前交代选择结果']],
    '连看两集交界，询问观众刚才的选择造成了什么变化',({script,previousEpisodes=[]})=>{
      const prev = previousEpisodes.at(-1);
      if (!prev) return miss;
      const end = last(prev.text), start = lines(script)[0] ?? '';
      if (!question(prev.text) || !/要不要|选谁|选哪|选我|还是|答不答应|去不去|走不走/u.test(end) ||
          !/^(?:△\s*)?(?:旁白[：:]\s*)?(?:前情回顾|上集回顾|故事发生在|故事要从|先介绍一下)/u.test(start) || jump.test(start)) return miss;
      return found('第 '+prev.episode+' 集停在“'+end.slice(-48)+'”，本集从“'+start.slice(0,40)+'”开始，核对是否需要先接住这个选择');
    }),
  pilot('K06','当集兑现','编剧',['episode'],[1,3],episode,
    '相邻三集以同一个问题收尾，且未标明阶段性结果',/刻意循环|有意重复|循环停滞|时间循环|重复设问/u,'刻意表现停滞或循环',
    [['保留问题，让人物先为追问付出一个代价','会占用下一场的时间'],['延后答案，突出本集已排除的可能','会缩小后续悬念范围']],
    '分别问三集结束时人物知道了什么，有进展就保留原稿',({script,previousEpisodes=[]})=>{
      const [a,b] = previousEpisodes;
      const q = question(script);
      if (!a || !b || b.episode !== a.episode+1 || q.length<5 || question(a.text)!==q || question(b.text)!==q ||
          /已查明|终于查清|排除了|为此失去|代价是|时间循环/u.test(script)) return miss;
      return found('从第 '+a.episode+' 集到本集，三次收尾都在问“'+q.slice(0,48)+'”，核对本集给出了哪一步进展');
    }),
  pilot('K08','角色知情范围','编剧',['episode'],[1,2],'packages/production/scene-batch.js',
    '仅观众可见的原句随后被角色直接说出',/全知|旁白|诈问|故意试探|预知能力/u,'旁白、全知视角、明确的诈问或已交代获知途径',
    [['补一个角色获得线索的可见动作','会提前交代信息来源'],['改成试探并等对方反应','会减弱人物的笃定感']],
    '沿时间顺序回看，指出说话人第一次可能获知线索的位置',({script})=>{
      const rows = scriptLines(script);
      let clue;
      for (const row of rows) {
        const marker = /(?:仅观众可见|只有观众(?:看见|看到|知道))[：:，\s“「]*(.{3,60}?)[”」。]*$/u.exec(row);
        if (marker) { clue = normDialogue(marker[1]); continue; }
        if (!clue || clue.length<3) continue;
        if (/得知|看见|发现|读到|听到|听见|告诉|转告|获悉|看到了|全知/u.test(row)) { clue = null; continue; }
        const talk = DIALOGUE.exec(row);
        if (talk && !/旁白|画外音|独白|诈问|试探|猜测|[?？]/u.test(row) && normDialogue(talk[2]).includes(clue))
          return found(talk[1]+'说出了标为仅观众可见的“'+clue.slice(0,36)+'”，请核对知情途径');
      }
      return miss;
    })
];
