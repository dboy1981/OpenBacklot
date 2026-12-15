// Apply a different editorial preference to the same measured cut. Missing
// evidence is never a product sighting, a speech cue or an emotional reaction.
import {ProjectError} from '../../packages/project/index.js';

const goals={
  balanced:{label:'均衡',speech:15,pair:10,short:2},
  suspense:{label:'悬疑',speech:15,pair:3,short:2},
  emotion:{label:'情感',speech:15,pair:20,short:4},
  ad:{label:'广告',speech:12,pair:5,short:1},
  talk:{label:'口播',speech:35,pair:6,short:2}
};
export function goalRule(goal='balanced'){
  if(typeof goal!=='string'||!Object.hasOwn(goals,goal))throw new ProjectError('INVALID','创作目标请选择均衡、悬疑、情感、广告或口播');
  return goals[goal];
}

export function hasProduct(v){
  const text=[v.text,...v.tags].join(' ');
  return /产品|商品|包装特写|品牌标志|商标|\b(?:product|logo)\b/i.test(text)&&
    !/(?:没有|无|未见|看不到|看不清|非|不是).{0,6}(?:产品|商品|包装|品牌|商标|logo)|(?:产品|商品|包装|品牌|商标|logo).{0,4}(?:不可见|看不清|被遮挡)/i.test(text);
}

export function goalEvidence(goal,story){
  const {steps,metrics:m}=story;
  const first=steps[0];
  switch(goal){
    case 'suspense':
      return {available:steps.some(v=>['提问','反应'].includes(v.role)),fit:['提问','反应'].includes(first.role),
        weight:16,criterion:'问句或反应开场',missing:'没有可用的问句或反应标注'};
    case 'emotion':
      return {available:m.pairs>0,fit:m.linked===m.pairs,weight:0,criterion:'保留动作与反应的顺序',missing:'没有相邻的动作或问句与人物反应'};
    case 'ad':
      return {available:steps.some(v=>v.product===true),fit:first.product===true,weight:22,
        criterion:'产品画面开场',missing:'没有明确的产品画面标注'};
    case 'talk':
      return {available:m.totalLines>0&&m.lines>0,fit:first.spoken??['对白','提问'].includes(first.role),
        weight:12,criterion:'完整语句开场',missing:'缺少可核对的带时间文稿'};
    default:return {available:true,fit:true,weight:0};
  }
}
