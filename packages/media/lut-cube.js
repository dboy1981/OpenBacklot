// Standard Adobe .cube 3D LUT parser, validator, procedural generator, and FFmpeg lut3d filter builder.
// Pure JS with zero external dependencies. Generates genuine industry-standard .cube files
// compatible with FFmpeg, DaVinci Resolve, Premiere Pro, and CapCut.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = v => Math.round(v * 1e6) / 1e6;

export const MIN_LUT_SIZE = 2;
export const MAX_LUT_SIZE = 65;

/**
 * Parse and validate an Adobe .cube 3D LUT text string.
 * Rejects malformed syntax, invalid sizes, NaN/Inf values, or mismatched triplet counts.
 */
export function parseCubeLut(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('.cube 滤镜内容为空');
  }
  if (text.length > 8 * 1024 * 1024) {
    throw new Error('.cube 文件过大（上限 8 MiB）');
  }

  let title = '';
  let size = null;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  let tripletCount = 0;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;

    if (/^TITLE\b/i.test(raw)) {
      const m = raw.match(/^TITLE\s+"([^"]*)"/i) || raw.match(/^TITLE\s+(.+)$/i);
      title = (m?.[1] || '').trim().slice(0, 120);
      continue;
    }
    if (/^LUT_3D_SIZE\b/i.test(raw)) {
      const n = Number(raw.split(/\s+/)[1]);
      if (!Number.isInteger(n) || n < MIN_LUT_SIZE || n > MAX_LUT_SIZE) {
        throw new Error(`LUT_3D_SIZE 须为 ${MIN_LUT_SIZE}–${MAX_LUT_SIZE} 的整数`);
      }
      size = n;
      continue;
    }
    if (/^LUT_1D_SIZE\b/i.test(raw)) {
      throw new Error('暂仅支持 3D LUT（LUT_3D_SIZE），不支持 1D LUT');
    }
    if (/^DOMAIN_MIN\b/i.test(raw)) {
      const nums = raw.split(/\s+/).slice(1).map(Number);
      if (nums.length !== 3 || nums.some(n => !Number.isFinite(n))) throw new Error('DOMAIN_MIN 格式无效');
      domainMin = nums;
      continue;
    }
    if (/^DOMAIN_MAX\b/i.test(raw)) {
      const nums = raw.split(/\s+/).slice(1).map(Number);
      if (nums.length !== 3 || nums.some(n => !Number.isFinite(n))) throw new Error('DOMAIN_MAX 格式无效');
      domainMax = nums;
      continue;
    }
    if (/^LUT_3D_INPUT_RANGE\b/i.test(raw)) continue;

    const parts = raw.split(/\s+/);
    if (parts.length !== 3) {
      throw new Error(`第 ${i + 1} 行格式无效：期望 3 个 RGB 数值`);
    }
    const r = Number(parts[0]), g = Number(parts[1]), b = Number(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw new Error(`第 ${i + 1} 行包含非法数值`);
    }
    if (r < -0.5 || r > 2 || g < -0.5 || g > 2 || b < -0.5 || b > 2) {
      throw new Error(`第 ${i + 1} 行 RGB 数值越界`);
    }
    tripletCount++;
  }

  if (size == null) throw new Error('.cube 文件缺少 LUT_3D_SIZE 声明');
  const expected = size * size * size;
  if (tripletCount !== expected) {
    throw new Error(`.cube 数据行数不匹配：期望 ${expected} 行（${size}³），实际 ${tripletCount} 行`);
  }

  return { title, size, domainMin, domainMax, entryCount: tripletCount };
}

/**
 * Resample a .cube 3D LUT onto a small grid so a page can show what it does to a picture.
 * Returns grid³ RGB byte triplets in .cube order (red changes fastest).
 */
