import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Dashboard,blocks} from '../terminal.mjs';
import {demo} from '../demo.mjs';

async function readerFixture(t,replay=false){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-preview-'));
  const env={...process.env,HOME:home,CODEX_HOME:path.join(home,'codex'),CLAUDE_CONFIG_DIR:path.join(home,'claude')};
  const codex=path.join(env.CODEX_HOME,'sessions'),claude=path.join(env.CLAUDE_CONFIG_DIR,'projects');
  for(const dir of [codex,claude])fs.mkdirSync(dir,{recursive:true});
  const now=Date.now();
  const time=age=>new Date(now-age*1000).toISOString();
  const save=(name,objects)=>fs.writeFileSync(name,objects.map(o=>JSON.stringify(o)+'\n').join(''));
  save(path.join(codex,'session.jsonl'),[
    {type:'session_meta',payload:{id:'aa',model:'gpt-6.3-astra'}},
    {timestamp:time(90),type:'event_msg',payload:{type:'agent_message',message:'First update'}},
    {timestamp:time(80),type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{input_tokens:500}}}},
    {timestamp:time(5),type:'response_item',payload:{type:'message',role:'assistant',
      content:[{type:'output_text',text:'Latest update.\x1b[2J\nCan I continue?'},{type:'reasoning',text:'secret'}]}},
    {timestamp:time(4),type:'response_item',payload:{type:'message',role:'user',content:[{type:'output_text',text:'private'}]}},
    {timestamp:time(3),type:'response_item',payload:{type:'function_call_output',output:'private tool result'}},
    {timestamp:time(1),type:'event_msg',payload:{type:'user_message',message:'private prompt'}}
  ]);
  const assistant={sessionId:'bb',type:'assistant',timestamp:time(70),message:{role:'assistant',model:'claude-opus-5-5',
    id:'m1',usage:{output_tokens:23},content:[{type:'thinking',thinking:'private'},{type:'text',text:'Ready for review.'}]}};
  save(path.join(claude,'session.jsonl'),[
    assistant,{...assistant,timestamp:time(4),message:{role:'assistant',content:[{type:'tool_use',text:'secret'}]}},
    {...assistant,isSidechain:true,timestamp:time(3),message:{role:'assistant',content:[{type:'text',text:'agent secret'}]}}
  ]);
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,
    workerData:{bonfireReader:true,replay:replay?{from:now-50000,speed:.01}:null}});
  t.after(async()=>{await worker.terminate();fs.rmSync(home,{force:true,recursive:true});});
  const next=async pred=>{
    const signal=AbortSignal.timeout(5000);
    while(true){
      const [m]=await once(worker,'message',{signal});
      if(pred(m))return m;
    }
  };
  const state=await next(m=>m.sessions?.length===2);
  assert.doesNotMatch(JSON.stringify(state),/First update|Latest update|Ready for review|private|secret/);
  return async key=>{
    worker.postMessage({kind:'preview',id:26,key});
    return (await next(m=>m.kind==='preview'&&m.id===26)).item;
  };
}

test('local excerpts include only public assistant text and are fetched separately from spend',async t=>{
  const lookup=await readerFixture(t);
  assert.equal((await lookup('codex:aa')).text,'Latest update.\nCan I continue?');
  assert.equal((await lookup('claude:bb')).text,'Ready for review.');
  assert.equal(await lookup('codex:unknown'),null);
});
test('replay previews cannot read messages after the playback clock',async t=>{
  const lookup=await readerFixture(t,true);
  assert.equal((await lookup('codex:aa')).text,'First update');
});

test('hover waits, previews without opening a session, and Reply writes only to the displayed session',async t=>{
  const launched=[],read=[];
  const ui=new Dashboard({mode:'kitty',preview:key=>{read.push(key);return {route:'hosted',pane:'%4',text:'Review this change?',t:Date.now()};},
    open:assert.fail,send:(key,body)=>{launched.push([key,body]);return {ok:true,note:'Sent'};}});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));
  const draw=()=>ui.draw(100,38,.05,true);
  const [a,b]=draw().lanes;
  ui.point(Math.floor(a.x*100)+1,3);
  ui.point(Math.floor(b.x*100)+1,3);
  assert.equal(draw().preview,null);
  assert.deepEqual(read,[]);
  await new Promise(resolve=>setTimeout(resolve,450));
  const card=draw().preview;
  assert.equal(card.key,b.key);
  assert.ok(card.canReply);
  assert.deepEqual(read,[b.key]);
  assert.deepEqual(launched,[]);
  const button=ui.hits.find(h=>h.action==='reply');
  ui.point(button.x+button.w-3,button.y);
  await ui.click(button.x+button.w-3,button.y,assert.fail);
  assert.deepEqual(launched,[]);
  ui.edit('Looks good');
  await Promise.all([ui.edit('\r'),ui.edit('\r')]);
  assert.deepEqual(launched,[[b.key,{route:'hosted',pane:'%4',text:'Looks good'}]]);
  assert.equal(draw().preview,null);
  assert.equal(ui.focus,'');
});

