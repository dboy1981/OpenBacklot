// Called only by an explicitly authorized tools/repair action. A staged tree is
// never selected by the media workers until its engine has loaded its models.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { runRecognizer } from './transcribe.js';
import { models as asrModels, registry, saveChoice } from './asr.js';
import { managed, managedPython, runtimeRoot, whisperPaths } from './paths.js';

const local = name => fileURLToPath(new URL(name, import.meta.url));
const exec = promisify(execFile);
const zip = 'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia';
const speech = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const python = ['https://github.com/astral-sh/python-build-standalone/releases/download/20250918/cpython-3.13.7%2B20250918-aarch64-apple-darwin-install_only_stripped.tar.gz',
  '10f26ea5fc7c4d9c012faf372898a801f34b8fd7730c677576263224d56835fe'];
const models = [
  [zip+'.tar.bz2',speech+'tts-models/'+zip+'.tar.bz2','77219c8b40f4ee8d73a7f902305ff6c1128ef9b54461c41b4ca6ed890b6c2803'],
  ['lexicon-en-us.txt',speech+'tts-models/lexicon-en-us.txt','8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a'],
  ['vocos_24khz.onnx',speech+'vocoder-models/vocos_24khz.onnx','bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0'],
  ['wav2lip_gan_96.onnx','https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/wav2lip_gan_96.onnx','8e804de2ae264fdfad607339846dabcc728d84191e2fc3433b156c40c83f906c'],
  ['yunet.onnx','https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx','8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4']
];
export const avatarFiles = [...models.slice(1).map(m=>m[0]), ...['decoder.int8.onnx','encoder.int8.onnx','lexicon.txt','tokens.txt'].map(f=>zip+'/'+f)];

export async function verifiedDownload(url, dest, sha, signal, progress, request = fetch, limit = 600*1024*1024) {
  const hash = createHash('sha256');
  let bytes = 0;
  const res = await request(url, {signal:AbortSignal.any([signal,AbortSignal.timeout(20*60_000)]),redirect:'follow'});
  if (!res.ok || !res.body || !res.url.startsWith('https://')) throw Error('下载失败 HTTP '+res.status);
  await pipeline(res.body, async function* (source) {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > limit) throw Error('文件超过预期大小');
      hash.update(chunk);
      progress(Math.floor(bytes/1048576));
      yield chunk;
    }
  },fs.createWriteStream(dest,{flags:'wx',mode:0o600}),{signal});
  if (hash.digest('hex') !== sha) throw Error('文件校验失败，已停止安装');
}

