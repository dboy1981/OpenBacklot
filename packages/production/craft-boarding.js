import { isBatch, withoutDialogue } from './scene-batch.js';
import { estimateSpeech, SPOKEN_RATE } from './speech.js';
import { pilot, miss, found } from './craft-pilot-kit.js';

const board = ['storyboard','shot_prompt'];
const schema = 'packages/production/schemas.js';
const describe = s => [s.action,s.image_prompt,s.camera_reason,s.story_evidence].filter(Boolean).join('。');
function single(check) {
  return context => {
    for (const s of context.shots) {
      if (!Number.isInteger(s.seq) || isBatch(s.video_prompt)) continue;
      const issue = check(s, context);
      if (issue) return found('分镜第 '+s.seq+' 镜'+issue[0],[{seq:s.seq,quote:issue[1].slice(0,96)}]);
    }
    return miss;
  };
}
function pair(check) {
  return ({shots}) => {
    for (let i=1; i<shots.length; i++) {
      const a=shots[i-1], b=shots[i];
      if (!a.scene || a.scene!==b.scene || !a.seq || a.seq+1!==b.seq || isBatch(a.video_prompt) || isBatch(b.video_prompt)) continue;
      const issue=check(a,b);
      if (issue) return found('分镜第 '+a.seq+'、'+b.seq+' 镜'+issue,[a,b].map(s=>({
        seq:s.seq,quote:[s.eye_direction,describe(s)].filter(Boolean).join(' ').slice(0,96)
      })));
    }
    return miss;
  };
}
const reversal = /回忆|闪回|梦境|换回|痊愈|治好|擦干|吹干|雨停|复原|恢复|换装|时间跳跃/u;
const offscreen = /画外|只听|声响交代|特意不见手|不露手|不见手/u;
const replay = /重播|回放|倒放|回看|多视角|闪回/u;
const conceal = /故意遮|有意遮|刻意遮|暂不露|故意隐藏|不让.*看清/u;
const still = /有声画卷|停格|定格|静态叙事/u;
export const boardingPilots = [
  pilot('K09','参考片节奏迁移','改编',board,[4],'packages/production/speech.js',
    '参考片明确标时且与计划镜长一致，原句试读估算超长',/快嘴|有意抢话|跨镜对白|台词跨镜/u,'缺可靠时码、快嘴或对白跨镜',
    [['保留原话，按信息点延后切换','改变参考片节奏'],['保留原切点，让后半句延续到反应镜','减少可见口型']],
    '用实际录音比较两种剪法，核对原句和反应是否完整',single(s=>{
      const range = /参考片\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—至~]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/u.exec(s.camera_reason ?? '');
      if (!range || !s.line || !(s.duration>0) || Math.abs(+range[2]-range[1]-s.duration)>.02 ||
          /估|约|跨镜|暂定/u.test(s.camera_reason) || s.audio_lead || s.audio_tail || s.speech_mode==='voiceover') return;
      const seconds=estimateSpeech(s.line,SPOKEN_RATE).seconds;
      if (seconds>s.duration+.5) return ['按'+range[0]+'安排，原句估读约 '+seconds.toFixed(1)+' 秒，请以实录为准',s.camera_reason+' '+s.line];
    })),
  pilot('K10','阶段造型','分镜',board,[5],schema,
    '同场同一人紧邻两镜的伤势、湿衣或衣色相互矛盾',reversal,'回忆、梦境或已交代恢复和换装',
    [['沿用变化后的造型直到下一次明确变化','需同步后续参考图'],['保留新状态，补交代恢复或换装的动作','会增加过渡时间']],
    '对照生效场次、两张首帧和原片，确认人物状态',pair((a,b)=>{
      if (a.characters?.length!==1 || b.characters?.length!==1 || a.characters[0]!==b.characters[0]) return;
      const x=describe(a), y=describe(b);
      if (reversal.test(x+y)) return;
      const coat=t=>/穿着?([红蓝白黑绿])色?外套/u.exec(t)?.[1];
      if ((/受伤|挂彩|流血/u.test(x) && /毫发无伤|伤口消失|没有伤口/u.test(y)) ||
          (/浑身湿透|衣服湿透|淋成落汤鸡/u.test(x) && /衣服干爽|全身干透|衣服干燥/u.test(y)) ||
          (coat(x) && coat(y) && coat(x)!==coat(y))) return '的'+a.characters[0]+'状态不同，请核对造型变化的依据';
    })),
  pilot('K12','视线与轴线','分镜',board,[6,7],schema,
    '同场两人正反打标注了相同的左右视线',/同看|第三人|迷向|故意越轴|主动越轴/u,'两人同看别处或有意打乱方向',
    [['插入能同时看见两人的定位镜','可能打断对话'],['保留直接切换，按站位核对两人视线','需要复核机位和参照物']],
    '静音连看，询问两人各在看谁',pair((a,b)=>{
      const text=describe(a)+describe(b);
      const side=s=>/^(?:off_)?(left|right)$/.exec(s.eye_direction)?.[1];
      if (a.characters?.length===1 && b.characters?.length===1 && a.characters[0]!==b.characters[0] &&
          side(a) && side(a)===side(b) && /反打|对视|看向对方|面对面/u.test(text) && !/同看|第三人|一起看|共同看|越轴/u.test(text))
        return '的对视都指向画面'+(side(a)==='left'?'左':'右')+'侧，请核对站位';
    })),
  pilot('K13','竖屏多人调度','分镜',board,[6],schema,
    '竖屏多人镜写明边缘人物的脸或反应被遮裁',conceal,'有意遮住旁观者或隐藏表情',
    [['将侧边人物移到前后景错开','可能改变人物距离感'],['给关键反应单独一镜','会中断群像节奏']],
    '在手机尺寸下指出是谁先作出反应',single((s,{aspectRatio})=>{
      const t=describe(s);
      if (['portrait','9:16'].includes(aspectRatio) && s.characters?.length>=2 && !conceal.test(t) &&
          /(?:两侧|边缘|最左|最右|画面边)[^。]{0,14}(?:脸|表情|反应)[^。]{0,6}(?:被挡|被遮|被裁|出框)/u.test(t))
        return ['计划中边缘人物的反应可能看不清，请核对竖屏构图',t];
    })),
  pilot('K14','首帧抢先完成动作','分镜',board,[6],schema,
    '首帧门已打开，视频却要求从关门状态开始',replay,'重播、倒放或多视角回看',
    [['把首帧改到手触门把之前','需重核首帧构图'],['沿用已开门的首帧，从跨过门槛续拍','会省去开门的动作']],
    '连看首帧与第一秒，确认门只打开一次',single(s=>{
      const video=withoutDialogue(s.video_prompt);
      if (s.use_first_frame!==false && /门(?:已经|已|正)?(?:敞开|大开|打开)/u.test(s.image_prompt) &&
          /^(?:[^。；]{0,24})(?:起始|开场|起幅|首帧|从|开始时)[^。；]{0,8}门(?:是|仍|处于)?(?:紧闭|关着|关闭)/u.test(video) &&
          !replay.test(video+describe(s))) return ['的首帧与开门起点不一致',s.image_prompt+' / '+video];
    })),
  pilot('K15','表演目标','分镜',board,[7],schema,
    '紧张情绪只配了皱眉，缺少可见的行动目标',/克制|不见手|不露手|只拍表情/u,'刻意克制或不露手的表演',
    [['给演员一个具体目的，例如防止对方看到票根','动作可能泄露人物动机'],['保留皱眉，让视线追随对方的手','暗示可能过轻']],
    '遮住对白，问观众人物在防谁或要做什么',single(s=>{
      if (/紧张|焦虑|不安/u.test(s.emotion) && /^(?:[\p{Script=Han}]{0,4})?(?:反复|不停地?|一直|只是)?皱(?:紧)?眉(?:头)?[。！]?$/u.test(s.action) &&
          ![s.business,s.playable_verb,s.micro_acting,s.story_evidence].some(v=>v?.trim()) && !/克制|不露手/u.test(describe(s)))
        return ['只写了紧张和皱眉，核对演员想达成什么',s.emotion+' '+s.action];
    })),
  pilot('K16','景别与动作幅度','分镜',board,[7],schema,
    '面部特写需要读到手部传递的信息',offscreen,'画外声已足够，或镜头会转向手部',
    [['放宽到同时容纳脸和手的景别','表情细节变小'],['另给手势细节后切回脸','表情连续性会中断']],
    '静音回看，确认能否辨认手势而非只看到脸',single(s=>{
      const t=[s.story_evidence,s.business].join(' ');
      if (/^(?:面部|脸部|眼部|双眼|眼睛)(?:大)?特写$/u.test(s.framing) &&
          /手势|比出|暗号|手指示意|指尖递|背后藏|掌心写/u.test(t) && !/下摇|下移|拉远|手部特写|举到脸|脸旁|脸边/u.test(s.camera+describe(s)+t) &&
          !offscreen.test(t+describe(s))) return ['需要从面部特写里读到手势，请核对取景范围',s.framing+' '+t];
    })),
  pilot('K18','暗部线索','分镜',board,[8],'packages/production/stage-kits.js',
    '计划要求读清暗处道具上的关键信息',/不应看清|暂不揭示|刻意藏|故意隐藏|故意看不清|延迟揭示/u,'此刻有意隐藏线索',
    [['让局部反光带出票面或刻字','可能破坏暗调氛围'],['移到人物经过光源时再给特写','观众稍晚才得到线索']],
    '在手机上看导出片，记录第一次能读对信息的时刻',single(s=>{
      if (/暗处|无光|全黑|极暗|黑暗中/u.test(s.light) && !/轮廓光|补光|反光|照亮|发光|暂不|看不清/u.test(s.light+describe(s)) &&
          /(?:看清|读出|认出|辨认|读清).{0,16}(?:字|号码|日期|名字|编号|密码)/u.test(s.story_evidence))
        return ['要求在暗处读出信息，请用手机核对原片可读性',s.light+' '+s.story_evidence];
    })),
  pilot('K19','单镜动作负荷','分镜',board,[6,9],schema,
    '短镜内同时安排转身、交接、读字和说话',/快放|快动作|已有可用长镜头|加速表演/u,'有意快放或已有完整可用的长镜',
    [['在交接后切到读字和对白','会改变原本的连续动作'],['保留一镜，简化运镜并实排节拍','画面动势会减弱']],
    '用原台词走一遍，核对动作先后和可见性',single(s=>{
      if (s.duration>0 && s.duration<=4 && s.line?.trim() && s.speech_mode!=='voiceover' && /转身/u.test(s.action) &&
          /接过|接住|递给|递出/u.test(s.action) && /读出|读完|看清|读字|念出/u.test(s.action) && !/快放|快动作|加速/u.test(describe(s)))
        return ['计划在 '+s.duration+' 秒内转身、交接、读字并说话，请先试排',s.action+' '+s.line];
    })),
  pilot('K20','参考素材分工','分镜',board,[5,9],'packages/production/model-prompt.js',
    '同一人物同一造型属性明确指向不同参考',/有意混搭|分阶段换装|造型渐变/u,'不同人物或分时换装。模型不支持或未授权不得提交',
    [['给各参考分工，视频只管表演，图片只管造型','会放弃视频中的服饰细节'],['去掉冲突引用，仅保留造型依据','表演约束会减弱']],
    '先查授权与模型能力，仅对照现有参考和原片核对造型漂移',single(s=>{
      const t=withoutDialogue(s.video_prompt);
      if (s.characters?.length!==1 || /不要|不参考|不沿用|禁止|忽略|换装|随后|之后|分别|切换/u.test(t)) return;
      const used=new Map();
      for (const [,attr,ref] of t.matchAll(/(服装|造型|发型|妆容)\s*(?:按|依据|照搬|参考|沿用|遵循)\s*(@(?:图片|视频|图)\d+)/gu)) {
        if (used.has(attr) && used.get(attr)!==ref) return ['的'+attr+'同时参考'+used.get(attr)+'和'+ref+'，请先核对分工和授权',t];
        used.set(attr,ref);
      }
    })),
  pilot('K24','漫剧静帧','分镜',[...board,'review'],[6,12],'apps/service/delivery.js',
    '相邻两张静帧需要表现一次关键动作变化',still,'有声画卷或有意停格',
    [['换成能看清变化结果的关键原画','会省去动作过程'],['接入已有的动作镜头','动静风格可能不一致']],
    '关掉声音，核对交接或状态变化是否可见',({stillCut,shots})=>{
      if (stillCut) return found('本版 '+stillCut.at+' 秒处连续使用静帧，请看交接是否清楚',[stillCut]);
      return pair((a,b)=>{
        if (a.code_template==='still' && b.code_template==='still' && !still.test(describe(a)+describe(b)) &&
            /接过|递给|夺走|按下|拔出|交还/u.test(b.action) && b.story_evidence?.trim()) return '计划用连续静帧表现关键动作，请核对变化是否读得懂';
      })({shots});
    })
];