export function sampleCubeLut(text, grid = 9) {
  const { size, domainMin, domainMax } = parseCubeLut(text);
  const table = new Float32Array(size * size * size * 3);
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw || raw.startsWith('#') || /^[A-Za-z_]/.test(raw)) continue;
    const parts = raw.split(/\s+/);
    table[n++] = Number(parts[0]);
    table[n++] = Number(parts[1]);
    table[n++] = Number(parts[2]);
  }
  const axis = channel => {
    const span = domainMax[channel] - domainMin[channel];
    return Array.from({ length: grid }, (_, i) => {
      const pos = span > 0 ? clamp((i / (grid - 1) - domainMin[channel]) / span, 0, 1) * (size - 1) : 0;
      const lo = Math.min(size - 2, Math.floor(pos));
      return [lo, pos - lo];
    });
  };
  const [rs, gs, bs] = [axis(0), axis(1), axis(2)];
  const out = Buffer.alloc(grid * grid * grid * 3);
  let o = 0;
  for (const [b0, bf] of bs) for (const [g0, gf] of gs) for (const [r0, rf] of rs) {
    for (let c = 0; c < 3; c++) {
      const at = (r, g, b) => table[((b * size + g) * size + r) * 3 + c];
      const mix = (a, b, f) => a + (b - a) * f;
      const near = mix(mix(at(r0, g0, b0), at(r0 + 1, g0, b0), rf), mix(at(r0, g0 + 1, b0), at(r0 + 1, g0 + 1, b0), rf), gf);
      const far = mix(mix(at(r0, g0, b0 + 1), at(r0 + 1, g0, b0 + 1), rf), mix(at(r0, g0 + 1, b0 + 1), at(r0 + 1, g0 + 1, b0 + 1), rf), gf);
      out[o++] = Math.round(clamp(mix(near, far, bf), 0, 1) * 255);
    }
  }
  return out;
}

/**
 * Normalize a procedural LUT color recipe so Agents and users can author standard .cube files safely.
 */