async function loadAvatar(bin, cwd, signal) {
  const check = exec(bin,['-I','-B',local('../avatar.py')],{cwd,signal,timeout:120000});
  check.child.stdin.on('error',()=>{});
  check.child.stdin.end('{"mode":"check"}');
  const {stdout} = await check;
  if (!stdout.includes('OK')) throw Error('数字人引擎自检失败');
}
async function loadWhisper({bin,model,engine},cwd,signal) {
  // One second of synthetic silence. No project files are read during setup.
  const wav = Buffer.alloc(32044);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24); wav.writeUInt32LE(32000,28); wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(32000,40);
  const sample = path.join(cwd,'check.wav');
  fs.writeFileSync(sample,wav);
  let device;
  const result=JSON.parse(await runRecognizer({bin,model,engine},sample,{signal,timeout:180000,onDevice:name=>{device=name;}}));
  if(['MLX','cpu','cuda'].includes(result.device))device=result.device.toUpperCase();
  if (!Array.isArray(engine && engine!=='whisper-cli'?result.segments:result.transcription)) throw Error('识别引擎自检失败');
  fs.unlinkSync(sample); fs.unlinkSync(path.join(cwd,'check.json'));
  return device;
}
export async function checkRuntime(tool, files, signal) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ob-check-'));
  try {
    if (tool==='avatar') await loadAvatar(files,dir,signal);
    else return await loadWhisper(files,dir,signal);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

async function prepareAvatar(dir,signal,step) {
  const archive=path.join(dir,'python.tar.gz'), bin=managedPython(dir);
  const tar=path.join('/','usr','bin','tar');
  step('下载独立 Python 3.13');
  await verifiedDownload(python[0],archive,python[1],signal,n=>step('下载独立 Python · '+n+' MB'));
  await exec(tar,['-xzf',archive,'-C',dir],{signal,timeout:120000});
  fs.unlinkSync(archive);
  step('安装已锁定版本的数字人依赖');
  await exec(bin,['-I','-B','-m','pip','--isolated','install','--disable-pip-version-check','--no-cache-dir',
    '--no-input','--no-compile','--only-binary=:all:','--require-hashes','--index-url','https://pypi.org/simple',
    '-r',local('avatar-mac.lock')],{cwd:dir,signal,timeout:15*60_000,maxBuffer:4194304,
    env:{HOME:dir,PATH:[path.join('/','usr','bin'),path.join('/','bin')].join(path.delimiter),PIP_CONFIG_FILE:'/dev/null'}});
  for (const [i,[name,url,sha]] of models.entries()) {
    const label='下载数字人模型 '+(i+1)+'/'+models.length;
    step(label);
    await verifiedDownload(url,path.join(dir,name),sha,signal,n=>step(label+' · '+n+' MB'));
  }
  step('解压并加载语音、人脸和口型模型');
  await exec(tar,['-xjf',zip+'.tar.bz2',...avatarFiles.filter(f=>f.startsWith(zip+'/'))],{cwd:dir,signal,timeout:120000});
  fs.unlinkSync(path.join(dir,zip+'.tar.bz2'));
  await loadAvatar(bin,dir,signal);
}
async function prepareWhisper(dir,signal,step,id='small') {
  const files={...whisperPaths(dir),model:path.join(dir,'ggml-'+id+'.bin')};
  if(process.platform==='win32'){
    step('下载 Windows 版 whisper.cpp');
    const archive=path.join(dir,'whisper.zip');
    await verifiedDownload('https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip',archive,
      'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d', signal,()=>{});
    const tar=path.join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe');
    const names=['whisper-cli.exe','ggml-base.dll','ggml-cpu.dll','ggml.dll','whisper.dll','SDL2.dll'];
    await exec(tar,['-xf',archive,...names.map(n=>'Release/'+n)],{cwd:dir,signal,windowsHide:true,timeout:120000});
    fs.unlinkSync(archive);
  }else{
    fs.copyFileSync(local('whisper-cli-darwin-arm64'),files.bin);
    fs.chmodSync(files.bin,0o700);
  }
  await downloadModel(id,files.model,signal,step);
  step('加载 Whisper 并测试离线识别');
  return loadWhisper(files,dir,signal);
}

export async function stageRuntime(tool, signal, step, root=runtimeRoot(), prepare=tool==='avatar'?prepareAvatar:prepareWhisper) {
  if (!['avatar','whisper'].includes(tool)) throw Error('未知的本机工具');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const dir=fs.mkdtempSync(path.join(root,'.setup-'+tool+'-'));
  const target=managed(tool,root), backup=target+'.old-'+randomUUID();
  try {
    const device=await prepare(dir,signal,step);
    signal.throwIfAborted();
    if (fs.existsSync(target)) fs.renameSync(target,backup);
    try { fs.renameSync(dir,target); }
    catch(e) { if(fs.existsSync(backup)) fs.renameSync(backup,target); throw e; }
    fs.rmSync(backup,{recursive:true,force:true});
    return device;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

async function downloadModel(id,file,signal,step) {
  const [mb,sha]=asrModels[id];
  const urls=['https://huggingface.co/ggerganov/whisper.cpp/resolve/main/',
    'https://modelscope.cn/models/cjc1887415157/whisper.cpp/resolve/master/'];
  for(const prefix of urls){
    step('下载 Whisper '+id);
    try{
      await verifiedDownload(prefix+'ggml-'+id+'.bin',file,sha,signal,
        n=>step('下载 '+id+' · '+n+' / '+Math.ceil(mb*1e6/1048576)+' MiB'),fetch,mb*1e6);
      return;
    }catch(error){
      if(signal.aborted||prefix===urls.at(-1)||error.message.includes('校验'))throw error;
      fs.rmSync(file,{force:true});
    }
  }
}

// Validate a candidate in isolation. No live setting is changed by a failed check.
export async function switchRecognizer(id,signal,step,{root=runtimeRoot(),scan=()=>registry({root}),
  check=checkRuntime,download=downloadModel}={}){
  const state=scan();
  let device;
  if(state.custom)throw Error('自定义路径已锁定');
  const next=id==='auto'?state.auto:state.choices.find(v=>v.id===id);
  if(!next){
    if(!Object.hasOwn(asrModels,id))throw Error('模型不可用');
    if(!state.bin){
      device=await stageRuntime('whisper',signal,step,root,(dir,s,report)=>prepareWhisper(dir,s,report,id));
      saveChoice(id,root);
      return device;
    }
    const dir=path.join(root,'models');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const staging=fs.mkdtempSync(path.join(dir,'.setup-'));
    const name='ggml-'+id+'.bin', model=path.join(staging,name);
    try{
      await download(id,model,signal,step);
      step('验证 '+id+' 模型');
      device=await check('whisper',{engine:'whisper-cli',bin:state.bin,model},signal);
      signal.throwIfAborted();
      // Same filesystem. Publish the fully verified file without overwriting an existing model.
      fs.linkSync(model,path.join(dir,name));
    }finally{fs.rmSync(staging,{recursive:true,force:true});}
  }else{
    step('加载并验证 '+next.id);
    device=await check('whisper',next,signal);
  }
  signal.throwIfAborted();
  saveChoice(id,root);
  return device;
}
