#!/usr/bin/env node
// Bonfire • private, local coding-session activity.
import {AlertTracker,readAlert,saveAlert,notify} from './alerts.mjs';
import {CACHE_MS} from './triage.mjs';
import {webPage} from './display.mjs';
import {attachSessions,hostPanel,openSession,sessionRequest,inspectSession,sendSession,startSession,moveSession} from './sessions.mjs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { WINDOWS, money, snapshot, scanAll, replayRange } from './usage.mjs';
import { demo, demoPreview } from './demo.mjs';
import { chooseGraphics, runTerminal } from './terminal.mjs';

const args=process.argv.slice(2);
const option=flag=>args.includes(flag)?args[args.indexOf(flag)+1]:null;
const help=`Bonfire   ·   A live fire for your local coding sessions

  bonfire                       Open the interactive terminal
  bonfire --no-panel            Run the fire without automatic tmux hosting
  bonfire --replay [busiest]    Replay the last hour or the busiest hour in 7 days
  bonfire --from ISO            Start replay at this local or zoned ISO time
  bonfire --speed N             Replay at N times real time (default 30)
  bonfire --demo                Use sample sessions without reading logs
  bonfire --session ID          Focus a Codex or Claude session
  bonfire --window 1h|6h|24h    Choose the initial time window
  bonfire --graphics MODE       auto, hd, kitty (pixel), ansi or 256
  bonfire --still               Disable motion but keep updating totals
  bonfire --alert 50            Save a rolling hourly limit (0 disables alerts)
  bonfire --summary             Print local usage and exit
  bonfire --web [--no-open]     Run the optional browser view on localhost

  Run bonfire in Ghostty or kitty. Click a lantern to open a session beside
  the fire. Click another to swap. Press x in the fire to hide the panel.
  A pulsing lantern means it's your turn. Hover or press p to read.
  Over a card, scroll with the wheel, Page Up/Down or Home/End.
  Press r to write on the card. Enter sends, Shift+Enter adds a line,
  and Esc cancels. Click a quick key to send it to a hosted session.
  Press v to toggle terminal text and picture cards in the 3D stream.
  Press n or click + to start a session. Move here is available on the
  card for an idle Claude session in another tab.
  Press q to detach this tab. Your sessions keep running.
  From the source folder, node split.mjs close also hides the panel.
  For quiet sessions, press s, select a row and press Enter.
  Install tmux with brew install tmux if needed.

  s sessions   ? help   ↑↓ select   f focus/return   c copy   q quit
  Dollar amounts estimate API list prices, not subscription charges.`;

function source(index,sample) {
  let worker,timer,receive,error,started,previous,serial=0;
  let tracker,limit=0,nextConfig=0;
  const pending=new Map();
  function message(key){
    if(sample)return Promise.resolve(demoPreview(key));
    if(!worker)return Promise.resolve(null);
    return new Promise(resolve=>{
      const id=++serial;
      const timeout=setTimeout(()=>finish(null),2500);
      function finish(item){clearTimeout(timeout);pending.delete(id);resolve(item);}
      pending.set(id,finish);
      worker.postMessage({kind:'preview',id,key});
    });
  }
  let visible=[],cache=new Map(),folders=[];
  const moves=new Map();
  const enabled=()=>!sample&&!replay&&!args.includes('--no-panel');
  async function create(tool,cwd){
    if(!enabled()||!folders.includes(cwd))return {ok:false,note:'That folder is no longer in the recent list.'};
    const result=await startSession(tool,cwd);
    cache.clear();
    return result;
  }
  function preview(key){
    const session=visible.find(s=>s.key===key);
    if(!session)return Promise.resolve(null);
    if(sample||replay||args.includes('--no-panel'))return message(key).then(item=>({...item,route:sample?'demo':replay?'replay':'offline'}));
    const hit=cache.get(key);
    if(hit&&Date.now()-hit.time<CACHE_MS)return hit.promise;
    const promise=inspectSession(session,message).then(view=>{
      if(!view)return null;
      const {movePid,...item}=view;
      if(movePid&&movePid===session.pid&&enabled()){
        const prior=moves.get(key);
        const token=prior?.pid===movePid?prior.token:randomBytes(16).toString('hex');
        moves.set(key,{pid:movePid,token});
        item.moveToken=token;
      }else moves.delete(key);
      return item;
    });
    cache.set(key,{time:Date.now(),promise});
    return promise;
  }
  async function send(key,entry){
    if(sample||replay||args.includes('--no-panel'))return {ok:false,note:'This preview is read only.'};
    const session=visible.find(s=>s.key===key);
    if(entry?.moveToken){
      const pending=moves.get(key);
      if(!pending||entry.moveToken!==pending.token)return {ok:false,note:'Reopen the card to confirm this move.'};
      moves.delete(key);cache.delete(key);
      return moveSession(session,pending.pid);
    }
    const result=await sendSession(session,entry);
    cache.delete(key);
    if(result.ok)worker?.postMessage({kind:'answered',key});
    return result;
  }
  function sampleFrame() {
    const now=(Date.now()-started)/1000;
    receive(demo(index,now,previous));
    previous=now;
  }
  const stop=()=>{
    clearInterval(timer);cache.clear();moves.clear();visible=[];folders=[];
    for(const finish of pending.values())finish(null);
    worker?.terminate();worker=null;
  };
  function toggle(isDemo) {
    stop();
    sample=isDemo;
    tracker=new AlertTracker();
    if(sample) {
      started=Date.now();
      previous=-1;
      sampleFrame();
      timer=setInterval(sampleFrame,500);
    } else {
      receive({...snapshot(index),reading:0});
      const reader=worker=new Worker(new URL('./usage.mjs',import.meta.url),{workerData:{bonfireReader:true,index,replay}});
      reader.on('message',state=>{
        if(worker!==reader)return;
        if(state.kind==='preview')pending.get(state.id)?.(state.item);
        else receive(state);
      });
      reader.on('error',err=>{if(worker===reader) error(err);});

    }
  }
  return {
    start(cb,fail) {receive=state=>{
      visible=state.sessions;
      folders=enabled()?state.folders||[]:[];
      state.canStart=enabled();
      for(const key of moves.keys())if(!visible.some(s=>s.key===key))moves.delete(key);
      if(!sample&&!replay){
        const now=Date.now();
        if(now>=nextConfig){limit=readAlert();nextConfig=now+2000;}
        const alerts=tracker.update(state,limit,now);
        if(alerts.length){
          state.alerts=alerts;
          for(const message of alerts)notify(message);
        }
      }
      for(const [key,hit] of cache)if(Date.now()-hit.time>=CACHE_MS)cache.delete(key);
      cb(state);
    };error=fail;toggle(sample);},toggle,stop,preview,send,create,
    window(i) {
      if(!Number.isInteger(i) || !WINDOWS[i]) return;
      index=i;
      if (worker) worker.postMessage(index);
      else if (sample) sampleFrame();
    },
  };
}

