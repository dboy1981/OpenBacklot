// Use actions visible on camera. Dialogue, recollections and explicit off-screen people
// are not evidence that a performer needs to appear in the current frame.
const contact = /(?:抓|握|扣|攥|拉|扶|托|抱|搀|牵|踩|压|抵|拽|按)(?:住|着|紧|起|在|向)|松开|握点|接触点/;
function visibleClauses(shot) {
  return [shot.action, shot.video_prompt, shot.image_prompt].filter(Boolean).join('。')
    .replace(/\{[^{}]*\}|“[^”]*”|「[^」]*」|"[^"]*"/g, '').split(/[。！？，；、\n]/)
    .filter(s => !/画外音|回忆起|想象中|没有抓|未能抓|并未|无需入画|不入画|画外传来/.test(s));
}

function contactPlan(shot) {
  const clauses = visibleClauses(shot).filter(s => contact.test(s));
  const text = clauses.join('。');
  const parents = /(?:抓|握|扣|攥|拉|扶|抱|搀|牵|托)[住着紧]?[^。]{0,6}父母/.test(text)
    || /(?:抓|握|扣|拉|牵)[住着紧]?[^。]{0,5}(?:父亲|父腕)/.test(text) && /(?:抓|握|扣|拉|牵)[住着紧]?[^。]{0,5}(?:母亲|母腕)/.test(text);
  return {clauses, parents, risky: parents || clauses.length > 0 && (shot.characters?.length >= 2 || /手腕|脚踝|腰带|握点/.test(text))};
}

export function castContinuityIssues(shot, assets) {
  const cast = new Set(shot.characters || []);
  const {clauses, parents} = contactPlan(shot);
  const issues = [];
  if (parents && cast.size < 3) issues.push('画面要求一人同时拉住父母两人，当前出镜名单不足三人。请把两个握点各自对应到角色。');
  const required = new Set();
  for (const frame of [shot.continuity_state?.before, shot.continuity_state?.after]) {
    for (const actor of frame?.characters || []) required.add(actor.name);
  }
  const names = assets.filter(a => a.type === 'character').map(a => a.name).filter(Boolean).sort((a,b) => b.length-a.length);
  for (let clause of clauses) {
    for (const name of names) {
      if (!clause.includes(name)) continue;
      required.add(name);
      clause = clause.replaceAll(name, '□');
    }
  }
  for (const name of required) if (!cast.has(name)) issues.push('动作或首尾状态中出现「'+name+'」，出镜名单缺少该角色。');
  return issues;
}

export function cutRequirements(shot, previous) {
  const now = contactPlan(shot);
  const timeJump = /闪回|回到现实|次日|翌日|数日后|换装后/.test([shot.action, shot.image_prompt].join(' '));
  const sameScene = !timeJump && previous && shot.scene && shot.scene === previous.scene &&
    !(shot.continuity_state?.timeline && previous.continuity_state?.timeline && shot.continuity_state.timeline !== previous.continuity_state.timeline);
  const prior = sameScene && contactPlan(previous);
  if (!now.risky && !prior?.risky) return null;
  return {
    comparePrevious: Boolean(sameScene),
    items: {
      ...(/(?:腰带|皮带)/.test(now.clauses.join(' ')) ? {belt:'腰带由谁抓住，何时松开'} : {}),
      ...(visibleClauses(shot).some(s=>/脚踝|踝部/.test(s) && /鞋|靴|踩|落在/.test(s)) ? {ankle:'脚或鞋实际落在哪里，能否辨认脚踝接触点'} : {}),
      ...(sameScene ? {cut:'上一镜末帧到本镜首帧的位置与景别变化'} : {}),
      ...(now.parents || prior?.parents ? {father:'父亲的位置与握点', mother:'母亲的位置与握点'} : {contact:'动作参与者和可见接触部位'}),
    },
    instruction: (sameScene ? '对照上一镜实际末帧和本镜首帧，说明人物位置、景别和动作如何接上。' : '核对本镜实际首尾画面。') +
      (now.parents || prior?.parents ? '分别指出父亲和母亲的位置、各自连接哪只手，若已松手或出画，指出发生的时刻。' : '说明谁接触谁、接触部位，以及何时松开或出画。') +
      '画面看不清时保留待审或退回。',
  };
}
