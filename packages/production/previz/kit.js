// Blender runs on the local Agent's machine. Only reviewed outputs are bound to a shot.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveStageForShot } from '../visual-structure.js';

const PREVIZ_SIZES = Object.freeze({
  '9:16': [720, 1280],
  '16:9': [1280, 720],
  '21:9': [1680, 720],
  '1:1': [720, 720],
});

/**
 * 将导演总纲与分镜参数直接桥接为 Blender previz.py 的物理摄影预设（画幅/焦段/DoF/三点布光光比/手持呼吸）。
 */
export function buildPrevizCinematographyPreset(shot = {}, director = null) {
  const ratio = director?.format?.aspect_ratio ?? '9:16';
  const size = PREVIZ_SIZES[ratio] ?? PREVIZ_SIZES['9:16'];
  const tension = Number(shot?.tension) || 5;
  const stage = resolveStageForShot(shot, { director, tension });
  const keyToFill = stage.keyToFill || (tension >= 8 ? '8:1' : tension >= 6 ? '4:1' : '2:1');
  const framing = String(shot?.framing || '');
  const lens = /大特写|特写/.test(framing) ? 85 : /近景|过肩/.test(framing) ? 65 : /全景|远景/.test(framing) ? 28 : 50;
  const fstop = /大特写|特写|近景/.test(framing) ? 2.0 : tension >= 7 ? 2.8 : 5.6;
  const isHandheld = /手持|呼吸晃|跟拍/.test(String(shot?.camera || '')) || tension >= 8.5;
  const lightText = String(shot?.light || stage.stage?.key_light || '');
  const keyAzimuth = /右侧|右窗|右方/.test(lightText) ? 60 : /逆光|背后/.test(lightText) ? 200 : 125;
  const keyElevation = /顶光|头顶/.test(lightText) ? 68 : /斜阳|夕阳|低光/.test(lightText) ? 16 : 32;
  return {
    size,
    camera: {
      lens,
      dof: { fstop },
      ...(isHandheld ? { handheld: { strength: tension >= 8.5 ? 0.045 : 0.025, freq: tension >= 8.5 ? 1.35 : 0.9 } } : {}),
    },
    lighting_rig: {
      key_to_fill: keyToFill,
      key_azimuth: keyAzimuth,
      key_elevation: keyElevation,
      rim_energy: ['8:1', '16:1'].includes(keyToFill) ? 2.0 : 1.0,
    },
  };
}

export function previzKit(withSource = false) {
  const exe = process.platform === 'win32' ? 'blender.exe' : 'blender';
  const paths = [process.env.OPENBACKLOT_BLENDER, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(p => path.join(p,exe)),
    ...['/Applications',path.join(os.homedir(),'Applications')].map(p=>path.join(p,'Blender.app','Contents','MacOS','Blender'))];
  const blender = paths.find(p => { try { fs.accessSync(p,fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  const files = withSource ? {
    builderSource:fs.readFileSync(new URL('previz.py',import.meta.url),'utf8'),
    exampleSpec:JSON.parse(fs.readFileSync(new URL('doorway.json',import.meta.url),'utf8'))
  } : {};
  return { ...files, blender, builder:fileURLToPath(new URL('previz.py',import.meta.url)), example:fileURLToPath(new URL('doorway.json',import.meta.url)),
    args:['-b','--python-exit-code','1','-P','<builder>','--','<spec.json>','<outputDir>'],
    next:blender ? '按本镜动作与机位自行判断是否预演。需要视频时渲染与本镜等长的 MP4，核对后以 previz_video 挂载。首帧白模图开启时可另用 --still 0 渲构图。' : '本机需要 Blender 4.2 或以上；可以配置 OPENBACKLOT_BLENDER，或导入已有白模。' };
}