function summary(sample) {
  const history = sample ? null : scanAll();
  if (replay) {
    const r = replayRange(history,Date.now(),replay);
    console.log('Bonfire replay · '+new Date(r.start).toISOString()+' to '+new Date(r.end).toISOString()+' · '+r.speed+'× · '+money(r.total));
    return;
  }
  console.log('Bonfire'+(sample?' DEMO':'')+' · API list-price estimate');
  for(const [i,win] of WINDOWS.entries()) {
    const s=sample?demo(i,0):snapshot(i);
    console.log('\n'+win.words+'   '+money(s.total)+'   '+s.nInWindow+' sessions   '+s.tokens.toLocaleString('en-US')+' tokens');
    for(const r of s.sessions) {
      const cost=r.unpriced && !r.spent?'unpriced':money(r.spent)+(r.unpriced?'*':'');
      console.log('  '+cost.padStart(11)+'  '+r.tool.padEnd(6)+'  '+r.name);
    }
    if(s.unpriced) console.log('* '+s.unpriced+' calls excluded from spend because rates are unknown.');
    if(s.unreadable) console.log(s.unreadable+' log files could not be read.');
  }
}

// Resolve the same background job ID and active-tab checks as a click.
// The helper's dry run never starts tmux or a coding session.
async function copy(s,done) {
  const {run,note}=await openSession(s,{dryRun:true});
  if (!run) return done(note);
  const cwd=s.cwd && process.platform!=='win32'
    ? "cd -- '"+s.cwd.replaceAll("'","'\\''")+"' && ":'';
  const cmd=cwd+run;
  if (process.platform==='darwin') {
    const child=execFile('/usr/bin/pbcopy',[],err=>done(err?'Clipboard unavailable. '+cmd:'Copied the resume command for '+s.name));
    child.stdin.on('error',()=>{});
    child.stdin.end(cmd);
  } else {
    process.stdout.write('\x1b]52;c;'+Buffer.from(cmd).toString('base64')+'\x07');
    done('Sent resume command to terminal clipboard. '+cmd);
  }
}

