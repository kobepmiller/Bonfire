import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readTail,LOG_LIMIT} from '../triage.mjs';
import {Dashboard} from '../terminal.mjs';
import {demo} from '../demo.mjs';
import {streamLayers,paintCells} from '../cells.mjs';
import {cardLayout} from '../card.mjs';

function log(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-history-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const file=path.join(dir,'conversation.jsonl');
  let n=0;
  const append=o=>fs.appendFileSync(file,JSON.stringify({timestamp:new Date(1000+ ++n).toISOString(),...o})+'\n');
  return {file,append};
}
const contents=item=>item.turns.map(({role,text})=>[role,text]);
const layout=(item,width=80)=>cardLayout({item},{name:'Session',tool:'claude'},width,40,false,Date.now(),true);

test('one blank row separates prompts from responses, including a response that starts with tools',()=>{
  const item={turns:[
    {role:'user',text:'Check it.'},{role:'assistant',text:'Looks good.'},
    {role:'user',text:'Why?'},{role:'tool',text:'Bash 4 times, Read, Edit'},
    {role:'assistant',text:'All checks passed.'},{role:'assistant',text:'Ready to ship.'}
  ]};
  for(const [stream,native] of [[false,true],[true,false],[false,false]]){
    const {lines}=cardLayout({item},{name:'Session',tool:'claude'},72,30,stream,Date.now(),native);
    const prompt=stream||native?'❯ ':'> ';
    assert.deepEqual(lines,[prompt+'Check it.','','Looks good.','',prompt+'Why?','',
      'Used Bash 4 times, Read, Edit','All checks passed.','Ready to ship.']);
  }
});

test('paragraphs wrap flush while prompts and nested list items align under their first word',()=>{
  const text='Alpha beta gamma delta epsilon zeta eta theta.';
  for(const [prefix,indent] of [['',0],['  ',2],['* ',2],['- ',2],['• ',2],['  12. ',6],['  3) ',5]]){
    const lines=layout({turns:[{role:'assistant',text:prefix+text}]},28).lines;
    assert.ok(lines.length>1);
    assert.equal(lines.map(l=>l.trim()).join(' '),prefix.trimStart()+text);
    assert.ok(lines.slice(1).every(line=>line.length-line.trimStart().length===indent));
  }
  const item={route:'hosted',numbered:true,prompt:'❯ 2. '+text,turns:[{role:'user',text}]};
  const card=layout(item,28);
  assert.deepEqual(card.lines,['❯ Alpha beta gamma delta','  epsilon zeta eta','  theta.']);
  assert.deepEqual(card.rows.filter(r=>r.kind==='prompt').map(r=>r.text),
    ['❯ 2. Alpha beta gamma','     delta epsilon zeta','     eta theta.']);
});

test('light Markdown is cleaned before wrapping and keeps lists, numbers and literal operators',()=>{
  const text=[
    '### **Build status** ###',
    '* [Check `build.sh`](https://example.test/check_(build))',
    '- *All tests* passed.',
    '12. **Review** `12 * 3` and *.js',
    'The [report](</Projects/Local report.md>) is ready.'
  ].join('\n');
  const item={turns:[{role:'assistant',text}]};
  assert.deepEqual(layout(item,35).lines,[
    'Build status','* Check build.sh','- All tests passed.','12. Review 12 * 3 and *.js','The report is ready.'
  ]);
  assert.equal(item.turns[0].text,text);
  assert.deepEqual(layout({turns:[{role:'user',text:'Check **that** [file](link)'}]}).lines,['❯ Check that file']);
});

const assistant=content=>({type:'assistant',message:{role:'assistant',content}});
const result=content=>({type:'user',message:{role:'user',content:[{type:'tool_result',content}]}});

