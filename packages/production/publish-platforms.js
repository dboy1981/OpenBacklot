// Multi-platform social & short-video publishing specifications (CN + GLOBAL).
// Reference catalog only: external MCP providers (e.g. AiToEarn) remain source of truth for live account/API availability.

export const PUBLISH_PLATFORM_CATALOG_VERSION = '2026-12-19.1';

export const PUBLISH_CHANNELS = Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']);

export const PUBLISH_STATES = Object.freeze([
  'packed',
  'reserved',
  'submitted',
  'awaiting_user',
  'unknown',
  'published',
  'failed',
  'cancelled'
]);

export const IN_FLIGHT_PUBLISH_STATES = Object.freeze(['reserved', 'submitted', 'awaiting_user', 'unknown']);

export const PUBLISH_PLATFORMS = Object.freeze({
  douyin: Object.freeze({
    id: 'douyin',
    name: '抖音',
    enName: 'Douyin',
    region: 'CN',
    deliveryProfile: 'cn-microdrama-vertical',
    defaultChannel: 'browser_draft',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '16:9']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 900,
      maxFileSizeMB: 4096,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 30,
      bodyMaxLen: 1000,
      supportsTags: true,
      maxTags: 5,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: '根据国内 AIGC 标识要求，AI 生成短片建议开启「AI 生成内容」声明'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'douyin',
        edition: 'cn',
        deliveryMode: 'qr_handoff',
        aiDisclosureField: null,
        requiresTwoStepQr: true,
        notes: 'AiToEarn 抖音发布走用户扫码接力（WaitingForUserAction）：先 get_channel_publish_record 取 recordId，再调 get_channel_publish_user_action 展示二维码与短链给用户手机扫码确认。'
      })
    })
  }),

  xiaohongshu: Object.freeze({
    id: 'xiaohongshu',
    name: '小红书',
    enName: 'Xiaohongshu (RedNote)',
    region: 'CN',
    deliveryProfile: 'cn-microdrama-vertical',
    defaultChannel: 'browser_draft',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://creator.xiaohongshu.com/publish/publish?source=official',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '3:4', '16:9']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 900,
      maxFileSizeMB: 5120,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: true,
      recommendedAspect: '3:4',
      width: 1080,
      height: 1440
    }),
    metadata: Object.freeze({
      titleMaxLen: 20,
      bodyMaxLen: 1000,
      supportsTags: true,
      maxTags: 10,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: '小红书视频笔记要求封面且建议勾选「AI 辅助创作 / AI 生成」声明'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'xhs',
        edition: 'cn',
        deliveryMode: 'browser_extension',
        aiDisclosureField: null,
        requiresTwoStepQr: false,
        notes: '小红书无服务端直发 API；优先走本机浏览器创作者后台半自动草稿箱（browser_draft），或配合 AiToEarn 浏览器插件并回填作品链接。'
      })
    })
  }),

  wechat_channels: Object.freeze({
    id: 'wechat_channels',
    name: '微信视频号',
    enName: 'WeChat Channels',
    region: 'CN',
    deliveryProfile: 'cn-microdrama-vertical',
    defaultChannel: 'browser_draft',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://channels.weixin.qq.com/platform/post/create',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '16:9', '3:4']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 3600,
      maxFileSizeMB: 4096,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: true,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 16,
      bodyMaxLen: 1000,
      supportsTags: true,
      maxTags: 10,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: '视频号无公开服务端直发接口；请在创作者后台勾选 AI 生成声明并确认发布'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'wxSph',
        edition: 'cn',
        deliveryMode: 'browser_extension',
        aiDisclosureField: null,
        requiresTwoStepQr: false,
        notes: '微信视频号无服务端直发 API；优先走本机浏览器创作者后台半自动草稿箱（browser_draft），或配合 AiToEarn 浏览器插件发布后登记链接。'
      })
    })
  }),

  bilibili: Object.freeze({
    id: 'bilibili',
    name: '哔哩哔哩（B站）',
    enName: 'Bilibili',
    region: 'CN',
    deliveryProfile: 'youtube-1080p',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://member.bilibili.com/platform/upload/video/frame',
    video: Object.freeze({
      preferredAspects: Object.freeze(['16:9', '9:16']),
      adaptTargetAspect: '16:9',
      adaptSize: Object.freeze({ width: 1920, height: 1080 }),
      minDurationSec: 1,
      maxDurationSec: 36000,
      maxFileSizeMB: 8192,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: true,
      recommendedAspect: '16:9',
      width: 1280,
      height: 720
    }),
    metadata: Object.freeze({
      titleMaxLen: 80,
      bodyMaxLen: 2000,
      supportsTags: true,
      minTags: 1,
      maxTags: 10,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'B站投稿至少需要 1 个标签与分区（tid），AI 内容建议勾选 AI 创作声明'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'bilibili',
        edition: 'cn',
        deliveryMode: 'server_api',
        aiDisclosureField: null,
        requiresTwoStepQr: false,
        notes: 'B站支持服务端直发；调 AiToEarn MCP 时需确保 body 中包含至少 1 个 #标签，并按 get_channel_platform 选分区 tid 与转载/原创标记。'
      })
    })
  }),

  kuaishou: Object.freeze({
    id: 'kuaishou',
    name: '快手',
    enName: 'Kuaishou',
    region: 'CN',
    deliveryProfile: 'cn-microdrama-vertical',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://cp.kuaishou.com/article/publish/video',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '16:9']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 900,
      maxFileSizeMB: 4096,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 50,
      bodyMaxLen: 500,
      supportsTags: true,
      maxTags: 5,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: '快手支持服务端直发或创作者后台上传，AI 生成内容建议声明'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'kwai',
        edition: 'cn',
        deliveryMode: 'server_api',
        aiDisclosureField: null,
        requiresTwoStepQr: false,
        notes: '快手支持服务端 OAuth 发布；先调 list_channel_platforms 与 list_channel_accounts 确认已绑定账号状态。'
      })
    })
  }),

  tiktok: Object.freeze({
    id: 'tiktok',
    name: 'TikTok',
    enName: 'TikTok',
    region: 'GLOBAL',
    deliveryProfile: 'global-vertical-ott',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://www.tiktok.com/tiktokstudio/upload',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '16:9']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 600,
      maxFileSizeMB: 4096,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 150,
      bodyMaxLen: 2200,
      supportsTags: true,
      maxTags: 10,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'AI-generated videos should enable TikTok AIGC disclosure (is_aigc=true).'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'tiktok',
        edition: 'ai',
        deliveryMode: 'server_api',
        aiDisclosureField: 'is_aigc',
        requiresTwoStepQr: false,
        notes: 'TikTok 支持服务端直发；默认传 is_aigc=true（除非用户明确关闭），话题作为 #hashtag 写入 body。'
      })
    })
  }),

  youtube_shorts: Object.freeze({
    id: 'youtube_shorts',
    name: 'YouTube Shorts',
    enName: 'YouTube Shorts',
    region: 'GLOBAL',
    deliveryProfile: 'global-vertical-ott',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://studio.youtube.com',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16', '1:1']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 1,
      maxDurationSec: 180,
      maxFileSizeMB: 4096,
      codecs: Object.freeze(['h264', 'hevc'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 100,
      bodyMaxLen: 5000,
      supportsTags: true,
      maxTags: 15,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'YouTube Shorts must be vertical/square (<= 180s). Declare synthetic media via containsSyntheticMedia=true.'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'youtube',
        edition: 'ai',
        deliveryMode: 'server_api',
        aiDisclosureField: 'containsSyntheticMedia',
        requiresTwoStepQr: false,
        notes: 'YouTube Shorts 复用 YouTube 服务端发布通道；默认声明 containsSyntheticMedia=true，并建议带上 #Shorts。'
      })
    })
  }),

  youtube: Object.freeze({
    id: 'youtube',
    name: 'YouTube（横屏）',
    enName: 'YouTube',
    region: 'GLOBAL',
    deliveryProfile: 'youtube-1080p',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://studio.youtube.com',
    video: Object.freeze({
      preferredAspects: Object.freeze(['16:9', '9:16']),
      adaptTargetAspect: '16:9',
      adaptSize: Object.freeze({ width: 1920, height: 1080 }),
      minDurationSec: 1,
      maxDurationSec: 43200,
      maxFileSizeMB: 16384,
      codecs: Object.freeze(['h264', 'hevc', 'prores'])
    }),
    cover: Object.freeze({
      required: true,
      recommendedAspect: '16:9',
      width: 1280,
      height: 720
    }),
    metadata: Object.freeze({
      titleMaxLen: 100,
      bodyMaxLen: 5000,
      supportsTags: true,
      maxTags: 15,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'Declare altered/synthetic AI media via containsSyntheticMedia=true.'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'youtube',
        edition: 'ai',
        deliveryMode: 'server_api',
        aiDisclosureField: 'containsSyntheticMedia',
        requiresTwoStepQr: false,
        notes: 'YouTube 支持服务端直发；调 AiToEarn MCP 时默认声明 containsSyntheticMedia=true，并附带 16:9 封面。'
      })
    })
  }),

  instagram_reels: Object.freeze({
    id: 'instagram_reels',
    name: 'Instagram Reels',
    enName: 'Instagram Reels',
    region: 'GLOBAL',
    deliveryProfile: 'global-vertical-ott',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://www.instagram.com/',
    video: Object.freeze({
      preferredAspects: Object.freeze(['9:16']),
      adaptTargetAspect: '9:16',
      adaptSize: Object.freeze({ width: 1080, height: 1920 }),
      minDurationSec: 3,
      maxDurationSec: 180,
      maxFileSizeMB: 1024,
      codecs: Object.freeze(['h264'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '9:16',
      width: 1080,
      height: 1920
    }),
    metadata: Object.freeze({
      titleMaxLen: 0,
      bodyMaxLen: 2200,
      supportsTags: true,
      maxTags: 15,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'Instagram Reels uses caption body + hashtags; select reel mode on MCP relay.'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'instagram',
        mode: 'reel',
        edition: 'ai',
        deliveryMode: 'server_api',
        aiDisclosureField: null,
        requiresTwoStepQr: false,
        notes: 'Instagram 视频请选用 reel 模式创建工具（如 create_instagram_reel_publish_flow），不要误选 post/image 模式。'
      })
    })
  }),

  x: Object.freeze({
    id: 'x',
    name: 'X (Twitter)',
    enName: 'X (Twitter)',
    region: 'GLOBAL',
    deliveryProfile: 'youtube-1080p',
    defaultChannel: 'mcp_relay',
    supportedChannels: Object.freeze(['local_pack', 'browser_draft', 'mcp_relay']),
    creatorUrl: 'https://x.com/compose/post',
    video: Object.freeze({
      preferredAspects: Object.freeze(['16:9', '9:16', '1:1']),
      adaptTargetAspect: '16:9',
      adaptSize: Object.freeze({ width: 1920, height: 1080 }),
      minDurationSec: 0.5,
      maxDurationSec: 140,
      maxFileSizeMB: 512,
      codecs: Object.freeze(['h264'])
    }),
    cover: Object.freeze({
      required: false,
      recommendedAspect: '16:9',
      width: 1280,
      height: 720
    }),
    metadata: Object.freeze({
      titleMaxLen: 0,
      bodyMaxLen: 280,
      supportsTags: true,
      maxTags: 5,
      tagPlacement: 'body_hashtag',
      aiDisclosureDefault: true,
      aiDisclosureNote: 'Standard X posts are capped at 280 characters; set made_with_ai=true for AI media.'
    }),
    mcpAdapters: Object.freeze({
      aitoearn: Object.freeze({
        slug: 'twitter',
        edition: 'ai',
        deliveryMode: 'server_api',
        aiDisclosureField: 'made_with_ai',
        requiresTwoStepQr: false,
        notes: 'X（Twitter）支持服务端直发；默认传 made_with_ai=true，注意正文加话题总长度不超过 280 字符。'
      })
    })
  })
});

