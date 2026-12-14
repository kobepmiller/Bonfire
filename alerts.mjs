import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';

const config=()=>path.join(os.homedir(),'.bonfire','config.json');
function read(file){
  try{
    const obj=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error();
    return obj;
  }catch(err){
    if(err.code==='ENOENT')return {};
    throw Error('Cannot read '+file+'. The existing configuration was left alone.');
  }
}
export function saveAlert(value,file=config()){
  if(!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)||!Number.isSafeInteger(Math.round(Number(value)*100)))
    throw Error('Choose a dollar amount such as 50, or use 0 to turn alerts off.');
  const hourlyLimit=Number(value);
  const settings={...read(file),hourlyLimit};
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID();
  try{
    fs.writeFileSync(tmp,JSON.stringify(settings,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true});}
  return hourlyLimit;
}
export function readAlert(file=config()){
  try{
    const limit=read(file).hourlyLimit;
    return Number.isFinite(limit)&&limit>0?limit:0;
  }catch{return 0;}
}

export class AlertTracker {
  last=new Map();
  waiting=new Map();
  update(state,limit,now=Date.now()){
    if(state.reading!=null||state.replay)return [];
    const messages=[];
    const emit=(kind,key,text)=>{
      const id=kind+':'+key;
      if(now-(this.last.get(id)??-Infinity)<300000)return;
      this.last.set(id,now);
      messages.push(text);
    };
    const amount=state.hourlySpend;
    const armed=limit>0&&limit===this.limit;
    const waiting=new Map();
    if(armed&&this.amount<limit&&amount>=limit){
      const payer=state.sessions.reduce((a,b)=>!a||b.lastSpend>a.lastSpend?b:a,null);
      emit('spend',payer?.key||'all','Last hour reached $'+limit.toFixed(2)+' in estimated spend.');
    }
    for(const s of state.sessions){
      if(!s.yourTurn)continue;
      waiting.set(s.key,s.yourTurn);
      if(armed&&this.waiting.get(s.key)!==s.yourTurn&&s.yourTurn>=this.started)
        emit('turn',s.key,'Your turn · '+s.name);
    }
    if(!armed)this.started=now;
    this.limit=limit;
    this.amount=amount;
    this.waiting=waiting;
    for(const [id,t] of this.last)if(now-t>=300000)this.last.delete(id);
    return messages;
  }
}

export function notify(message,{platform=process.platform,execute=execFile,output=process.stdout,pane=process.env.BONFIRE_PANE==='1'}={}){
  const text=String(message).replace(/[\x00-\x1f\x7f-\x9f]/g,' ').slice(0,350);
  if(platform==='darwin'){
    const script='on run argv\ndisplay notification (item 1 of argv) with title "Bonfire"\nend run';
    execute('/usr/bin/osascript',['-e',script,'--',text],{shell:false,timeout:3000},()=>{});
  }else if(output.isTTY){
    const osc='\x1b]9;'+text+'\x07';
    output.write(pane?'\x1bPtmux;\x1b'+osc+'\x1b\\':osc);
  }
}
