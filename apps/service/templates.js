// Built-in starter short-drama templates plus local user template library (~/.openbacklot/templates).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  ProjectError, contentTarget, shotSlot, assetSlot, episodeSlot, parseSlot
} from '../../packages/project/index.js';
import { sanitizePolicies, sanitizeMetadata } from '../../packages/project/project-pack.js';
import { shotInputs } from '../../packages/production/shot-inputs.js';
import { fingerprint } from '../../packages/production/frame-verdict.js';

export const TEMPLATES = [
  {
    id: 'last-tram',
    title: '末班车',
    genre: '雨夜悬疑',
    durationText: '约 18 秒 · 两段连场样板',
    logline: '雨夜终点站，电车售票员林晚在车门边拾起一张印着明天日期的车票，却在车窗倒影里撞见黑衣乘客。',
    tags: ['悬疑', '连场镜头', '单场景多机位', '道具特写'],
    preset: 'managed_fast',
    preferences: [
      { stage: 'all', rule: '雨夜冷蓝主调与车厢暖黄顶灯形成冷暖对比；关键道具特写停留不少于 2 秒', condition: '' },
      { stage: 'video', rule: '转场或情绪反转前保留 0.5 秒呼吸停顿，不急切', condition: '悬疑揭示镜头' }
    ],
    originalName: '末班车-第1集原稿.txt',
    originalText: `第1集：明日车票

【场景1】电车终点站
△暴雨敲打着空荡的末班电车车顶，站台路灯在青石板积水里拉出长长的光影。
△售票员林晚提着深蓝帆布包走下车门，低头时看见铁踏板边沾着水渍的纸片，蹲下拾起站直端详。
林晚：末班车早就清客了……谁掉的车票？
△林晚右手拇指抹去车票上的水珠——打孔日期赫然写着明天的日期“2026.12.06”。
△林晚转身面向车窗，车厢深处顶灯闪烁两下，潮湿玻璃倒影里多出一个穿黑色风衣的轮廓。
△玻璃倒影里的黑衣乘客缓缓抬起右手，指向林晚手中的车票背面。`,
    outline: {
      logline: '雨夜终点站，售票员捡到一张日期是明天的车票，由此卷入时间循环的末班电车谜团（单集片长 16–22 秒）。',
      hook: '一张打孔日期是明天的湿透车票，和车窗倒影里抬手指向车票背面的黑风衣乘客。',
      selling_points: ['短平快强钩子悬疑', '雨夜电车冷暖视觉反差', '连场动作与道具驱动叙事'],
      characters: [
        { name: '林晚', role: '女主', description: '女，26 岁，电车售票员，冷静细心，左肩挎深蓝帆布票包' },
        { name: '黑衣乘客', role: '神秘人', description: '男，35 岁左右，穿黑色长风衣，帽檐压低看不清全貌' }
      ],
      episodes: [
        { no: 1, title: '明日车票', summary: '林晚在雨夜终点站拾起一张日期是明天的车票，转身在车窗倒影中看到黑衣乘客。', cliffhanger: '玻璃倒影里的黑衣人缓缓抬手，指向车票背面。' }
      ]
    },
    assets: [
      {
        type: 'style',
        name: '整体画风',
        description: '竖屏 9:16 真人写实：饱和度中等偏低、肤色自然；雨夜站台冷青色调与电车车厢暖黄钨丝灯形成冷暖对比，湿润路面反光细腻，亮处不发白、暗处看得见轮廓；皮肤保留毛孔和细纹、衣料有织纹和褶皱、画面有细微颗粒；机位与人物眼睛齐平。'
      },
      {
        type: 'character',
        name: '林晚',
        appearance: '女，26 岁，清瘦瓜子脸，左眉梢有一颗小黑痣，微卷齐颈黑发被雨水打湿几缕贴在颊边；穿深蓝色旧式售票员制服外套、领口微敞的白衬衫，斜挎磨边深蓝帆布票包。',
        costume: '深蓝售票员制服，白衬衫，深蓝斜挎帆布包',
        personality: '冷静克制、观察细致',
        voice: '女声，清亮沉稳，语速偏缓',
        catchphrase: ''
      },
      {
        type: 'character',
        name: '黑衣乘客',
        appearance: '男，35 岁，方正下颌、薄唇，戴深色呢礼帽把帽檐压低遮住眉眼，鼻梁高挺；穿湿漉漉的黑色长风衣，领口立起，袖口微湿滴水。',
        costume: '黑色长风衣，深色呢礼帽',
        personality: '沉默神秘',
        voice: '男声，低沉微哑',
        catchphrase: ''
      },
      {
        type: 'scene',
        name: '电车终点站',
        description: '深夜雨中的老式有轨电车终点站：唯一的两处光源来自左侧墨绿漆电车车门内透出的暖黄钨丝灯光，以及右后方站台边缘一盏昏黄铁艺路灯；地面为湿滑反光的青石板，靠站牌一侧积着浅水洼，候车长椅边斜靠着一把滴水的旧黑伞，站台底噪为雨点敲打铁皮车顶的沙沙声。\n场景锁定：左侧墨绿漆老式电车车门与两级铁踏板，青石板地面浅水洼，右后方昏黄铁艺路灯，车厢侧面横排玻璃窗与暖黄顶灯'
      },
      {
        type: 'scene',
        name: '电车终点站·站台侧门',
        description: '机位在电车右前方青石板站台平视车门与两级铁踏板：左侧是敞开的墨绿漆电车门与暖黄车厢光，脚下青石板浅水洼映着光斑，右后方昏黄铁艺路灯斜照雨丝。\n场景锁定：左侧墨绿漆老式电车车门与两级铁踏板，青石板地面浅水洼，右后方昏黄铁艺路灯'
      },
      {
        type: 'scene',
        name: '电车终点站·车窗外侧',
        description: '机位在电车车厢外侧站台平视横排车窗玻璃：玻璃表面挂着斜雨水痕，透出并反射车厢内闪烁的暖黄顶灯与深色座椅，站台冷青路灯光从侧后方打在人物轮廓上。\n场景锁定：车厢侧面横排玻璃窗与暖黄顶灯，青石板地面浅水洼，右后方昏黄铁艺路灯'
      },
      {
        type: 'prop',
        name: '车票·明日日期',
        description: '米白色泛潮纸质电车票，边角微卷沾着雨滴，正面蓝色油墨清晰印着“2026.12.06”。'
      }
    ],
    episode: {
      title: '明日车票',
      summary: '林晚下车时捡到明天日期的车票，并在玻璃倒影里发现车厢内出现抬手指票的神秘黑衣乘客。',
      script: `【场景1】电车终点站
△暴雨敲打着空荡的末班电车车顶，站台路灯在青石板积水里拉出长长的光影。
△售票员林晚提着深蓝帆布包走下车门，低头时看见铁踏板边沾着水渍的纸片，蹲下拾起站直端详。
林晚：末班车早就清客了……谁掉的车票？
△林晚右手拇指抹去车票上的水珠——打孔日期赫然写着明天的日期“2026.12.06”。
△林晚转身面向车窗，车厢深处顶灯闪烁两下，潮湿玻璃倒影里多出一个穿黑色风衣的轮廓。
△玻璃倒影里的黑衣乘客缓缓抬起右手，指向林晚手中的车票背面。`,
      narrative_state: {
        characters: [
          { name: '林晚', goal: '确认末班车清客后车票的来历', knows: ['车票打孔日期是明天 2026.12.06', '车窗倒影里出现穿黑色长风衣的人'], unaware: ['黑衣乘客为何指向车票背面'] },
          { name: '黑衣乘客', goal: '示意林晚查看车票背面', knows: ['车票背面的秘密'], unaware: [] }
        ],
        beats: [
          { trigger: '林晚走下车门在踏板边拾起湿透车票', choice: '林晚擦掉水珠核对车票日期', consequence: '发现打孔日期是明天 2026.12.06' },
          { trigger: '车厢顶灯闪烁两下', choice: '林晚转身看向车窗玻璃', consequence: '玻璃倒影里的黑衣乘客抬手指向车票背面' }
        ],
        open_threads: ['车票背面写了什么', '黑衣乘客如何出现在清客后的车厢里']
      }
    },
    blocking: [
      {
        scene: '电车终点站',
        layout: '左侧是墨绿漆老式电车车身、敞开的车门与两级铁踏板，车门旁边是横排车厢玻璃窗；右侧是青石板站台与浅水洼，右后方立着一盏昏黄铁艺路灯。开场林晚站在车门外侧站台面向车门与踏板；黑衣乘客隐在车厢深处阴影与玻璃倒影内。',
        characters: [
          {
            name: '林晚',
            start: '站在电车车门外侧青石板站台上，左手扶住左肩深蓝帆布包带，右手空着低头看向铁踏板',
            facing: '身体朝向左侧电车车门与车厢玻璃窗',
            support: '双脚踩在湿滑青石板站台上',
            hands: '左手扶住深蓝帆布包带，右手垂在身侧',
            changes: '先蹲下用右手捏起踏板边的湿车票再站直；随后左手抬起一同捏住车票左边缘，右手拇指抹去水珠；第二段面向车窗玻璃，双手仍握紧车票悬在胸前'
          },
          {
            name: '黑衣乘客',
            start: '站在电车车厢深处过道内，仅轮廓映在潮湿车窗玻璃倒影中',
            facing: '面朝车窗玻璃方向，隔窗面对站台上的林晚',
            support: '双脚站在车厢木地板上，全程稳立不动',
            hands: '双手垂在黑色长风衣两侧口袋边',
            changes: '第一段留在车厢暗处未现身；第二段顶灯闪烁后在倒影里缓缓抬起右手指向林晚手中的车票背面，左手仍垂在身侧'
          }
        ],
        props: '车票·明日日期起初落在电车铁踏板旁积水边，被林晚右手拾起后始终由林晚双手拿在胸前',
        beats: [
          '林晚蹲下拾起踏板边的湿车票站直，开口发问“末班车早就清客了……谁掉的车票？”',
          '林晚拇指抹去车票水珠，露出明天日期“2026.12.06”',
          '林晚面对车窗，车厢顶灯闪烁后玻璃倒影里浮现黑衣乘客，抬起右手指向车票背面'
        ],
        coverage: '段1（10秒连场）用中景→中近景→特写依次交代拾票、台词与车票明日日期；段2（8秒连场）用近景→中近景承接林晚持票面向车窗，在玻璃倒影中揭示黑衣乘客及其抬手指票的动作。'
      }
    ],
    storyboard: {
      shots: [
        {
          seq: 1,
          duration: 10,
          scene: '电车终点站',
          scene_view: '站台侧门',
          characters: ['林晚'],
          prop_refs: ['车票·明日日期'],
          framing: '中景→特写',
          camera: '固定→微推',
          action: '林晚弯腰从电车铁踏板边拾起湿透的车票站直端详，开口发问后用右手拇指抹去水珠，露出明天日期 2026.12.06。',
          source_excerpt: '△售票员林晚提着深蓝帆布包走下车门，低头时看见铁踏板边沾着水渍的纸片，蹲下拾起站直端详。\n林晚：末班车早就清客了……谁掉的车票？\n△林晚右手拇指抹去车票上的水珠——打孔日期赫然写着明天的日期“2026.12.06”。',
          story_evidence: '林晚拾票站直说话后抹开水珠露出 2026.12.06 日期，指尖顿住',
          light: '电车门内透出暖黄侧光，站台路灯从右后方勾勒雨丝',
          camera_reason: '连场固定中景切微推特写，一气完成拾票、台词与日期揭示',
          business: '林晚右手拾起湿车票，双手捏住票边，拇指擦过日期栏',
          emotion: '疲惫例行检查→起疑愕然定格',
          speaker: '林晚',
          line: '末班车早就清客了……谁掉的车票？',
          speech_mode: 'onscreen',
          image_prompt: '中景，雨夜电车终点站站台，左侧墨绿漆电车门透出暖黄钨丝灯光，站台冷青路灯从右后方照出雨丝；林晚站在门外青石板水洼边，左手扶帆布包带低头看向铁踏板旁的湿车票。',
          first_frame_source: 'independent',
          first_frame_reason: '本集开场首段',
          code_template: '',
          reuse_of: 0,
          end_state: '林晚站在车门外侧青石板站台，面向电车，双手捏紧车票悬在胸前',
          no_face: false,
          video_prompt: `【Seedance提交稿】
【场景：电车终点站·暖黄车门灯与冷青站台路灯斜照·雨夜】
一场戏 3 个镜头，按顺序切换，人物、光线和地点全程一致。
镜头1【中景】0–3秒：林晚@图片1 站在电车车门外侧青石板站台，左手扶住左肩深蓝帆布包带，低头看见踏板边沾着水渍的纸片，蹲下用右手捏起湿车票再站直。<暴雨敲打车顶声>
镜头2【中近景】3–7秒：林晚@图片1 站在原地微微低头端详手中车票，皱眉开口说{末班车早就清客了……谁掉的车票？}，右手拇指抚上潮湿纸面。<雨水滴落声>
镜头3【特写】7–10秒：林晚@图片1 双手捏住车票边缘，右手拇指抹去车票上的水珠，蓝墨打印的明天日期 2026.12.06 在暖黄灯光下清楚显现，林晚@图片1 指尖微颤顿住。
【落幅】林晚@图片1 站在车门外侧青石板站台面向电车，双手捏紧车票悬在胸前，斜雨持续飘落。
声音约定：全程无配乐；环境底噪为雨点敲打电车车顶与青石板水洼声。`
        },
        {
          seq: 2,
          duration: 8,
          scene: '电车终点站',
          scene_view: '车窗外侧',
          characters: ['林晚', '黑衣乘客'],
          prop_refs: ['车票·明日日期'],
          framing: '近景→中近景',
          camera: '固定',
          action: '林晚攥紧车票转身面向潮湿车窗，车内顶灯闪烁两下，玻璃倒影里浮现黑衣乘客轮廓并缓缓抬起右手指向车票背面。',
          source_excerpt: '△林晚转身面向车窗，车厢深处顶灯闪烁两下，潮湿玻璃倒影里多出一个穿黑色风衣的轮廓。\n△玻璃倒影里的黑衣乘客缓缓抬起右手，指向林晚手中的车票背面。',
          story_evidence: '顶灯闪灭后玻璃倒影里多出黑衣人影，并抬起右手指向车票背面',
          light: '电车门内透出暖黄侧光，站台路灯从右后方勾勒雨丝',
          camera_reason: '固定机位换至车窗外侧，同时框住林晚惊愕侧脸与玻璃倒影中的黑衣人',
          business: '林晚双手握紧车票悬在胸前，转眼盯住车窗玻璃反光',
          emotion: '愕然→寒意骤升屏息',
          speaker: '',
          line: '',
          speech_mode: 'auto',
          image_prompt: '近景，雨夜电车车窗外侧站台，站台冷青路灯落在林晚侧脸，林晚站在窗前双手攥紧车票转眼看向玻璃；潮湿车窗反射出车厢内闪烁暖黄顶灯下的黑衣乘客轮廓。',
          first_frame_source: 'previous_reference',
          first_frame_reason: '同场连拍换机位至车窗外侧，接入前段林晚双手持票站在车门旁的状态',
          code_template: '',
          reuse_of: 0,
          end_state: '林晚站在车窗外侧双手攥紧车票侧脸看窗，玻璃倒影里黑衣乘客站在过道抬起右手指向车票背面',
          no_face: false,
          video_prompt: `【Seedance提交稿】
【场景：电车终点站·暖黄车门灯与冷青站台路灯斜照·雨夜】
【接入】林晚@图片1 站在车门外侧青石板站台面向电车，双手捏紧车票悬在胸前，斜雨持续飘落。
一场戏 2 个镜头，按顺序切换，人物、光线和地点全程一致。
镜头1【近景】0–4秒：林晚@图片1 站在电车车窗外侧，双手捏紧车票停在胸前，微微侧脸看向潮湿车窗玻璃，车厢深处暖黄顶灯闪烁两下。<车灯电流嗡鸣声>
镜头2【中近景】4–8秒：玻璃倒影里浮现出黑衣乘客@图片2 的轮廓，黑衣乘客@图片2 站在车厢过道内隔窗面对林晚@图片1，缓缓抬起右手指向林晚@图片1 手中的车票背面，林晚@图片1 瞳孔微缩屏住呼吸，斜雨持续敲打车窗玻璃。
【落幅】林晚@图片1 攥紧车票侧脸看向车窗，玻璃倒影里黑衣乘客@图片2 抬起右手指向车票背面，雨丝不断滑落。
声音约定：全程无配乐，没有台词；环境底噪为雨点敲打电车车顶与车窗声。`
        }
      ]
    }
  },
  {
    id: 'next-door',
    title: '对门邻居',
    genre: '都市轻喜',
    durationText: '约 45 秒 · 双人对白样板',
    logline: '社恐设计师苏夏每次倒垃圾都精准撞见对门程序员陈屿，两人为了躲避寒暄演成一场走廊谍战。',
    tags: ['轻喜剧', '双人对白', '固定机位'],
    preset: 'managed_fast',
    preferences: [
      { stage: 'storyboard', rule: '双人对白优先使用固定中近景或正反打，给演员留足说完台词的时间', condition: '走廊对白戏' },
      { stage: 'all', rule: '画面明亮温暖，走廊顶灯偏自然暖白光，人物服装保持日常简约', condition: '' }
    ],
    originalName: '对门邻居-第1集原稿.txt',
    originalText: `第1集：零点零一秒的默契

[场景：公寓楼道，日，内]
△下午三点，公寓走廊安静得能听见电梯提示音。
△401室的门缓缓开了一条缝，苏夏探出半颗脑袋，怀里抱着两袋外卖垃圾。
△几乎同一秒，对面402室的门也悄无声息地开了一条缝，陈屿手里拎着同款黑色垃圾袋。
苏夏：（压低声音）你也是算准了这会儿楼道没人？
陈屿：（一本正经点点头）大数据显示，三点零五分撞见邻居的概率最低。`,
    outline: {
      logline: '两个极度社恐的年轻人住在公寓对门，为避开社交寒暄展开了每天卡点出门的搞笑日常。',
      hook: '两扇防盗门在同一秒悄无声息打开了一条缝，两张戴着耳机的脸面面相觑。',
      selling_points: ['高共鸣社恐喜剧', '双人对白节奏鲜明', '极简场景低成本高还原'],
      characters: [
        { name: '苏夏', role: '女主', description: '女，25 岁，自由插画师，扎丸子头戴米白针织开衫' },
        { name: '陈屿', role: '男主', description: '男，27 岁，后端工程师，戴细框眼镜穿浅灰连帽卫衣' }
      ],
      episodes: [
        { no: 1, title: '零点零一秒的默契', summary: '苏夏与陈屿同时卡在冷门时段开门倒垃圾，社恐遇上社恐当场破功。', cliffhanger: '走廊尽头的电梯门“叮”一声打开了。' }
      ]
    },
    assets: [
      {
        type: 'style',
        name: '整体画风',
        description: '竖屏 9:16 都市清新写实：公寓走廊采用柔和暖白吸顶灯光与米色墙面，色彩明快干净，人物神态生动自然。'
      },
      {
        type: 'character',
        name: '苏夏',
        appearance: '女，25 岁，圆眼微翘，高丸子头留几缕碎发；穿宽松米白色针织开衫、浅蓝牛仔裤，拎黑色垃圾袋。',
        costume: '米白针织开衫，浅蓝牛仔裤，居家拖鞋',
        personality: '表面淡定、内心戏多',
        voice: '女声，轻快带一点无奈气音',
        catchphrase: ''
      },
      {
        type: 'character',
        name: '陈屿',
        appearance: '男，27 岁，清秀瘦高，短黑碎发，戴银色细框圆眼镜；穿浅灰色连帽卫衣、深灰运动裤，拎同款黑色垃圾袋。',
        costume: '浅灰连帽卫衣，深灰运动裤，银框眼镜',
        personality: '一本正经地冷幽默',
        voice: '男声，平和认真',
        catchphrase: ''
      },
      {
        type: 'scene',
        name: '公寓楼道',
        description: '现代精装公寓走廊：左右两侧分别是木纹 401 与 402 防盗门，浅米色哑光墙面，头顶嵌暖白吸顶灯，走廊尽头是不锈钢电梯门。'
      }
    ],
    episode: {
      title: '零点零一秒的默契',
      summary: '苏夏与陈屿同时卡点开门倒垃圾，在门缝间展开一本正经的社恐对话。',
      script: `△下午三点，公寓走廊安静得能听见电梯提示音。
△401室的门缓缓开了一条缝，苏夏探出半颗脑袋，怀里抱着两袋外卖垃圾。
△几乎同一秒，对面402室的门也悄无声息地开了一条缝，陈屿手里拎着同款黑色垃圾袋。
苏夏：你也是算准了这会儿楼道没人？
陈屿：大数据显示，三点零五分撞见邻居的概率最低。`
    },
    storyboard: {
      shots: [
        {
          seq: 1,
          duration: 5,
          scene: '公寓楼道',
          characters: ['苏夏', '陈屿'],
          prop_refs: [],
          framing: '中景',
          camera: '固定',
          action: '左右两扇对门同时缓缓打开一条缝，苏夏和陈屿同时探出头并提着垃圾袋，四目相对瞬间定格。',
          source_excerpt: '△401室的门缓缓开了一条缝，苏夏探出半颗脑袋，怀里抱着两袋外卖垃圾。\n△几乎同一秒，对面402室的门也悄无声息地开了一条缝，陈屿手里拎着同款黑色垃圾袋。',
          story_evidence: '两扇门同步开缝与两人同时定格对视',
          light: '走廊吸顶灯均匀照亮门缝与两人表情，背景电梯金属门微微反光',
          camera_reason: '对称固定中景一次交代两人对门关系与同步喜剧感',
          business: '两人各自一手扶门把手、一手提黑色垃圾袋',
          emotion: '小心探头→同时愣住',
          speaker: '',
          line: '',
          speech_mode: 'auto',
          image_prompt: '对称中景，现代明亮公寓楼道，左侧 401 门缝探出穿米白开衫的苏夏，右侧 402 门缝探出戴眼镜穿灰卫衣的陈屿，两人手里都提着黑色垃圾袋，表情僵住对视。',
          first_frame_source: 'independent',
          first_frame_reason: '本集开场首镜',
          code_template: '',
          reuse_of: 0,
          video_prompt: ''
        },
        {
          seq: 2,
          duration: 5,
          scene: '公寓楼道',
          characters: ['苏夏'],
          prop_refs: [],
          framing: '近景',
          camera: '固定',
          action: '苏夏半个身子卡在门缝里，压低声音小声发问，眼神往走廊尽头瞟了一眼。',
          source_excerpt: '苏夏：（压低声音）你也是算准了这会儿楼道没人？',
          story_evidence: '苏夏扶门框压低声音说话',
          light: '暖白顶光从斜上方打亮苏夏面部，走廊景深自然虚化',
          camera_reason: '固定近景留足台词时间并捕捉俏皮试探眼神',
          business: '苏夏左手紧握门边缘随时准备退回屋里',
          emotion: '尴尬试探→忍俊不禁',
          speaker: '苏夏',
          line: '你也是算准了这会儿楼道没人？',
          speech_mode: 'onscreen',
          image_prompt: '近景，公寓楼道 401 木门边，苏夏侧身倚着门缝压低声音说话，丸子头自然微松，米白开衫柔光质感，眼神看向镜头右侧。',
          first_frame_source: 'independent',
          first_frame_reason: '单人近景切分对白',
          code_template: '',
          reuse_of: 0,
          video_prompt: ''
        },
        {
          seq: 3,
          duration: 5,
          scene: '公寓楼道',
          characters: ['陈屿'],
          prop_refs: [],
          framing: '近景',
          camera: '固定',
          action: '陈屿在门缝里认真点头推了推眼镜，一本正经地回答。',
          source_excerpt: '陈屿：（一本正经点点头）大数据显示，三点零五分撞见邻居的概率最低。',
          story_evidence: '陈屿推眼镜认真点头说完台词',
          light: '走廊暖白光反射在细框眼镜边缘',
          camera_reason: '与上一镜对称的固定近景，反差演绎冷幽默',
          business: '陈屿右手食指轻推鼻梁眼镜，左手拎垃圾袋纹丝不动',
          emotion: '一本正经→轻微尴尬',
          speaker: '陈屿',
          line: '大数据显示，三点零五分撞见邻居的概率最低。',
          speech_mode: 'onscreen',
          image_prompt: '近景，公寓楼道 402 木门边，陈屿戴细框圆眼镜、穿浅灰连帽卫衣倚着门缝，一本正经地抬手推眼镜说话，表情平静认真。',
          first_frame_source: 'independent',
          first_frame_reason: '对称反打镜',
          code_template: '',
          reuse_of: 0,
          video_prompt: ''
        }
      ]
    }
  },
  {
    id: 'reverse-hook-916',
    title: '三秒反转·错发录音',
    genre: '9:16 竖屏反转短剧',
    durationText: '约 15 秒 · 3 秒黄金钩子',
    logline: '会议室开会前 3 秒，女助理误把总裁的语音条投屏外放，却意外揭穿了对家总监的泄密局。',
    tags: ['9:16竖屏', '3秒钩子', '职场反转', '一键Remix'],
    preset: 'managed_fast',
    preferences: [
      { stage: 'storyboard', rule: '第 1 镜必须在 3 秒内抛出危机动作或异常声效，反转特写前留 0.5 秒呼吸停顿。', condition: '' }
    ],
    originalName: '三秒反转-第1集原稿.txt',
    originalText: '第1集：误放的语音\n【场景1】玻璃会议室\n△投影幕布亮起，女助理林栀手滑点开语音条，全屋瞬间安静。\n对家总监周明冷笑：这下不用开会了吧？\n△语音后半句突然传出周明自己昨晚的密谋录音，林栀缓缓抬眼微笑。',
    outline: {
      logline: '女助理在高层会议上“手滑”外放语音条，三秒内完成绝地反转。',
      hook: '开会前 3 秒误把语音投屏外放，却当众揭穿对手总监的泄密录音。',
      selling_points: ['3秒黄金钩子', '强情绪反差打脸', '9:16 竖屏高频短剧节奏'],
      characters: [
        { name: '林栀', role: '女主', description: '女，26 岁，冷静女助理，表面慌张实则布局反杀' },
        { name: '周明', role: '反派', description: '男，35 岁，得意忘形的对手总监' }
      ],
      episodes: [{ no: 1, title: '误放的语音', summary: '三秒危机钩子与反杀反转。', cliffhanger: '音箱后半句爆出周明密谋录音，林栀微笑合上电脑。' }]
    },
    assets: [
      { type: 'style', name: '整体画风', description: '竖屏 9:16 现代都市职场写实：冷银玻璃会议室与浅暖桌面反光，节奏利落，焦点锐利。' },
      { type: 'character', name: '林栀', appearance: '女，26 岁，黑长直低马尾，穿剪裁利落的浅灰西装外套，眼神沉静。', costume: '浅灰西装外套，白衬衫', personality: '外柔内刚、临危不乱', voice: '女声，冷静清晰', catchphrase: '' },
      { type: 'character', name: '周明', appearance: '男，35 岁，背头金丝眼镜，深蓝西装，嘴角带轻蔑冷笑。', costume: '深蓝西装，金丝眼镜', personality: '傲慢急躁', voice: '男声，略带讥讽', catchphrase: '' },
      { type: 'scene', name: '玻璃会议室', description: '高层写字楼玻璃会议室，长条深胡桃木会议桌与巨大白色投影幕布。' }
    ],
    episode: {
      title: '误放的语音',
      summary: '会议开场三秒误放录音引发反转。',
      script: '△会议室瞬间安静，林栀指尖僵在电脑触控板上，音箱传出语音提示音。\n周明：当众放私人语音，这会议不用开了吧？\n△音箱下一秒爆出周明昨晚泄密的清晰录音，周明笑容凝固，林栀平静抬眼。'
    },
    storyboard: {
      shots: [
        { seq: 1, duration: 3, scene: '玻璃会议室', characters: ['林栀'], prop_refs: [], framing: '特写', camera: '微推', action: '林栀指尖按下触控板，音箱突然响起语音提示音，她眼神微滞。', source_excerpt: '林栀指尖僵在电脑触控板上', story_evidence: '误触播放语音瞬间', light: '屏幕冷光照亮指尖与半张脸', camera_reason: '3 秒强钩子直入危机', business: '右手悬在触控板上', emotion: '平静→警觉', speaker: '', line: '', speech_mode: 'auto', image_prompt: '特写，高层玻璃会议室，林栀穿着浅灰西装，手指停在笔记本触控板上，屏幕冷光照亮她的侧脸。', first_frame_source: 'independent', first_frame_reason: '开场首镜', code_template: '', reuse_of: 0, video_prompt: '' },
        { seq: 2, duration: 4, scene: '玻璃会议室', characters: ['周明'], prop_refs: [], framing: '近景', camera: '固定', action: '周明身体前倾，摘下眼镜冷笑发难。', source_excerpt: '周明：当众放私人语音，这会议不用开了吧？', story_evidence: '周明得意施压', light: '顶灯照亮眼镜反光', camera_reason: '正打建立反派压迫感', business: '右手轻叩会议桌', emotion: '得意→讥讽', speaker: '周明', line: '当众放私人语音，这会议不用开了吧？', speech_mode: 'onscreen', image_prompt: '近景，玻璃会议室长桌对面，穿深蓝西装的周明摘下金丝眼镜冷笑开口，神情轻蔑。', first_frame_source: 'independent', first_frame_reason: '反派正打', code_template: '', reuse_of: 0, video_prompt: '' },
        { seq: 3, duration: 5, scene: '玻璃会议室', characters: ['林栀', '周明'], prop_refs: [], framing: '中近景', camera: '慢推', action: '音箱继续播完后半段录音，周明笑容瞬间凝固，林栀缓缓抬眼平静微笑。', source_excerpt: '周明笑容凝固，林栀平静抬眼', story_evidence: '录音反转与双方表情反差', light: '冷暖侧光突出林栀从容神态', camera_reason: '慢推放大反转爽感', business: '林栀合上笔记本屏幕', emotion: '从容反杀', speaker: '', line: '', speech_mode: 'auto', image_prompt: '中近景，玻璃会议室，前景林栀淡定合上笔记本微微抬眼微笑，背景虚化的周明脸色骤变僵住。', first_frame_source: 'independent', first_frame_reason: '高潮反转收束', code_template: '', reuse_of: 0, video_prompt: '' }
      ]
    }
  },
  {
    id: 'cyber-comic-ep',
    title: '青铜霓虹·漫剧序章',
    genre: '国风赛博漫剧',
    durationText: '约 14 秒 · 漫剧原画预演',
    logline: '赛博长安雨夜，机关师少女在浮空朱红牌楼下唤醒青铜灵鹤，空镜可零成本本机运镜。',
    tags: ['漫剧', '国风赛博', '2.5D省费', '一键Remix'],
    preset: 'managed_fast',
    specialty: 'comic',
    preferences: [
      { stage: 'all', rule: '先确认整集原画与配音节奏，空镜优先使用本机 2.5D 运镜，仅核心动作镜下视频单。', condition: '' }
    ],
    originalName: '青铜霓虹-第1集原稿.txt',
    originalText: '第1集：灵鹤初醒\n【场景1】浮空朱红牌楼\n△全息符文在雨幕中飘落，少女阿璃托起青铜灵鹤，鹤眼骤然亮起青光。\n阿璃：沉睡三百年，该醒了。',
    outline: {
      logline: '国风赛博漫剧开篇，少女于雨夜牌楼唤醒青铜灵鹤。',
      hook: '浮空朱红牌楼雨夜全息闪烁，沉睡三百年的青铜灵鹤在掌心点亮。',
      selling_points: ['国风赛博美学', '漫剧原画预演省费流', '空镜 2.5D 本机运镜'],
      characters: [{ name: '阿璃', role: '女主', description: '女，18 岁，玄青朱砂机能短袍机关师少女' }],
      episodes: [{ no: 1, title: '灵鹤初醒', summary: '建立赛博长安世界观与灵鹤苏醒钩子。', cliffhanger: '青铜灵鹤亮起青色光脉振翅欲飞。' }]
    },
    assets: [
      { type: 'style', name: '整体画风', description: '国风赛博高精度厚涂漫剧原画，线条利落，朱红灯笼与青蓝全息投影强烈对比。' },
      { type: 'character', name: '阿璃', appearance: '女，18 岁，高束双环髻配银质机关簪，穿玄青绣朱砂暗纹机能短袍，手持青铜折鹤。', costume: '玄青朱砂机能古风短袍', personality: '飒爽敏锐', voice: '女声，清亮果断', catchphrase: '' },
      { type: 'scene', name: '浮空朱红牌楼', description: '暴雨夜的赛博长安古街，悬浮朱红牌楼挂满青蓝全息灯牌与发光篆文。' }
    ],
    episode: {
      title: '灵鹤初醒',
      summary: '雨夜牌楼下唤醒青铜灵鹤。',
      script: '△空镜：浮空朱红牌楼矗立在暴雨霓虹中，全息符文缓缓旋转。\n△近景：阿璃双手托起青铜灵鹤，青色光脉沿羽翼点亮。\n阿璃：沉睡三百年，该醒了。'
    },
    storyboard: {
      shots: [
        { seq: 1, duration: 4, scene: '浮空朱红牌楼', characters: [], prop_refs: [], framing: '大远景', camera: '缓升', action: '赛博长安雨夜空镜，浮空朱红牌楼与全息灯牌在细雨中闪烁。', source_excerpt: '浮空朱红牌楼矗立在暴雨霓虹中', story_evidence: '建立国风赛博世界观', light: '朱红灯笼与青蓝全息逆光', camera_reason: '空镜建立空间，适合本机 2.5D 运镜', business: '', emotion: '神秘→期待', speaker: '', line: '', speech_mode: 'auto', image_prompt: '国风赛博漫剧大远景，暴雨夜悬浮朱红牌楼与青蓝全息符文，高精厚涂线稿质感。', first_frame_source: 'independent', first_frame_reason: '空镜开场', code_template: 'still', reuse_of: 0, video_prompt: '' },
        { seq: 2, duration: 5, scene: '浮空朱红牌楼', characters: ['阿璃'], prop_refs: [], framing: '近景', camera: '慢推', action: '阿璃低头轻念，掌中青铜灵鹤骤然亮起青色光脉并展翅微颤。', source_excerpt: '阿璃：沉睡三百年，该醒了。', story_evidence: '青铜灵鹤点亮苏醒', light: '青铜灵鹤自发光照亮阿璃眉眼', camera_reason: '近景聚焦角色与奇观道具', business: '双手托举青铜灵鹤', emotion: '专注→笃定', speaker: '阿璃', line: '沉睡三百年，该醒了。', speech_mode: 'onscreen', image_prompt: '国风赛博漫剧近景，玄青短袍少女阿璃雨夜托举发光青铜灵鹤，青光照亮精致眉眼。', first_frame_source: 'independent', first_frame_reason: '主角核心动作镜', code_template: '', reuse_of: 0, video_prompt: '' }
      ]
    }
  },
  {
    id: 'ugc-15s-ad',
    title: '15秒痛点反转广告',
    genre: '商业推广 / 口播短片',
    durationText: '约 15 秒 · 4 拍带货结构',
    logline: '前 3 秒抛出痛点对比，中段实景演示核心卖点，结尾叠加 1080p 代码动效卡片收口。',
    tags: ['商业广告', '15秒买量', '代码动效', '一键Remix'],
    preset: 'managed_fast',
    specialty: 'ad',
    preferences: [
      { stage: 'all', rule: '画面留出安全字幕区与卖点卡片位置，旁白语速紧凑，结尾 3 秒明确收口。', condition: '' }
    ],
    originalName: '15秒痛点广告-第1集原稿.txt',
    originalText: '第1集：三秒换新体验\n【场景1】极简桌面棚拍\n△痛点对比：凌乱桌面与一键收纳后的极简桌面同框反差。\n主理人：还在为杂乱桌面浪费时间？三秒搞定。',
    outline: {
      logline: '15 秒结构化商业短片样板：痛点钩子 → 卖点演示 → 动效收口。',
      hook: '凌乱桌面三秒归位，直击高频使用痛点。',
      selling_points: ['15 秒四拍买量结构', '口播+微距实测', '1080p 代码动效收口'],
      characters: [{ name: '主理人', role: '主角', description: '女，28 岁，真实利落的体验推荐官' }],
      episodes: [{ no: 1, title: '三秒换新体验', summary: '痛点引入、卖点实测与收口卡片。', cliffhanger: '磁吸归位微距特写定格卖点。' }]
    },
    assets: [
      { type: 'style', name: '整体画风', description: '明亮干净的商业棚拍写实风格，柔和轮廓光，背景留白充足便于叠加卖点标题。' },
      { type: 'character', name: '主理人', appearance: '女，28 岁，干练齐肩发，穿素色亚麻衬衫，笑容自然亲切。', costume: '素白亚麻衬衫', personality: '真诚干练', voice: '女声，节奏明快有说服力', catchphrase: '' },
      { type: 'scene', name: '极简桌面棚拍', description: '浅橡木极简工作台，柔光箱打亮产品轮廓，背景纯色留白。' }
    ],
    episode: {
      title: '三秒换新体验',
      summary: '15 秒标准带货四拍节奏。',
      script: '△主理人举起产品对镜头利落提问。\n主理人：还在为杂乱桌面每天找线半小时？\n△微距特写展示磁吸卡扣一秒归位，右侧留白呈现核心卖点。'
    },
    storyboard: {
      shots: [
        { seq: 1, duration: 4, scene: '极简桌面棚拍', characters: ['主理人'], prop_refs: [], framing: '近景', camera: '固定', action: '主理人手持产品自然看向镜头抛出痛点问题。', source_excerpt: '主理人：还在为杂乱桌面每天找线半小时？', story_evidence: '痛点直击开场', light: '柔和棚拍正面柔光', camera_reason: '口播近景建立信任感', business: '单手轻举产品展示', emotion: '共情提问', speaker: '主理人', line: '还在为杂乱桌面每天找线半小时？', speech_mode: 'onscreen', image_prompt: '商业广告近景，浅橡木工作台前，穿白衬衫的主理人自然微笑举起极简产品看向镜头，背景柔和留白。', first_frame_source: 'independent', first_frame_reason: '广告钩子首镜', code_template: '', reuse_of: 0, video_prompt: '' },
        { seq: 2, duration: 5, scene: '极简桌面棚拍', characters: [], prop_refs: [], framing: '特写', camera: '缓推', action: '产品磁吸归位微距特写，动作利落干净。', source_excerpt: '微距特写展示磁吸卡扣一秒归位', story_evidence: '核心卖点可视化证明', light: '锐利轮廓高光突出金属与哑光质感', camera_reason: '微距缓推强化产品质感', business: '', emotion: '爽快利落', speaker: '', line: '', speech_mode: 'auto', image_prompt: '商业棚拍微距特写，浅橡木桌面上极简磁吸收纳器金属边缘泛柔光，画面干净极简。', first_frame_source: 'independent', first_frame_reason: '产品卖点特写', code_template: '', reuse_of: 0, video_prompt: '' }
      ]
    }
  }
];