const PLATFORM_ALIASES = Object.freeze({
  dy: 'douyin',
  '抖音': 'douyin',
  xhs: 'xiaohongshu',
  rednote: 'xiaohongshu',
  '小红书': 'xiaohongshu',
  wxsph: 'wechat_channels',
  wx_sph: 'wechat_channels',
  sph: 'wechat_channels',
  '视频号': 'wechat_channels',
  '微信视频号': 'wechat_channels',
  bili: 'bilibili',
  'b站': 'bilibili',
  '哔哩哔哩': 'bilibili',
  ks: 'kuaishou',
  kwai: 'kuaishou',
  '快手': 'kuaishou',
  tt: 'tiktok',
  yt: 'youtube',
  yt_shorts: 'youtube_shorts',
  shorts: 'youtube_shorts',
  ig: 'instagram_reels',
  instagram: 'instagram_reels',
  reels: 'instagram_reels',
  twitter: 'x'
});

const ASPECT_RATIO_VALUES = Object.freeze({
  '9:16': 9 / 16,
  '16:9': 16 / 9,
  '3:4': 3 / 4,
  '4:3': 4 / 3,
  '1:1': 1
});

export function normalizePlatformId(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return null;
  if (Object.hasOwn(PUBLISH_PLATFORMS, key)) return key;
  if (Object.hasOwn(PLATFORM_ALIASES, key)) return PLATFORM_ALIASES[key];
  return null;
}

