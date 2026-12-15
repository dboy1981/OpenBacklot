// 外置版本化渠道交付与合规规格模板库（不把平台/法规写死在核心合成代码中）。
// 所有数值为行业参考基线，支持在项目设置或调用参数中按发行方最新规范覆写。

export const DELIVERY_PROFILE_CATALOG_VERSION = '2026-12-10.1';

const ISO_639_2 = Object.freeze({
  zh: 'zho', 'zh-cn': 'zho', 'zh-hans': 'zho', 'zh-hant': 'zho', 'zh-tw': 'zho', 'zh-hk': 'zho',
  en: 'eng', 'en-us': 'eng', 'en-gb': 'eng',
  ja: 'jpn', 'ja-jp': 'jpn',
  ko: 'kor', 'ko-kr': 'kor',
  es: 'spa', 'es-es': 'spa', 'es-419': 'spa',
  fr: 'fra', 'fr-fr': 'fra',
  de: 'deu', 'de-de': 'deu',
  pt: 'por', 'pt-br': 'por',
  th: 'tha', 'th-th': 'tha',
  vi: 'vie', 'vi-vn': 'vie',
  id: 'ind', 'id-id': 'ind',
  ar: 'ara'
});

export function iso639_2(locale = 'zh-CN') {
  const norm = String(locale || '').trim().toLowerCase().replace(/_/g, '-');
  if (!norm) return 'zho';
  if (ISO_639_2[norm]) return ISO_639_2[norm];
  const base = norm.split('-')[0];
  return ISO_639_2[base] ?? 'und';
}

export const DELIVERY_PROFILES = Object.freeze({
  'cn-microdrama-vertical': Object.freeze({
    id: 'cn-microdrama-vertical',
    version: '2026-12-10.1',
    label: '国内竖屏微短剧（抖音 / 红果参考）',
    market: 'CN',
    source: '国内竖屏微短剧通用交付参考 + GB 45438-2025',
    effectiveDate: '2025-09-01',
    reviewDate: '2027-03-01',
    video: Object.freeze({
      aspect: '9:16',
      minWidth: 720,
      recommendedWidth: 1080,
      minHeight: 1280,
      recommendedHeight: 1920,
      codecs: ['h264', 'hevc'],
      fpsRange: [23.9, 60],
      recommendedFps: 25,
      maxDurationSec: 240
    }),
    audio: Object.freeze({
      required: true,
      targetLufs: -14,
      lufsTolerance: 1.5,
      maxTruePeak: -1.0,
      lra: 11,
      minSampleRate: 44100,
      channels: 2
    }),
    subtitles: Object.freeze({
      requireNoOverflow: true,
      overflowToleranceSec: 0.05,
      requireNoOverlap: true,
      maxCps: 24,
      maxCharsPerLine: 20,
      language: 'zh-CN'
    }),
    safeArea: Object.freeze({ top: 0.14, bottom: 0.30, left: 0.06, right: 0.14 }),
    aiDisclosure: Object.freeze({
      required: true,
      standard: 'GB 45438-2025',
      explicitText: '内容由AI生成',
      minFontHeightRatio: 0.05,
      minDurationSec: 2.0,
      requireImplicitMetadata: true
    })
  }),

  'global-vertical-ott': Object.freeze({
    id: 'global-vertical-ott',
    version: '2026-12-10.1',
    label: '出海竖屏短剧（ReelShort / TikTok / Reels 参考）',
    market: 'GLOBAL',
    source: '海外竖屏 OTT / 短视频平台通用交付参考',
    effectiveDate: '2026-01-01',
    reviewDate: '2027-03-01',
    video: Object.freeze({
      aspect: '9:16',
      minWidth: 720,
      recommendedWidth: 1080,
      minHeight: 1280,
      recommendedHeight: 1920,
      codecs: ['h264', 'hevc'],
      fpsRange: [23.9, 60],
      recommendedFps: 30,
      maxDurationSec: 240
    }),
    audio: Object.freeze({
      required: true,
      targetLufs: -15,
      lufsTolerance: 2.0,
      maxTruePeak: -1.0,
      lra: 11,
      minSampleRate: 44100,
      channels: 2
    }),
    subtitles: Object.freeze({
      requireNoOverflow: true,
      overflowToleranceSec: 0.05,
      requireNoOverlap: true,
      maxCps: 20,
      maxCharsPerLine: 42,
      language: 'en-US'
    }),
    safeArea: Object.freeze({ top: 0.15, bottom: 0.32, left: 0.06, right: 0.15 }),
    aiDisclosure: Object.freeze({
      required: false,
      standard: 'C2PA / Platform Disclosure',
      explicitText: '',
      minFontHeightRatio: 0.04,
      minDurationSec: 2.0,
      requireImplicitMetadata: true
    })
  }),

  'broadcast-ebu-r128': Object.freeze({
    id: 'broadcast-ebu-r128',
    version: '2026-12-10.1',
    label: '广电 / 长视频母版（EBU R 128 参考）',
    market: 'BROADCAST',
    source: 'EBU R 128 / ITU-R BS.1770-4 参考规范',
    effectiveDate: '2020-08-01',
    reviewDate: '2027-06-01',
    video: Object.freeze({
      aspect: 'any',
      minWidth: 720,
      recommendedWidth: 1920,
      minHeight: 720,
      recommendedHeight: 1080,
      codecs: ['h264', 'hevc', 'prores'],
      fpsRange: [23.9, 60],
      recommendedFps: 25,
      maxDurationSec: null
    }),
    audio: Object.freeze({
      required: true,
      targetLufs: -23,
      lufsTolerance: 1.0,
      maxTruePeak: -1.0,
      lra: 12,
      minSampleRate: 44100,
      channels: 2
    }),
    subtitles: Object.freeze({
      requireNoOverflow: true,
      overflowToleranceSec: 0.05,
      requireNoOverlap: true,
      maxCps: 20,
      maxCharsPerLine: 36,
      language: 'zh-CN'
    }),
    safeArea: Object.freeze({ top: 0.05, bottom: 0.10, left: 0.05, right: 0.05 }),
    aiDisclosure: Object.freeze({
      required: false,
      standard: 'Optional Metadata',
      explicitText: '',
      minFontHeightRatio: 0.05,
      minDurationSec: 2.0,
      requireImplicitMetadata: false
    })
  }),

  'preview-internal': Object.freeze({
    id: 'preview-internal',
    version: '2026-12-10.1',
    label: '内部预览 / 试剪（基础技术核验）',
    market: 'INTERNAL',
    source: 'OpenBacklot 内部预览基线',
    effectiveDate: '2026-12-10',
    reviewDate: '2028-01-01',
    video: Object.freeze({
      aspect: 'any',
      minWidth: 320,
      recommendedWidth: 720,
      minHeight: 320,
      recommendedHeight: 1280,
      codecs: ['h264', 'hevc', 'vp9', 'av1'],
      fpsRange: [12, 60],
      recommendedFps: 24,
      maxDurationSec: null
    }),
    audio: Object.freeze({
      required: false,
      targetLufs: -16,
      lufsTolerance: 4.0,
      maxTruePeak: -0.5,
      lra: 14,
      minSampleRate: 22050,
      channels: 2
    }),
    subtitles: Object.freeze({
      requireNoOverflow: true,
      overflowToleranceSec: 0.05,
      requireNoOverlap: true,
      maxCps: 30,
      maxCharsPerLine: 48,
      language: 'zh-CN'
    }),
    safeArea: Object.freeze({ top: 0.05, bottom: 0.10, left: 0.05, right: 0.05 }),
    aiDisclosure: Object.freeze({
      required: false,
      standard: 'Internal Preview',
      explicitText: '',
      minFontHeightRatio: 0.05,
      minDurationSec: 2.0,
      requireImplicitMetadata: false
    })
  })
});

