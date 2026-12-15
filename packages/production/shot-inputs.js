export const fields = {
  duration:'时长', scene:'场景', characters:'出场角色', prop_refs:'首帧道具状态',
  framing:'景别', camera:'运镜', action:'动作', image_prompt:'首帧描述',
  video_prompt:'视频提示词', speaker:'说话人', line:'对白', speech_mode:'声音方式',
  light:'主光方向与来源', camera_reason:'运镜动机', business:'人物手上的事', emotion:'情绪起点与落点',
};

export const optionalFields = [
  'lens_and_depth', 'micro_acting', 'ambient_motion', 'line_delivery', 'sfx_cues',
];

// scene_view 不在其中：给已通过的镜头补标机位，不应让它的视频变成旧稿。
// 新增影视表现可选字段仅在非空时参与指纹计算，保证旧作品指纹完全兼容。
export function shotInputs(data) {
  const base = Object.fromEntries(Object.keys(fields).map(key=>[key,
    data[key] ?? (key === 'characters' || key === 'prop_refs' ? [] : key === 'speech_mode' ? 'auto' : '')]));
  for (const key of optionalFields) {
    if (typeof data[key] === 'string' && data[key].trim()) base[key] = data[key].trim();
  }
  return base;
}