export const BUILTIN_TEMPLATES = TEMPLATES;

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,60}$/i;
const templatesRoot = homeDir => path.join(homeDir, 'templates');

function slugifyId(text) {
  const ascii = String(text || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (ascii && SAFE_ID.test(ascii)) return ascii.slice(0, 40);
  return 'tmpl-' + createHash('sha256').update(String(text || Date.now())).digest('hex').slice(0, 10);
}

function readCustomTemplates(homeDir) {
  if (!homeDir) return [];
  const dir = templatesRoot(homeDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SAFE_ID.test(entry.name)) continue;
    const jsonPath = path.join(dir, entry.name, 'template.json');
    if (!fs.existsSync(jsonPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      out.push({ ...data, id: entry.name, custom: true, dir: path.join(dir, entry.name) });
    } catch {}
  }
  return out;
}

const mediaUrlFor = (id, key) => `/api/templates/${encodeURIComponent(id)}/media/${encodeURIComponent(key)}`;

export function summarizeTemplate(t) {
  const mediaFiles = t.mediaFiles ?? {};
  const mediaKeys = Object.keys(mediaFiles);
  const findKey = predicate => mediaKeys.find(k => predicate(mediaFiles[k], k)) ?? null;

  const ep1 = t.episodes?.[1] ?? t.episodes?.['1'] ?? { episode: t.episode, blocking: t.blocking, storyboard: t.storyboard };
  const ep1Script = ep1?.episode?.script ?? t.episode?.script ?? '';
  const ep1Shots = ep1?.storyboard?.shots ?? t.storyboard?.shots ?? [];

  const assetPreviews = (t.assets ?? []).map(a => {
    const portraitKey = findKey(m => m.scope === 'asset' && m.assetName === a.name && m.use === 'portrait');
    const sheetKey = findKey(m => m.scope === 'asset' && m.assetName === a.name && m.use === 'sheet');
    const voiceKey = findKey(m => m.scope === 'asset' && m.assetName === a.name && m.use === 'voice_sample');
    return {
      type: a.type,
      name: a.name,
      description: a.description ?? a.appearance ?? '',
      costume: a.costume ?? '',
      voice: a.voice ?? '',
      portraitUrl: portraitKey ? mediaUrlFor(t.id, portraitKey) : null,
      sheetUrl: sheetKey ? mediaUrlFor(t.id, sheetKey) : null,
      voiceUrl: voiceKey ? mediaUrlFor(t.id, voiceKey) : null
    };
  });

  const shotPreviews = ep1Shots.map((s, idx) => {
    const seq = s.seq ?? idx + 1;
    const ffKey = findKey(m => m.scope === 'shot' && m.episode === 1 && m.seq === seq && m.use === 'first_frame');
    const vidKey = findKey(m => m.scope === 'shot' && m.episode === 1 && m.seq === seq && m.use === 'video');
    const voiceKey = findKey(m => m.scope === 'shot' && m.episode === 1 && m.seq === seq && m.use === 'voice');
    return {
      seq,
      duration: s.duration,
      scene: s.scene ?? '',
      characters: s.characters ?? [],
      framing: s.framing,
      camera: s.camera,
      action: s.action,
      line: s.line ?? '',
      speaker: s.speaker ?? '',
      image_prompt: s.image_prompt ?? '',
      firstFrameUrl: ffKey ? mediaUrlFor(t.id, ffKey) : null,
      videoUrl: vidKey ? mediaUrlFor(t.id, vidKey) : null,
      voiceUrl: voiceKey ? mediaUrlFor(t.id, voiceKey) : null
    };
  });

  const finalKey = findKey(m => m.scope === 'episode' && m.episode === 1 && m.use === 'final');
  const previewKey = findKey(m => m.scope === 'episode' && m.episode === 1 && m.use === 'preview');
  const deliveryKey = finalKey ?? previewKey;
  let srtText = null;
  if (deliveryKey && mediaFiles[deliveryKey]?.sidecarPath && t.dir) {
    const p = path.join(t.dir, mediaFiles[deliveryKey].sidecarPath);
    if (fs.existsSync(p)) srtText = fs.readFileSync(p, 'utf8');
  }

  return {
    id: t.id,
    title: t.title,
    genre: t.genre ?? '短剧样板',
    durationText: t.durationText ?? `${ep1Shots.length} 镜样板`,
    logline: t.logline ?? t.outline?.logline ?? '',
    tags: t.tags ?? [],
    preset: t.preset ?? 'managed_fast',
    specialty: t.specialty ?? null,
    preferences: t.preferences ?? [],
    custom: Boolean(t.custom),
    hasMedia: mediaKeys.length > 0,
    mediaCount: mediaKeys.length,
    remixSlots: extractRemixSlots(t),
    preview: {
      characters: t.outline?.characters ?? [],
      episodes: t.outline?.episodes ?? [],
      script: ep1Script,
      shotCount: ep1Shots.length,
      shots: shotPreviews,
      assets: assetPreviews,
      assetCount: (t.assets ?? []).length,
      delivery: deliveryKey ? {
        mode: finalKey ? 'final' : 'preview',
        videoUrl: mediaUrlFor(t.id, deliveryKey),
        srtText
      } : null
    }
  };
}

export function listTemplates(homeDir = null) {
  const custom = readCustomTemplates(homeDir);
  const byId = new Map();
  for (const t of BUILTIN_TEMPLATES) byId.set(t.id, t);
  for (const t of custom) {
    const base = byId.get(t.id);
    byId.set(t.id, base ? { ...base, ...t, builtinOverridden: true } : t);
  }
  return [...byId.values()].map(summarizeTemplate);
}

export function getTemplate(id, homeDir = null) {
  const custom = readCustomTemplates(homeDir).find(t => t.id === id);
  if (custom) {
    const base = BUILTIN_TEMPLATES.find(t => t.id === id);
    return base ? { ...base, ...custom, builtinOverridden: true } : custom;
  }
  return BUILTIN_TEMPLATES.find(t => t.id === id) ?? null;
}

export function templateMediaFile(id, key, homeDir) {
  const tmpl = getTemplate(id, homeDir);
  if (!tmpl?.dir || !tmpl.mediaFiles?.[key]) {
    throw new ProjectError('NOT_FOUND', '找不到该样板媒体文件');
  }
  const entry = tmpl.mediaFiles[key];
  const resolved = path.resolve(tmpl.dir, entry.relPath);
  const root = fs.realpathSync(tmpl.dir);
  if (!resolved.startsWith(root + path.sep) || !fs.existsSync(resolved)) {
    throw new ProjectError('NOT_FOUND', '样板媒体文件不存在');
  }
  return { path: resolved, mime: entry.mime || 'application/octet-stream', size: fs.statSync(resolved).size };
}

export function deleteTemplate(id, homeDir) {
  if (!homeDir || !SAFE_ID.test(String(id ?? ''))) throw new ProjectError('INVALID', '样板 ID 无效');
  const dir = path.join(templatesRoot(homeDir), id);
  if (!fs.existsSync(dir)) throw new ProjectError('NOT_FOUND', '找不到可删除的自定义样板');
  fs.rmSync(dir, { recursive: true, force: true });
  return { deleted: true, id };
}

export function saveTemplateFromProject({ project, homeDir, templateId = null, title = null, genre = null, durationText = null, logline = null, tags = null }) {
  if (!homeDir) throw new ProjectError('INVALID', '缺少工作区目录');
  const id = templateId ? String(templateId).trim() : slugifyId(title || project.manifest.title);
  if (!SAFE_ID.test(id)) throw new ProjectError('INVALID', '样板 ID 须为字母、数字、- 或 _');

  const readJsonTarget = (kind, episode = null) => {
    const target = contentTarget(kind, episode);
    const v = project.view(target);
    const revId = v.accepted ?? v.revisions?.at(-1)?.id ?? null;
    if (!revId) return null;
    const raw = project.read(revId).bytes.toString('utf8');
    return kind === 'episode' ? raw : JSON.parse(raw);
  };

  const outline = readJsonTarget('outline');
  const assets = readJsonTarget('assets');
  if (!outline || !assets) {
    throw new ProjectError('CONFLICT', '请至少先完成该作品的「大纲」和「设定库」后再存为样板');
  }

  const origs = project.originals().map(o => ({
    name: path.basename(o.target),
    text: o.bytes.toString('utf8')
  }));

  const epNums = project.contentEpisodes().length ? project.contentEpisodes() : [1];
  const episodes = {};
  const shotSeqById = new Map();
  for (const epNo of epNums) {
    const epScript = readJsonTarget('episode', epNo);
    const blocking = readJsonTarget('blocking', epNo);
    const storyboard = readJsonTarget('storyboard', epNo);
    if (epScript || blocking || storyboard) {
      const epMeta = outline.episodes?.find(e => e.no === epNo);
      episodes[epNo] = {
        episode: epScript ? { title: epMeta?.title || `第 ${epNo} 集`, summary: epMeta?.summary || '', script: epScript } : null,
        blocking: blocking || null,
        storyboard: storyboard ? {
          shots: (storyboard.shots ?? []).map((s, idx) => {
            const seq = s.seq ?? idx + 1;
            if (s.id) shotSeqById.set(`${epNo}:${s.id}`, seq);
            const clean = { ...s, seq };
            delete clean.id;
            return clean;
          })
        } : null
      };
    }
  }

  const ep1 = episodes[1] ?? Object.values(episodes)[0] ?? null;
  if (!ep1?.episode || !ep1?.storyboard) {
    throw new ProjectError('CONFLICT', '请至少先完成第 1 集的「剧本」和「分镜」后再存为样板');
  }

  const dir = path.join(templatesRoot(homeDir), id);
  const mediaDir = path.join(dir, 'media');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(mediaDir, { recursive: true });

  const mediaFiles = {};
  const slots = project.media.listSlots('');
  let idx = 0;
  for (const s of slots) {
    const parsed = parseSlot(s.slot);
    if (!parsed) continue;
    const chosen = s.versions.find(v => v.id === s.accepted) ?? s.versions.at(-1);
    if (!chosen) continue;
    const src = path.join(project.root, chosen.file);
    if (!fs.existsSync(src)) continue;

    const ext = path.extname(chosen.file) || (chosen.ext ? '.' + chosen.ext : '');
    const key = `m${++idx}-${parsed.scope}-${parsed.use}`;
    const relPath = `media/${key}${ext}`;
    fs.copyFileSync(src, path.join(dir, relPath));

    let sidecarPath = null;
    if (parsed.scope === 'episode' && ext === '.mp4') {
      const srtSrc = src.replace(/\.mp4$/, '.srt');
      if (fs.existsSync(srtSrc)) {
        sidecarPath = `media/${key}.srt`;
        fs.copyFileSync(srtSrc, path.join(dir, sidecarPath));
      }
    }

    const seq = parsed.scope === 'shot' ? (shotSeqById.get(`${parsed.episode}:${parsed.shotId}`) ?? chosen.inputs?.seq ?? null) : null;
    if (parsed.scope === 'shot' && !seq) continue;

    mediaFiles[key] = {
      slot: s.slot,
      scope: parsed.scope,
      use: parsed.use,
      ...(parsed.scope === 'asset' ? { assetName: parsed.name } : {}),
      ...(parsed.scope === 'shot' ? { episode: parsed.episode, seq } : {}),
      ...(parsed.scope === 'episode' ? { episode: parsed.episode } : {}),
      kind: chosen.kind,
      ext: ext.replace(/^\./, '') || chosen.ext,
      mime: chosen.mime,
      accepted: Boolean(s.accepted && chosen.id === s.accepted),
      inputs: sanitizeMetadata(chosen.inputs),
      relPath,
      sidecarPath
    };
  }

  const totalSec = (ep1.storyboard.shots ?? []).reduce((n, s) => n + (Number(s.duration) || 0), 0);
  const policies = sanitizePolicies(project.policies());
  const shotOptions = sanitizeMetadata(project.shotOptions()) || {};
  const preferences = project.preferences.list().filter(p => p.enabled).map(({ stage, rule, condition }) => ({ stage, rule, condition }));

  const record = {
    id,
    title: (title || project.manifest.title).trim(),
    genre: (genre || '实拍样板').trim(),
    durationText: durationText || `${totalSec ? `约 ${Math.round(totalSec)} 秒 · ` : ''}${ep1.storyboard.shots.length} 镜 · 含素材与成片`,
    logline: (logline || outline.logline || '').trim(),
    tags: Array.isArray(tags) && tags.length ? tags : ['完整素材样板', `${ep1.storyboard.shots.length} 镜`],
    preset: policies.kickoff?.preset || 'managed_fast',
    policies,
    shotOptions,
    preferences,
    originalName: origs[0]?.name ?? `${project.manifest.title}-原稿.txt`,
    originalText: origs[0]?.text ?? ep1.episode.script,
    originals: origs,
    outline,
    assets,
    episode: ep1.episode,
    blocking: ep1.blocking,
    storyboard: ep1.storyboard,
    episodes,
    mediaFiles,
    savedAt: new Date().toISOString()
  };

  fs.writeFileSync(path.join(dir, 'template.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
  return summarizeTemplate({ ...record, custom: true, dir });
}

export function cloneTemplateMediaToProject({ tmpl, project, content, actor }) {
  if (!tmpl?.dir || !tmpl.mediaFiles) return 0;
  let copied = 0;
  const epBoards = new Map();
  for (const epNo of project.contentEpisodes()) {
    const b = content.getContent({ projectId: project.manifest.projectId, kind: 'storyboard', episode: epNo });
    if (b?.accepted?.value?.shots) epBoards.set(epNo, { revision: b.accepted.id, shots: b.accepted.value.shots });
  }

  for (const [key, item] of Object.entries(tmpl.mediaFiles)) {
    const absFile = path.join(tmpl.dir, item.relPath);
    if (!fs.existsSync(absFile)) continue;
    const bytes = fs.readFileSync(absFile);
    let sidecar = null;
    if (item.sidecarPath) {
      const absSrt = path.join(tmpl.dir, item.sidecarPath);
      if (fs.existsSync(absSrt)) sidecar = { ext: 'srt', bytes: fs.readFileSync(absSrt) };
    }

    let slot = null;
    let inputs = item.inputs ? { ...item.inputs } : null;
    if (item.scope === 'asset') {
      slot = assetSlot(item.assetName, item.use);
    } else if (item.scope === 'shot') {
      const board = epBoards.get(item.episode);
      const targetShot = board?.shots?.find(s => s.seq === item.seq);
      if (!targetShot) continue;
      slot = shotSlot(item.episode, targetShot.id, item.use);
      inputs = {
        ...(inputs ?? {}),
        use: item.use,
        storyboardRevision: board.revision,
        shotId: targetShot.id,
        seq: targetShot.seq,
        shotInputs: shotInputs(targetShot),
        fingerprint: fingerprint(shotInputs(targetShot))
      };
    } else if (item.scope === 'episode') {
      slot = episodeSlot(item.episode, item.use);
      const board = epBoards.get(item.episode);
      if (inputs && board) inputs.storyboardRevision = board.revision;
    }
    if (!slot) continue;

    const added = project.media.addMedia(slot, bytes, {
      kind: item.kind,
      ext: item.ext,
      mime: item.mime,
      source: 'upload',
      actor,
      inputs,
      sidecar,
      origin: `template:${tmpl.id}:${key}`,
      operationId: `remix-media-${tmpl.id}-${key}`
    });
    if (item.accepted && !added.duplicate) {
      project.media.decide(added.id, 'accepted', { actor, note: '样板 Remix 导入已采纳素材' });
    }
    copied++;
  }
  return copied;
}

export function extractRemixSlots(t) {
  const ep1 = t.episodes?.[1] ?? t.episodes?.['1'] ?? { storyboard: t.storyboard };
  const shots = ep1?.storyboard?.shots ?? t.storyboard?.shots ?? [];
  const assets = t.assets ?? [];
  return {
    castSlots: assets.filter(a => a.type === 'character').map(a => ({
      name: a.name,
      appearance: a.appearance ?? a.description ?? '',
      costume: a.costume ?? '',
      voice: a.voice ?? ''
    })),
    sceneSlots: assets.filter(a => a.type === 'scene').map(a => ({
      name: a.name,
      description: a.description ?? ''
    })),
    styleCard: assets.find(a => a.type === 'style')?.description ?? '',
    beatSkeleton: shots.map((s, i) => ({
      seq: s.seq ?? i + 1,
      duration: s.duration,
      framing: s.framing,
      camera: s.camera,
      hasDialogue: Boolean(s.line),
      code_template: s.code_template ?? ''
    }))
  };
}

function replaceNames(str, pairs) {
  if (typeof str !== 'string' || !str) return str;
  let out = str;
  for (const [from, to] of pairs) {
    if (from && to && from !== to) out = out.split(from).join(to);
  }
  return out;
}

/**
 * Produce a remixed copy of a template keeping its shot pacing & beatSkeleton intact
 * while swapping cast names/appearances, scene names, title, logline, and art style.
 */
export function buildRemixTemplate(tmpl, {
  title = null,
  logline = null,
  styleOverride = null,
  castOverrides = {},
  sceneOverrides = {}
} = {}) {
  const copy = structuredClone(tmpl);
  const namePairs = [];

  for (const [oldName, spec] of Object.entries(castOverrides ?? {})) {
    const newName = typeof spec === 'string' ? spec.trim() : (spec?.name?.trim() || oldName);
    if (oldName && newName && oldName !== newName) namePairs.push([oldName, newName]);
  }
  for (const [oldScene, spec] of Object.entries(sceneOverrides ?? {})) {
    const newScene = typeof spec === 'string' ? spec.trim() : (spec?.name?.trim() || oldScene);
    if (oldScene && newScene && oldScene !== newScene) namePairs.push([oldScene, newScene]);
  }

  if (title && String(title).trim()) copy.title = String(title).trim();
  if (logline && String(logline).trim()) {
    copy.logline = String(logline).trim();
    if (copy.outline) copy.outline.logline = copy.logline;
  } else if (copy.logline) {
    copy.logline = replaceNames(copy.logline, namePairs);
    if (copy.outline?.logline) copy.outline.logline = replaceNames(copy.outline.logline, namePairs);
  }

  if (Array.isArray(copy.assets)) {
    copy.assets = copy.assets.map(a => {
      if (a.type === 'style' && styleOverride && String(styleOverride).trim()) {
        return { ...a, description: String(styleOverride).trim() };
      }
      if (a.type === 'character' && castOverrides?.[a.name]) {
        const ov = castOverrides[a.name];
        const nextName = typeof ov === 'string' ? ov.trim() : (ov.name?.trim() || a.name);
        return {
          ...a,
          name: nextName,
          ...(typeof ov === 'object' && ov.appearance ? { appearance: ov.appearance } : {}),
          ...(typeof ov === 'object' && ov.costume ? { costume: ov.costume } : {}),
          ...(typeof ov === 'object' && ov.voice ? { voice: ov.voice } : {})
        };
      }
      if (a.type === 'scene' && sceneOverrides?.[a.name]) {
        const ov = sceneOverrides[a.name];
        const nextName = typeof ov === 'string' ? ov.trim() : (ov.name?.trim() || a.name);
        return {
          ...a,
          name: nextName,
          ...(typeof ov === 'object' && ov.description ? { description: ov.description } : {})
        };
      }
      return {
        ...a,
        name: replaceNames(a.name, namePairs),
        ...(a.description ? { description: replaceNames(a.description, namePairs) } : {})
      };
    });
  }

  if (copy.outline?.characters) {
    copy.outline.characters = copy.outline.characters.map(c => ({
      ...c,
      name: replaceNames(c.name, namePairs),
      role: replaceNames(c.role, namePairs)
    }));
  }
  if (copy.originalText) copy.originalText = replaceNames(copy.originalText, namePairs);
  if (copy.episode) {
    copy.episode = {
      ...copy.episode,
      title: replaceNames(copy.episode.title, namePairs),
      summary: replaceNames(copy.episode.summary, namePairs),
      script: replaceNames(copy.episode.script, namePairs)
    };
  }

  const remapBoard = board => {
    if (!board?.shots) return board;
    return {
      ...board,
      shots: board.shots.map(s => ({
        ...s,
        scene: replaceNames(s.scene, namePairs),
        characters: Array.isArray(s.characters) ? s.characters.map(c => replaceNames(c, namePairs)) : [],
        speaker: replaceNames(s.speaker, namePairs),
        line: replaceNames(s.line, namePairs),
        action: replaceNames(s.action, namePairs),
        source_excerpt: replaceNames(s.source_excerpt, namePairs),
        story_evidence: replaceNames(s.story_evidence, namePairs),
        image_prompt: styleOverride
          ? `${replaceNames(s.image_prompt, namePairs)}（画风参考：${String(styleOverride).trim().slice(0, 80)}）`
          : replaceNames(s.image_prompt, namePairs)
      }))
    };
  };

  if (copy.storyboard) copy.storyboard = remapBoard(copy.storyboard);
  if (copy.episodes && typeof copy.episodes === 'object') {
    for (const epKey of Object.keys(copy.episodes)) {
      if (copy.episodes[epKey]?.storyboard) {
        copy.episodes[epKey].storyboard = remapBoard(copy.episodes[epKey].storyboard);
      }
      if (copy.episodes[epKey]?.episode?.script) {
        copy.episodes[epKey].episode.script = replaceNames(copy.episodes[epKey].episode.script, namePairs);
      }
    }
  }
  return copy;
}
