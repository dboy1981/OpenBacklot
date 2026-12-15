// 用用户已经做过的采纳与退回校准审片：哪几项我判不过而用户照样采纳（偏严），哪些我判过了而用户退回（偏松）。
// 纯计算，调用方传入读好的记录：每条是一版素材上“我最后一次有结论的审片”和“用户之后的表态”。
//   rows: [{ outcome: 'pass'|'fail', verdict: 'accepted'|'rejected', checks: {项: {conclusion}}, note }]
// 结论只用来决定“先问用户还是直接重拍”，不改任何一版的审片结论。

export const OVERRULED_MIN = 2;   // 同一项至少被用户推翻这么多次，才认为这一项判得偏严
const ITEM_LABEL = { visual: '画面', action: '动作', continuity: '跨镜接戏', pacing: '节奏', sound: '声音' };
const failedItems = checks => Object.entries(checks ?? {}).filter(([, c]) => c?.conclusion === 'fail').map(([item]) => item);

export const TASTE_THEMES = Object.freeze([
  { key: 'lighting_tone', label: '光影色调', pattern: /太暗|偏暗|黑|过曝|太亮|偏黄|偏冷|偏暖|色调|灰蒙|对比度|打光|反光/u, advice: '优先保持画面明暗层次清晰与主体面部补光，避免偏暗或色偏' },
  { key: 'camera_pacing', label: '运镜节奏', pattern: /太快|太慢|太急|拖沓|晃动|太晃|切太快|停太久|推镜|拉镜|运镜|节奏/u, advice: '控制镜头运动平稳与镜长节奏，避免无效晃动或过急切换' },
  { key: 'character_consistency', label: '角色一致', pattern: /变脸|不像|换了人|穿帮|衣服变|服装|发型|脸崩|五官|像路人/u, advice: '严格锁定角色定妆照的脸型、发型与服饰特征，防止跨镜漂移' },
  { key: 'acting_expression', label: '表演神态', pattern: /僵硬|站桩|表情|神态|眼神|动作太假|夸张|不自然|演得|呆板/u, advice: '强化具体微表情与受力动作细节，避免僵硬站桩或过度浮夸' },
  { key: 'framing_composition', label: '构图景别', pattern: /太远|太近|裁头|出画|遮挡|构图|居中|太满|留白|景别/u, advice: '注意主体在 9:16/目标画幅中的安全构图与景别层次，避免裁头或遮挡' },
  { key: 'audio_lipsync', label: '口型与配音', pattern: /口型|对不上|声音|杂音|静音|太吵|语速|配音|念白|语气|声画/u, advice: '重点核查台词口型同步、语气情绪与人声清晰度，减少音轨底噪跳变' }
]);

export function extractImplicitTastes(notes = [], { minCount = 1, maxItems = 4 } = {}) {
  const buckets = new Map();
  for (const raw of notes ?? []) {
    const text = String(raw || '').trim();
    if (!text) continue;
    for (const theme of TASTE_THEMES) {
      if (!theme.pattern.test(text)) continue;
      let cur = buckets.get(theme.key);
      if (!cur) {
        cur = { key: theme.key, label: theme.label, advice: theme.advice, count: 0, examples: [] };
        buckets.set(theme.key, cur);
      }
      cur.count += 1;
      if (cur.examples.length < 2 && !cur.examples.includes(text.slice(0, 80))) {
        cur.examples.push(text.slice(0, 80));
      }
    }
  }
  return [...buckets.values()]
    .filter(item => item.count >= minCount)
    .sort((a, b) => b.count - a.count)
    .slice(0, maxItems);
}

export function calibrate(rows = []) {
  const items = {};
  const bump = (item, key) => { (items[item] ??= { overruled: 0, upheld: 0 })[key]++; };
  let agreed = 0, strict = 0, lenient = 0;
  const lenientNotes = [];
  const allRejectNotes = [];
  for (const row of rows) {
    const self = row.outcome === 'pass', user = row.verdict === 'accepted';
    if (!user && row.note?.trim()) allRejectNotes.push(row.note.trim().slice(0, 200));
    if (self === user) agreed++;
    else if (user) strict++;
    else { lenient++; if (row.note?.trim()) lenientNotes.push(row.note.trim().slice(0, 200)); }
    if (!self) for (const item of failedItems(row.checks)) bump(item, user ? 'overruled' : 'upheld');
  }
  const lenientItems = Object.entries(items).filter(([, n]) => n.overruled >= OVERRULED_MIN && n.overruled > n.upheld).map(([item]) => item);
  const strictThemes = extractImplicitTastes(allRejectNotes, { minCount: 1, maxItems: 4 });
  const implicitPreferences = strictThemes.map(t => `${t.label}（历史提及 ${t.count} 次）：${t.advice}`);
  const label = list => list.map(item => ITEM_LABEL[item] ?? item).join('、');
  const parts = [];
  if (strict) parts.push(`你判不过而用户采纳了 ${strict} 版` + (lenientItems.length ? `，其中「${label(lenientItems)}」反复被推翻` : ''));
  if (lenient) parts.push(`你判通过而用户退回了 ${lenient} 版` + (lenientNotes.length ? `（最近一次意见：${lenientNotes.at(-1)}）` : ''));
  return {
    pairs: rows.length, agreed, strict, lenient, items, lenientItems, lenientNotes: lenientNotes.slice(-3),
    strictThemes, implicitPreferences,
    summary: !rows.length ? null
      : parts.length ? `${rows.length} 版里一致 ${agreed} 版：${parts.join('；')}。` +
        (lenientItems.length ? `只在「${label(lenientItems)}」上不过的版本先送审请用户定夺，不要直接重拍。` : '') +
        (lenient ? '用户退回过的那类问题要重点核对。' : '')
      : `${rows.length} 版判断与用户一致。`
  };
}

// 这一版只栽在“用户反复不认”的项上：重拍之前先让用户看一眼。
export function shouldAskUser(calibration, checks) {
  const failed = failedItems(checks);
  if (!failed.length || !calibration?.lenientItems?.length) return null;
  if (!failed.every(item => calibration.lenientItems.includes(item))) return null;
  return { items: failed, labels: failed.map(item => ITEM_LABEL[item] ?? item),
    overruled: Math.min(...failed.map(item => calibration.items[item].overruled)) };
}