test('late results cannot replace a new preview, reveal hidden text, or redirect a reply',async t=>{
  let finish;
  const calls=[];
  const ui=new Dashboard({mode:'kitty',preview:key=>key==='demo:0'?new Promise(r=>finish=r):{route:'queue',text:'Second'},
    send:key=>{calls.push(key);return {note:'Ready'};}});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));
  const old=ui.preview('demo:0');
  await ui.preview('demo:1');
  finish({text:'First'});await old;
  assert.deepEqual(ui.draw(157,45,.1,true).preview.lines,['Second']);
  ui.reply();ui.edit('Send');await ui.edit('\r');
  assert.deepEqual(calls,['demo:1']);
  await ui.preview('demo:1');
  ui.hidden=true;
  assert.equal(ui.draw(157,45,.1,true).preview,null);
  ui.dismiss();
  await ui.preview('demo:1');
  assert.equal(ui.peek,null);
});

test('quiet rows support keyboard preview and the pixel and block views fit narrow terminals',async t=>{
  for(const mode of ['ansi','256','kitty']){
    const opened=[];
    const ui=new Dashboard({mode,preview:()=>({route:'background',text:'Review the tests?'}),send:key=>{opened.push(key);return {note:'Opened'};}});
    t.after(()=>ui.dismiss());
    ui.receive(demo(0,0));
    ui.togglePanel('sessions');
    ui.move(1);ui.move(1);
    const key=ui.current.key;
    assert.ok(!ui.current.burning);
    await ui.preview(key);
    const frame=ui.draw(48,15,.1);
    assert.ok(frame.toast.lines.some(l=>l.text.includes('Review the tests?')));
    assert.ok(frame.toast.lines.some(l=>l.text.includes('Write a reply')));
    if(mode!=='kitty'){
      const lines=blocks(frame.pixels,frame.w,frame.h,false,frame.text,frame.panel,frame.toast);
      assert.ok(lines.some(l=>l.includes('Review the tests?')));
    }
    ui.reply();ui.edit('Send');await ui.edit('\r');
    assert.deepEqual(opened,[key]);
  }
});

test('a long preview scrolls back from the question without changing its reply target',async t=>{
  const text='Beginning. '+'A test passed. '.repeat(115)+'Ready to deploy?';
  const ui=new Dashboard({mode:'kitty',preview:()=>({text,t:Date.now()})});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));
  const key=ui.current.key;
  const draw=()=>ui.draw(100,38,.05,true).preview;
  await ui.preview(key);
  const card=draw();
  assert.match(card.agent,/scroll/);
  assert.match(card.lines.join(' '),/Ready to deploy\?$/);
  const {x,y}=ui.hits.find(h=>h.action==='preview');
  ui.point(x,y);
  for(let i=0;i<40;i++)ui.scroll(x,y,-1);
  assert.match(draw().lines[0],/^Beginning/);
  assert.equal(ui.current.key,key);
  for(let i=0;i<40;i++)ui.scroll(x,y,1);
  assert.deepEqual(draw().lines,card.lines);
  ui.scroll(1,34,1);
  assert.equal(draw(),null);
  assert.notEqual(ui.current.key,key);
});


test('a newer subagent transcript cannot replace the main session log or tool activity',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bf-sidechain-'));
  const env={...process.env,HOME:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,BONFIRE_SPLIT_TEST_COMMAND:'cat'};
  const project=path.join(home,'projects','app'),sub=path.join(project,'parent','subagents');
  fs.mkdirSync(sub,{recursive:true});
  const event=(age,type,content)=>({timestamp:new Date(Date.now()-age).toISOString(),sessionId:'parent',type,
    message:{role:type,content,model:'claude-opus-5',id:'msg'+age,usage:{input_tokens:100}}});
  const save=(file,rows)=>fs.writeFileSync(file,rows.map(r=>JSON.stringify(r)+'\n').join(''));
  save(path.join(project,'parent.jsonl'),[
    event(60000,'assistant',[{type:'text',text:'Reviewing your changes.'}]),
    event(30000,'assistant',[{type:'tool_use',name:'Read',input:{path:'secret'}}])
  ]);
  save(path.join(sub,'agent.jsonl'),[
    event(10000,'user',[{type:'tool_result',content:'private result'}]),
    {...event(5000,'assistant',[{type:'text',text:'child text'}]),isSidechain:true}
  ]);
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  t.after(async()=>{await worker.terminate();fs.rmSync(home,{force:true,recursive:true});});
  const signal=AbortSignal.timeout(5000);
  const [state]=await once(worker,'message',{signal});
  assert.ok(state.sessions.some(s=>s.key==='claude:parent'));
  worker.postMessage({kind:'preview',key:'claude:parent',id:101});
  const [{item}]=await once(worker,'message',{signal});
  assert.equal(item.text,'Reviewing your changes.');
  assert.equal(item.tool,'Read');
  assert.doesNotMatch(JSON.stringify(item),/secret|private|child text/);
});

