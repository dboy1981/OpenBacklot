// Browser functions run in a separate CDP world. Only numeric CSS overrides and
// structural selectors made here are installed on the renderer pages.
import { craftRules, temporalWarnings } from './craft-rules.js';

function inspectLayout(rules) {
  const w = innerWidth, h = innerHeight, area = rules.safeArea;
  const nodes = [], seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const selector = el => {
    const parts = [];
    while (el && el !== document.body) {
      parts.unshift('>:nth-child(' + (Array.prototype.indexOf.call(el.parentElement.children, el) + 1) + ')');
      el = el.parentElement;
    }
    return 'body' + parts.join('');
  };
  while (walker.nextNode() && nodes.length < 128) {
    const el = walker.currentNode.parentElement;
    if (seen.has(el) || !walker.currentNode.textContent.trim() ||
        el.closest('script,style,noscript,svg,[data-ob-ignore-craft]')) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible' || /material (icons|symbols)|font ?awesome|iconfont/i.test(cs.fontFamily)) continue;
    let opacity = 1;
    for (let p = el; p; p = p.parentElement) opacity *= +getComputedStyle(p).opacity;
    if (opacity <= .05) continue;
    const textNodes = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim());
    const rects = textNodes.flatMap(n => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return [...range.getClientRects()].filter(r => r.width && r.height);
    });
    if (!rects.length) continue;
    const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top));
    const right = Math.max(...rects.map(r => r.right)), bottom = Math.max(...rects.map(r => r.bottom));
    const font = parseFloat(cs.fontSize);
    const codes = [];
    let available = w, clipped = false;
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const style = getComputedStyle(p), box = p.getBoundingClientRect();
      if (p.clientWidth && (p.scrollWidth > p.clientWidth + 2 ||
          (style.overflowX !== 'visible' && (left < box.left - 2 || right > box.right + 2)))) {
        clipped = true;
        available = Math.min(available, p.clientWidth);
      }
      if (p.clientHeight && style.overflowY !== 'visible' &&
          (p.scrollHeight > p.clientHeight + 2 || top < box.top - 2 || bottom > box.bottom + 2)) clipped = true;
    }
    if (clipped || left < -1 || top < -1 || right > w + 1 || bottom > h + 1) codes.push('M00');
    if (font < rules.minFontPx) codes.push('M01');
    const dx = area ? Math.ceil(Math.max(0, w * area.left - left)) - Math.ceil(Math.max(0, right - w * (1 - area.right))) : 0;
    const dy = area ? Math.ceil(Math.max(0, h * area.top - top)) - Math.ceil(Math.max(0, bottom - h * (1 - area.bottom))) : 0;
    if (area && (left < w * area.left - 1 || right > w * (1-area.right) + 1 ||
        top < h * area.top - 1 || bottom > h * (1-area.bottom) + 1)) codes.push('M06');
    nodes.push({ target: selector(el), text: textNodes.map(n => n.textContent).join('').trim().slice(0, 500),
      left, top, right, bottom, available, dx, dy, font, codes,
      leaf: el !== document.body && !el.children.length,
      movable: left < w && right > 0 && top < h && bottom > 0 && cs.translate === 'none' && cs.display !== 'inline' });
  }
  const root = document.documentElement, body = document.body;
  return { nodes, overflowX: Math.max(root.scrollWidth,body.scrollWidth) > w + 2,
    overflowY: Math.max(root.scrollHeight,body.scrollHeight) > h + 2 };
}

function setStyles(styles) {
  const tag = globalThis.obCraftStyle ??= document.createElement('style');
  tag.dataset.obAutofix = '';
  tag.textContent = styles.join('\n');
  if (!tag.isConnected) document.head.append(tag);
}

