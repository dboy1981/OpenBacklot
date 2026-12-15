import test from 'node:test';
import assert from 'node:assert/strict';
import {productionNext} from '../apps/service/production-next.js';
import {shotStateOf,deliveryStateOf} from '../apps/service/production-state.js';

test('去掉或改写引导不改变续拍对象、订单优先级、缺镜范围与交付状态',()=>{
  const missing={id:'s1',seq:1,uses:{}};
  const order={id:'s2',seq:2,uses:{video:{generations:[{id:'g',state:'unknown'}]}}};
  const failed={id:'s3',seq:3,uses:{video:{versions:[{id:'m',state:'candidate',current:true,reviews:[{outcome:'fail'}]}]}}};
  assert.equal(shotStateOf(failed).kind,'failed');
  assert.equal(shotStateOf(order).orders[0].id,'g');
  assert.equal(deliveryStateOf({delivered:{upToDate:false}}).kind,'unrendered');
  for (const [shots,cut,expected] of [
    [[missing,order],{},['shot','s2','continue',undefined]],
    [[failed],{},['shot','s3','continue',undefined]],
    [[missing],{},['production_plan','s1','propose_plan',[1]]],
    [[],{delivered:{upToDate:true}},['delivery',undefined,'done',undefined]],
    [[],{renders:[{state:'running'}]},['delivery',undefined,'continue',undefined]]
  ]) {
    const media={getEpisodeMedia:()=>({shots}),getShotMedia:({shot})=>shots.find(s=>s.id===shot)};
    for (const present of [undefined,null,()=>({owner:'done',tool:'prepare_generation',args:{asset:'wrong'},message:'干扰项'})]) {
      const step=productionNext('p',[{kind:'storyboard',episode:1,status:'done'}],media,{getDelivery:()=>cut},null,{present});
      assert.equal(!!step.hasOpenOrder,shots.includes(order));
      assert.deepEqual([step.kind,step.shot,step.action,step.missingShots],expected);
    }
  }
});
