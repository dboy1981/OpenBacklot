import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {registry,hardware,recognitionKey,saveChoice} from '../packages/media/runtime/asr.js';
import {switchRecognizer} from '../packages/media/runtime/install.js';
import {createLocalEngines} from '../apps/service/local-engines.js';

function fixture(t,platform='darwin'){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'OB registry '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const write=name=>{
    const file=path.join(root,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'fixture',{mode:0o700});
    return file;
  };
  const scan=(env={})=>registry({home:root,root,env,dirs:[],platform,arch:platform==='darwin'?'arm64':'x64'});
  return {root,scan,write};
}

test('Windows 托管 exe 与 Mac 旧版路径共用模型，掉盘后回退，恢复后重新选用',t=>{
  for(const platform of ['win32','darwin']){
    const {root,scan,write}=fixture(t,platform);
    write(platform==='win32'?'whisper-managed-v1/Release/whisper-cli.exe':'bin/whisper-cli');
    write('models/ggml-small.bin');
    const file=write('models/ggml-large-v3-turbo.bin');
    assert.equal(scan().active.id,'small');
    saveChoice('large-v3-turbo',root);
    assert.equal(scan().active.id,'large-v3-turbo');
    fs.unlinkSync(file);
    assert.equal(scan().active.id,'small');
    write('models/ggml-large-v3-turbo.bin');
    assert.equal(scan().active.id,'large-v3-turbo');
    assert.equal(scan({OPENBACKLOT_WHISPER_MODEL:path.join(root,'missing.bin')}).active,null);
  }
  assert.equal(hardware({memory:4*2**30}).recommended,'base');
});

test('检查或下载失败不改原选择，成功后缓存隔离，取消无残留',async t=>{
  const {root,scan,write}=fixture(t);
  write('bin/whisper-cli');write('models/ggml-small.bin');
  saveChoice('small',root);
  const key=recognitionKey(scan().active), controller=new AbortController();
  const choose=(id,check)=>switchRecognizer(id,controller.signal,()=>{},{root,scan,check,
    download:async(id,file)=>fs.writeFileSync(file,id)});
  await assert.rejects(choose('medium',async()=>{throw Error('bad model')}),/bad model/);
  assert.equal(scan().requested,'small');
  assert.deepEqual(fs.readdirSync(path.join(root,'models')),['ggml-small.bin']);
  await choose('medium',async(tool,files)=>assert.equal(fs.readFileSync(files.model,'utf8'),'medium'));
  assert.equal(scan().active.id,'medium');
  assert.notEqual(recognitionKey(scan().active),key);
  await choose('auto',async()=>{});
  assert.equal(scan().requested,'auto');
  await assert.rejects(choose('../untrusted',async()=>{}),/不可用/);
  await assert.rejects(choose('large-v3',async()=>controller.abort()),{name:'AbortError'});
  assert.equal(scan().requested,'auto');
  assert.equal(fs.readdirSync(path.join(root,'models')).length,2);
});

test('可选加速后端需要完整的本机模型，Windows 不选择 MLX',t=>{
  for(const platform of ['win32','darwin']){
    const {scan,write}=fixture(t,platform);
    for(const engine of ['mlx_whisper','faster-whisper']){
      write(engine+(platform==='win32'?'/Scripts/python.exe':'/bin/python'));
      write(engine+'/models/small/config.json');
    }
    assert.equal(scan().active,null);
    write('faster-whisper/models/small/model.bin');
    assert.equal(scan().active,null);
    write('faster-whisper/models/small/tokenizer.json');
    write('mlx_whisper/models/small/weights.safetensors');
    assert.equal(scan().choices.length,platform==='win32'?1:2);
    assert.equal(scan().active.engine,platform==='win32'?'faster-whisper':'mlx_whisper');
  }
});

test('模型选择只接受清单编号，重新扫描不能发起下载',async()=>{
  let count=0;
  const engines=createLocalEngines({inspect:()=>({present:true,choices:[{id:'small'}]}),choose:async()=>{count++}});
  for(const [action,id] of [['rescan','small'],['install','../bad'],['install',{}]])
    assert.throws(()=>engines.start('whisper',action,id),{code:'INVALID'});
  engines.start('whisper','install','small');
  assert.equal((await engines.inspect('whisper',true)).state,'ready');
  assert.equal(count,1);
});

