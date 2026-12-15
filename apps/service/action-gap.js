// A failed review is the only authority for a missing beat. Use the bound
// storyboard for the desired action, never the reviewer's free-form note.
const missing = /(?:缺少|遗漏|漏掉|漏拍|缺失|没有完成|未完成|未见|没有|未能|未)(?:了)?(?:分镜要求的)?/u;
const release = /松开手|松手|手指松开|指尖松开|松开手指/u;
const negative = /不要|不可|不应|不能|不许|未曾|不曾|没有|未|不|别|禁止|无需|避免|并非/u;
const compact = text => text.replace(/\s+/gu,' ').trim();

export function actionGap(shot, review) {
  const check = review?.checks?.action;
  if (review?.outcome !== 'fail' || check?.conclusion !== 'fail' ||
      typeof check.evidence !== 'string' || typeof shot?.action !== 'string') return null;
  const evidence = compact(check.evidence);
  // Do not treat "没有缺少" or "未见异常" as a defect. Require the target
  // itself after an omission marker and an affirmative beat on the board.
  const omissions = evidence.split(/[，。；,;！？]/u).flatMap(part => {
    if (/并未缺|没有缺|不缺|并非|不是|无法确认|不确定|未见异常|失败|问题|错误|并未漏|没有漏/u.test(part)) return [];
    const marker = missing.exec(part);
    return marker ? [part.slice(marker.index + marker[0].length).replace(/^[“「『【]/u,'')] : [];
  });
  if (!omissions.length) return null;
  const beats = compact(shot.action).split(/[，。；,;！？]/u).map(s=>s.trim()).filter(Boolean);
  const hits = beats.filter(beat => !negative.test(beat) && beat.length >= 2 && beat.length <= 64 &&
    omissions.some(s => s.startsWith(beat) || (release.test(beat) && s.search(release) === 0 && !negative.test(s))));
  if (hits.length !== 1 || omissions.length !== 1) return null;
  const beat = hits[0];
  const hand = release.test(beat);
  const withdraw = hand && /(?:松开手|松手|手指松开|指尖松开)(?:指)?(?:并|后|再|，)?收回/u.test(shot.action + '。' + (shot.video_prompt || ''));
  const target = hand ? '手指完全松开，指尖与接触物之间出现清晰空隙' + (withdraw ? '，手随后收回' : '')
    : '完整呈现“' + beat + '”从开始到完成的过程';
  return { beat, target, evidence:Array.from(evidence).slice(-180).join('') };
}

export function gapMessage(gap) {
  return '补足“' + gap.beat + '”。' + gap.target + '。裁切无法补出缺失动作。先核对可复用片段，补拍须有授权。';
}

// Range annotations are search hints, not proof that a beat is usable.
// Reject ambiguous or prospective wording, even when the literal verb matches.
export function mentionsCompletedBeat(gap, text) {
  if (!gap?.beat || typeof text !== 'string') return false;
  const s = compact(text.normalize('NFKC'));
  if (!s || /未|没|不|无|缺|漏|失败|仍压|还压|前一刻|之前|准备|即将|将要|尚待|尝试|疑似|似乎|可能|希望|应该|需要|建议|要求|模糊|看似|打算|尚在|想要|[?？]/u.test(s)) return false;
  if (release.test(gap.beat)) {
    return /松开(?:了)?手(?:指)?|松手|(?:手指|指尖|右手|左手)松开|(?:手指|指尖)(?:已|完全)?离开/u.test(s) &&
      !/(?:松手|松开手|手指松开|指尖松开)前/u.test(s);
  }
  return s.includes(gap.beat) && !s.includes(gap.beat+'前');
}