test('backward scan skips 3 MiB of large tool results without parsing them and reads only new bytes on growth',t=>{
  const {file,append}=log(t);
  const read=()=>readTail(file,'claude:images');
  append(assistant('Before the pictures.'));
  for(let i=0;i<12;i++)append(result('z'.repeat(256*1024)));
  append(assistant('After the pictures.'));
  const parse=t.mock.method(JSON,'parse');
  assert.deepEqual(contents(read()),[['assistant','Before the pictures.'],['assistant','After the pictures.']]);
  assert.equal(parse.mock.callCount(),2);
  const from=fs.statSync(file).size;
  const line=Buffer.from(JSON.stringify({...assistant('Done 🌙'),timestamp:new Date(3000).toISOString()}));
  const split=line.indexOf('🌙')+2;
  const reads=t.mock.method(fs,'readSync');
  fs.appendFileSync(file,line.subarray(0,split));
  assert.equal(read().turns.length,2);
  fs.appendFileSync(file,line.subarray(split));
  assert.equal(read().turns.at(-1).text,'Done 🌙');
  fs.appendFileSync(file,'\n');
  assert.equal(read().turns.length,3);
  assert.deepEqual(reads.mock.calls.map(c=>[c.arguments[4],c.result]),
    [[from,split],[from+split,line.length-split],[from+line.length,1]]);
});

test('large plain prompts and replies are retained and a large image result ends tool activity',t=>{
  const {file,append}=log(t);
  const text='word '.repeat(16000).trim();
  append({type:'user',message:{role:'user',content:text}});
  append(assistant([{type:'text',text}]));
  append(assistant([{type:'tool_use',name:'View'}]));
  const read=()=>readTail(file,'claude:big');
  assert.equal(read().tool,'View');
  append(result('x'.repeat(160000)));
  assert.equal(read().tool,undefined);
  assert.deepEqual(contents(read()),[['user',text],['assistant',text],['tool','View']]);
});

test('200 calls between five replies become five dim summaries without displacing any reply',t=>{
  const {file,append}=log(t);
  for(let i=0;i<5;i++){
    append(assistant('Reply '+i));
    for(let j=0;j<40;j++){
      const name=j===1?'mcp__workspace__Read':j===2?'mcp.editor.Edit':'Bash';
      append(assistant([{type:'tool_use',name,input:{value:'private'}}]));
      append(result('private'));
    }
  }
  const item=readTail(file,'claude:busy');
  const card=cardLayout({item},{name:'Busy',tool:'claude'},80,30,false,Date.now(),true);
  assert.deepEqual(card.lines,Array.from({length:5},(_,i)=>['Reply '+i,'Used Bash 38 times, Read, Edit']).flat());
  assert.equal(card.rows.filter(r=>r.kind==='tool').length,5);
  for(let i=5;i<32;i++)append(assistant('Reply '+i));
  const {turns}=readTail(file,'claude:busy');
  assert.equal(turns[0].text,'Reply 2');
  assert.equal(turns.filter(t=>t.role==='assistant').length,30);
  assert.equal(turns.filter(t=>t.role==='tool').length,3);
});

test('a cold read of a 500 MiB log with large tool results takes under 150 ms',t=>{
  const {file}=log(t);
  const timestamp=new Date(1000).toISOString();
  const row=o=>JSON.stringify({timestamp,...o})+'\n';
  const line=row(result(''));
  const reply=row(assistant('Verified.'));
  const padded=n=>row(result('x'.repeat(n-line.length)));
  const quarter=256*1024;
  const block=Buffer.from(reply+padded(quarter-reply.length)+padded(quarter).repeat(3));
  const fd=fs.openSync(file,'w');
  try{
    for(let i=0;i<500;i++)fs.writeSync(fd,block);
  }finally{fs.closeSync(fd);}
  assert.equal(fs.statSync(file).size,500*1024*1024);
  const start=performance.now();
  const item=readTail(file,'claude:large');
  const ms=performance.now()-start;
  t.diagnostic('500 MiB cold read in '+ms.toFixed(1)+' ms');
  assert.equal(item.turns.length,30);
  assert.ok(ms<150,'cold read took '+ms.toFixed(1)+' ms');
});