// Decode only Chrome's own small screenshots. Canvas/SVG and DOM are measured together.
async function thumbnail(base64) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const width = Math.min(160, image.width);
  const height = Math.max(1, Math.round(image.height * width / image.width));
  const ctx = new OffscreenCanvas(width, height).getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, width, height);
  image.close();
  // Measure variance before shrinking again. Tiny but visible type can disappear
  // completely when sampled on a sparse grid.
  const data = ctx.getImageData(0, 0, width, height).data;
  const grid = new Uint8Array(64 * 48);
  const color = [0, 0, 0];
  const count = width * height;
  let sum = 0, squares = 0, visible = 0, min = 255, max = 0;
  for (let i = 0; i < data.length; i += 4) {
    const v = Math.round((data[i] * .299 + data[i+1] * .587 + data[i+2] * .114) * data[i+3] / 255);
    min = Math.min(v, min); max = Math.max(v, max);
    const x = (i / 4) % width, y = Math.floor(i / 4 / width);
    const cell = Math.floor(y * 48 / height) * 64 + Math.floor(x * 64 / width);
    grid[cell] = Math.max(grid[cell], v);
    color[0] += data[i]; color[1] += data[i+1]; color[2] += data[i+2];
    sum += v;
    squares += v * v;
    if (data[i+3] > 12) visible++;
  }
  return { gray: [...grid, ...color.map(c => c / count)],
    blank: visible < 4 || (max - min < 12 && squares / count - (sum / count) ** 2 < 1) };
}

// Join the three preview tiles in Chrome. No video encoder or external
// executable is needed for a visual-only preflight.
async function previewStrip(frames) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  for (const [i, base64] of frames.entries()) {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    if (i === 0) {
      canvas.width = image.width * frames.length;
      canvas.height = image.height;
    }
    ctx.drawImage(image, i * image.width, 0);
    image.close();
  }
  return canvas.toDataURL('image/png').split(',')[1];
}

const expression = (fn, value) => '(' + fn.toString() + ')(' + JSON.stringify(value) + ')';
export const installMotionStyles = (page, styles) => page.inspect(expression(setStyles, styles));

function overlaps(a, b) {
  return Math.max(0, Math.min(a.right,b.right) - Math.max(a.left,b.left)) *
    Math.max(0, Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top));
}

function regression(before, after) {
  if (after.overflowX && !before.overflowX || after.overflowY && !before.overflowY ||
      before.nodes.length !== after.nodes.length) return true;
  return after.nodes.some((n, i) => {
    const old = before.nodes[i];
    return n.target !== old.target || n.text !== old.text || n.codes.some(c => !old.codes.includes(c)) ||
      after.nodes.slice(0, i).some((other, j) => overlaps(n, other) > overlaps(old, before.nodes[j]) + 1);
  });
}

function propose(code, nodes, rules) {
  const n = nodes[0];
  if (!nodes.every(x => x.leaf && x.text === n.text)) return;
  if (code === 'M06') {
    if (!nodes.every(x => x.movable)) return;
    const maxOffset = axis => nodes.reduce((v, x) => Math.abs(v) >= Math.abs(x[axis]) ? v : x[axis], 0);
    return 'translate:' + maxOffset('dx') + 'px ' + maxOffset('dy') + 'px!important';
  }
  if (nodes.some(x => x.font !== n.font)) return;
  if (code === 'M01') return 'font-size:' + rules.minFontPx + 'px!important';
  const ratio = Math.min(1, ...nodes.map(x => x.available / (x.right - x.left)));
  return 'font-size:' + Math.max(rules.minFontPx, Math.floor(n.font * ratio)) +
    'px!important;overflow-wrap:anywhere!important;white-space:normal!important';
}

const problems = {
  M00: ['文字或容器超出画面', '缩短文案或调整容器和换行'],
  M01: ['字号低于可读下限', '增大字号并留足空间'],
  M06: ['文字超出安全区', '将文字移入安全区或调整布局']
};

