// One-master-storyboard to multi-language localization pipeline (EN/JA/KO/ES etc.).
// Protects master delivery files by writing isolated localized packs under 04-交付/E###/localized/<lang>/.
import fs from 'node:fs';
import path from 'node:path';
import { contentTarget, ProjectError } from '../../packages/project/index.js';

const LANG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;

const CHARS_PER_SEC_BUDGET = {
  zh: 4.2,
  en: 14, // ~2.5 words/sec
  ja: 5.5,
  ko: 5.0,
  es: 15,
  fr: 14,
  de: 13
};

function langRate(lang) {
  const base = String(lang || 'en').split('-')[0].toLowerCase();
  return CHARS_PER_SEC_BUDGET[base] ?? 12;
}

function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const s = Math.floor(totalMs / 1000) % 60;
  const m = Math.floor(totalMs / 60000) % 60;
  const h = Math.floor(totalMs / 3600000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function readEpisodeBoard(project, episode) {
  const ep = Number(episode);
  if (!Number.isSafeInteger(ep) || ep < 1) throw new ProjectError('INVALID', 'episode 须为正整数');
  const view = project.view(contentTarget('storyboard', ep));
  const revId = view.accepted ?? view.revisions?.filter(r => r.state !== 'rejected').at(-1)?.id ?? null;
  if (!revId) throw new ProjectError('NOT_FOUND', `第 ${ep} 集还没有分镜`);
  const board = JSON.parse(project.read(revId).bytes.toString('utf8'));
  return { episode: ep, revisionId: revId, accepted: revId === view.accepted, shots: board.shots ?? [] };
}

function needsLipSync(shot) {
  if (!shot?.line || shot.speech_mode === 'voiceover' || shot.no_face) return false;
  return /特写|近景|中近景/.test(String(shot.framing || ''));
}

/** Export structured dialogue translation sheet with per-shot duration budgets and lip-sync flags. */
export function exportLocalizationSheet(project, { episode = 1, targetLangs = ['en', 'ja', 'ko', 'es'] } = {}) {
  const { episode: ep, revisionId, accepted, shots } = readEpisodeBoard(project, episode);
  const langs = (Array.isArray(targetLangs) && targetLangs.length ? targetLangs : ['en']).map(l => {
    const clean = String(l).trim();
    if (!LANG_RE.test(clean)) throw new ProjectError('INVALID', '无效的语言代码：' + clean);
    return clean;
  });

  let cursor = 0;
  const cues = [];
  for (const s of shots) {
    const dur = Math.max(1, Number(s.duration) || 4);
    const startSec = Math.round(cursor * 1000) / 1000;
    const endSec = Math.round((cursor + dur) * 1000) / 1000;
    cursor += dur;
    if (!s.line || !String(s.line).trim()) continue;
    const budgets = {};
    for (const lang of langs) {
      budgets[lang] = Math.max(8, Math.floor(dur * langRate(lang)));
    }
    cues.push({
      seq: s.seq,
      startSec,
      endSec,
      maxDurationSec: dur,
      speaker: s.speaker || '',
      speechMode: s.speech_mode || 'auto',
      sourceLine: String(s.line).trim(),
      lipSyncRecommended: needsLipSync(s),
      maxCharsByLang: budgets
    });
  }

  return {
    projectId: project.manifest.projectId,
    title: project.manifest.title,
    episode: ep,
    storyboardRevisionId: revisionId,
    storyboardAccepted: accepted,
    totalDurationSec: Math.round(cursor * 1000) / 1000,
    targetLangs: langs,
    cueCount: cues.length,
    cues
  };
}

/**
 * Write a localized subtitle (.srt) and dubbing/lip-sync manifest into 04-交付/E###/localized/<lang>/
 * without mutating any master episode files.
 */
export function applyLocalizationPack(project, { episode = 1, lang, translations = [] } = {}) {
  const cleanLang = String(lang || '').trim();
  if (!LANG_RE.test(cleanLang)) throw new ProjectError('INVALID', 'lang 须为标准语言码（如 en / ja / ko / es / zh-TW）');
  if (!Array.isArray(translations) || !translations.length) {
    throw new ProjectError('INVALID', 'translations 须为非空数组（含 seq 与 text）');
  }

  const sheet = exportLocalizationSheet(project, { episode, targetLangs: [cleanLang] });
  const transBySeq = new Map();
  for (const item of translations) {
    const seq = Number(item?.seq);
    if (!Number.isSafeInteger(seq) || seq < 1) continue;
    transBySeq.set(seq, String(item.text ?? item.line ?? '').trim());
  }

  const srtBlocks = [];
  const dubEntries = [];
  const overflowShots = [];
  let srtIndex = 1;

  for (const cue of sheet.cues) {
    const translated = transBySeq.get(cue.seq);
    if (!translated) continue;
    const maxChars = cue.maxCharsByLang[cleanLang] ?? 40;
    const overflow = translated.length > maxChars;
    if (overflow) {
      overflowShots.push({ seq: cue.seq, length: translated.length, maxChars, maxDurationSec: cue.maxDurationSec });
    }
    srtBlocks.push(`${srtIndex++}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${translated}\n`);
    dubEntries.push({
      seq: cue.seq,
      speaker: cue.speaker,
      startSec: cue.startSec,
      endSec: cue.endSec,
      maxDurationSec: cue.maxDurationSec,
      sourceLine: cue.sourceLine,
      translatedLine: translated,
      lipSyncRecommended: cue.lipSyncRecommended,
      overflow
    });
  }

  const epDirName = `E${String(sheet.episode).padStart(3, '0')}`;
  const outDir = path.join(project.root, '04-交付', epDirName, 'localized', cleanLang);
  fs.mkdirSync(outDir, { recursive: true });

  const srtPath = path.join(outDir, `${epDirName}.${cleanLang}.srt`);
  const manifestPath = path.join(outDir, 'dub-manifest.json');
  fs.writeFileSync(srtPath, srtBlocks.join('\n'));

  const manifest = {
    schemaVersion: 1,
    projectId: project.manifest.projectId,
    episode: sheet.episode,
    storyboardRevisionId: sheet.storyboardRevisionId,
    lang: cleanLang,
    generatedAt: new Date().toISOString(),
    masterProtected: true,
    cueCount: dubEntries.length,
    lipSyncShots: dubEntries.filter(d => d.lipSyncRecommended).map(d => d.seq),
    overflowShots,
    entries: dubEntries
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  return {
    projectId: project.manifest.projectId,
    episode: sheet.episode,
    lang: cleanLang,
    outputDir: outDir,
    srtPath,
    manifestPath,
    cueCount: dubEntries.length,
    lipSyncShots: manifest.lipSyncShots,
    overflowShots
  };
}