test('工作台模型下拉框验证本地选项，只提交编号，不传路径',async t=>{
  const old=globalThis.document, fetchBefore=globalThis.fetch;
  t.after(()=>{globalThis.document=old;globalThis.fetch=fetchBefore});
  const nodes=[];
  globalThis.document={createElement(tag){
    const node={tag,events:{},value:'',children:[],disabled:false,
      append(...kids){this.children.push(...kids);if(tag==='select')for(const k of kids)if(k.selected||!this.value)this.value=k.value},
      replaceChildren(...kids){this.children=kids},setAttribute(k,v){this[k]=v},addEventListener(k,fn){this.events[k]=fn}};
    nodes.push(node);return node;
  }};
  const info={tool:'whisper',label:'Whisper',present:true,ffmpegReady:true,selected:'auto',active:'small',model:'ggml-small.bin',
    machine:{device:'CPU',ram:16,recommended:'small'},state:'detected',choices:[{id:'small',engine:'whisper-cli',label:'small',installed:true},{id:'large-v3',label:'large-v3',mb:3096}]};
  const {engineSetup}=await import('../apps/workbench/engine-setup.js');
  engineSetup('whisper',info);
  const picker=nodes.find(v=>v.tag==='select'), apply=nodes.find(v=>v.textContent==='验证并切换');
  assert.equal(picker.value,'auto');assert.equal(apply.disabled,true);
  picker.value='large-v3';picker.events.change();assert.equal(apply.textContent,'下载并切换');
  picker.value='small';picker.events.change();assert.equal(apply.disabled,false);
  let request;
  globalThis.fetch=async(url,o)=>{request=[url,JSON.parse(o.body)];return Response.json({...info,selected:'small',state:'ready'})};
  await apply.events.click();
  assert.deepEqual(request,['/api/tools/repair',{tool:'whisper',action:'install',confirmed:true,modelId:'small'}]);
});

test('可选 Python 适配器接口在离线模式下处理 MLX、CUDA 失败回 CPU、强制对齐和说话人',async t=>{
  const {spawnSync}=await import('node:child_process');
  const python=process.platform==='win32'?'python':'python3';
  if(spawnSync(python,['--version']).status!==0)return t.skip('无可用 Python');
  const {root,write}=fixture(t);
  write('models/small/config.json');write('align/zh/config.json');write('diarization/config.yaml');
  const code=`
import sys,types,runpy,json,os
from types import SimpleNamespace as Obj
root, engine=sys.argv[1:]
out=os.path.join(root,'out.json')
sys.argv=['adapter',engine,os.path.join(root,'models','small'),'sample.wav','auto',out]
def mlx(wav,**kw):
    assert kw['word_timestamps'] and os.path.isdir(kw['path_or_hf_repo'])
    return {'segments':[{'text':'MLX'}]}
class Model:
    def __init__(self,model,device,compute_type,local_files_only):
        assert local_files_only and os.environ['HF_HUB_OFFLINE']=='1'
        if device=='cuda': raise RuntimeError('No CUDA driver')
        assert device=='cpu'
    def transcribe(self,*args,**kw):
        return [Obj(start=0,end=1,text='你好',words=[])],Obj(language='zh')
def load(**kwargs):
    assert kwargs['model_cache_only'] and kwargs['language_code']=='zh'
    return None,None
def assign(turns,result):
    result['segments'][0]['speaker']='SPEAKER_00'
    return result
sys.modules.update(mlx_whisper=Obj(transcribe=mlx),ctranslate2=Obj(get_cuda_device_count=lambda:1),
    faster_whisper=Obj(WhisperModel=Model),nltk=Obj(),whisperx=Obj(load_align_model=load,align=lambda lines,*a,**kw:{'segments':lines},assign_word_speakers=assign))
sys.modules['whisperx.diarize']=Obj(DiarizationPipeline=lambda **kw:lambda wav:[])
runpy.run_path('packages/media/runtime/accelerated.py',run_name='__main__')
with open(out,encoding='utf-8') as stream: print(stream.read())
`;
  for(const engine of ['mlx_whisper','faster-whisper','whisperx']){
    const p=spawnSync(python,['-I','-B','-c',code,root,engine],{encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    const result=JSON.parse(p.stdout);
    assert.equal(result.device,engine==='mlx_whisper'?'MLX':'cpu');
    if(engine==='whisperx')assert.equal(result.segments[0].speaker,'SPEAKER_00');
  }
});