export async function inspectMotion(page, options) {
  const { frameAt, spec, format, stepAt, signal, transparent, preview, sourceRanges } = options;
  const duration = sourceRanges?.length
    ? Math.round(sourceRanges.reduce((sum, r) => sum + r.end - r.start, 0) * 1000) / 1000
    : options.duration;
  const rules = craftRules({ ...spec, ...format });
  const still = frameAt != null;
  const times = still ? [frameAt] : Array.from({ length: Math.ceil(duration * 4) }, (_, i) => i / 4);
  const keys = new Set(preview ? [0, Math.floor(times.length / 2), times.length - 1] : []);
  const styles = [], samples = [], appliedFixes = [];
  const seek = at => {
    let local = at;
    for (const range of sourceRanges ?? []) {
      if (local < range.end - range.start) return stepAt(page, range.start + local);
      local -= range.end - range.start;
    }
    return stepAt(page, at);
  };
  // Compile once in the inspector's isolated world, including on long clips.
  await page.inspect(`globalThis.obMeasure = (${inspectLayout}).bind(null, ${JSON.stringify(rules)});
    globalThis.obThumbnail = (${thumbnail}); true`);
  const layout = 'obMeasure()';
  const capture = async index => {
    if (transparent && !keys.has(index) || still && frameAt !== 0) return {};
    const png = await page.screenshot({ scale: Math.min(1, (preview ? rules.mobileWidth : 160) / format.width) });
    return { ...(!transparent && await page.inspect('obThumbnail(' + JSON.stringify(png.toString('base64')) + ')')),
      ...(keys.has(index) && { png }) };
  };
  for (const [i, at] of times.entries()) {
    signal?.throwIfAborted();
    await seek(at);
    const measurement = await page.inspect(layout);
    // Defer screenshots on suspect frames until all proposed fixes have been
    // tested. A second repair on the same frame doesn't require another PNG.
    const deferred = spec.autoFix !== 'off' && measurement.nodes.some(n => n.codes.length);
    samples.push({ at, index: i, ...measurement, ...(deferred ? { deferred } : await capture(i)) });
  }

  // A style persists through the clip. Recheck every sample containing that
  // target, including ones where it originally had no problem.
  if (spec.autoFix !== 'off') {
    const targets = new Set(samples.flatMap(s => s.nodes.filter(n => n.codes.length).map(n => n.target)));
    for (const target of [...targets].slice(0, 24)) {
      const affected = samples.filter(s => s.nodes.some(n => n.target === target));
      for (const code of ['M00', 'M01', 'M06']) {
        const nodes = affected.map(s => s.nodes.find(n => n.target === target));
        if (!nodes.some(n => n.codes.includes(code))) continue;
        const css = propose(code, nodes, rules);
        if (!css) continue;
        const trial = [...styles, target + '{' + css + '}'];
        await installMotionStyles(page, trial);
        const updates = [];
        for (const s of affected) {
          signal?.throwIfAborted();
          if (!still) await seek(s.at);
          const next = await page.inspect(layout);
          if (regression(s, next) || next.nodes.find(n => n.target === target)?.codes.includes(code)) break;
          updates.push(next);
        }
        if (updates.length !== affected.length) {
          await installMotionStyles(page, styles);
          continue;
        }
        styles.push(trial.at(-1));
        affected.forEach((s, i) => Object.assign(s, updates[i], { deferred: true }));
        appliedFixes.push({ code, target, at: affected.map(s => s.at),
          before: { fontSize: nodes[0].font, left: nodes[0].left, top: nodes[0].top }, after: css });
      }
    }
  }
  const issues = new Map();
  let previous;
  for (const s of samples) {
    signal?.throwIfAborted();
    if (s.deferred) {
      if (!still) await seek(s.at);
      Object.assign(s, await capture(s.index));
    }
    if (s.gray && previous) s.changed = s.gray.some((v, i) => Math.abs(v - previous[i]) > 4);
    if (!previous || s.changed) previous = s.gray;
    const report = (code, location) => {
      const key = code + location;
      if (issues.has(key)) { issues.get(key).at.push(s.at); return; }
      const [message, fix] = problems[code];
      issues.set(key, { code, severity: code === 'M00' ? 'error' : 'warn', at: [s.at],
        location, message, fix, keep: '保留文案和时间轴' });
    };
    for (const n of s.nodes) for (const code of n.codes) report(code, n.target);
    if ((s.overflowX || s.overflowY) && !s.nodes.some(n => n.codes.includes('M00'))) report('M00', '画布');
  }
  const craftWarnings = [...issues.values(), ...temporalWarnings(samples, rules, {
    duration, still, transparent, template: spec.template
  })];
  const previews = samples.filter(s => s.png).map(s => s.png.toString('base64'));
  const strip = previews.length ? Buffer.from(await page.inspect(expression(previewStrip, previews)), 'base64') : null;
  return { styles, strip,
    diagnostics: { appliedFixes, craftWarnings: craftWarnings.slice(0, 100), sampleCount: samples.length,
      ...(craftWarnings.length > 100 && { omittedWarnings: craftWarnings.length - 100 }) } };
}
