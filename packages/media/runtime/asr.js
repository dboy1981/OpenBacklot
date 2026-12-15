// One offline registry for the service, media workers and setup screen.
// Only stable IDs cross the API. Neither an executable nor a URL comes from a request.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {candidateDirs} from '../tools.js';
import {runtimeRoot, managed, whisperPaths} from './paths.js';

export const models = {
  tiny: [78,'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21'],
  base: [148,'60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'],
  small: [488,'1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'],
  medium: [1534,'6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208'],
  'large-v3-turbo': [1625,'1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69'],
  'large-v3': [3096,'64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2']
};
const sizes = ['small','small-q5_1','base','tiny','medium','large-v3-turbo','large-v3'];
const preference = root => path.join(root,'asr-choice.json');
function usable(file, mode=fs.constants.R_OK) {
  try { fs.accessSync(file,mode); return fs.statSync(file).isFile(); } catch { return false; }
}
const executable = file => usable(file,fs.constants.X_OK);
export function saveChoice(id,root=runtimeRoot()) {
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const file=preference(root), tmp=file+'.'+randomUUID();
  try {
    fs.writeFileSync(tmp,JSON.stringify({id}),{flag:'wx',mode:0o600});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
export function hardware({platform=process.platform,arch=process.arch,memory=os.totalmem()}={}) {
  const apple=platform==='darwin' && arch==='arm64';
  const ram=Math.round(memory/2**30);
  const recommended=ram<8?'base':'small';
  return {platform,arch,ram,recommended,device:apple?'Apple 芯片 · Metal 可用时启用':platform==='win32'?'Windows · 默认 CPU':'本机 CPU'};
}

export function registry({root=runtimeRoot(), home=os.homedir(), env=process.env, platform=process.platform,
  arch=process.arch, dirs=candidateDirs()}={}) {
  const managedDir=managed('whisper',root);
  const binDirs=[path.join(root,'bin'),...(env.PATH||'').split(path.delimiter),path.join(home,'.local','bin'),...dirs].filter(Boolean);
  const find=name=>binDirs.map(dir=>path.join(dir,name+(platform==='win32'?'.exe':''))).find(executable);
  const cpp=platform==='win32'?path.join(managedDir,'Release','whisper-cli.exe'):whisperPaths(managedDir).bin;
  const cache=path.join(home,'.cache','whisper');
  const locations=[managedDir,path.join(root,'models'),cache];
  if(platform!=='win32')locations.push('/opt/homebrew/share/whisper-cpp','/usr/local/share/whisper-cpp');
  const cli=env.OPENBACKLOT_WHISPER_CLI, override=env.OPENBACKLOT_WHISPER_MODEL;
  const custom=Boolean(cli||override);
  const choices=[];
  const add=(id,engine,bin,model)=>{
    if(executable(bin)&&usable(model))choices.push({id,engine,bin,model});
  };
  const bin=cli || (executable(cpp)?cpp:find('whisper-cli')||find('whisper-cpp'));
  const pt=override && /\.pt$/i.test(override);
  if(override) add('custom',pt?'whisper':'whisper-cli',cli||(pt?find('whisper'):bin),override);
  else {
    if(bin)for(const size of sizes){
      const model=locations.map(dir=>path.join(dir,'ggml-'+size+'.bin')).find(file=>usable(file));
      if(model)add(size,'whisper-cli',bin,model);
    }
    const python=cli?null:find('whisper');
    if(python)for(const size of sizes)add('py-'+size,'whisper',python,path.join(cache,size+'.pt'));
    // Optional isolated Python backends only use local model directories.
    if(!custom){
      for(const engine of ['mlx_whisper','faster-whisper','whisperx']){
        if(engine==='mlx_whisper' && !(platform==='darwin'&&arch==='arm64'))continue;
        const folder=path.join(root,engine);
        const py=platform==='win32'?path.join(folder,'Scripts','python.exe'):path.join(folder,'bin','python');
        if(!executable(py))continue;
        for(const size of sizes){
          const model=path.join(folder,'models',size);
          const weights=engine==='mlx_whisper'?['weights.npz','weights.safetensors']:['model.bin'];
          if(engine==='whisperx'&&!usable(path.join(folder,'align','zh','config.json')))continue;
          if(usable(path.join(model,'config.json'))&&weights.some(w=>usable(path.join(model,w)))&&
            (engine==='mlx_whisper'||usable(path.join(model,'tokenizer.json'))))
            choices.push({id:engine+'-'+size,engine,bin:py,model,
              ...(engine==='whisperx'&&{speakers:usable(path.join(folder,'diarization','config.yaml'))})});
        }
      }
    }
  }
  let requested='auto';
  if(!custom)try { requested=JSON.parse(fs.readFileSync(preference(root),'utf8')).id||'auto'; } catch {}
  const selected=choices.find(v=>v.id===requested);
  const {recommended}=hardware({platform,arch});
  const auto=choices.find(v=>v.id===recommended)??choices[0];
  return {choices,bin,custom,requested,auto,active:selected??auto??null};
}
export const recognizer=()=>registry().active;
export function recognitionKey(tool){
  if(!tool)return 'none';
  const hash=createHash('sha256').update(JSON.stringify([tool.engine,tool.speakers]));
  for(const file of [tool.bin,tool.model]){
    const stat=fs.statSync(file,{throwIfNoEntry:false});
    hash.update(JSON.stringify([file,stat?.mtimeMs,stat?.size]));
  }
  return hash.digest('hex').slice(0,16);
}
