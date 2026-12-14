import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {AlertTracker,notify,readAlert,saveAlert} from '../alerts.mjs';
import {stateAt,prepareHistory} from '../usage.mjs';
import {Dashboard} from '../terminal.mjs';

function homeFor(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bf-phase2-'));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  return {home,env:{...process.env,HOME:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,
    BONFIRE_TMUX_SOCKET:'bonfire-test-'+randomUUID().slice(0,8),BONFIRE_SPLIT_TEST_COMMAND:'cat'}};
}
test('the reader ranks five distinct existing folders by latest log activity regardless of spend window',async t=>{
  const {home,env}=homeFor(t);
  const folders=Array.from({length:7},(_,i)=>path.join(home,'Project '+i));
  for(const cwd of folders)fs.mkdirSync(cwd);
  const recent=[...folders,folders[1],home+'/missing'];
  for(const dir of ['projects','sessions'])fs.mkdirSync(path.join(home,dir));
  recent.forEach((cwd,i)=>{
    const timestamp=new Date(Date.now()-(30-i)*3600000).toISOString();
    const claude=i%2;
    const record=claude?{type:'assistant',sessionId:'sample'+i,cwd,timestamp,message:{role:'assistant'}}:
      {type:'session_meta',timestamp,payload:{id:'sample'+i,cwd}};
    fs.writeFileSync(path.join(home,claude?'projects':'sessions','test'+i+'.jsonl'),JSON.stringify(record)+'\n');
  });
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  try{
    const [state]=await once(worker,'message',{signal:AbortSignal.timeout(5000)});
    assert.equal(state.sessions.length,0);
    assert.deepEqual(state.folders,[1,6,5,4,3].map(i=>folders[i]));
  }finally{await worker.terminate();}
});

test('the chooser ranks launch folders by last use even after Claude and Codex change directories',async t=>{
  const {home,env}=homeFor(t);
  const [atlas,web,scratch,other]=['Atlas','Web','Atlas/tmp/build','Web/scratch'].map(dir=>path.join(home,dir));
  for(const dir of [scratch,other,home+'/projects',home+'/sessions'])fs.mkdirSync(dir,{recursive:true});
  const now=Date.now(),time=n=>new Date(now-60000+n*1000).toISOString();
  const save=(file,rows)=>fs.writeFileSync(path.join(home,file),rows.map(o=>JSON.stringify(o)+'\n').join(''));
  save('projects/a.jsonl',[
    {type:'user',sessionId:'a',timestamp:time(1),cwd:atlas,message:{role:'user'}},
    {type:'assistant',sessionId:'a',timestamp:time(5),cwd:scratch,message:{role:'assistant'}}
  ]);
  save('sessions/b.jsonl',[
    {type:'session_meta',timestamp:time(2),payload:{id:'b',cwd:web}},
    {type:'turn_context',timestamp:time(4),payload:{cwd:other}}
  ]);
  save('sessions/c.jsonl',[{type:'session_meta',timestamp:time(3),payload:{id:'c',cwd:atlas}}]);
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  try{
    const [state]=await once(worker,'message',{signal:AbortSignal.timeout(5000)});
    assert.deepEqual(state.folders,[atlas,web]);
  }finally{await worker.terminate();}
});

test('the new-session lantern never overlaps the switch, and the chooser starts the selected tool and folder once',async()=>{
  const rows=prepareHistory(Array.from({length:6},(_,i)=>({key:'codex:'+i,tool:'codex',t:0,usd:1})));
  for(const [w,h] of [[48,15],[100,38],[157,45]]){
    for(const [mode,stream] of [['kitty',true],['kitty',false],['ansi',false]]){
      const started=[];
      const ui=new Dashboard({mode,create:async (tool,dir)=>{started.push([tool,dir]);return {note:'Started.'};}});
      ui.receive({...stateAt(rows,0),canStart:true,folders:['/first','/second','/third','/fourth','/fifth']});
      const draw=()=>ui.draw(w,h,.05,stream);
      const frame=draw(),hit=ui.hits.find(entry=>entry.action==='new');
      assert.ok(frame.add.x+frame.add.width/2<frame.switcher.buttons[0].x);
      assert.equal(frame.lanes.length,4);
      ui.click(hit.x,hit.y,assert.fail);
      assert.ok(ui.chooser);
      const choice=draw();
      if(stream)assert.ok(choice.preview.x+choice.preview.width<=1&&choice.preview.y+choice.preview.height<=1);
      else assert.ok(choice.toast.y+choice.toast.lines.length*choice.toast.ch<= (mode==='kitty'?choice.h:h));
      ui.choose('\x1b');assert.equal(ui.chooser,null);assert.deepEqual(started,[]);
      ui.newSession();ui.choose('\x1b[C');ui.choose('\x1b[B');
      await Promise.all([ui.choose('\r'),ui.choose('\r')]);
      assert.deepEqual(started,[['codex','/second']]);
      assert.equal(ui.chooser,null);
    }
  }
});

