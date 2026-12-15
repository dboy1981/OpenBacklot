export const frameSources = ['independent','previous_tail','previous_reference'];
export const frameSourceSchema = {type:'string',enum:frameSources};
export const framePlanGuide = '逐镜填写 first_frame_source 和 first_frame_reason：先写出独立完整的 image_prompt，再与紧邻前镜对照。同场、同机位、有共同人物且动作/姿态/构图直接接续选 previous_tail（平台自动取前镜已采纳尾帧作起幅，文字只写之后动作，拒收人脸时回退文字+定妆照）；同场但换景别、轴向或焦点选 previous_reference（仅文字接戏）；第一镜、转场、跳时或无连续性选 independent。理由写明具体接点；previous_reference 与 independent 不出也不重画首帧图。';
export const frameCheckGuide = '查看所附前镜实际剪辑点画面，对照本镜 image_prompt、景别、机位和动作起点。构图和动作均吻合且画面清晰、肢体道具正确，才选 previous_tail。可借用状态但需要重新取景选 previous_reference。画面有缺陷、时机错误、细节不清或不可参考选 independent。reason 写可见依据。';

// 同场同机位：上一镜停下的取景就是这一镜开始的取景。写分镜时这类镜头应选 previous_tail，
// 分镜检查据此提示。平台不替作者改判：接尾帧的镜头要等上一镜采纳后才能出，还要看图核对剪辑点。
const SETUP_SAME=/同机位|机位不变|机位同上|沿用上一镜机位|接上一镜(?:的)?(?:镜尾|落幅)/u;
const setupKey=text=>String(text || '').replace(/[\s，,。；;、：:（）()]/gu,'');
const endSetup=framing=>setupKey(String(framing || '').split(/落幅|转为?|切到|推到|拉到|摇到|移到|停在/u).pop());
const startSetup=framing=>setupKey(String(framing || '').split(/起，|起,|起幅|，落幅|转为?|切到|推到|拉到|摇到|移到/u)[0].replace(/起$/u,''));
export function sameSetup(before,shot) {
  if (!before || !shot || typeof before!=='object' || before.scene!==shot.scene) return false;
  const names=value=>Array.isArray(value) ? value : [];
  const cast=names(shot.characters), earlier=names(before.characters);
  if (cast.length ? !cast.some(name=>earlier.includes(name)) : earlier.length>0) return false;
  if (SETUP_SAME.test([shot.framing,shot.camera].join(' '))) return true;
  const start=startSetup(shot.framing);
  return Boolean(start) && start===endSetup(before.framing);
}
export const frameContinuityGuide = '接戏和返修时，用原视频实帧校准人物和地点。换机位时选最接近新角度的实帧作构图参考，对照前镜剪辑点保留动作阶段；同时带入可见角色的定妆图和已有场景图。缺场景图时以实帧中的地标、材质和光向为依据。每次修图重新带入这些原始参考，裁切稿只补充构图。交付前并排核对脸型、发型、头饰、服装、体型、固定地标和雾光，再核对人数、支撑面、握点和动作时机。';
