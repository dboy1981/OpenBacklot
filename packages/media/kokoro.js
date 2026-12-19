// Local offline Kokoro (sherpa-onnx) runtime discovery, speaker catalog and synthesis.
// Kept dependency-free of tools.js so both tools.js and narration.js can share it without cycles.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { avatarPython, runtimeRoot } from './runtime/paths.js';

const execute = promisify(execFile);
const adapter = fileURLToPath(new URL('./narration.py', import.meta.url));

export const KOKORO_DEFAULT_VOICE = '3';

const KOKORO_PREFIXES = {
  zf: { lang: 'zh', gender: 'female' },
  zm: { lang: 'zh', gender: 'male' },
  af: { lang: 'en-US', gender: 'female' },
  am: { lang: 'en-US', gender: 'male' },
  bf: { lang: 'en-GB', gender: 'female' },
  bm: { lang: 'en-GB', gender: 'male' },
  jf: { lang: 'ja', gender: 'female' },
  jm: { lang: 'ja', gender: 'male' },
  ef: { lang: 'es', gender: 'female' },
  em: { lang: 'es', gender: 'male' },
  ff: { lang: 'fr', gender: 'female' },
  fm: { lang: 'fr', gender: 'male' },
  hf: { lang: 'hi', gender: 'female' },
  hm: { lang: 'hi', gender: 'male' },
  if: { lang: 'it', gender: 'female' },
  im: { lang: 'it', gender: 'male' },
  pf: { lang: 'pt', gender: 'female' },
  pm: { lang: 'pt', gender: 'male' }
};

const kokoroCatalogCache = new Map();

function defaultError(code, message, details = {}) {
  const err = new Error(message);
  err.code = code;
  err.details = details;
  return err;
}

export function kokoroRuntime() {
  const model = process.env.OPENBACKLOT_KOKORO_DIR || path.join(runtimeRoot(), 'models', 'kokoro-int8-multi-lang-v1_1');
  const installed = avatarPython();
  const python = process.env.OPENBACKLOT_KOKORO_PYTHON ||
    (fs.existsSync(installed) ? installed : path.join(runtimeRoot(), 'avatar-v1', 'env', 'bin', 'python3'));
  const ready = fs.existsSync(python) && ['model.int8.onnx', 'tokens.txt', 'voices.bin', 'espeak-ng-data',
    'lexicon-zh.txt', 'lexicon-us-en.txt'].every(file => fs.existsSync(path.join(model, file)));
  return { model, python, ready };
}

function readKokoroSpeakerNames(modelDir) {
  const onnxPath = path.join(modelDir, 'model.int8.onnx');
  let stat;
  try {
    stat = fs.statSync(onnxPath);
  } catch {
    return [];
  }
  const cacheKey = `${onnxPath}:${stat.size}:${stat.mtimeMs}`;
  if (kokoroCatalogCache.has(cacheKey)) return kokoroCatalogCache.get(cacheKey);
  const keyBuf = Buffer.from('speaker_names', 'utf8');
  let names = [];
  const fd = fs.openSync(onnxPath, 'r');
  try {
    for (const tailBytes of [65536, 262144]) {
      const readLen = Math.min(stat.size, tailBytes);
      const chunk = Buffer.alloc(readLen);
      fs.readSync(fd, chunk, 0, readLen, stat.size - readLen);
      const idx = chunk.indexOf(keyBuf);
      if (idx < 0) continue;
      let pos = idx + keyBuf.length;
      if (chunk[pos] !== 0x12) continue;
      pos++;
      let len = 0;
      let shift = 0;
      while (pos < chunk.length) {
        const b = chunk[pos++];
        len |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 28) break;
      }
      if (len > 0 && pos + len <= chunk.length) {
        names = chunk.subarray(pos, pos + len).toString('utf8').split(',').map(s => s.trim()).filter(Boolean);
        break;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  if (kokoroCatalogCache.size > 4) kokoroCatalogCache.clear();
  kokoroCatalogCache.set(cacheKey, names);
  return names;
}

function parseKokoroSpeaker(code, index) {
  const m = /^([a-z]{2})_(.+)$/.exec(code);
  const meta = m ? KOKORO_PREFIXES[m[1]] : null;
  const rawName = m ? m[2] : code;
  const name = /^[a-z]/.test(rawName) ? rawName[0].toUpperCase() + rawName.slice(1) : rawName;
  return {
    id: String(index),
    code,
    lang: meta?.lang ?? '',
    gender: meta?.gender ?? '',
    name
  };
}

export function kokoroVoiceCatalog() {
  const { model, ready } = kokoroRuntime();
  if (!ready) return { available: false, defaultVoice: KOKORO_DEFAULT_VOICE, voices: [] };
  const voices = readKokoroSpeakerNames(model).map(parseKokoroSpeaker);
  return { available: true, defaultVoice: KOKORO_DEFAULT_VOICE, voices };
}

export function resolveKokoroVoiceId(voice, makeError = defaultError) {
  const raw = String(voice ?? '').trim();
  if (!raw || raw === 'default') return KOKORO_DEFAULT_VOICE;
  if (/^\d{1,5}$/.test(raw)) return raw;
  const byCode = kokoroVoiceCatalog().voices.find(v => v.code === raw);
  if (byCode) return byCode.id;
  throw makeError('VOICE_MISSING', 'Kokoro 音色须为本机模型的数字编号。');
}

export async function runKokoroBatch(dir, lines, { python, model, voice }, { signal, makeError = defaultError } = {}) {
  fs.writeFileSync(path.join(dir, 'lines.json'), JSON.stringify(lines));
  try {
    await execute(python, ['-I', '-B', adapter, model, dir, String(voice)], {
      signal, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 1024 * 1024
    });
  } catch (error) {
    if (signal?.aborted) throw makeError('INTERRUPTED', '旁白制作已中断。');
    if (error.code === 2) throw makeError('VOICE_MISSING', 'Kokoro 模型中没有该音色。');
    const file = path.join(dir, 'current');
    const cue = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : null;
    throw makeError('TOOL_FAILED', (cue ? '第 ' + cue + ' 句' : '') +
      (error.killed ? '本机 Kokoro 合成超时。' : '本机 Kokoro 合成失败，请检查模型、sherpa_onnx 和 soundfile。'), { cue });
  }
}

export async function synthesizeKokoroLine({ text, voice = null, output, signal, makeError = defaultError }) {
  const { model, python, ready } = kokoroRuntime();
  if (!ready) throw makeError('TOOL_MISSING', '本机没有配置完整的 Kokoro 模型和 Python 环境。可选系统语音或导入录音。');
  const sid = resolveKokoroVoiceId(voice, makeError);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-kokoro-'));
  try {
    await runKokoroBatch(dir, [String(text).trim()], { python, model, voice: sid }, { signal, makeError });
    const raw = path.join(dir, '0.wav');
    if (!fs.existsSync(raw) || fs.statSync(raw).size < 200) {
      throw makeError('TOOL_FAILED', '本机 Kokoro 没有生成音频。');
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(raw, output);
    return { engine: 'kokoro', voice: sid, file: output, ext: 'wav', mime: 'audio/wav' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
