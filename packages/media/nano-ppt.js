// Thin OpenBacklot adapter over locked OB-Nano pure module:
// - packages/media/nano/pptx.js (zero-dep OOXML .pptx writer/parser, HTML deck renderer, storyboard-to-deck)
// Do not edit files under packages/media/nano/ directly; update upstream ob-nano and run `npm run sync:nano`.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findChrome, pagePool } from './headless-page.js';
import {
  PPT_LAYOUTS,
  PPT_THEMES,
  buildPptxBuffer,
  deckFromShots,
  normalizeDeck,
  parsePptxBuffer,
  renderDeckContactSheetHtml,
  renderDeckHtml,
  renderSlideHtml,
  writePptxFile
} from './nano/pptx.js';
import { MediaError, probe, run, synthesizeLocalVoice } from './tools.js';

export {
  PPT_LAYOUTS,
  PPT_THEMES,
  buildPptxBuffer,
  deckFromShots,
  normalizeDeck,
  parsePptxBuffer,
  renderDeckContactSheetHtml,
  renderDeckHtml,
  renderSlideHtml,
  writePptxFile
};

function resolveCanvas(aspect = '16:9', resolution = '1080p') {
  const shortSide = resolution === '720p' ? 720 : 1080;
  if (aspect === '4:3') return { width: Math.round(shortSide * 4 / 3 / 2) * 2, height: shortSide };
  if (aspect === '9:16') return { width: shortSide, height: Math.round(shortSide * 16 / 9) };
  return { width: Math.round(shortSide * 16 / 9), height: shortSide };
}

function sameFile(a, b, platform = process.platform) {
  if (!a || !b) return false;
  const norm = p => {
    const abs = path.resolve(p);
    return platform === 'win32' || platform === 'darwin' ? abs.normalize('NFC').toLowerCase() : abs;
  };
  return norm(a) === norm(b);
}

function collectLocalImagePaths(deck, baseDir) {
  const out = [];
  const push = v => {
    if (!v) return;
    const raw = typeof v === 'object' ? (v.src || v.path) : v;
    if (typeof raw !== 'string') return;
    const s = raw.trim();
    if (!s || /^(data:|https?:|file:)/i.test(s)) return;
    out.push(path.isAbsolute(s) ? path.resolve(s) : path.resolve(baseDir, s));
  };
  for (const s of (deck.slides || [])) {
    push(s.image);
    for (const img of (s.images || [])) push(img);
    for (const c of (s.cards || [])) push(c?.image);
    push(s.left?.image);
    push(s.right?.image);
    for (const col of (s.columns || [])) push(col?.image);
  }
  return out;
}

function runChromeScreenshot(chrome, htmlFile, pngFile, width, height, signal) {
  return new Promise((resolve, reject) => {
    execFile(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      `--window-size=${width},${height}`,
      `--screenshot=${pngFile}`,
      pathToFileURL(htmlFile).href
    ], { timeout: 45_000, signal }, (err, _stdout, stderr) => {
      if (err) {
        reject(new MediaError('TOOL_FAILED', `Chrome 渲染幻灯片失败：${stderr || err.message}`, { step: 'ppt_chrome' }));
        return;
      }
      resolve();
    });
  });
}

function atomicWrite(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}