export function listDeliveryProfiles() {
  return Object.values(DELIVERY_PROFILES).map(p => ({
    id: p.id,
    version: p.version,
    label: p.label,
    market: p.market,
    source: p.source,
    effectiveDate: p.effectiveDate,
    reviewDate: p.reviewDate,
    targetLufs: p.audio.targetLufs,
    maxTruePeak: p.audio.maxTruePeak,
    aspect: p.video.aspect,
    aiDisclosureRequired: p.aiDisclosure.required
  }));
}

function mergeSection(base, patch) {
  return patch && typeof patch === 'object' ? { ...base, ...patch } : { ...base };
}

export function resolveDeliveryProfile(idOrSpec = 'cn-microdrama-vertical', overrides = null) {
  let base;
  let extra = overrides;
  if (typeof idOrSpec === 'string') {
    const key = idOrSpec.trim();
    base = DELIVERY_PROFILES[key] ?? DELIVERY_PROFILES['cn-microdrama-vertical'];
  } else if (idOrSpec && typeof idOrSpec === 'object') {
    const key = typeof idOrSpec.id === 'string' && DELIVERY_PROFILES[idOrSpec.id] ? idOrSpec.id : 'cn-microdrama-vertical';
    base = DELIVERY_PROFILES[key];
    extra = extra ? { ...idOrSpec, ...extra } : idOrSpec;
  } else {
    base = DELIVERY_PROFILES['cn-microdrama-vertical'];
  }
  if (!extra || typeof extra !== 'object') {
    return {
      ...base,
      video: { ...base.video },
      audio: { ...base.audio },
      subtitles: { ...base.subtitles },
      safeArea: { ...base.safeArea },
      aiDisclosure: { ...base.aiDisclosure }
    };
  }
  return {
    ...base,
    ...(extra.id && { id: String(extra.id) }),
    ...(extra.version && { version: String(extra.version) }),
    ...(extra.label && { label: String(extra.label) }),
    ...(extra.source && { source: String(extra.source) }),
    ...(extra.effectiveDate && { effectiveDate: String(extra.effectiveDate) }),
    ...(extra.reviewDate && { reviewDate: String(extra.reviewDate) }),
    video: mergeSection(base.video, extra.video),
    audio: mergeSection(base.audio, extra.audio),
    subtitles: mergeSection(base.subtitles, extra.subtitles),
    safeArea: mergeSection(base.safeArea, extra.safeArea),
    aiDisclosure: mergeSection(base.aiDisclosure, extra.aiDisclosure)
  };
}