export function normalizeLutRecipe(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('lutRecipe 须为对象');
  }
  const allowed = new Set([
    'title', 'size', 'contrast', 'saturation', 'brightness', 'gamma',
    'temperature', 'tint', 'shadowTint', 'highlightTint', 'fadeBlack'
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) throw new Error(`lutRecipe 包含未知字段 ${k}`);
  }
  const size = raw.size == null ? 17 : Math.round(Number(raw.size));
  if (!Number.isInteger(size) || size < 5 || size > 33) {
    throw new Error('生成 LUT 网格尺寸 size 须为 5–33 的整数');
  }
  const num = (v, def, lo, hi, name) => {
    const n = v == null ? def : Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} 须在 ${lo}–${hi} 之间`);
    return n;
  };
  const rgbVec = (v, name) => {
    if (v == null) return [0, 0, 0];
    if (!Array.isArray(v) || v.length !== 3 || v.some(x => !Number.isFinite(Number(x)) || Number(x) < -0.5 || Number(x) > 0.5)) {
      throw new Error(`${name} 须为 3 元素 [-0.5, 0.5] RGB 偏移数组`);
    }
    return v.map(Number);
  };

  return {
    title: String(raw.title || 'OpenBacklot Custom LUT').replace(/["\r\n]/g, '').slice(0, 80),
    size,
    contrast: num(raw.contrast, 1.0, 0.5, 1.8, 'contrast'),
    saturation: num(raw.saturation, 1.0, 0, 2.0, 'saturation'),
    brightness: num(raw.brightness, 0, -0.4, 0.4, 'brightness'),
    gamma: num(raw.gamma, 1.0, 0.5, 2.0, 'gamma'),
    temperature: num(raw.temperature, 0, -1, 1, 'temperature'),
    tint: num(raw.tint, 0, -1, 1, 'tint'),
    shadowTint: rgbVec(raw.shadowTint, 'shadowTint'),
    highlightTint: rgbVec(raw.highlightTint, 'highlightTint'),
    fadeBlack: num(raw.fadeBlack, 0, 0, 0.25, 'fadeBlack')
  };
}

/**
 * Generate a standard Adobe .cube 3D LUT text file from a validated color recipe.
 * Follows the Adobe Cube specification: R varies fastest, then G, then B.
 */
export function generateCubeLut(rawRecipe) {
  const rec = normalizeLutRecipe(rawRecipe);
  const N = rec.size;
  const lines = [
    `TITLE "${rec.title}"`,
    `LUT_3D_SIZE ${N}`,
    'DOMAIN_MIN 0.0 0.0 0.0',
    'DOMAIN_MAX 1.0 1.0 1.0'
  ];

  const invGamma = 1 / rec.gamma;
  const [sr, sg, sb] = rec.shadowTint;
  const [hr, hg, hb] = rec.highlightTint;

  for (let bi = 0; bi < N; bi++) {
    const b0 = bi / (N - 1);
    for (let gi = 0; gi < N; gi++) {
      const g0 = gi / (N - 1);
      for (let ri = 0; ri < N; ri++) {
        const r0 = ri / (N - 1);

        // 1. Gamma + Brightness + Contrast around mid-grey 0.5
        let r = Math.pow(clamp(r0, 0, 1), invGamma);
        let g = Math.pow(clamp(g0, 0, 1), invGamma);
        let b = Math.pow(clamp(b0, 0, 1), invGamma);

        r = (r - 0.5) * rec.contrast + 0.5 + rec.brightness;
        g = (g - 0.5) * rec.contrast + 0.5 + rec.brightness;
        b = (b - 0.5) * rec.contrast + 0.5 + rec.brightness;

        // 2. White balance (temperature & tint)
        r += rec.temperature * 0.14 + rec.tint * 0.05;
        g -= rec.tint * 0.08;
        b -= rec.temperature * 0.14 + rec.tint * 0.05;

        // 3. Split toning (shadows vs highlights weighted by Rec.709 luma)
        const luma0 = clamp(0.2126 * r + 0.7152 * g + 0.0722 * b, 0, 1);
        const shadowW = Math.pow(1 - luma0, 1.8);
        const highW = Math.pow(luma0, 1.8);
        r += sr * shadowW + hr * highW;
        g += sg * shadowW + hg * highW;
        b += sb * shadowW + hb * highW;

        // 4. Saturation
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = luma + (r - luma) * rec.saturation;
        g = luma + (g - luma) * rec.saturation;
        b = luma + (b - luma) * rec.saturation;

        // 5. Film fade black lift
        if (rec.fadeBlack > 0) {
          r = rec.fadeBlack + r * (1 - rec.fadeBlack);
          g = rec.fadeBlack + g * (1 - rec.fadeBlack);
          b = rec.fadeBlack + b * (1 - rec.fadeBlack);
        }

        lines.push(`${round6(clamp(r, 0, 1)).toFixed(6)} ${round6(clamp(g, 0, 1)).toFixed(6)} ${round6(clamp(b, 0, 1)).toFixed(6)}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

/**
 * Escape a local filesystem path for FFmpeg lut3d=file='...'.
 */
export function escapeFFmpegFilterPath(filePath) {
  return String(filePath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * Compile a safe FFmpeg lut3d video filter string (supporting partial intensity blend 0..1).
 */
export function buildLut3dFilter(lutPath, intensity = 1.0) {
  if (!lutPath) return '';
  const k = clamp(Number(intensity) || 0, 0, 1);
  if (k <= 0.005) return '';
  const escaped = escapeFFmpegFilterPath(lutPath);
  if (k >= 0.995) {
    return `lut3d=file='${escaped}':interp=tetrahedral,format=yuv420p`;
  }
  // blend weights its first input, so the graded copy goes first: intensity 0.9 means 90% of the look.
  const w = k.toFixed(4);
  return `format=gbrp,split[lut_orig][lut_src];[lut_src]lut3d=file='${escaped}':interp=tetrahedral,format=gbrp[lut_out];[lut_out][lut_orig]blend=all_mode=normal:all_opacity=${w},format=yuv420p`;
}
