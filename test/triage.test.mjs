import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {LOG_LIMIT,readTail,cleanReply,numbered,ready,screenText,hostedText} from '../triage.mjs';
import {Dashboard} from '../terminal.mjs';
import {stateAt,prepareHistory} from '../usage.mjs';

const mkRow=(key,t)=>({key,t,usd:.15,name:key,tool:key.split(':')[0]});
const write=(name,rows)=>fs.writeFileSync(name,rows.map(o=>JSON.stringify(o)+'\n').join(''));

test('turn status follows transcript, agent registry and Codex events, ignoring stale listed jobs',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bf-turn-'));
  const claude=path.join(home,'claude'),codex=path.join(home,'codex');
  const logs=path.join(claude,'projects'),registry=path.join(claude,'sessions'),rollouts=path.join(codex,'sessions');
  for(const dir of [logs,registry,rollouts])fs.mkdirSync(dir,{recursive:true});
  const now=Date.now(),time=s=>new Date(now-s*1000).toISOString();
  const bg=path.join(home,'mock-claude');
  const jobs=[{id:'job-9',state:'blocked'},{sessionId:'aged',state:'blocked'},{sessionId:'done',id:'job-done',state:'done'},
    {sessionId:'gone',state:'blocked'},{sessionId:'too-old',state:'blocked'}];
  fs.writeFileSync(bg,'#!/bin/sh\n[ "$1 $2" = "agents --json" ] || exit 2\necho \''+JSON.stringify(jobs)+'\'\n',{mode:0o700});
  const env={...process.env,HOME:home,CLAUDE_CONFIG_DIR:claude,CODEX_HOME:codex,BONFIRE_TEST_CLAUDE:bg,
    BONFIRE_TMUX_SOCKET:'bonfire-test-'+randomUUID(),BONFIRE_SPLIT_TEST_COMMAND:'cat'};
  for(const [s,age] of [['idle',190],['working',200],['new-user',160],['bg',230],['aged',1900],['done',255],['too-old',3700]]){
    const record={type:'assistant',sessionId:s,timestamp:time(age),message:{role:'assistant',id:s,model:'claude-opus-5',
      content:[{type:'text',text:'Ready?'}],usage:{output_tokens:20}}};
    write(path.join(logs,s+'.jsonl'),[record,...(s==='new-user'?[{type:'user',sessionId:s,timestamp:time(100),message:{role:'user'}}]:[])]);
    if(!['aged','done','too-old'].includes(s))fs.writeFileSync(path.join(registry,s+'.json'),JSON.stringify({
      sessionId:s,pid:process.pid,status:s==='working'?'busy':'idle',...(s==='bg'?{kind:'bg',jobId:'job-9'}:{})}));
  }
  const charge=age=>({timestamp:time(age),type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{input_tokens:1000}}}});
  const task=(type,age)=>({type:'event_msg',timestamp:time(age),payload:{type}});
  for(const id of ['completed','restart','charged','reply','unpriced']){
    const file=path.join(rollouts,id+'.jsonl');
    write(file,[{type:'session_meta',payload:{id,model:id==='unpriced'?'unknown':'gpt-6.3-astra'}},charge(300),
      task('task_started',299),task('task_complete',195),
      ...({restart:[task('task_started',180)],charged:[charge(10)],reply:[task('user_message',100)]}[id]||[])]);
  }
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  t.after(async()=>{await worker.terminate();fs.rmSync(home,{force:true,recursive:true});});
  const until=async check=>{
    const signal=AbortSignal.timeout(5500);
    while(true){const [m]=await once(worker,'message',{signal});if(check(m))return m;}
  };
  const state=await until(m=>m.sessions?.some(s=>s.key==='claude:bg'&&s.yourTurn));
  const waiting=m=>m.sessions.filter(s=>s.yourTurn).map(s=>s.key).sort();
  assert.deepEqual(waiting(state),['claude:bg','claude:done','claude:idle','codex:completed']);
  assert.equal(state.sessions.find(s=>s.key==='claude:done').jobId,'job-done');
  assert.ok(state.sessions.find(s=>s.key==='codex:charged').burning);
  assert.ok(!state.sessions.find(s=>s.key==='claude:aged').burning);
  assert.ok(!state.sessions.some(s=>s.key==='claude:too-old'||s.key==='claude:gone'));
  worker.postMessage({kind:'answered',key:'codex:completed'});
  await until(m=>!waiting(m).includes('codex:completed'));
  fs.appendFileSync(path.join(rollouts,'completed.jsonl'),JSON.stringify(task('task_complete',2))+'\n');
  fs.appendFileSync(path.join(logs,'idle.jsonl'),JSON.stringify({type:'user',sessionId:'idle',timestamp:time(1)})+'\n');
  await until(m=>!waiting(m).includes('claude:idle'));
});