test('Claude keeps full public turns in order, only the names of calls, and refreshes on growth',t=>{
  const {file,append}=log(t);
  const message=(role,content,extra={})=>append({type:role,sessionId:'abc',message:{role,content},...extra});
  const body=Array.from({length:20},(_,i)=>'line '+i).join('\n');
  message('user','Check this.\nThanks.');
  message('assistant',[{type:'thinking',thinking:'private thinking'},{type:'text',text:body},
    {type:'tool_use',name:'Read',input:{path:'private argument'}},{type:'tool_use',name:'Bash',input:{command:'secret'}}]);
  message('user',[{type:'tool_result',content:'private result'}]);
  message('assistant','hidden',{isSidechain:true});
  message('user','other session',{sessionId:'elsewhere'});
  const read=()=>readTail(file,'claude:abc');
  const first=read();
  assert.deepEqual(contents(first),[['user','Check this. Thanks.'],['assistant',body],['tool','Read, Bash']]);
  assert.doesNotMatch(JSON.stringify(first),/private|hidden|secret|other session/);
  assert.equal(read(),first);
  message('assistant','Done.');
  assert.equal(read().turns.at(-1).text,'Done.');
  assert.notEqual(read(),first);
  const sub=path.join(path.dirname(file),'subagents','agent.jsonl');
  fs.mkdirSync(path.dirname(sub));fs.copyFileSync(file,sub);
  assert.equal(readTail(sub,'claude:abc'),null);
});

test('notifications, compaction, hooks and reminders do not count as prompts or hide real messages',t=>{
  const {file,append}=log(t);
  const user=(content,extra)=>append({type:'user',message:{role:'user',content},...extra});
  const reminder='<system-reminder>\nInternal state.\n</system-reminder>';
  user('Check this build.');
  for(let i=0;i<32;i++)user('  <task-notification>\n<task-id>'+i+'</task-id>\n</task-notification>');
  user('[SYSTEM NOTIFICATION - task finished]');
  user('Internal summary',{isCompactSummary:true});
  user('This session is being continued from a previous conversation that ran out of context.');
  user('Internal metadata',{isMeta:true});
  append({...assistant('Internal reply'),isMeta:true});
  user('<hook-context>Session path</hook-context>');
  user('UserPromptSubmit hook additional context: hidden');
  append({type:'attachment',attachment:{type:'hook_additional_context',content:'Internal hook'}});
  user(reminder+'\n'+reminder);
  append(assistant(reminder));
  user([{type:'text',text:reminder},{type:'text',text:'Keep this prompt.'}]);
  append(assistant('Done.'));
  assert.deepEqual(contents(readTail(file,'claude:normal')),[
    ['user','Check this build.'],['user','Keep this prompt.'],['assistant','Done.']
  ]);
});

test('Codex excludes generated context while keeping a mixed user message',t=>{
  const {file,append}=log(t);
  append({type:'event_msg',payload:{type:'user_message',message:'[SYSTEM NOTIFICATION] generated'}});
  append({type:'event_msg',payload:{type:'user_message',message:'metadata',isMeta:true}});
  append({type:'response_item',payload:{type:'message',role:'user',content:[
    {type:'input_text',text:'<hook_context>Internal</hook_context>'},
    {type:'input_text',text:'What changed? <system-reminder>Private.</system-reminder>'}
  ]}});
  assert.deepEqual(contents(readTail(file,'codex:normal')),[['user','What changed?']]);
});

test('Codex merges duplicate event and response messages and never includes call arguments or output',t=>{
  const {file,append}=log(t);
  const response=payload=>append({type:'response_item',payload});
  append({type:'session_meta',payload:{id:'id'}});
  response({role:'user',type:'message',content:[{type:'input_text',text:'<environment_context>private'}]});
  response({role:'user',type:'message',content:[{type:'input_text',text:'Run it'}]});
  append({type:'event_msg',payload:{type:'user_message',message:'Run it'}});
  append({type:'event_msg',payload:{type:'agent_message',message:'Starting.'}});
  response({type:'message',role:'assistant',content:[{type:'output_text',text:'Starting.'}]});
  response({type:'function_call',name:'exec_command',arguments:'private cmd'});
  response({type:'function_call_output',output:'private result'});
  response({type:'custom_tool_call',name:'apply_patch',input:'private patch'});
  response({type:'custom_tool_call_output',output:'private answer'});
  response({type:'message',role:'assistant',content:[{type:'output_text',text:'Done.'}]});
  const item=readTail(file,'codex:id');
  assert.deepEqual(contents(item),[['user','Run it'],['assistant','Starting.'],['tool','exec_command, apply_patch'],['assistant','Done.']]);
  assert.doesNotMatch(JSON.stringify(item),/private/);
  assert.equal(readTail(file,'codex:other'),null);
});

