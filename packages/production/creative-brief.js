import { estimateText } from './speech.js';
// Limit numeric estimates to phrases that describe the running time of the film.
const amount = String.raw`(?<low>\d+(?:\.\d+)?)(?:\s*分钟?\s*(?<lowSec>\d+)\s*秒钟?|(?:\s*[-–—~～至到]\s*(?<high>\d+(?:\.\d+)?))?\s*(?<unit>分钟|秒钟?))`;
const labeledRuntime = new RegExp(String.raw`(?:片长|单集(?:时长)?|全片时长|每集(?:时长)?|(?:^|[，。；、\s])(?:总时长|时长))\s*[：:]?\s*(?:为|约为|约|大约|大概|预计|不超过|最多|上限为?|控制在)?\s*` + amount);
const filmRuntime = new RegExp(String.raw`(?<![\d.])` + amount + String.raw`\s*(?:的)?(?:无对白|无台词|默片|短片|短剧)`);
const silentFilm = /(?:全片|全程|全剧|整集|全篇)\s*(?:均|都|采用)?(?:无对白|无台词|没有对白|没有台词)|(?:无对白|无台词)(?:的)?(?:短片|短剧|默片)|(?:^|[，。；、\s])(?:无对白|无台词|默片)(?=$|[，。；、\s])/u;

export function creativeBrief(project, episodeNo) {
  const premise = project.premise || '';
  const match = labeledRuntime.exec(premise) || filmRuntime.exec(premise);
  let runtime = null;
  if (match) {
    const { low, high, unit, lowSec } = match.groups;
    // “3分50秒”是一个时长，不是 3 到 50 的区间
    const scale = unit === '分钟' ? 60 : 1;
    const min = lowSec ? Number(low) * 60 + Number(lowSec) : Number(low) * scale;
    const max = lowSec ? min : Number(high || low) * scale;
    if (min > 0 && max >= min && Number.isFinite(max)) {
      const prefix = premise.slice(0,match.index + match[0].search(/[0-9]/u)).trimEnd();
      const suffix = premise.slice(match.index + match[0].length).trimStart();
      const upper = !high && (/(?:不超过|最多|上限为?|控制在)$/u.test(prefix) || /^(?:以内|以下|之内)/u.test(suffix));
      const approx = !upper && (/(?:约为?|预计|大概)$/u.test(prefix) || /^(?:左右|上下)/u.test(suffix));
      runtime = { min:upper ? 0 : min, max, ...(approx && {from:'approximate'}), ...(upper && {upperOnly:true}), label: (upper?'不超过 ':approx?'约 ':'') +  (min === max ? min : min + '–' + max) + ' 秒' };
    }
  }
  // 没有写明片长时，按用户原稿的篇幅估：原稿多长就拍多长，上下各留一成余量（至少 3 秒）。
  // 不再给“60–120 秒”这类默认值：短原稿会被它撑长。
  if (!runtime && project.original) {
    const whole = estimateText(project.original);
    const seconds = Math.round(whole.seconds / Math.max(1, Number(project.episode_count) || 1));
    // 余量取一成，至少 3 秒：十几秒的原稿差一两秒就是一成，估算没有那么准。
    const slack = Math.max(3, seconds * 0.1), min = Math.max(1, Math.floor(seconds - slack)), max = Math.ceil(seconds + slack);
    if (seconds >= 5) runtime = { min, max, estimate: seconds, from: 'original', label: '约 ' + seconds + ' 秒（按原稿篇幅估算，' + min + '–' + max + ' 秒）' };
  }
  const ending = episodeNo == null ? '各集按大纲安排结尾' :
    episodeNo === project.episode_count ? '末集默认收束主线' : '中段结尾承接下一集';
  return { runtime, silent: silentFilm.test(premise), ending };
}

export function briefText(project, episodeNo) {
  const { runtime, silent, ending } = creativeBrief(project, episodeNo);
  return [
    '创作简报',
    project.genre && '题材：' + project.genre,
    '片长：' + (runtime?.label || '作者没有指定，也没有可估算的原稿：按故事需要的最短篇幅安排，不为凑时长加戏'),
    runtime?.from && '约略目标和按原稿篇幅估时只供参考；明确交付限制以作者要求为准',
    '对白：' + (silent ? '无对白，用画面推进' : '遵循原稿，按场景决定对白或沉默'),
    '结尾：' + ending + '，作者指定的结局优先',
    project.premise && '作者原始要求与梗概：' + project.premise,
  ].filter(Boolean).join('\n');
}