export function buildDeckFromOpenBacklotProject(project, {
  contentTarget,
  parseSlot,
  episode = 1,
  title = null,
  theme = 'cinema',
  aspect = '16:9',
  perShot = false
} = {}) {
  const readJsonTarget = (kind, ep = null) => {
    try {
      const v = project.view(contentTarget(kind, ep));
      const revId = v?.accepted ?? v?.revisions?.at(-1)?.id ?? null;
      if (!revId) return null;
      const raw = project.read(revId).bytes.toString('utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  const outline = readJsonTarget('outline');
  const assets = readJsonTarget('assets');
  const epNo = Number(episode) >= 1 ? Number(episode) : 1;
  const storyboard = readJsonTarget('storyboard', epNo);

  // Map accepted/latest local images for character portraits and shot frames.
  const assetImageByName = new Map();
  const shotImageByKey = new Map();
  try {
    for (const s of project.media.listSlots('')) {
      const parsed = parseSlot(s.slot);
      if (!parsed) continue;
      const chosen = s.versions.find(v => v.id === s.accepted) ?? s.versions.at(-1);
      if (!chosen?.file) continue;
      const abs = path.join(project.root, chosen.file);
      if (!fs.existsSync(abs)) continue;
      if (parsed.scope === 'asset' && ['portrait', 'sheet'].includes(parsed.use)) {
        if (!assetImageByName.has(parsed.name) || parsed.use === 'portrait') {
          assetImageByName.set(parsed.name, abs);
        }
      } else if (parsed.scope === 'shot' && parsed.episode === epNo && ['first_frame', 'last_frame'].includes(parsed.use)) {
        const key = String(parsed.shotId);
        if (!shotImageByKey.has(key) || parsed.use === 'first_frame') {
          shotImageByKey.set(key, abs);
        }
      }
    }
  } catch {}

  const projTitle = String(title || project.manifest?.title || 'OpenBacklot 作品提案').trim();
  const castDict = {};
  const assetList = Array.isArray(assets) ? assets : (Array.isArray(assets?.items) ? assets.items : []);
  for (const item of assetList) {
    if (!item || typeof item !== 'object') continue;
    if (item.type && item.type !== 'character') continue;
    const name = String(item.name || '').trim();
    if (!name) continue;
    castDict[name] = {
      role: item.role || '角色',
      desc: [item.appearance || item.description || item.look || ''].filter(Boolean).join(' '),
      ...(assetImageByName.has(name) ? { ref: assetImageByName.get(name) } : {})
    };
  }
  if (!Object.keys(castDict).length && Array.isArray(outline?.characters)) {
    for (const ch of outline.characters) {
      const name = String(ch?.name || '').trim();
      if (!name) continue;
      castDict[name] = {
        role: ch.role || '角色',
        desc: String(ch.description || ch.bio || '').trim(),
        ...(assetImageByName.has(name) ? { ref: assetImageByName.get(name) } : {})
      };
    }
  }

  const rawShots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  if (rawShots.length) {
    const enrichedShots = rawShots.map((s, idx) => {
      const sid = String(s.id ?? s.seq ?? idx + 1);
      const img = shotImageByKey.get(sid) || shotImageByKey.get(String(s.seq ?? idx + 1)) || null;
      return {
        ...s,
        id: s.id || `S${String(s.seq ?? idx + 1).padStart(2, '0')}`,
        ...(img ? { image: img } : {})
      };
    });
    const deck = deckFromShots({ title: projTitle, shots: enrichedShots }, castDict, {
      title: projTitle,
      subtitle: outline?.logline || outline?.hook || undefined,
      theme,
      aspect,
      perShot
    });
    if (outline?.logline || outline?.hook || (Array.isArray(outline?.episodes) && outline.episodes.length)) {
      const bullets = [];
      if (outline.logline) bullets.push({ title: '一句话梗概', text: String(outline.logline) });
      if (outline.hook) bullets.push({ title: '核心钩子', text: String(outline.hook) });
      for (const ep of (outline.episodes || []).slice(0, 4)) {
        bullets.push({ title: `第 ${ep.no ?? ''} 集 · ${ep.title || ''}`.trim(), text: String(ep.summary || '') });
      }
      deck.slides.splice(1, 0, {
        layout: 'bullets',
        eyebrow: 'STORY OVERVIEW',
        title: '故事大纲与分集看点',
        bullets,
        notes: [outline.logline, outline.hook].filter(Boolean).join('。')
      });
    }
    return deck;
  }

  // Project without storyboard yet: build pitch deck from outline + assets.
  const slides = [{
    layout: 'cover',
    eyebrow: 'OPENBACKLOT PITCH DECK',
    title: projTitle,
    subtitle: String(outline?.logline || outline?.hook || '项目创意提案'),
    meta: 'OpenBacklot'
  }];
  if (outline?.logline || outline?.hook || Array.isArray(outline?.episodes)) {
    const bullets = [];
    if (outline.logline) bullets.push({ title: '一句话梗概', text: String(outline.logline) });
    if (outline.hook) bullets.push({ title: '核心钩子', text: String(outline.hook) });
    for (const ep of (outline.episodes || []).slice(0, 5)) {
      bullets.push({ title: `第 ${ep.no ?? ''} 集 ${ep.title || ''}`.trim(), text: String(ep.summary || '') });
    }
    if (bullets.length) {
      slides.push({ layout: 'bullets', eyebrow: 'OUTLINE', title: '故事大纲', bullets });
    }
  }
  const castList = Object.entries(castDict);
  if (castList.length) {
    slides.push({
      layout: 'cards',
      eyebrow: 'CAST',
      title: '核心角色设定',
      cards: castList.slice(0, 6).map(([name, info]) => ({
        tag: info.role || 'CHARACTER',
        title: name,
        text: info.desc || '',
        ...(info.ref ? { image: info.ref } : {})
      }))
    });
  }
  return { title: projTitle, theme, aspect, slides };
}

export async function renderPptOutput({
  deck = null,
  deckPath = null,
  outPath,
  baseDir = process.cwd(),
  aspect = null,
  resolution = '1080p',
  fps = 24,
  duration = null,
  voice = null,
  ttsEngine = 'auto',
  narrate = undefined,
  signal = undefined
} = {}) {
  if (!outPath || typeof outPath !== 'string') {
    throw new MediaError('INVALID_INPUT', '请提供输出路径 outPath', { step: 'ppt' });
  }
  const resolvedOut = path.resolve(outPath);
  const ext = path.extname(resolvedOut).toLowerCase();
  if (!['.pptx', '.html', '.htm', '.mp4', '.jpg', '.jpeg', '.png'].includes(ext)) {
    throw new MediaError('INVALID_INPUT', 'PPT 输出扩展名须为 .pptx、.html、.jpg、.png 或 .mp4', { step: 'ppt' });
  }

  let cleanupDir = null;
  let rawDeck = deck;
  let effectiveBaseDir = baseDir;
  const inputFiles = [];

  try {
    if (!rawDeck && deckPath) {
      const src = path.resolve(deckPath);
      if (!fs.existsSync(src)) {
        throw new MediaError('NOT_FOUND', `找不到 PPT 输入文件：${deckPath}`, { step: 'ppt' });
      }
      inputFiles.push(src);
      effectiveBaseDir = path.dirname(src);
      if (path.extname(src).toLowerCase() === '.pptx') {
        cleanupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-parse-'));
        rawDeck = parsePptxBuffer(fs.readFileSync(src), { extractMediaDir: cleanupDir });
      } else {
        const parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
        rawDeck = (Array.isArray(parsed) || (parsed && Array.isArray(parsed.shots) && !Array.isArray(parsed.slides)))
          ? deckFromShots(parsed, null, { aspect: aspect || undefined })
          : parsed;
      }
    }
    if (!rawDeck || typeof rawDeck !== 'object') {
      throw new MediaError('INVALID_INPUT', '请提供 deck 对象、deckPath 或 projectId', { step: 'ppt' });
    }

    const merged = {
      ...rawDeck,
      ...(aspect ? { aspect } : {}),
      ...(Number(duration) > 0 ? { defaultDuration: Number(duration) } : {})
    };
    const normalized = normalizeDeck(merged);
    for (const img of collectLocalImagePaths(normalized, effectiveBaseDir)) inputFiles.push(img);
    for (const src of inputFiles) {
      if (sameFile(src, resolvedOut)) {
        throw new MediaError('INVALID_INPUT', '禁止覆写输入源文件，请为输出指定新文件路径', { step: 'ppt', out: resolvedOut, src });
      }
    }

    if (ext === '.pptx') {
      const built = buildPptxBuffer(normalized, { baseDir: effectiveBaseDir });
      atomicWrite(resolvedOut, built.buffer);
      return {
        format: 'pptx',
        path: resolvedOut,
        slideCount: built.slideCount,
        aspect: built.aspect,
        theme: built.theme,
        bytes: built.buffer.length,
        ...(built.warnings.length ? { warnings: built.warnings } : {})
      };
    }

    if (ext === '.html' || ext === '.htm') {
      const html = renderDeckHtml(normalized, { baseDir: effectiveBaseDir, embedImages: true });
      atomicWrite(resolvedOut, Buffer.from(html, 'utf8'));
      return {
        format: 'html',
        path: resolvedOut,
        slideCount: normalized.slides.length,
        aspect: normalized.aspect,
        theme: normalized.theme.name,
        bytes: Buffer.byteLength(html, 'utf8')
      };
    }

    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') {
      const chrome = findChrome();
      const warnings = [];
      const sheet = renderDeckContactSheetHtml(normalized, { baseDir: effectiveBaseDir });
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-sheet-'));
      try {
        const pngPath = path.join(workDir, 'sheet.png');
        if (chrome) {
          const htmlPath = path.join(workDir, 'sheet.html');
          fs.writeFileSync(htmlPath, sheet.html, 'utf8');
          await runChromeScreenshot(chrome, htmlPath, pngPath, sheet.width, sheet.height, signal);
        } else {
          warnings.push('未检测到 Chrome，已回退 FFmpeg 占位联系表');
          await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x111827:s=${sheet.width}x${sheet.height}:d=0.1`, '-frames:v', '1', pngPath], { step: 'ppt_sheet_fallback', signal });
        }
        if (ext === '.png') {
          atomicWrite(resolvedOut, fs.readFileSync(pngPath));
        } else {
          const jpgPath = path.join(workDir, 'sheet.jpg');
          await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', pngPath, '-q:v', '3', jpgPath], { step: 'ppt_sheet_jpg', signal });
          atomicWrite(resolvedOut, fs.readFileSync(jpgPath));
        }
      } finally {
        try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
      }
      return {
        format: 'contact_sheet',
        path: resolvedOut,
        slideCount: normalized.slides.length,
        aspect: normalized.aspect,
        theme: normalized.theme.name,
        res: `${sheet.width}x${sheet.height}`,
        ...(warnings.length ? { warnings } : {})
      };
    }

    // .mp4 narrated slide video
    const chrome = findChrome();
    const warnings = [];
    if (!chrome) warnings.push('未检测到 Chrome，已回退 FFmpeg 基础画布渲染');
    const { width, height } = resolveCanvas(normalized.aspect, resolution);
    const clampedFps = Math.max(12, Math.min(30, Number(fps) || 24));
    const wantNarration = (narrate !== undefined ? Boolean(narrate) : rawDeck.narrate !== false)
      && normalized.slides.some(s => s.notes);

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-mp4-'));
    try {
      const slideCount = normalized.slides.length;
      const pngPaths = Array.from({ length: slideCount }, (_, i) => path.join(workDir, `slide_${String(i + 1).padStart(2, '0')}.png`));

      // Batch-render all slide PNGs in one Chrome CDP pool (up to 3 tabs) instead of cold-starting Chrome per slide.
      if (chrome) {
        let batchOk = false;
        const poolDir = path.join(workDir, 'cdp');
        fs.mkdirSync(poolDir, { recursive: true });
        try {
          const pool = await pagePool(poolDir, {
            concurrency: Math.min(3, Math.max(1, slideCount)),
            width,
            height,
            transparent: false,
            signal,
            chrome
          });
          try {
            let nextIdx = 0;
            await Promise.all(pool.pages.map(async page => {
              while (nextIdx < slideCount) {
                signal?.throwIfAborted();
                const idx = nextIdx++;
                const html = renderSlideHtml(normalized, idx, { baseDir: effectiveBaseDir, width, height, embedImages: true });
                await page.setHtml(html);
                const buf = await page.screenshot({ format: 'png' });
                fs.writeFileSync(pngPaths[idx], buf);
              }
            }));
            batchOk = true;
          } finally {
            await pool.close();
          }
        } catch (err) {
          if (signal?.aborted) throw err;
        }
        if (!batchOk) {
          for (let i = 0; i < slideCount; i++) {
            if (fs.existsSync(pngPaths[i])) continue;
            const num = String(i + 1).padStart(2, '0');
            const htmlPath = path.join(workDir, `slide_${num}.html`);
            fs.writeFileSync(htmlPath, renderSlideHtml(normalized, i, { baseDir: effectiveBaseDir, width, height }), 'utf8');
            await runChromeScreenshot(chrome, htmlPath, pngPaths[i], width, height, signal);
          }
        }
      } else {
        for (let i = 0; i < slideCount; i++) {
          const slide = normalized.slides[i];
          const bgHex = '0x' + String(slide.bg || normalized.theme.bg).replace(/^#/, '');
          await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${bgHex}:s=${width}x${height}:d=0.1`, '-frames:v', '1', pngPaths[i]], { step: 'ppt_fallback_bg', signal });
        }
      }

      const voiceMeta = new Array(slideCount).fill(null);
      let ttsWarned = false;
      for (let i = 0; i < slideCount; i++) {
        const slide = normalized.slides[i];
        if (!wantNarration || !slide.notes) continue;
        const num = String(i + 1).padStart(2, '0');
        const rawVoice = path.join(workDir, `voice_${num}.wav`);
        try {
          await synthesizeLocalVoice({ text: slide.notes, voice, engine: ttsEngine, output: rawVoice, signal });
          const info = await probe(rawVoice, { signal });
          const voiceDur = Number(info?.duration || 0);
          if (voiceDur > 0) voiceMeta[i] = { path: rawVoice, dur: voiceDur };
        } catch (err) {
          if (voice) throw err;
          if (!ttsWarned) {
            ttsWarned = true;
            warnings.push('本机未检测到可用 TTS，已按默认时长静默输出');
          }
        }
      }

      const partPaths = new Array(slideCount);
      const encodeConcurrency = Math.min(3, Math.max(1, slideCount));
      const x264Threads = encodeConcurrency > 1 ? ['-threads', '2'] : [];
      let nextEncode = 0;
      await Promise.all(Array.from({ length: encodeConcurrency }, async () => {
        while (nextEncode < slideCount) {
          signal?.throwIfAborted();
          const i = nextEncode++;
          const slide = normalized.slides[i];
          const num = String(i + 1).padStart(2, '0');
          const voicePath = voiceMeta[i]?.path ?? null;
          const voiceDur = voiceMeta[i]?.dur ?? 0;
          const dur = Number(Math.max(slide.duration || normalized.defaultDuration, voiceDur ? voiceDur + 0.6 : 0).toFixed(3));
          const partPath = path.join(workDir, `part_${num}.mp4`);
          const fadeOut = Math.max(0, dur - 0.2).toFixed(3);
          const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${clampedFps},fade=t=in:st=0:d=0.2,fade=t=out:st=${fadeOut}:d=0.2`;
          const args = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', dur.toFixed(3), '-i', pngPaths[i]];
          if (voicePath) {
            args.push('-i', voicePath, '-filter_complex', `[0:v]${vf}[v];[1:a]adelay=250|250,apad=whole_dur=${dur.toFixed(3)}[a]`, '-map', '[v]', '-map', '[a]');
          } else {
            args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', `anoisesrc=color=brown:a=0.002:r=48000:d=${dur.toFixed(3)}`, '-vf', vf, '-map', '0:v:0', '-map', '1:a:0');
          }
          args.push('-c:v', 'libx264', ...x264Threads, '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', dur.toFixed(3), partPath);
          await run('ffmpeg', args, { step: 'ppt_slide_mp4', signal });
          partPaths[i] = partPath;
        }
      }));

      const listPath = path.join(workDir, 'list.txt');
      fs.writeFileSync(listPath, partPaths.map(p => `file '${path.basename(p)}'`).join('\n') + '\n', 'utf8');
      const tmpOut = path.join(workDir, 'out.mp4');
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', '-movflags', '+faststart', tmpOut], { step: 'ppt_concat_mp4', signal });
      atomicWrite(resolvedOut, fs.readFileSync(tmpOut));
      const outInfo = await probe(resolvedOut, { signal });
      return {
        format: 'mp4',
        path: resolvedOut,
        slideCount: normalized.slides.length,
        aspect: normalized.aspect,
        theme: normalized.theme.name,
        duration: Number((outInfo?.duration || 0).toFixed(3)),
        res: `${width}x${height}`,
        ...(warnings.length ? { warnings } : {})
      };
    } finally {
      try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
    }
  } finally {
    if (cleanupDir) {
      try { fs.rmSync(cleanupDir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
    }
  }
}