function web(stream) {
  const token=randomBytes(12).toString('hex');
  const page=()=>webPage();
  const clients=new Set();
  let latest,visible=[],started=false,choices=[];
  function send(state) {
    // Leave each source in its original spot as activity changes.
    const order=new Map(visible.map((s,i)=>[s.key,i]));
    visible=state.sessions.slice().sort((a,b)=>(order.get(a.key)??Infinity)-(order.get(b.key)??Infinity));
    const sessions=visible.map(({cwd,pid,jobId,...s})=>s);
    const {folders,alerts,...publicState}=state;
    choices=state.canStart?(folders||[]).map(cwd=>choices.find(c=>c.cwd===cwd)||{cwd,key:randomBytes(12).toString('hex')}):[];
    const frame='data: '+JSON.stringify({...publicState,alerts,sessions})+'\n\n';
    for(const client of clients) client.write(frame);
    // A new connection should see current heat without repeating a throw.
    latest='data: '+JSON.stringify({...publicState,sessions:sessions.map(s=>({...s,charges:[],fresh:0}))})+'\n\n';
  }
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if (url.searchParams.get('t')!==token) return res.writeHead(403).end();
    if (url.pathname==='/') return res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}).end(page());
    if (url.pathname==='/events') {
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
      clients.add(res);
      if(latest) res.write(latest);
      if(!started) {
        started=true;
        stream.start(send,err=>{console.error(err);process.exit(1);});
      }
      return void req.on('close',()=>clients.delete(res));
    }
    if (url.pathname==='/window') {
      stream.window(Number(url.searchParams.get('i')));
      return res.end();
    }
    if(url.pathname==='/folders')return sessionRequest(req,res,url,[{key:'list'}],async()=>({
      folders:choices.map(({key,cwd})=>({key,label:process.env.HOME&&cwd.startsWith(process.env.HOME+'/')?'~'+cwd.slice(process.env.HOME.length):cwd}))
    }));
    if(url.pathname==='/start')return sessionRequest(req,res,url,choices,folder=>stream.create(url.searchParams.get('tool'),folder.cwd));
    if(url.pathname==='/preview')return sessionRequest(req,res,url,visible,async s=>({item:await stream.preview(s.key)}));
    if(url.pathname==='/reply')return sessionRequest(req,res,url,visible,async session=>{
      try{
        const chunks=[];let bytes=0;
        for await(const buf of req){
          if((bytes+=buf.length)>30000)throw Error();
          chunks.push(buf);
        }
        return await stream.send(session.key,JSON.parse(Buffer.concat(chunks).toString('utf8')));
      }catch{return {ok:false,note:'Invalid reply.'};}
    });
    if(url.pathname==='/jump')return sessionRequest(req,res,url,visible);
    res.writeHead(404).end();
  });
  server.listen(Number(process.env.PORT)||0,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+server.address().port+'/?t='+token;
    console.log('Bonfire is burning at '+url+'\nCtrl-C puts it out.');
    if(!args.includes('--no-open')) execFile(process.platform==='darwin'?'open':process.platform==='win32'?'explorer':'xdg-open',[url],()=>{});
  });
}

const sample=args.includes('--demo');
const switches=new Set(['--no-panel','--web','--terminal','--summary','--no-open','--demo','--still','--help','-h']);
const valued=['--alert','--session','--window','--graphics','--from','--speed'];
let invalid=false;
for(let i=0; i<args.length; i++) {
  const flag=args[i];
  if(flag==='--replay') {
    if(args[i+1]==='busiest') i++;
  } else if(valued.includes(flag)) {
    const value=args[++i];
    if(!value || value.startsWith('--')) invalid=true;
  } else if(!switches.has(flag)) invalid=true;
}
const speed=Number(option('--speed')??30), from=option('--from');
const replay=args.includes('--replay') ? {
  busiest:option('--replay')==='busiest', speed, from:from ? Date.parse(from) : undefined,
} : null;
if(!replay && (from || args.includes('--speed')) || replay && (sample || replay.busiest && from) ||
   !Number.isFinite(speed) || speed<=0) invalid=true;
if(from && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/i.test(from) || !Number.isFinite(Date.parse(from)) ||
    Date.parse(from)<Date.now()-7*864e5 || Date.parse(from)>=Date.now())) {
  console.error('Choose an ISO time in the last seven days for --from.');
  invalid=true;
}
const mode=option('--graphics')??'auto', index=WINDOWS.findIndex(w=>w.label===(option('--window')??'1h'));
const browser=args.includes('--web')||args.includes('--no-open');
if (args.includes('-h') || args.includes('--help')) console.log(help);
else if (args.length===1 && args[0]==='sessions') attachSessions();
else if (invalid || index<0 || !['auto','hd','kitty','ansi','256'].includes(mode) ||
  ['--window','--session','--graphics'].some(f=>args.includes(f) && !option(f))) {
  console.error(help); process.exitCode=1;
} else if (args.includes('--alert')) {
  try{
    const limit=saveAlert(option('--alert'));
    console.log(limit?'Bonfire alerts enabled at '+money(limit)+' per rolling hour.':'Bonfire alerts disabled.');
  }catch(err){console.error(err.message);process.exitCode=1;}
} else if (args.includes('--summary')) summary(sample);
else if (browser) web(source(index,sample));
else if (!process.stdin.isTTY || !process.stdout.isTTY) summary(sample);
else {
  const graphics=chooseGraphics(process.env);
  const still=args.includes('--still'), noPanel=args.includes('--no-panel');
  const stream=mode==='hd'||(mode==='auto'&&graphics==='kitty');
  const canHost=stream&&graphics==='kitty'&&!process.env.BONFIRE_PANE&&!process.env.TMUX&&!noPanel&&!still;
  if(!canHost||!hostPanel(args)){
    runTerminal({mode:mode==='auto'?graphics:mode==='hd'?'kitty':mode,
      stream,still,noPanel,session:option('--session'),demo:sample,replay},source(index,sample),copy);
  }
}