test('transcript tails stop at 32 MiB, 30 messages and the playback clock',t=>{
  assert.equal(LOG_LIMIT,32*1024*1024);
  const {file,append}=log(t);
  for(let i=1;i<=35;i++)append({type:'event_msg',payload:{type:'agent_message',message:String(i)}});
  const read=now=>readTail(file,'codex:id',now);
  assert.equal(read(1010).turns.length,10);
  assert.deepEqual(read(1040).turns.map(r=>Number(r.text)),Array.from({length:30},(_,i)=>i+6));
  fs.truncateSync(file,fs.statSync(file).size+LOG_LIMIT);
  assert.equal(read(1040),null);
});

test('same-millisecond messages keep unique scroll anchors as the file grows',t=>{
  const {file,append}=log(t);
  const message=text=>append({timestamp:new Date(1200).toISOString(),type:'event_msg',
    payload:{type:'agent_message',message:text}});
  message('First');message('Second');
  const ids=()=>readTail(file,'codex:id').turns.map(r=>r.id);
  const before=ids();
  assert.notEqual(before[0],before[1]);
  message('Third');
  assert.deepEqual(ids().slice(0,2),before);
});

const history=()=>Array.from({length:30},(_,i)=>({role:i%4===0?'user':'assistant',id:String(i),
  text:'Message '+i+'. '+'An extended note about testing the migration. '.repeat(3)}));
test('SGR wheels over header, body, padding, keys and borders scroll three wrapped rows and page keys respect the pointer',async t=>{
  const item={route:'hosted',turns:history(),numbered:true,prompt:'Run this check?\n❯ 1. Allow\n  2. Cancel'};
  const ui=new Dashboard({mode:'kitty',picture:false,preview:()=>item});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));await ui.preview(ui.current.key);
  const draw=()=>ui.draw(100,38,.1,true).preview;
  const card=draw();
  assert.equal(card.offset,0);
  assert.ok(card.max>item.turns.length);
  const at=kind=>card.rows.findIndex(r=>r.kind===kind)+1;
  const wheel=(x,y,code)=>ui.mouse('\x1b[<'+code+';'+x+';'+y+'M',assert.fail);
  for(const [col,row] of [[5,at('title')],[6,at('gap')],[8,at('body')],[10,at('keys')],[0,0],[card.width-1,card.height-1]]){
    const x=card.x+col+1,y=card.y+row+1;
    wheel(x,y,64);
    const scrolled=draw();
    assert.equal(scrolled.offset,3);
    assert.deepEqual(scrolled.rows.filter(r=>r.kind==='prompt').map(r=>r.text),item.prompt.split('\n'));
    wheel(x,y,65);
    assert.equal(draw().offset,0);
  }
  assert.ok(ui.pageKey('\x1b[5~'));
  assert.equal(draw().offset,card.lines.length);
  ui.pageKey('\x1b[6~');assert.equal(draw().offset,0);
  ui.pageKey('\x1b[H');assert.equal(draw().offset,card.max);
  ui.pageKey('\x1b[F');assert.equal(draw().offset,0);
  ui.point(1,38);assert.equal(ui.pageKey('\x1b[5~'),false);
});

test('scroll anchoring survives charges, an expired oldest turn and new messages until End',async t=>{
  const item={route:'hosted',turns:history()};
  const ui=new Dashboard({mode:'kitty',picture:false,preview:()=>item});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));await ui.preview(ui.current.key);
  const draw=()=>ui.draw(78,45,.1,true);
  const card=draw().preview;
  ui.point(card.x+1,card.y+1);
  ui.scrollCard(9);
  const before=draw().preview;
  const next=demo(0,5);
  for(const s of next.sessions)if(s.key!==ui.peek.key)s.burning=false;
  ui.receive(next);
  assert.equal(draw().preview.x,before.x);
  assert.deepEqual(draw().preview.lines,before.lines);
  ui.peek.item={...item,turns:item.turns.slice(1).concat({role:'assistant',text:'Fresh news.',id:'latest'})};
  const frame=draw();
  assert.deepEqual(frame.preview.lines,before.lines);
  const cells=streamLayers(frame).cells;
  assert.match(paintCells(null,cells),/new below/);
  assert.ok(cells.rows.some(r=>r.at(-1).ch==='█'));
  ui.pageKey('\x1b[F');
  assert.equal(draw().preview.lines.at(-1),'Fresh news.');
  assert.equal(draw().preview.newBelow,false);
});
