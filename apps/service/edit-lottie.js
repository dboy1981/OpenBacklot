import { getAssetPack, readLottieSticker } from '../../packages/project/asset-library.js';
import { loadLottieRuntime } from '../../packages/project/asset-pack.js';
import { LOTTIE_BUNDLE } from '../../packages/media/lottie.js';
import { ProjectError } from '../../packages/project/index.js';

const invalid = message => { throw new ProjectError('INVALID', message); };

export function resolveLottieAssets(refs, { homeDir, projectRoot }) {
  if (!refs || typeof refs !== 'object' || Array.isArray(refs) || !Object.keys(refs).length || Object.keys(refs).length > 8) {
    invalid('lottieAssets 须为 1–8 个贴纸引用');
  }
  const assets = Object.create(null), warnings = [];
  let total = 0;
  try {
    for (const [key, ref] of Object.entries(refs)) {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(key) || key === '__proto__' ||
          typeof ref !== 'string' || !/^pack:[a-z0-9][a-z0-9_-]{1,63}$/.test(ref)) invalid('Lottie 贴纸须用键名引用 pack:<id>');
      const pack = getAssetPack({ home: homeDir, projectRoot, kind: 'sticker', id: ref.slice(5) });
      if (pack?.format !== 'lottie') throw new ProjectError('NOT_FOUND', '找不到已安装的资源包动效模板或 Lottie 贴纸：' + ref);
      const { data, meta, bytes } = readLottieSticker(pack);
      total += bytes;
      if (total > 24 * 1024 * 1024) invalid('Lottie 贴纸总大小超过 24 MiB');
      assets[key] = data;
      if (meta.warning) warnings.push({ key, ref, message: meta.warning });
    }
    return { lottieAssets: { ...refs }, [LOTTIE_BUNDLE]: { player: loadLottieRuntime(homeDir), assets, warnings } };
  } catch (err) {
    if (err instanceof ProjectError) throw err;
    invalid(err.message);
  }
}

export function stickerMotion(spec, context) {
  if (spec.lottie != null && (typeof spec.lottie !== 'object' || Array.isArray(spec.lottie))) invalid('lottie 须为播放参数对象');
  const bundle = resolveLottieAssets({ sticker: spec.template }, context);
  const { fr, ip, op } = bundle[LOTTIE_BUNDLE].assets.sticker;
  const { loop = true, speed = 1, startAt = 0, scale = 1, x = 0.5, y = 0.5 } = spec.lottie ?? {};
  if (typeof loop !== 'boolean' || ![speed, startAt, scale, x, y].every(Number.isFinite) ||
      speed <= 0 || speed > 100 || startAt < 0 || scale <= 0 || scale > 4 || x < 0 || x > 1 || y < 0 || y > 1) {
    invalid('Lottie 贴纸请使用有效的 loop、speed、startAt、scale 和归一化中心坐标 x/y');
  }
  const options = { loop, speed, startAt, scale, x, y };
  return {
    ...bundle, lottie: options,
    fps: Math.min(30, Math.max(12, Math.round(fr))),
    defaultDuration: Math.min(30, Math.max(1, startAt + (op - ip) / fr / speed)),
    html: `<style>html,body{margin:0;overflow:hidden}#sticker{position:absolute;left:${100*x}%;top:${100*y}%;width:${100*scale}%;height:${100*scale}%;transform:translate(-50%,-50%)}</style>
<div id="sticker"></div><script>window.__obPure=true;
window.__obRender=t=>{window.ob.lottie('#sticker','sticker',${JSON.stringify({ loop, speed, startAt })})};</script>`
  };
}