test('burning sources precede recent waiting ones, capped at four without changing heat or inventing throws',()=>{
  const now=5000000;
  const records=prepareHistory([mkRow('codex:hot',now-2),...['a','b','c','d'].map(s=>mkRow('claude:'+s,now-350000))]);
  const metadata=new Map(['d','b','c','a'].map((name,i)=>['claude:'+name,{completed:now-(150+i)*1000}]));
  const state=stateAt(records,now,0,{metadata});
  assert.equal(state.heat,stateAt(records,now).heat);
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(state);
  const rendered=ui.draw(100,38,.05,true);
  assert.deepEqual(rendered.lanes.map(l=>l.key),['codex:hot','claude:d','claude:b','claude:c']);
  assert.equal(rendered.overflow.length,1);
  for(const lane of rendered.lanes.slice(1)){
    assert.match(lane.rate,/^your turn 2m/);
    assert.deepEqual(lane.charges,[]);
  }
  assert.ok(!stateAt(records,now+1800000,0,{metadata}).sessions.some(s=>s.yourTurn));
});

test('live card reads only the final 32 MiB, strips controls, and limits screen capture to 12 nonempty lines',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bf-tail-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const file=path.join(dir,'row.jsonl');
  const message=text=>({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'agent_message',message:text}});
  write(file,[message('too far back')]);
  fs.truncateSync(file,fs.statSync(file).size+LOG_LIMIT);
  assert.equal(readTail(file,'codex:test'),null);
  fs.appendFileSync(file,'\n'+JSON.stringify(message('Safe.\x1b[2J\nNext step?'))+'\n{');
  assert.equal(readTail(file,'codex:test').text,'Safe.\nNext step?');
  assert.equal(screenText(Array.from({length:16},(_,i)=>'\n'+i+'\n').join('')),Array.from({length:12},(_,i)=>i+4).join('\n'));
  assert.equal(Array.from(cleanReply('🪵'.repeat(4500))).length,4000);
  assert.equal(cleanReply('a\x00\x03\tb\x07\nc\x7f'),'a\tb\nc');
  assert.ok(ready('Ready\n❯ \n'));
  assert.ok(numbered('Do this?\n❯ 1. Yes\n  2. No'));
  assert.ok(!numbered('Plan\n1. Ship\n2. Test\n❯'));
});

test('Claude reflow respects block boundaries and strips only trailing spinner and tip rows',()=>{
  const content=[
    '⏺ Summary of the','  checks we ran.',
    '  • A nested list','    continues here.',
    '    ✓ Tests passed','⏺ Checking','  ⏺ Read(report.txt)','    └─ details',
    '⏺ Another paragraph','','  Separate text','⏺ Finished in 3s'
  ];
  for(const tip of ['Tip: ask away','  ⎿  Tip: try /btw','└ Tip: shortcuts','  ╰ Tip: press ?']){
    const text=hostedText([...content,'','  ✨ Working… (40s · ↑ 140 tokens)',tip,''].join('\n'),'claude');
    assert.equal(text,[
      '⏺ Summary of the checks we ran.',
      '  • A nested list continues here.',
      '    ✓ Tests passed','⏺ Checking','  ⏺ Read(report.txt)','    └─ details',
      '⏺ Another paragraph','  Separate text','⏺ Finished in 3s'
    ].join('\n'));
  }
});

