// Use observable actions and timed speech. Silence alone cannot tell us
// whether a person is reacting, or what they feel.
const reaction=/抬眼|抬眸|垂眼|垂眸|移开视线|目光转向|回头|回望|对视|愣住|怔住|皱眉|眼眶泛红|落泪|流泪|含泪|哽咽|咬唇|微笑|笑容消失|低下头|点头|摇头|深吸一口气|反应镜头/g;
function hasEmptyView(v){
  const label=[v.text,...v.tags].join(' ');
  return /空镜|无人(?:出镜|入镜|出现)|无人物|空白画面|黑场/.test(label)&&
    !/(?:没有|非|并非|不是|未见|看不出|不属于).{0,3}(?:空镜|空白画面|黑场)|有人(?:出镜|入镜|出现)/.test(label);
}
const question=/[？?]|(?:吗|么|呢)[。！!…」”\s]*$/;
export const isQuestion=text=>question.test(text);
export function reactionOf(v){
  const label=[v.text,...v.tags].join(' ');
  for(const m of label.matchAll(reaction)){
    if(!/(?:没有|并未|未见|未|不|无|看不出|没有明显的?)\s*$/.test(label.slice(0,m.index)))return m[0];
  }
}
export function priorLine(cues,v){
  return cues.findLast(q=>v.from>=q.end-.15&&v.from<=q.end+.85);
}

// Work on the timeline *after* moving the opener and removing duplicates.
// Keep a whole detected pause when it contains a reaction. Splitting it
// either side of a face tends to produce tiny jumps in the performance.
export function paceEvidence(cuts,cues,visual,selective){
  const reactions=visual.map(v=>({v,action:reactionOf(v)})).filter(r=>r.action);
  const tails=cues.filter(q=>isQuestion(q.text)||/(?:…|\.{3})[”」\s]*$/.test(q.text));
  const quiet=selective?visual.filter(hasEmptyView):[];
  const safe=[],examples=[];
  let protectedCount=0,unknown=0;
  for(const r of cuts){
    const hit=reactions.find(({v})=>v.from<r.end+.12&&v.to>r.start-.12);
    const tail=tails.find(q=>q.end<=r.start+.12&&r.start-q.end<=.7);
    if(hit||tail){
      protectedCount++;
      if(examples.length<3)examples.push({from:r.start,to:r.end,
        reason:hit?'画面有'+hit.action:(isQuestion(tail.text)?'问句后留白':'话音未落')+'「'+tail.text.slice(0,24)+'」'});
    }else if(selective&&!quiet.some(v=>v.from<=r.start&&v.to>=r.end)){
      unknown++;
    }else safe.push(r);
  }
  return {safe,beats:{protectedCount,unknown,examples}};
}
