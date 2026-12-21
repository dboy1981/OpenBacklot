import { DELIVERY_PROFILES } from '../production/delivery-profiles.js';

export function craftRules({ width, height, deliveryProfile, captions = false, respectSafeArea = true }) {
  const profile = deliveryProfile && Object.hasOwn(DELIVERY_PROFILES, deliveryProfile)
    ? DELIVERY_PROFILES[deliveryProfile] : null;
  const safeArea = profile?.safeArea ?? {
    top: .08, left: .08, right: .08, bottom: captions && height > width ? .20 : .08
  };
  return {
    minFontPx: Math.ceil(Math.min(width, height) * .022),
    maxCps: profile?.subtitles.maxCps ?? 14, targetCps: 14,
    maxStaticSec: 3, maxBlankSec: .5, mobileWidth: 360,
    safeArea: respectSafeArea ? { ...safeArea } : null
  };
}

const round = n => Math.round(n * 1000) / 1000;

export function temporalWarnings(samples, rules, { duration, still, transparent, template }) {
  const warnings = [];
  const add = (code, start, end, message, fix, extra = {}) => warnings.push({
    code, severity: 'info', start, end, location: '画面', message, fix,
    keep: '保留原有时长、音画同步和作者指定的留白', ...extra
  });
  if (!transparent && samples[0]?.at === 0 && samples[0].blank) {
    const first = samples.find(s => !s.blank);
    // Built-in entrances intentionally fade in. A sustained blank is still a defect.
    if (template === 'custom_html' || !first || first.at > .5) {
      add('M04', 0, first?.at ?? (still ? 0 : duration),
        still ? '首帧为纯色，请复查淡入' : first ? '首帧为空，随后渐显' : '持续空白，请检查渲染',
        '检查封面取帧，必要时预置标题或缩短淡入');
    }
  }
  if (still) return warnings;
  const active = new Map();
  let blankSince = null, staticSince = 0;
  for (let i = 0; i <= samples.length; i++) {
    const s = samples[i], at = s?.at ?? duration;
    const current = new Map((s?.nodes ?? []).map(n => [n.target, n.text]));
    for (const [target, cue] of active) {
      if (current.get(target) === cue.text) continue;
      active.delete(target);
      const chars = Array.from(cue.text.replace(/\s/g, '')).length;
      const span = round(at - cue.start);
      // A rolling counter is a single visual event, not a sequence of captions.
      if (!span || chars <= span * rules.targetCps || /^[\d.,%+–−-]+$/.test(cue.text)) continue;
      const recommendedDuration = Math.ceil(chars / rules.targetCps * 10) / 10;
      const proposed = round(duration + recommendedDuration - span);
      const limit = Math.floor(span * rules.targetCps);
      add('M02', cue.start, at, `${chars} 字仅显示 ${span} 秒`,
        `建议保留 ${recommendedDuration} 秒或精简到 ${limit} 字`, {
          location: target, severity: chars > span * rules.maxCps ? 'warn' : 'info',
          recommendedDuration, maxChars: limit,
          ...(at === duration && proposed <= 30 && { suggestedPatch: { duration: proposed } })
        });
    }
    for (const [target, text] of current) if (!active.has(target)) active.set(target, { text, start: at });
    if (transparent) continue;
    if (s?.blank) blankSince ??= at;
    else if (blankSince != null) {
      if (blankSince > 0 && at - blankSince >= rules.maxBlankSec)
        add('M05', blankSince, at, '连续空帧或纯色', '检查场景衔接和元素入场时间', { severity: 'warn' });
      blankSince = null;
    }
    if (!s || s.changed) {
      if (at - staticSince >= rules.maxStaticSec && !samples[i - 1]?.blank)
        add('M03', staticSince, at, '画面持续静止', '确认是否刻意停留，必要时微推或缩短');
      staticSince = at;
    }
  }
  return warnings;
}