export function getPublishPlatform(raw) {
  const id = normalizePlatformId(raw);
  return id ? PUBLISH_PLATFORMS[id] : null;
}

export function listPublishPlatforms({ region = null } = {}) {
  const want = region ? String(region).trim().toUpperCase() : null;
  return Object.values(PUBLISH_PLATFORMS).filter(p => !want || want === 'ALL' || p.region === want);
}

export function normalizeTags(rawTags, maxTags = 15) {
  const items = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string'
      ? rawTags.split(/[\s,，、;；]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clean = String(raw ?? '').trim().replace(/^#+/, '').replace(/[#\r\n\t]+/g, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (maxTags > 0 && out.length >= maxTags) break;
  }
  return out;
}

export function packBodyWithHashtags(body = '', tags = [], { supportsTags = true } = {}) {
  const text = String(body ?? '').trim();
  if (!supportsTags) return text;
  const normalized = normalizeTags(tags, 30);
  if (!normalized.length) return text;
  const existing = new Set([...text.matchAll(/#([^\s#]+)/g)].map(m => m[1].toLowerCase()));
  const missing = normalized.filter(t => !existing.has(t.toLowerCase())).map(t => '#' + t);
  if (!missing.length) return text;
  return text ? `${text}\n${missing.join(' ')}` : missing.join(' ');
}

export function aspectMatchesAny(width, height, preferredAspects = []) {
  if (!width || !height || !preferredAspects.length) return { matches: true, ratio: null };
  const ratio = width / height;
  for (const label of preferredAspects) {
    const target = ASPECT_RATIO_VALUES[label];
    if (!target) return { matches: true, ratio, matched: label };
    if (Math.abs(ratio - target) / target <= 0.06) return { matches: true, ratio, matched: label };
  }
  return { matches: false, ratio, matched: null };
}

export function evaluatePlatformPreflight(platformSpec, { probeInfo = null, sizeBytes = null, title = '', body = '', tags = [], hasCover = false, aiDisclosure = true } = {}) {
  const checks = [];
  const errors = [];
  const warnings = [];
  const push = (id, level, ok, requirement, observed, hint = null) => {
    const item = { id, level, verdict: ok ? 'pass' : (level === 'error' ? 'fail' : 'warn'), requirement, observed, ...(hint && !ok ? { hint } : {}) };
    checks.push(item);
    if (!ok) {
      if (level === 'error') errors.push(item);
      else warnings.push(item);
    }
  };

  const duration = Number(probeInfo?.duration);
  if (Number.isFinite(duration) && duration > 0) {
    const within = duration >= platformSpec.video.minDurationSec && duration <= platformSpec.video.maxDurationSec;
    push(
      'video.duration',
      'error',
      within,
      `${platformSpec.video.minDurationSec}–${platformSpec.video.maxDurationSec}s`,
      `${duration.toFixed(1)}s`,
      duration > platformSpec.video.maxDurationSec ? `成片超出 ${platformSpec.name} 时长上限，请裁切或分上下集` : '视频过短'
    );
  } else {
    push('video.duration', 'warn', false, `${platformSpec.video.minDurationSec}–${platformSpec.video.maxDurationSec}s`, '未测得时长', '安装 ffprobe 后可自动核验时长');
  }

  const width = Number(probeInfo?.video?.width);
  const height = Number(probeInfo?.video?.height);
  if (width > 0 && height > 0) {
    const asp = aspectMatchesAny(width, height, platformSpec.video.preferredAspects);
    push(
      'video.aspect',
      'warn',
      asp.matches,
      platformSpec.video.preferredAspects.join(' / '),
      `${width}×${height}`,
      `画幅与 ${platformSpec.name} 推荐比例不一致，可在打包时传 adapt=true 生成 ${platformSpec.video.adaptTargetAspect} 适配版`
    );
  }

  const codec = String(probeInfo?.video?.codec || '').toLowerCase();
  if (codec) {
    const okCodec = platformSpec.video.codecs.includes(codec);
    push('video.codec', 'warn', okCodec, platformSpec.video.codecs.join('/'), codec, '传 adapt=true 可转码为通用 H.264/AAC MP4');
  }

  if (Number.isFinite(sizeBytes) && sizeBytes > 0) {
    const mb = sizeBytes / (1024 * 1024);
    push(
      'video.size',
      'error',
      mb <= platformSpec.video.maxFileSizeMB,
      `<= ${platformSpec.video.maxFileSizeMB} MB`,
      `${mb.toFixed(1)} MB`,
      '文件超出平台体积限制，可传 adapt=true 压缩码率'
    );
  }

  if (platformSpec.cover.required) {
    push(
      'cover.required',
      'error',
      Boolean(hasCover),
      `必填（推荐 ${platformSpec.cover.recommendedAspect}）`,
      hasCover ? '已准备封面图' : '缺少封面图',
      '请提供 coverPath 或确保本机 FFmpeg 可用以便自动抽帧生成封面'
    );
  } else {
    push('cover.optional', 'warn', Boolean(hasCover), `建议提供（${platformSpec.cover.recommendedAspect}）`, hasCover ? '已准备封面图' : '未提供封面图');
  }

  const cleanTitle = String(title ?? '').trim();
  if (platformSpec.metadata.titleMaxLen > 0) {
    push(
      'meta.title',
      'error',
      cleanTitle.length > 0 && cleanTitle.length <= platformSpec.metadata.titleMaxLen,
      `1–${platformSpec.metadata.titleMaxLen} 字`,
      `${cleanTitle.length} 字`,
      cleanTitle.length === 0 ? '请填写标题' : `标题超出 ${platformSpec.metadata.titleMaxLen} 字上限，请精简`
    );
  }

  const packedBody = packBodyWithHashtags(body, tags, { supportsTags: platformSpec.metadata.supportsTags });
  push(
    'meta.body',
    'error',
    packedBody.length <= platformSpec.metadata.bodyMaxLen,
    `<= ${platformSpec.metadata.bodyMaxLen} 字`,
    `${packedBody.length} 字`,
    `正文含话题超出 ${platformSpec.metadata.bodyMaxLen} 字上限，请精简文案或减少标签`
  );

  const normalizedTags = normalizeTags(tags, 50);
  const minTags = platformSpec.metadata.minTags ?? 0;
  if (minTags > 0) {
    push(
      'meta.minTags',
      'error',
      normalizedTags.length >= minTags,
      `>= ${minTags} 个标签`,
      `${normalizedTags.length} 个标签`,
      `${platformSpec.name} 发布至少需要 ${minTags} 个话题标签`
    );
  }
  if (platformSpec.metadata.maxTags > 0) {
    push(
      'meta.maxTags',
      'warn',
      normalizedTags.length <= platformSpec.metadata.maxTags,
      `<= ${platformSpec.metadata.maxTags} 个标签`,
      `${normalizedTags.length} 个标签`,
      `超出推荐标签数，建议精简至 ${platformSpec.metadata.maxTags} 个以内`
    );
  }

  if (platformSpec.metadata.aiDisclosureDefault) {
    push(
      'compliance.aiDisclosure',
      'warn',
      Boolean(aiDisclosure),
      '建议开启 AI 生成内容声明',
      aiDisclosure ? '已声明 AI 生成' : '未开启 AI 声明',
      platformSpec.metadata.aiDisclosureNote
    );
  }

  return {
    ok: errors.length === 0,
    verdict: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    errorCount: errors.length,
    warningCount: warnings.length,
    checks,
    errors,
    warnings
  };
}

const BROWSER_FORM_GUIDES = Object.freeze({
  douyin: Object.freeze({
    postLoginEntry: '登录完成后若跳转到 /creator-micro/home，先点击左侧「发布视频」或直接导航至 /creator-micro/content/upload。',
    uploadReadyCue: '页面切入 /creator-micro/content/post/video 或出现「填写作品标题」与「添加作品简介」输入框后，立即开始自动填表。',
    titleCue: '在「填写作品标题」输入框填入标题（<= 30 字）。',
    bodyCue: '在「添加作品简介」富文本区域填入正文；每个话题逐个输入 #话题名 并按 Enter/点选下拉项转为正式蓝色话题标签。',
    tagMode: 'inline_hashtag_enter',
    coverCue: '点击「选择封面」→「上传封面」上传 cover.jpg（若宿主浏览器上传被沙箱限制，可请用户顺手拖入或在页面挑帧）。',
    aiDisclosureCue: '展开「声明与权益 / 自主声明」，勾选「内容由 AI 生成 / 虚拟演绎」（aiDisclosure=true 时开启）。',
    draftCue: '如需暂存可点「存草稿」；否则停在已填好的发布表单页即可。',
    neverClick: '发布'
  }),
  xiaohongshu: Object.freeze({
    postLoginEntry: '登录后确认位于「上传视频」标签页（不是「上传图文」）。',
    uploadReadyCue: '视频开始上传并展开标题、正文、封面表单后，立即开始自动填表。',
    titleCue: '在「填写标题会有更多赞哦」输入框填入标题（<= 20 字）。',
    bodyCue: '在正文框填入文案，逐个输入 #话题 并选择弹出的话题联想项转为正式标签。',
    tagMode: 'inline_hashtag_enter',
    coverCue: '小红书要求封面：点击「设置封面」→「上传封面」上传 3:4 封面图（若上传受沙箱限制，请用户手动选入 cover.jpg）。',
    aiDisclosureCue: '在底部「内容声明 / 自主声明」中勾选「AI 辅助创作 / AI 生成内容」。',
    draftCue: '可点「暂存离开」存草稿，或停在发布页待用户复核。',
    neverClick: '发布'
  }),
  wechat_channels: Object.freeze({
    postLoginEntry: '扫码登录视频号助手后确认进入「发表视频」（/platform/post/create）。',
    uploadReadyCue: '视频开始上传并显示描述、短标题、封面区域后，立即开始自动填表。',
    titleCue: '在「短标题」输入框填入精简标题（<= 16 字，勿含特殊标点）。',
    bodyCue: '在「视频描述」输入正文，逐个输入 #话题 并回车或点选话题项。',
    tagMode: 'inline_hashtag_enter',
    coverCue: '点击「更换封面」上传 cover.jpg（若上传受沙箱限制，请用户手动选入）。',
    aiDisclosureCue: '在「内容声明 / 原创声明」区域按需勾选「AI 生成内容声明」。',
    draftCue: '可点「保存草稿」，或停在「发表」按钮前待用户确认。',
    neverClick: '发表'
  }),
  bilibili: Object.freeze({
    postLoginEntry: '登录后进入创作中心「视频投稿」页（/platform/upload/video/frame）。',
    uploadReadyCue: '视频上传条出现并展开基本设置表单（标题、类型、分区、标签、简介）后，立即开始自动填表。',
    titleCue: '在「标题」输入框填入标题（<= 80 字）。',
    bodyCue: '将正文填入「简介」，并在独立「标签」输入框逐个输入标签名按 Enter 生成标签芯片（B站至少 1 个标签）；类型选「自制」并确认合适分区。',
    tagMode: 'separate_tag_box',
    coverCue: '点击「上传封面」上传 16:9 cover.jpg（若上传受沙箱限制，请用户手动选入）。',
    aiDisclosureCue: '在「更多设置 / 创作者声明」勾选「AI 辅助创作 / AI 生成」。',
    draftCue: '可点「存草稿」，或停在「立即投稿」按钮前待用户核对分区与画面。',
    neverClick: '立即投稿'
  }),
  kuaishou: Object.freeze({
    postLoginEntry: '登录后确认位于快手创作者服务平台「发布视频」页。',
    uploadReadyCue: '视频上传并展开「作品描述」表单后，立即开始自动填表。',
    titleCue: '若页面提供独立标题框则填入标题（<= 50 字），否则将标题置于作品描述首行。',
    bodyCue: '在「作品描述」填入正文，逐个输入 #话题 并选择下拉标签。',
    tagMode: 'inline_hashtag_enter',
    coverCue: '在「设置封面」上传 cover.jpg（受沙箱限制时由用户选入）。',
    aiDisclosureCue: '在「声明」区域勾选「AI 生成内容」声明。',
    draftCue: '停在「发布」按钮前（或保存草稿）待用户确认。',
    neverClick: '发布'
  }),
  tiktok: Object.freeze({
    postLoginEntry: 'Sign in and ensure TikTok Studio Upload (/tiktokstudio/upload) is active.',
    uploadReadyCue: 'Once the video file attaches and the Description / Details form renders, auto-fill all fields.',
    titleCue: 'TikTok uses a unified Description field; lead with the title if distinct from body.',
    bodyCue: 'Fill Description with body text and type each #hashtag selecting the suggestion chip.',
    tagMode: 'inline_hashtag_enter',
    coverCue: 'Click Edit cover → Upload cover to attach cover.jpg (or ask user to pick if sandboxed).',
    aiDisclosureCue: 'Expand "Show more" and enable the "AI-generated content" disclosure toggle.',
    draftCue: 'Click "Save draft" if requested, or stop before the final "Post" button.',
    neverClick: 'Post'
  }),
  youtube_shorts: Object.freeze({
    postLoginEntry: 'In YouTube Studio, click Create → Upload videos if the upload modal is not open.',
    uploadReadyCue: 'Once the video starts uploading and the Details dialog opens, auto-fill Title, Description, Audience, and Altered content.',
    titleCue: 'Fill Title (<= 100 chars) and keep #Shorts in title or description.',
    bodyCue: 'Fill Description with body and #hashtags; optionally expand "Show more" to add Tags.',
    tagMode: 'inline_text',
    coverCue: 'Shorts thumbnails are usually selected on mobile/auto-frame; upload thumbnail only if enabled.',
    aiDisclosureCue: 'Expand "Show more" → "Altered content" → select "Yes" when aiDisclosure=true.',
    draftCue: 'Leave as Draft or stop before clicking "Publish" / "Save" on the Visibility step.',
    neverClick: 'Publish'
  }),
  youtube: Object.freeze({
    postLoginEntry: 'In YouTube Studio, click Create → Upload videos if the upload modal is not open.',
    uploadReadyCue: 'Once the video starts uploading and the Details dialog opens, auto-fill all fields.',
    titleCue: 'Fill Title (<= 100 chars).',
    bodyCue: 'Fill Description with body text and hashtags; expand "Show more" to add Tags in the Tags box.',
    tagMode: 'separate_tag_box',
    coverCue: 'Click "Upload file" under Thumbnail to attach the 16:9 cover.jpg (or prompt user if sandboxed).',
    aiDisclosureCue: 'Expand "Show more" → "Altered content" → select "Yes" when aiDisclosure=true.',
    draftCue: 'Leave saved as Draft or stop on the Visibility step before clicking "Publish".',
    neverClick: 'Publish'
  }),
  instagram_reels: Object.freeze({
    postLoginEntry: 'On Instagram web, click Create (+) → Post to open the media upload dialog.',
    uploadReadyCue: 'After selecting the video and advancing through Crop/Cover to the Caption screen, auto-fill Caption and AI label.',
    titleCue: 'Instagram Reels has no separate title field; include the hook in the first line of Caption.',
    bodyCue: 'Fill Caption with body text and #hashtags (<= 2200 chars).',
    tagMode: 'inline_text',
    coverCue: 'On the Cover step, choose "Select from computer" for cover.jpg (or pick a frame if sandboxed).',
    aiDisclosureCue: 'Enable the "Add AI label" / AI-generated disclosure toggle if shown.',
    draftCue: 'Stop right before clicking "Share" so the user can review.',
    neverClick: 'Share'
  }),
  x: Object.freeze({
    postLoginEntry: 'Open x.com/compose/post while signed in.',
    uploadReadyCue: 'Once the video attaches to the post composer, fill the post text.',
    titleCue: 'X has no separate title field; keep full post + hashtags <= 280 characters.',
    bodyCue: 'Fill the post composer with the packed body and #hashtags.',
    tagMode: 'inline_text',
    coverCue: 'X uses the video frame or Media Studio thumbnail; no separate cover upload is needed on the basic composer.',
    aiDisclosureCue: 'Enable any AI/synthetic media label if provided in the composer.',
    draftCue: 'Save to Drafts or stop before clicking "Post".',
    neverClick: 'Post'
  })
});

export function buildBrowserHandoff(platformSpec, { packId = null, packDir = null, videoPath, coverPath, subtitlePath, title, body, tags, aiDisclosure }) {
  const packedBody = packBodyWithHashtags(body, tags, { supportsTags: platformSpec.metadata.supportsTags });
  const guide = BROWSER_FORM_GUIDES[platformSpec.id] || BROWSER_FORM_GUIDES.douyin;
  const normalizedTags = normalizeTags(tags, platformSpec.metadata.maxTags);
  const fieldOrder = [
    ...(platformSpec.metadata.titleMaxLen > 0
      ? [{ key: 'title', label: '标题', maxLen: platformSpec.metadata.titleMaxLen, value: title, cue: guide.titleCue }]
      : []),
    { key: 'body_and_tags', label: '正文与话题', maxLen: platformSpec.metadata.bodyMaxLen, tagMode: guide.tagMode, value: packedBody, tags: normalizedTags, cue: guide.bodyCue },
    ...(coverPath ? [{ key: 'cover', label: '封面图', required: Boolean(platformSpec.cover?.required), value: coverPath, cue: guide.coverCue }] : []),
    ...(aiDisclosure ? [{ key: 'ai_disclosure', label: 'AI 生成声明', value: true, cue: guide.aiDisclosureCue }] : []),
    { key: 'stop_before', label: '安全停止点', draftCue: guide.draftCue, neverClick: guide.neverClick }
  ];

  return {
    kind: 'browser_draft',
    platform: platformSpec.id,
    platformName: platformSpec.name,
    creatorUrl: platformSpec.creatorUrl,
    stopBeforePublish: true,
    fields: {
      ...(platformSpec.metadata.titleMaxLen > 0 ? { title } : {}),
      body: packedBody,
      tags: normalizedTags,
      aiDisclosure: Boolean(aiDisclosure),
      ...(packId ? { packId } : {}),
      ...(packDir ? { packDir } : {}),
      videoPath,
      ...(coverPath ? { coverPath } : {}),
      ...(subtitlePath ? { subtitlePath } : {})
    },
    formGuide: {
      postLoginEntry: guide.postLoginEntry,
      uploadReadyCue: guide.uploadReadyCue,
      tagMode: guide.tagMode,
      draftCue: guide.draftCue,
      neverClick: guide.neverClick,
      fieldOrder
    },
    uploadStrategy: {
      preferredOrder: ['direct', 'workspace_stage', 'user_drop_then_autofill'],
      direct: '优先直接把 fields.videoPath（及 fields.coverPath）传给宿主浏览器的上传工具（Chrome DevTools MCP / Puppeteer MCP 或已将 OpenBacklot 目录加入允许根的 Playwright MCP 可直接成功）。',
      workspaceStage: '若使用 Playwright MCP 等限制在“当前工作区目录”内的浏览器工具并报错拒绝读取外部路径：先调用 compose_episode(action="publish", publish={mode:"stage_upload", packId, targetDir:"<当前已授权工作区目录>"}) 将视频与封面零拷贝/临时暂存到工作区，完成 upload 后立即调用 publish={mode:"unstage_upload", packId, stageDir} 清理，再继续按 formGuide 填满整个表单。',
      userDropThenAutofill: '若宿主浏览器将上传路径严格锁定在宿主私有内部目录（如 Cindy cindy_browser 的 media/inbound 或未配置白名单的 OpenClaw）：严禁把文件复制到宿主私有目录绕过限制，但也不要放弃自动填表！应保持已登录的创作者上传页聚焦，把 fields.packDir 展示给用户（或提示在工作台点「打开目录」）并仅交接“拖入视频”这一步（Cindy 可调用 request_input_handoff）；用户拖入视频、页面进入表单页后，Agent 立即接管并按 formGuide 自动填完标题、正文话题与 AI 声明，停在最终发布按钮前。',
      neverBypassRule: '禁止向宿主私有运行时目录（如 Library/Application Support/Cindy、.openclaw 等）写入文件以绕过上传沙箱，禁止自动点击最终发布按钮或绕过登录/验证码。'
    },
    uploadFallback: {
      packDir: packDir || null,
      whenBlockedBySandbox: '若宿主浏览器上传工具因目录沙箱限制拒绝读取发行包路径（例如仅允许特定 inbound 媒体目录），禁止擅自将文件复制到宿主内部目录绕过限制；先判断是否属于工作区受限型（Playwright MCP 可走 stage_upload 到当前授权工作区），否则改为告知用户发行包目录并请用户在已打开的创作者页手动拖入/选入视频，上传进入表单页后 Agent 立即继续按 formGuide 自动填写标题、正文话题与 AI 生成声明并停在发布前。'
    },
    steps: [
      `打开用户已登录的创作者后台：${platformSpec.creatorUrl}（如遇未登录或人机校验/验证码，立即暂停交由用户人工完成，禁止绕过；${guide.postLoginEntry}）`,
      `上传本机视频文件：${videoPath}（按 uploadStrategy：先直传；Playwright MCP 工作区受限时用 publish.mode="stage_upload" 暂存到已授权工作区上传并立刻 unstage_upload；若被宿主私有目录沙箱拒绝，勿复制到内部目录，请用户在当前页拖入视频后立即续接填表）`,
      `确认进入表单页（${guide.uploadReadyCue}），依次自动填写以下全部字段：`,
      ...(platformSpec.metadata.titleMaxLen > 0 ? [`填入标题（<= ${platformSpec.metadata.titleMaxLen} 字）：${title}（${guide.titleCue}）`] : []),
      `填入正文与话题：${packedBody.slice(0, 120)}${packedBody.length > 120 ? '…' : ''}（${guide.bodyCue}）`,
      ...(coverPath ? [`设置封面图：${coverPath}（${guide.coverCue}）`] : []),
      ...(aiDisclosure ? [`开启 AI 生成声明：${guide.aiDisclosureCue}`] : []),
      `【安全停止点】${guide.draftCue}切勿自动点击「${guide.neverClick}」；提醒用户核对画面、封面与文案后亲手发布，再把作品链接回填至 OB 发布台账。`
    ]
  };
}

export function buildMcpAdapterPayload(platformSpec, { provider = 'mcp:aitoearn', title, body, tags, aiDisclosure, videoPath, coverPath, scheduledAt = null }) {
  const cleanProvider = String(provider || 'mcp:aitoearn');
  const isAiToEarn = /aitoearn/i.test(cleanProvider);
  const packedBody = packBodyWithHashtags(body, tags, { supportsTags: platformSpec.metadata.supportsTags });
  const aito = platformSpec.mcpAdapters?.aitoearn ?? null;
  const aiOption = (aito?.aiDisclosureField && aiDisclosure) ? { [aito.aiDisclosureField]: true } : {};

  if (isAiToEarn && aito) {
    return {
      provider: cleanProvider,
      adapter: 'aitoearn',
      platformSlug: aito.slug,
      ...(aito.mode ? { publishMode: aito.mode } : {}),
      edition: aito.edition,
      deliveryMode: aito.deliveryMode,
      requiresTwoStepQr: Boolean(aito.requiresTwoStepQr),
      notes: aito.notes,
      payload: {
        ...(platformSpec.metadata.titleMaxLen > 0 ? { title } : {}),
        body: packedBody,
        ...(scheduledAt ? { publishAt: scheduledAt } : {}),
        options: aiOption,
        localMedia: { videoPath, ...(coverPath ? { coverPath } : {}) }
      },
      checklist: [
        '1. 先调用 list_channel_platforms 与 get_channel_platform 核对当前站点支持的平台与实时字段约束。',
        '2. 调用 list_channel_accounts 确认可用账号；多个可用账号时请用户指定。',
        '3. 通过 request_file_upload / confirm_file_upload 上传本机视频（及必填封面）到已授权站点。',
        aito.deliveryMode === 'browser_extension'
          ? '4. 该平台无服务端直发 API，请改走 browser_draft 或使用对应浏览器插件完成后回填 workUrl。'
          : aito.requiresTwoStepQr
            ? '4. 创建发布流后立即调 compose_episode(action="publish", publish={mode:"record", state:"submitted", ...})，随后按两步法查 get_channel_publish_record → get_channel_publish_user_action 获取二维码并登记 awaiting_user。'
            : '4. 创建发布流后立即登记 submitted（带 externalFlowId / externalTaskId）；若调用超时或结果不明，先登记 state="unknown" 并回查原记录，严禁盲目重发。'
      ]
    };
  }

  return {
    provider: cleanProvider,
    adapter: 'generic_mcp',
    platformSlug: platformSpec.id,
    deliveryMode: 'mcp_relay',
    payload: {
      platform: platformSpec.id,
      ...(platformSpec.metadata.titleMaxLen > 0 ? { title } : {}),
      body: packedBody,
      tags: normalizeTags(tags, platformSpec.metadata.maxTags),
      aiDisclosure: Boolean(aiDisclosure),
      ...(scheduledAt ? { publishAt: scheduledAt } : {}),
      localMedia: { videoPath, ...(coverPath ? { coverPath } : {}) }
    },
    checklist: [
      '1. 确认目标 MCP 发布工具已连接且账号已登录。',
      '2. 提交后立即将外部任务编号登记到 OB 发布台账（state="submitted"）。',
      '3. 若调用超时或结果不明，登记 state="unknown" 并先按原任务编号回查，严禁重复提交。'
    ]
  };
}