test('the card waits 400 ms, allows a 300 ms gap, stays open for drafting and cancels without sending',async t=>{
  const ui=new Dashboard({mode:'kitty',preview:()=>({text:'OK?',route:'hosted',pane:'%6'}),send:assert.fail});
  t.after(()=>ui.dismiss());
  ui.receive(stateAt(prepareHistory([mkRow('codex:one',0)]),0));
  const draw=()=>ui.draw(100,38,.1,true);
  const x=Math.round(draw().lanes[0].x*100)+1;
  ui.point(x,3);
  await wait(310);assert.equal(draw().preview,null);
  await wait(140);assert.ok(draw().preview);
  ui.point(1,36);
  await wait(150);assert.ok(draw().preview);
  const hit=ui.hits.find(h=>h.action==='preview');
  ui.point(hit.x,hit.y);
  await wait(175);assert.ok(draw().preview);
  ui.point(1,36);
  await wait(345);assert.equal(draw().preview,null);
  await ui.preview('codex:one');
  ui.reply();ui.edit('q123');ui.edit('\n');ui.edit('Next');ui.edit('\x7f');
  ui.point(1,36);
  assert.equal(ui.peek.draft,'q123\nNex');
  ui.edit('\x1b');
  assert.equal(draw().preview,null);
});

test('quick keys have separate hit regions and a numbered prompt or an external Claude session has no reply box',async t=>{
  const sent=[];
  let item={text:'1. Yes\n2. No',route:'hosted',numbered:true,pane:'%6'};
  const ui=new Dashboard({mode:'kitty',preview:()=>item,send:(key,entry)=>{sent.push(entry.key);return {ok:true,note:'Sent'};}});
  t.after(()=>ui.dismiss());
  ui.receive(stateAt(prepareHistory([mkRow('claude:a',0)]),0));
  for(const press of ['1','2','3','Enter','Esc']){
    await ui.preview('claude:a');
    const f=ui.draw(100,38,.1,true);
    assert.ok(!f.preview.canReply);
    ui.reply();assert.equal(ui.peek.draft,undefined);
    const key=ui.hits.find(h=>h.press===press);
    await ui.click(key.x+1,key.y,assert.fail);
  }
  assert.deepEqual(sent,['1','2','3','Enter','Esc']);
  item={route:'elsewhere',text:'Overview'};
  await ui.preview('claude:a');
  const view=ui.draw(157,45,.1,true).preview;
  assert.match(view.rows.at(-1).text,/another tab/);
  assert.equal(view.actions.length,0);
});

test('a Codex card shows only the latest tool name and clears it on completion',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bf-calls-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const file=path.join(dir,'test.jsonl');
  const item=payload=>({type:'response_item',timestamp:new Date().toISOString(),payload});
  const records=[
    item({type:'message',role:'assistant',content:[{type:'output_text',text:'Checking.'}]}),
    item({type:'function_call',name:'exec_command',arguments:'sensitive command'})
  ];
  write(file,records);
  const view=readTail(file,'codex:test');
  assert.equal(view.tool,'exec_command');
  assert.doesNotMatch(JSON.stringify(view),/sensitive/);
  write(file,[...records,item({type:'function_call_output',output:'sensitive output'})]);
  assert.equal(readTail(file,'codex:test').tool,undefined);
  write(file,[...records,item({type:'custom_tool_call',name:'Read /private/path',input:'sensitive'})]);
  assert.equal(readTail(file,'codex:test').tool,undefined);
});
