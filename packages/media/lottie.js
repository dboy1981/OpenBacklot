// Symbol keys survive renderer option spreads but cannot be supplied via MCP JSON.
export const LOTTIE_BUNDLE = Symbol('offline Lottie assets');

// Serialized into the sandbox. No wall clock, network loader, autoplay or expression engine.
export function createLottieClock(assets) {
  const instances = new Map();
  function mount(container, key, options = {}) {
    const node = typeof container === 'string' ? document.querySelector(container) : container;
    if (!(node instanceof Element) || !Object.hasOwn(assets, key)) throw new Error('Lottie 容器或贴纸键无效');
    let entry = instances.get(node);
    if (entry?.key !== key) {
      entry?.anim.destroy();
      const anim = window.lottie.loadAnimation({
        container: node, renderer: 'svg', loop: false, autoplay: false, autoloadSegments: false,
        animationData: structuredClone(assets[key]), rendererSettings: { preserveAspectRatio: 'xMidYMid meet' }
      });
      if (!anim.isLoaded || !node.querySelector('svg')) throw new Error('Lottie 矢量图层初始化失败，请检查贴纸文件');
      entry = { key, anim };
      anim.addEventListener('error', () => { entry.failed = true; });
      instances.set(node, entry);
    }
    entry.options = { ...options };
    return entry.anim;
  }
  function seek(time) {
    for (const [node, entry] of instances) {
      const { anim, options } = entry;
      if (!node.isConnected) { anim.destroy(); instances.delete(node); continue; }
      const { t = time, loop = true, speed = 1, startAt = 0 } = options;
      delete options.t; // One-step override. Subsequent steps follow the OB clock.
      if (![t, startAt, speed].every(Number.isFinite) || speed <= 0) throw new Error('Lottie 播放参数无效');
      const frame = Math.floor(Math.max(0, t - startAt) * speed * anim.frameRate + 1e-7);
      // goToAndStop takes a zero-based frame relative to ip.
      anim.goToAndStop(loop ? frame % anim.totalFrames : Math.min(frame, anim.totalFrames - 1), true);
      if (entry.failed) throw new Error('Lottie 逐帧渲染失败');
    }
  }
  return { mount, seek };
}