test('Move here requires an explicit second action on the matching card',async t=>{
  const sends=[];
  const ui=new Dashboard({mode:'kitty',preview:async()=>({text:'Done.',route:'elsewhere',moveToken:'local'}),
    send:async(...args)=>{sends.push(args);return {ok:true,note:'Moved.'};}});
  t.after(()=>ui.dismiss());
  ui.receive(stateAt(prepareHistory([{key:'claude:1',tool:'claude',t:0,usd:.3}]),0));
  const click=action=>{
    const f=ui.draw(100,38,.1,true);
    if(action==='confirm')assert.equal(f.preview.rows.filter(r=>r.kind==='warning').map(r=>r.text).join(' '),
      'Closes it in the other tab and reopens it here.');
    const hit=ui.hits.find(h=>h.action===action);
    return ui.click(hit.x,hit.y,assert.fail);
  };
  await ui.preview('claude:1');click('move');click('cancel');assert.deepEqual(sends,[]);
  await ui.preview('claude:1');click('move');assert.deepEqual(sends,[]);
  await click('confirm');
  assert.deepEqual(sends,[['claude:1',{moveToken:'local'}]]);
});

test('bonfire --alert saves privately, preserves unrelated settings, disables with zero and rejects malformed limits',t=>{
  const {env,home}=homeFor(t),file=path.join(home,'.bonfire','config.json');
  const cli=value=>execFileSync(process.execPath,[fileURLToPath(new URL('../bonfire.mjs',import.meta.url)),'--alert',value],{encoding:'utf8',env,stdio:'pipe'});
  assert.equal(readAlert(file),0);
  assert.match(cli('50'),/\$50.00/);
  assert.equal(readAlert(file),50);
  assert.equal(fs.statSync(file).mode&0o077,0);
  fs.writeFileSync(file,'{"other":true}');
  cli('12.50');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),{other:true,hourlyLimit:12.5});
  assert.throws(()=>cli('-1'));assert.throws(()=>cli('NaN'));assert.throws(()=>cli('2.123'));
  assert.equal(readAlert(file),12.5);
  cli('0');assert.equal(readAlert(file),0);
  fs.writeFileSync(file,'{broken');
  assert.throws(()=>saveAlert('2',file));
  assert.equal(fs.readFileSync(file,'utf8'),'{broken');
});

test('hourly crossings ignore the displayed window and initial scan, with per-kind, per-session cooldowns',()=>{
  const tracker=new AlertTracker();
  const now=10000000;
  const history=prepareHistory([{key:'old',usd:500,t:now-3600000},{key:'one',usd:49,t:now},{key:'one',usd:1,t:now+1}]);
  const initial=stateAt(history,now,2);
  assert.equal(initial.total,549);
  assert.equal(initial.hourlySpend,49);
  assert.deepEqual(tracker.update({...initial,reading:71},50,now-1),[]);
  assert.deepEqual(tracker.update(initial,50,now),[]);
  const paid=stateAt(history,now+1,0);
  assert.match(tracker.update(paid,50,now+1)[0],/50.00/);
  assert.deepEqual(tracker.update(stateAt(history,now+2,1),50,now+2),[]);
  const tick=(t,usd,key='one',turn=false)=>tracker.update({hourlySpend:usd,sessions:[{name:key,key,lastSpend:t,yourTurn:turn?t:undefined}]},50,t);
  assert.deepEqual(tick(now+3,49,'one',true),['Your turn · one']);
  assert.deepEqual(tick(now+4,51),[]);
  assert.deepEqual(tick(now+5,49,'one',true),[]);
  assert.equal(tick(now+6,50,'two',true).length,2);
  assert.deepEqual(tick(now+300002,49),[]);
  assert.equal(tick(now+300003,50,'one',true).length,2);
  assert.deepEqual(tracker.update({...paid,replay:{now}},50,now),[]);
  assert.deepEqual(new AlertTracker().update(paid,50,now),[]);
});

test('desktop alerts pass text as data and terminal notifications and toasts drop control escapes',()=>{
  const calls=[],text='Your turn · "search" $(ignored)';
  notify(text,{platform:'darwin',execute:(...args)=>calls.push(args)});
  const [[file,args,options]]=calls;
  assert.equal(file,'/usr/bin/osascript');
  assert.equal(options.shell,false);
  assert.ok(!args[1].includes('search'));
  assert.deepEqual(args.slice(-2),['--',text]);
  let output='';
  notify('line\x1b\x07break',{platform:'linux',pane:false,output:{isTTY:true,write:s=>output+=s}});
  assert.equal(output,'\x1b]9;line  break\x07');
  const ui=new Dashboard({mode:'kitty'});
  ui.receive({...stateAt([],0),alerts:[text,'Next']});
  assert.deepEqual(ui.draw(100,38,.05,true).toast.lines,[text]);
  ui.toastUntil=0;
  assert.deepEqual(ui.draw(100,38,.05,true).toast.lines,['Next']);
});
