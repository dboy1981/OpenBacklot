import { h, api, act, confirmDialog, MODE_NAME, when } from './dom.js';
import { msg } from './i18n.js';

const option = (value,text) => h('option',{value,text});
const field = (label,control) => h('label',{class:'trial-field'},h('span',{class:'small muted',text:label}),control);
const outcome = {original:msg('原版'),variant:msg('试验版'),tie:msg('无差异'),unsure:msg('无法判断')};
const assessment = {pending:msg('待复核'),applicable:msg('建议适用'),misfire:msg('建议误报')};
const version = v => MODE_NAME[v.mode]+' V'+v.number;

export async function openCraftTrials(pid,episode,versions,selected) {
  const base='/projects/'+encodeURIComponent(pid)+'/craft-trials/'+episode;
  const post=(action,body)=>api(base+'/'+action,{method:'POST',body});
  const dialog=h('dialog',{class:'craft-trial', 'aria-label':msg('创作试片')});
  const close=()=>h('button',{type:'button',class:'small',text:msg('关闭'),onclick:()=>dialog.close()});
  let active;
  dialog.addEventListener('close',()=>{
    dialog.querySelectorAll('video').forEach(v=>v.pause());
    if (active) post('cancel',{id:active}).catch(()=>{});
    dialog.remove();
  });
  const header=text=>h('div',{class:'row between'},h('h2',{text}),close());
  function show(...children) {
    dialog.replaceChildren(h('div',{class:'stack'},children));
    dialog.scrollTop=0;
  }

  function ballot({id,question,items}) {
    active=id;
    dialog.classList.add('blind');
    const viewed=new Set();
    const confirmed=h('input',{type:'checkbox',disabled:true});
    const badges=[];
    const players=items.map(({label,captions})=>{
      const url='/api'+base+'/'+id+'/'+label;
      const video=h('video',{controls:true,playsInline:true,preload:'metadata',src:url+'.mp4','aria-label':label},
        captions?h('track',{kind:'subtitles',default:true,src:url+'.vtt'}):null);
      video.onplay=()=>players.forEach(other=>{ if(other!==video) other.pause(); });
      const badge=h('span',{class:'badge',text:label});
      badges.push(badge);
      video.onended=()=>{
        const spans=video.played;
        if (spans.length===1 && spans.start(0)<.2 && spans.end(0)>=video.duration-.2) {
          viewed.add(label);
          badge.textContent=label+' ✓';
          confirmed.disabled=viewed.size!==2;
        }
      };
      return video;
    });
    const choice=h('select',{required:true},option('',msg('请选择')),option('A','A'),option('B','B'),
      option('tie',outcome.tie),option('unsure',outcome.unsure));
    const quote=h('textarea',{required:true,maxLength:600,rows:3});
    const save=h('button',{type:'submit',class:'primary',text:msg('保存演练')});
    confirmed.onchange=()=>{ save.textContent=confirmed.checked?msg('提交观众反馈'):msg('保存演练'); };
    const form=h('form',{},field(msg('哪一版更清楚？'),choice),field(msg('观众原话'),quote),
      h('label',{class:'row small'},confirmed,msg('确认独立观众已完整看完两版')),
      h('div',{class:'muted small',text:msg('两版完整播放后可确认。未确认只存为演练，不计入观众反馈。')}),
      h('div',{class:'dialog-actions'},save));
    form.onsubmit=e=>{
      e.preventDefault();
      if (save.disabled) return;
      act(save,async()=>{
        const record=await post('submit',{id,sample:confirmed.checked?'audience':'rehearsal',choice:choice.value,quote:quote.value,full:confirmed.checked});
        active=null;
        players.forEach(v=>v.pause());
        dialog.classList.remove('blind');
        show(header(msg('本轮结果')),details(record),h('button',{text:msg('返回试片记录'),onclick:e=>act(e.currentTarget,refresh)}));
      });
    };
    show(header(msg('匿名看片')),h('div',{class:'trial-players'},players.map((v,i)=>h('div',{},badges[i],v))),
      h('b',{text:question}),form);
  }
  function details(r) {
    return h('div',{class:'stack trial-note'},
      h('b',{text:r.craftId+' · '+r.title+' · r'+r.rev}),
      h('div',{class:'muted small',text:when(r.created)+' · '+(r.sample==='audience'?msg('观众反馈'):msg('演练'))}),
      h('div',{text:r.versions.map(v=>v.label+'  '+version(v)+' · '+(v.label===r.variant?outcome.variant:outcome.original)).join('　')}),
      h('div',{text:r.change+' · '+(r.cost||msg('成本未记录'))}),
      h('div',{text:r.question}),h('div',{text:'“'+r.quote+'”'}),h('b',{text:outcome[r.outcome]}));
  }
  function history(r) {
    const select=h('select',{},Object.entries(assessment).map(([key,val])=>option(key,val)));
    select.value=r.assessment;
    const ref={id:r.id,revision:r.revision};
    return h('details',{class:'trial-record'},
      h('summary',{text:[r.craftId,r.title,r.sample==='audience'?outcome[r.outcome]:msg('演练'),assessment[r.assessment]].join(' · ')}),
      details(r),h('div',{class:'row'},field(msg('作者复核'),select),
        h('button',{text:msg('保存复核'),onclick:e=>act(e.currentTarget,async()=>{
          await post('assess',{...ref,assessment:select.value});
          await refresh();
        })}),
        h('button',{class:'small danger',text:msg('删除'),onclick:async e=>{
          const button=e.currentTarget;
          if(await confirmDialog(msg('删除试片记录'),msg('将删除本轮反馈并更新统计，保留两份影片。'),msg('删除'),{danger:true}))
            act(button,async()=>{await post('remove',ref);await refresh();});
        }})));
  }
  async function refresh() {
    const {catalog,report,records}=await api(base);
    const original=h('select',{required:true},versions.map(v=>option(v.id,version(v))));
    const variant=h('select',{required:true});
    const sync=()=>variant.replaceChildren(...versions.filter(v=>v.id!==original.value).map(v=>option(v.id,version(v))));
    if (versions.some(v=>v.id===selected)) original.value=selected;
    original.onchange=sync;
    sync();
    const rule=h('select',{required:true},catalog.map(v=>option(v.id,v.id+' · '+v.title)));
    const question=h('div',{class:'muted small'});
    rule.onchange=()=>{question.textContent=catalog[rule.selectedIndex]?.question ?? '';};
    rule.onchange();
    const change=h('input',{required:true,maxLength:240,placeholder:msg('例如，只延后递票镜头的出点')});
    const cost=h('input',{maxLength:100});
    const start=h('button',{type:'submit',class:'primary',text:msg('随机排列并看片')});
    const setup=h('form',{},h('div',{class:'trial-versions'},field(outcome.original,original),field(outcome.variant,variant)),
      field(msg('要验证的建议'),rule),question,field(msg('本次唯一改动'),change),field(msg('新增成本和单位（选填）'),cost),
      h('div',{class:'small muted',text:msg('请保持其他条件相同。片内水印和片名仍可见。准备好后把屏幕交给观众。')}),start);
    setup.onsubmit=e=>{
      e.preventDefault();
      if (start.disabled) return;
      act(start,async()=>{
        const view=await post('start',{original:original.value,variant:variant.value,craftId:rule.value,
          rev:catalog[rule.selectedIndex].rev,change:change.value,cost:cost.value.trim()||null});
        if (!dialog.open) return post('cancel',{id:view.id});
        ballot(view);
      },msg('准备匿名影片…'));
    };
    show(header(msg('创作试片')),versions.length>=2 && catalog.length?setup:h('p',{text:msg('请准备本集两个不同版本和一条可用建议。')}),
      h('h2',{text:msg('试片记录')}),
      h('div',{class:'small muted',text:msg('按完整反馈轮次统计。只有作者复核后才标为误报，结果不影响采纳或正式审核。')}),
      report.groups.map(g=>h('div',{class:'trial-note small'},h('b',{text:g.craftId+' · '+g.title+' · r'+g.rev}),
        h('div',{text:Object.keys(outcome).map(k=>outcome[k]+' '+g[k]).join(' · ')}),
        h('div',{text:msg('建议误报')+' '+g.misfires+' / '+msg('已复核')+' '+g.assessed}))),
      !records.length?h('div',{class:'muted small',text:msg('暂无试片记录')}):null,records.map(history));
  }
  await refresh();
  document.body.append(dialog);
  dialog.showModal();
}
