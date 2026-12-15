// 用户原稿：按原有断点分集并逐字保留；创作要求不当作剧本。
import test from 'node:test';
import assert from 'node:assert/strict';
import {originalEpisodes,attachedOriginals,boardAttachment,looksLikeScreenplay,protectOriginal} from '../packages/production/original.js';

test('分集和附件读取保留原有空格、换行、对白和分集标题',()=>{
  const raw='  第一集  开场\r\n甲： 别动。\r\n\r\n第二集\r\n乙：嗯。\n';
  assert.equal(originalEpisodes(raw,2).join(''),raw);
  assert.ok(originalEpisodes(raw,2)[1].startsWith('第二集'));
  assert.throws(()=>originalEpisodes(raw,3),e=>e.code==='CONFLICT' && /数量/.test(e.message));
  assert.deepEqual(attachedOriginals('附件《剧本.md》〔剧本原稿 '+raw.length+' 字符〕：\n'+raw)[0].value,raw);
  assert.throws(()=>boardAttachment('1. 左移后静止'),/原文已保留/);
});

test('没有分集标题时只在句末或换行处切，拼回去与原文一致',()=>{
  const raw='甲：第一句。乙：第二句！\n△甲转身。\n乙：第三句？\n△结束。';
  const parts=originalEpisodes(raw,2);
  assert.equal(parts.length,2);
  assert.equal(parts.join(''),raw);
  assert.deepEqual(originalEpisodes(raw,1),[raw]);
  assert.throws(()=>originalEpisodes('只有一句',3),/断点/);
  assert.throws(()=>attachedOriginals('附件《a》〔剧本原稿 99 字符〕：\n短'),e=>e.code==='INVALID');
  assert.deepEqual(boardAttachment(JSON.stringify([{scene:'门口'}])).shots,[{scene:'门口'}]);
  assert.throws(()=>protectOriginal(true,'分镜'),e=>e.status===409 && /用户原稿/.test(e.message));
  assert.equal(protectOriginal(false,'分镜'),undefined);
});

test('一键成片的创作要求不当作剧本原稿，真正的剧本仍逐字保留', () => {
  assert.equal(looksLikeScreenplay('设计一个中国水墨风武侠打斗短片，两名侠客，一男一女，要求时长30秒，结局是女方分裂成万朵玫瑰'), false);
  assert.equal(looksLikeScreenplay('【场景1】墨崖孤松\n△ 两人对峙。'), true);
  assert.equal(looksLikeScreenplay('第1场 山门\n师父推门进来'), true);
  assert.equal(looksLikeScreenplay('林夏：你来了\n周衡：（冷笑）来了\n林夏：坐'), true);
  assert.equal(looksLikeScreenplay('题材：武侠\n片长：30秒'), false);
});
