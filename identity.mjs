// Resolve a session whose ID changed after its pane was created. Do not
// retag the fire, or guess between two processes in the same directory.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let parents;
function processPane(panes,pid){
  if(!parents){
    try{
      const lines=execFileSync('ps',['-axo','pid=,ppid='],{encoding:'utf8',timeout:1500});
      parents=new Map(lines.trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number)));
    }catch{parents=new Map();}
  }
  const seen=new Set();
  for(let p=pid;p>1&&!seen.has(p);p=parents.get(p)){
    const found=panes.find(x=>x.pid===p);
    if(found)return found;
    seen.add(p);
  }
}
function started(p){
  if(p.started)return p.started;
  try{
    return Date.parse(execFileSync('ps',['-o','lstart=','-p',String(p.pid)],
      {encoding:'utf8',env:{...process.env,LC_ALL:'C'},timeout:1000}).trim());
  }catch{return NaN;}
}
function firstRecord(file){
  let fd;
  try{
    fd=fs.openSync(file,'r');
    const buf=Buffer.alloc(8192);
    const n=fs.readSync(fd,buf,0,buf.length,0);
    const line=buf.toString('utf8',0,n).split('\n')[0];
    // Instructions in session_meta can be much larger than the header.
    const field=k=>{
      const m=line.match(new RegExp('"'+k+'"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")'));
      return m&&JSON.parse(m[1]);
    };
    if(field('type')!=='session_meta')return;
    return {id:field('id')||field('session_id'),cwd:field('cwd'),t:Date.parse(field('timestamp'))};
  }catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function* rollouts(dir){
  let entries=[];
  try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{}
  for(const e of entries){
    const file=path.join(dir,e.name);
    if(e.isDirectory())yield* rollouts(file);
    else if(e.isFile()&&e.name.endsWith('.jsonl'))yield file;
  }
}
export function currentClaude(pane,registry){
  if(!pane.pid)return;
  const matches=registry.filter(r=>r.kind!=='bg'&&processPane([pane],r.pid));
  if(matches.length===1)return matches[0].sessionId;
}
export function discoverPane(all,tool,id,record,cwd){
  const candidates=all.filter(p=>p.key!=='fire'&&p.pid&&(!p.key||p.key.startsWith(tool+'-')));
  if(!candidates.length)return;
  if(tool==='claude')return record?.pid?processPane(candidates,record.pid):undefined;

  const possible=candidates.filter(p=>p.cwd&&(!cwd||p.cwd===cwd)).map(p=>({...p,start:started(p)})).filter(p=>p.start>0);
  if(!possible.length)return;
  const root=path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'sessions');
  const earliest=Math.min(...possible.map(p=>p.start));
  const first=new Map();
  for(const file of rollouts(root)){
    try{if(fs.statSync(file).mtimeMs<earliest)continue;}catch{continue;}
    const meta=firstRecord(file);
    if(!meta?.id||!Number.isFinite(meta.t))continue;
    for(const p of possible){
      if(meta.cwd!==p.cwd||meta.t<p.start)continue;
      const prior=first.get(p.id);
      if(!prior||meta.t<prior.t)first.set(p.id,{...meta,file});
      else if(prior.t===meta.t&&prior.id!==meta.id)prior.ambiguous=true;
    }
  }
  const matches=possible.filter(p=>first.get(p.id)?.id===id&&!first.get(p.id).ambiguous);
  if(!matches.length)return;
  // A rollout already held by another process must not be adopted on cwd alone.
  let owners=[];
  try{
    const pids=execFileSync('lsof',['-t','--',first.get(matches[0].id).file],{encoding:'utf8',timeout:1500});
    owners=pids.trim().split(/\s+/).map(Number).filter(Boolean);
  }catch(e){if(e.status!==1)return;}
  const pane=owners.length?owners.map(pid=>processPane(matches,pid)).find(Boolean):matches.length===1?matches[0]:null;
  return pane&&all.find(p=>p.id===pane.id);
}
