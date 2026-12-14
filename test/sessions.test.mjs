import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Dashboard,blocks} from '../terminal.mjs';
import {startSession,moveSession,closePanel,openSession,sessionRequest,inspectSession,sendSession,detachClient} from '../sessions.mjs';
import {prepareHistory,stateAt} from '../usage.mjs';
import {hostedText} from '../triage.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const script=path.join(root,'split.mjs');
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bf-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const cwd=path.join(home,"Atlas's files");
  fs.mkdirSync(cwd);
  const trace=path.join(home,'test.jsonl');
  const env={...process.env,HOME:home,CLAUDE_CONFIG_DIR:home,CODEX_HOME:home,
    BONFIRE_TMUX_SOCKET:'bonfire-test-'+randomUUID().slice(0,8),
    BONFIRE_SPLIT_TEST_COMMAND:'exec sleep 20',BONFIRE_TEST_TRACE:trace,
    NODE_OPTIONS:'--require="'+path.join(root,'tools','tmux-standin.cjs')+'"'};
  for (const name of ['TMUX','TMUX_PANE','BONFIRE_PANE','BONFIRE_TEST_HOST','BONFIRE_TEST_LIVE','BONFIRE_TEST_MISSING'])delete env[name];
  const seed=panes=>fs.writeFileSync(trace+'.panes',JSON.stringify(panes));
  const panes=()=>JSON.parse(fs.readFileSync(trace+'.panes','utf8'));
  const run=(...args)=>spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout:5000});
  const records=()=>fs.existsSync(trace)?fs.readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse):[];
  const rows=[
    {key:'codex:abc01-234-xyz',tool:'codex',cwd,name:"Atlas's search $(test) & beta",t:0,usd:1},
    {key:'claude:def02-345-abc',tool:'claude',cwd,name:'Build menu',t:0,usd:.25},
    {key:'codex:ghi03-456-abc',tool:'codex',cwd,name:'Quiet session',t:-180000,usd:.12},
  ];
  const state=stateAt(prepareHistory(rows),0,0,{metadata:new Map(rows.map(r=>[r.key,r]))});
  return {env,home,cwd,records,rows,state,seed,panes,run};
}

test('one lantern click spawns one helper with full local metadata and displays the note for six seconds',async t=>{
  for(const [mode,stream] of [['kitty',true],['kitty',false],['ansi',false],['256',false]]){
    const {env,records,rows,state}=fixture(t);
    let paints=0;
    const ui=new Dashboard({mode,open:s=>openSession(s,{env}),invalidate:()=>paints++});
    ui.receive(state);
    const draw=()=>ui.draw(100,38,.05,stream);
    const f=draw(),lane=f.lanes[0];
    const x=Math.floor(lane.x*100)+1,y=4;
    assert.equal(ui.point(x,y),true);
    assert.equal(draw().lanes[0].hovered,true);
    assert.equal(ui.point(x,y),false);
    assert.deepEqual(records(),[]);
    const start=Date.now();
    await ui.click(x,y,assert.fail);
    assert.equal(paints,1);
    assert.equal(ui.focus,'');
    const shot=draw(),name=rows[0].name,note='Opened '+name+'.';
    assert.equal(shot.lanes.length,2);
    assert.equal(shot.panel,null);
    const visible=stream?shot.toast.lines:shot.toast.lines.map(l=>l.text.trim());
    assert.equal(visible.join(' '),note);
    if(mode!=='kitty')assert.ok(blocks(shot.pixels,shot.w,shot.h,false,shot.text,shot.panel,shot.toast).join('').includes(note));
    assert.ok(ui.toastUntil>=start+6000 && ui.toastUntil<=Date.now()+6000);
    const events=records();
    assert.deepEqual(events.filter(e=>e.args).map(e=>e.args),[
      ['open','--tool','codex','--id','abc01-234-xyz','--cwd',rows[0].cwd,'--name',name]]);
    const created=events.filter(e=>e.cmd==='new-window');
    assert.equal(created.length,1);
    assert.equal(created[0].socket,env.BONFIRE_TMUX_SOCKET);
    assert.equal(created[0].rest[created[0].rest.indexOf('-c')+1],rows[0].cwd);
    const command=created[0].rest.at(-1);
    assert.ok(command.includes(env.BONFIRE_SPLIT_TEST_COMMAND+' || '));
    assert.match(command,/Press Enter to close/);
    assert.equal(events.filter(e=>e.cmd==='join-pane').length,1);
    ui.point(1,30);
    ui.toastUntil=Date.now()-1;
    assert.equal(draw().toast,null);
    assert.equal(draw().lanes[0].hovered,false);
  }
});

test('switching lanterns preserves order and Enter or click on a quiet row can switch back',async t=>{
  const {env,state,records,rows}=fixture(t);
  const ui=new Dashboard({mode:'kitty',open:s=>openSession(s,{env})});
  const draw=()=>ui.draw(100,38,.05,true);
  ui.receive(state);
  const [left,right]=draw().lanes;
  const click=l=>ui.click(Math.round(l.x*100)+6,4,assert.fail);
  await Promise.all([click(left),click(right)]);
  assert.equal(draw().toast.lines[0],'Opened Build menu.');
  assert.equal(ui.current.tool,'claude');
  ui.togglePanel('sessions');
  ui.move(1);
  assert.equal(ui.current.key,rows[2].key);
  await ui.enter();
  const view=draw();
  assert.equal(view.toast.lines[0],'Opened Quiet session.');
  assert.equal(view.panel.kind,'sessions');
  const hit=ui.hits.find(h=>h.position!=null&&h.key===rows[0].key);
  await ui.click(hit.x+2,hit.y,assert.fail);
  assert.equal(draw().toast.lines[0],'Showing '+rows[0].name+'.');
  assert.equal(records().filter(e=>e.cmd==='new-window').length,3);
  assert.equal(records().filter(e=>e.cmd==='swap-pane').length,3);
  assert.deepEqual(records().filter(e=>e.args).map(e=>e.args[4]),[0,1,2,0].map(i=>rows[i].key.split(':')[1]));
  assert.deepEqual(records().filter(e=>e.args)[1].args,
    ['open','--tool','claude','--id','def02-345-abc','--cwd',rows[1].cwd,'--name','Build menu']);
});

test('CLI describes automatic docking and the compatibility command attaches to Bonfire',t=>{
  const {env,records}=fixture(t);
  const run=(...args)=>execFileSync(process.execPath,[path.join(root,'bonfire.mjs'),...args],{env,encoding:'utf8',timeout:5000});
  const help=run('--help');
  assert.match(help,/lantern.*beside.*swap.*x.*hide/s);
  assert.match(help,/--no-panel/);
  run('sessions');
  assert.deepEqual(records().filter(e=>e.args),[{args:['attach']}]);
  assert.deepEqual(records().find(e=>e.cmd==='attach-session'),
    {cmd:'attach-session',rest:['-t','bonfire'],socket:env.BONFIRE_TMUX_SOCKET});
});

test('missing tmux, nonzero JSON responses, demo and unrecognized sessions give actionable notes',async t=>{
  const {env,state,records}=fixture(t);
  env.BONFIRE_TEST_MISSING='1';
  const ui=new Dashboard({mode:'kitty',open:s=>openSession(s,{env})});
  ui.receive(state);
  const frame=()=>ui.draw(100,38,.05,true);
  await ui.click(Math.floor(frame().lanes[0].x*100)+1,4,assert.fail);
  assert.equal(frame().toast.lines.join(' '),'Install tmux to open sessions here (brew install tmux).');
  const refused={ok:false,note:'Atlas is open in another tab.'};
  assert.deepEqual(await openSession(ui.current,{execute:(_,args,opts,done)=>{
    assert.equal(opts.shell,false);
    done(new Error('exit 1'),JSON.stringify(refused),'');
  }}),refused);
  for(const key of ['demo:0','feed:session','codex:--help','codex:bad id','claude:wrong-tool']){
    assert.equal((await openSession({key,tool:'codex'},{env})).ok,false);
  }
  assert.equal(records().filter(e=>e.args).length,1);
});

test('browser opens only current server-side rows with a POST, even if query metadata is forged',async t=>{
  const {env,rows,records}=fixture(t);
  async function send(key,method='POST',origin='http://127.0.0.1:9000'){
    const req={method,headers:{host:'127.0.0.1:9000',origin}};
    const res={status:200,setHeader(){},writeHead(code){this.status=code;return this;},end(body){this.body=body&&JSON.parse(body);}};
    const url=new URL('http://127.0.0.1:9000/jump?cwd=/bad&tool=claude&key='+encodeURIComponent(key));
    await sessionRequest(req,res,url,rows,s=>openSession(s,{env}));
    return res;
  }
  assert.equal((await send(rows[0].key,'GET')).status,405);
  assert.equal((await send(rows[0].key,'POST','https://invalid.example')).status,403);
  assert.equal((await send('codex:unknown')).status,404);
  assert.deepEqual(records(),[]);
  assert.deepEqual((await send(rows[2].key)).body,{ok:true,note:'Opened Quiet session.'});
  assert.deepEqual(records().filter(e=>e.args).map(e=>e.args),[
    ['open','--tool','codex','--id','ghi03-456-abc','--cwd',rows[2].cwd,'--name',rows[2].name]]);
});

test('sessions sharing the first eight ID characters open separate windows and switch back correctly',async t=>{
  const {env,records}=fixture(t);
  const ids=['01900000-0145-abc','01900000-2a93-def'];
  const open=id=>openSession({tool:'codex',key:'codex:'+id,name:'Fixture '+id},{env});
  for(const id of ids)assert.equal((await open(id)).note,'Opened Fixture '+id+'.');
  assert.equal((await open(ids[0])).note,'Showing Fixture '+ids[0]+'.');
  const created=records().filter(e=>e.cmd==='new-window').map(e=>e.rest[e.rest.indexOf('-n')+1]);
  assert.deepEqual(created,ids.map(id=>'codex-'+id));
  assert.deepEqual(records().filter(e=>e.cmd==='select-pane').map(e=>e.rest.at(-1)),['%2','%3','%2']);
});

const fire={id:'%1',win:'@1',name:'fire',key:'fire',width:120};

test('host exits 2 inside tmux and never contacts the server',t=>{
  const {env,run,records}=fixture(t);
  env.TMUX='/isolated/test,123,0';
  env.BONFIRE_TEST_HOST='1';
  const result=run('host','--','never-run');
  assert.equal(result.status,2);
  assert.ok(records().every(r=>!r.cmd));
});

test('host attaches to the existing fire without replacing it, even when it is the only pane',t=>{
  const {env,run,records,seed,panes}=fixture(t);
  env.BONFIRE_TEST_HOST='1';
  env.TERM_PROGRAM='ghostty';
  seed([]);
  assert.equal(run('host','--','fire-test','--demo').status,0);
  const created=records().find(r=>r.cmd==='new-session');
  assert.match(created.rest.at(-1),/BONFIRE_PANE=1.*BONFIRE_OUTER=ghostty.*fire-test.*--demo/);
  assert.ok(created.rest.at(-1).includes(env.BONFIRE_TMUX_SOCKET));
  assert.equal(panes()[0].key,'fire');
  assert.equal(run('host','--','fire-test').status,0);
  assert.equal(run('host','--','fire-test','--demo').status,2);
  assert.equal(records().filter(r=>r.cmd==='attach-session').length,2);
  assert.equal(records().filter(r=>r.cmd==='new-window'||r.cmd==='new-session').length,1);
  assert.ok(!records().some(r=>r.cmd?.startsWith('kill-')));
});

test('host restores status and passthrough once before attaching on every launch',t=>{
  const {env,run,records,seed}=fixture(t);
  env.BONFIRE_TEST_HOST='1';
  // Exercise a fresh server, a surviving session without a fire, and an existing fire.
  for(const initial of [[],[{id:'%3',win:'@3',name:'codex-parked'}],[fire]]){
    seed(initial);
    const start=records().length;
    assert.equal(run('host','--','fire-test').status,0);
    const calls=records().slice(start);
    const attach=calls.findIndex(r=>r.cmd==='attach-session');
    assert.ok(attach>0);
    for(const [key,value] of [['status','off'],['allow-passthrough','on']]){
      const settings=calls.slice(0,attach).filter(r=>r.cmd==='set-option'&&r.rest[1]===key);
      assert.deepEqual(settings.map(r=>r.rest),[['-g',key,value]],key);
    }
  }
});

test('open refuses to start or move a session when no fire pane is tagged',async t=>{
  const {seed,records,rows,env}=fixture(t);
  for(const initial of [[],[{id:'%3',win:'@2',name:'codex-abc01-234-xyz'}]]){
    seed(initial);
    const result=await openSession(rows[0],{env});
    assert.equal(result.ok,false);
    assert.match(result.note,/No fire pane/);
  }
  assert.ok(records().every(e=>!e.cmd||['has-session','list-panes'].includes(e.cmd)));
});

test('join, same-session click, swap and close leave both sessions running and reusable',async t=>{
  const {seed,panes,rows,env,records}=fixture(t);
  seed([fire]);
  const open=i=>openSession(rows[i],{env});
  const beside=()=>panes().filter(p=>p.win===fire.win).map(p=>p.key);
  assert.equal((await open(0)).ok,true);
  assert.deepEqual(beside(),['fire','codex-abc01-234-xyz']);
  assert.equal((await open(0)).note,'Showing '+rows[0].name+'.');
  assert.equal((await open(1)).ok,true);
  assert.deepEqual(beside(),['fire','claude-def02-345-abc']);
  assert.equal(panes().find(p=>p.id==='%2').name,'codex-abc01-234-xyz');
  assert.match((await closePanel({env})).note,/keeps running/);
  assert.deepEqual(beside(),['fire']);
  assert.equal(panes().length,3);
  assert.equal((await closePanel({env})).ok,true);
  const events=records().filter(e=>['join-pane','swap-pane','break-pane'].includes(e.cmd));
  assert.deepEqual(events.map(e=>[e.cmd,...e.rest]),[
    ['join-pane','-h','-l','50%','-s','%2','-t','%1'],
    ['swap-pane','-d','-s','%3','-t','%2'],
    ['break-pane','-d','-s','%3','-n','claude-def02-345-abc']
  ]);
  assert.equal((await open(0)).ok,true);
  assert.deepEqual(beside(),['fire','codex-abc01-234-xyz']);
  assert.equal(records().filter(e=>e.cmd==='new-window').length,2);
});

test('older named windows are adopted by full ID and tagged before joining a narrow fire',async t=>{
  const {env,rows,records,seed,panes}=fixture(t);
  seed([{...fire,width:90},{id:'%7',win:'@4',name:'claude-def02-345-abc',key:''}]);
  assert.deepEqual(await openSession(rows[1],{env}),{ok:true,note:'Showing Build menu.'});
  assert.ok(!records().some(e=>e.cmd==='new-window'));
  assert.deepEqual(records().find(e=>e.cmd==='join-pane').rest,['-h','-l','41','-s','%7','-t','%1']);
  assert.equal(panes()[1].key,'claude-def02-345-abc');
  assert.equal(panes()[1].win,fire.win);
});

test('background Claude dry run resolves a live job ID, skips bad registry entries and never calls tmux',t=>{
  const {home,run,records}=fixture(t);
  const dir=path.join(home,'sessions');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'00.json'),'{partial');
  fs.writeFileSync(path.join(dir,'01.json'),JSON.stringify({sessionId:'c1',pid:0}));
  const file=path.join(dir,'02.json');
  const update=jobId=>fs.writeFileSync(file,JSON.stringify({kind:'bg',pid:process.pid,sessionId:'c1',jobId}));
  const preview=()=>run('open','--tool','claude','--id','c1','--dry-run');
  update('job-9988');
  const result=preview();
  assert.equal(result.status,0);
  assert.equal(JSON.parse(result.stdout).run,'claude attach job-9988');
  update(undefined);
  assert.match(JSON.parse(preview().stdout).note,/job id is missing/);
  assert.ok(records().every(r=>!r.cmd));
});

test('a live session in another tab is refused with a toast before starting any pane',async t=>{
  const {env,home,records,state}=fixture(t);
  const dir=path.join(home,'sessions');
  fs.mkdirSync(dir);
  const rollout=path.join(dir,'rollout-2026-abc01-234-xyz.jsonl');
  fs.writeFileSync(rollout,'');
  env.BONFIRE_TEST_LIVE=rollout;
  fs.writeFileSync(path.join(dir,'live.json'),JSON.stringify({sessionId:'def02-345-abc',pid:process.pid,kind:'cli'}));
  const ui=new Dashboard({mode:'kitty',open:s=>openSession(s,{env})});
  ui.receive(state);
  const draw=()=>ui.draw(100,38,.05,true);
  for(const lane of draw().lanes){
    await ui.click(Math.floor(lane.x*100)+1,4,assert.fail);
    assert.match(draw().toast.lines.join(' '),/open in another tab.*click again/);
  }
  assert.ok(records().some(e=>e.lsof?.at(-1)===rollout));
  assert.ok(!records().some(e=>['new-window','join-pane','swap-pane'].includes(e.cmd)));
});

test('hiding while a click is still being handled stays ordered and the last toast wins',async t=>{
  const {env,panes,records,state}=fixture(t);
  const ui=new Dashboard({mode:'kitty',open:s=>openSession(s,{env}),hide:()=>closePanel({env})});
  ui.receive(state);
  await Promise.all([ui.open(ui.current.key),ui.hidePanel()]);
  assert.deepEqual(records().filter(e=>e.args).map(e=>e.args[0]),['open','close']);
  assert.equal(panes().filter(p=>p.win===fire.win).length,1);
  assert.match(ui.draw(100,38,.05,true).toast.lines[0],/Side panel hidden/);
});

test('real tmux can join, swap and hide dummy panes on an isolated socket when permitted',async t=>{
  const {env,rows}=fixture(t);
  delete env.NODE_OPTIONS;
  const dir=fs.mkdtempSync(path.join(process.platform==='darwin'?'/private/tmp':os.tmpdir(),'bf-test-'));
  env.TMUX_TMPDIR=dir;
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const socket=env.BONFIRE_TMUX_SOCKET;
  assert.ok(socket.startsWith('bonfire-test-'));
  const tmux=(...args)=>execFileSync('tmux',['-L',socket,'-f','/dev/null',...args],
    {env,encoding:'utf8',timeout:5000,stdio:'pipe'}).trim();
  let fireId;
  try{
    fireId=tmux('new-session','-d','-s','bonfire','-n','fire','-x','120','-y','35','-P','-F','#{pane_id}',env.BONFIRE_SPLIT_TEST_COMMAND);
  }catch(e){
    if(e.code==='ENOENT'||/error creating .*?(Operation not permitted|Permission denied)/.test(String(e.stderr)))
      return t.skip('tmux is missing or local sockets are unavailable');
    throw e;
  }
  try{
    tmux('set-option','-p','-t',fireId,'@bonfire_key','fire');
    const docked=()=>tmux('list-panes','-t',fireId,'-F','#{@bonfire_key}').split('\n');
    for(const i of [0,1,0]){
      const row=rows[i];
      const opened=await openSession(row,{env});
      assert.ok(opened.ok,opened.note);
      assert.deepEqual(docked(),['fire',row.key.replace(':','-')]);
    }
    assert.ok((await closePanel({env})).ok);
    assert.deepEqual(docked(),['fire']);
    assert.equal(tmux('list-panes','-a','-F','#{pane_id}').split('\n').length,3);
  }finally{tmux('kill-server');}
});

test('--no-panel prevents a standalone terminal from changing another Bonfire layout',async t=>{
  const {state}=fixture(t);
  const ui=new Dashboard({mode:'kitty',noPanel:true,open:assert.fail,hide:assert.fail});
  ui.receive(state);
  await ui.open(ui.current.key);
  assert.match(ui.toastNote,/disabled/);
  await ui.hidePanel();
  assert.match(ui.toastNote,/disabled/);
});

test('a Claude pane shows three conversation blocks without pane-width breaks or status text',async t=>{
  const {env,rows,seed}=fixture(t);
  const screen=fs.readFileSync(new URL('./claude-screen.txt',import.meta.url),'utf8');
  const row=rows[1];
  seed([fire,{id:'%2',win:'@1',key:row.key.replace(':','-'),screen}]);
  const card=await inspectSession(row,async()=>({text:'From the transcript.'}),{env});
  assert.equal(card.route,'hosted');
  assert.equal(card.text,'From the transcript.');
  assert.doesNotMatch(JSON.stringify(card),/import script|Burning|check.js/);
  assert.equal(hostedText(screen,'claude'),[
    '⏺ Updated the import script and reran the check against the staging copy.',
    '⏺ Bash(node check.js)',
    '  ⎿  12 rows match, 0 differ',
    '⏺ Everything reconciles. The only open question is whether the archived rows should count toward the monthly total or sit in their own table. Want me to write the report?'
  ].join('\n'));
});

test('hosted cards expose only numbered prompts from Claude and Codex screens',async t=>{
  const {env,rows,seed}=fixture(t);
  const rule='─'.repeat(68);
  async function preview(row,lines){
    seed([fire,{id:'%2',win:'@1',key:row.key.replace(':','-'),screen:lines.join('\n')}]);
    const view=await inspectSession(row,async()=>null,{env});
    assert.equal(view.text,undefined);
    if(!view.numbered)assert.equal(view.prompt,undefined);
    return {view,cleaned:hostedText(lines.join('\n'),row.tool)};
  }
  const answers=Array.from({length:13},(_,i)=>'● Verified project '+i);
  const claude=await preview(rows[1],[
    ...answers,'  28 checks passed in 4.1s.','',
    '✻ Spelunking… (1m 12s · ↓ 3.7k tokens)','  Tip: Use /compact to save context','',
    rule,'','  ❯ Unsent draft',rule,
    '  ⏵⏵ accept edits on · main · Opus 4.6 · $7.01 · 38% context',
    '  ? for shortcuts                          ctrl+g to edit in Vim','',''
  ]);
  assert.equal(claude.cleaned,[...answers.slice(-12,-1),answers.at(-1)+' 28 checks passed in 4.1s.'].join('\n'));
  const codex=await preview(rows[0],[
    '› Check the migration','', '• All three tables match.','  The indexes are ready.',
    '• Working (52s • esc to interrupt)','  Tip: Try /review before committing','',
    '› Find and fix a bug in @filename','','  gpt-5.4 high · 82% context left · ~/project',
    '  ? for shortcuts',''
  ]);
  assert.equal(codex.cleaned,'› Check the migration\n• All three tables match.\n  The indexes are ready.');
  const short=await preview(rows[0],['› Count the tables',rule,'• Three tables.','','›','  84% context left']);
  assert.ok(short.cleaned.endsWith('• Three tables.'));
  const {view}=await preview(rows[0],['private output','Run tests?',rule,'› 1. Yes, proceed','  2. No','Esc to cancel']);
  assert.ok(view.numbered);
  assert.equal(view.prompt,'Run tests?\n› 1. Yes, proceed\n  2. No');
  assert.equal((await preview(rows[1],[rule,'❯',rule])).cleaned,[rule,'❯',rule].join('\n'));
});

test('a pane reply goes through cat once with literal quotes, slashes and lines, and quick keys send only one key',async t=>{
  const {env,seed,panes,records,rows}=fixture(t);
  env.BONFIRE_SPLIT_TEST_COMMAND='cat';
  const row=rows[0],key=row.key.replace(':','-');
  seed([fire,{id:'%2',win:'@2',key,name:key,screen:Array.from({length:16},(_,i)=>'line '+i+'\n\n').join('')},
    {id:'%3',win:'@3',key:'codex:quiet'.replace(':','-'),name:'quiet'}]);
  const card=await inspectSession(row,async()=>null,{env});
  assert.equal(card.route,'hosted');assert.equal(card.pane,'%2');
  assert.equal(card.text,undefined);assert.equal(card.prompt,undefined);
  const entry={route:card.route,pane:card.pane};
  const text="It's \"quoted\" \\ $(do-nothing) ; $HOME\nsecond line\nlast\tone";
  const result=await sendSession(row,{...entry,text},{env});
  assert.equal(result.note,'Sent to '+row.name);
  const received=[{text},{key:'Enter'}];
  assert.deepEqual(panes()[1].received,received);
  for(const key of ['1','2','3','Enter','Esc']){
    const res=await sendSession(row,{...entry,key},{env});
    assert.equal(res.note,'Sent '+key+' to '+row.name);
    received.push({key:key==='Esc'?'Escape':key});
    assert.deepEqual(panes()[1].received,received);
  }
  assert.ok(!(await sendSession(row,{...entry,key:'C-c'},{env})).ok);
  assert.ok(!(await sendSession(row,{...entry,pane:'%3',text},{env})).ok);
  assert.equal(panes()[2].received,undefined);
  assert.equal(records().filter(r=>r.cmd==='load-buffer').length,1);
  assert.equal(records().filter(r=>r.cmd==='paste-buffer').length,1);
  assert.ok(!JSON.stringify(records()).includes('do-nothing'));
  const list=panes();list[1].screen='❯ 1. Continue\n2. No';seed(list);
  assert.ok((await inspectSession(row,async()=>null,{env})).numbered);
  assert.equal((await sendSession(row,{...entry,text},{env})).ok,false);
  assert.deepEqual(panes()[1].received,received);
});

test('a busy Claude transcript ending in tool_use shows only the tool name on both kinds of hover card',async t=>{
  const {env,home,cwd,seed}=fixture(t);
  const sessionId=randomUUID(),key='claude:'+sessionId;
  const project=path.join(home,'projects','-Users-test-Atlas'),registry=path.join(home,'sessions');
  fs.mkdirSync(project,{recursive:true});
  fs.mkdirSync(registry);
  fs.writeFileSync(path.join(registry,process.pid+'.json'),JSON.stringify({sessionId,pid:process.pid,status:'busy',kind:'cli'}));
  const file=path.join(project,sessionId+'.jsonl');
  let parentUuid=null;
  function append(age,type,message){
    const uuid=randomUUID(),timestamp=new Date(Date.now()-age).toISOString();
    fs.appendFileSync(file,JSON.stringify({parentUuid,isSidechain:false,userType:'external',cwd,sessionId,
      type,uuid,timestamp,message:{role:type,...message}})+'\n');
    parentUuid=uuid;
  }
  const assistant={type:'message',model:'claude-opus-4-6',usage:{input_tokens:1234,output_tokens:42}};
  append(245000,'user',{content:'Run the checks.'});
  append(240000,'assistant',{...assistant,id:'msg_01',content:[{type:'text',text:'I’m checking the build.'}]});
  append(2000,'assistant',{...assistant,id:'msg_02',stop_reason:'tool_use',content:[
    {type:'tool_use',id:'toolu_01',name:'Bash',input:{command:'npm test -- private-argument'}}
  ]});
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  t.after(()=>worker.terminate());
  const signal=AbortSignal.timeout(5000);
  const [state]=await once(worker,'message',{signal});
  const row=state.sessions.find(s=>s.key===key);
  assert.ok(row?.burning&&!row.yourTurn);
  async function read(key){
    worker.postMessage({kind:'preview',key,id:1});
    while(true){
      const [response]=await once(worker,'message',{signal});
      if(response.kind==='preview')return response.item;
    }
  }
  const ui=new Dashboard({mode:'kitty',preview:()=>inspectSession(row,read,{env})});
  t.after(()=>ui.dismiss());
  ui.receive(state);
  async function card(){
    await ui.preview(key);
    const view=ui.draw(100,38,.05,true).preview;
    assert.doesNotMatch(JSON.stringify(view),/private-argument|private-result/);
    return view;
  }
  for(const hosted of [false,true]){
    if(hosted)seed([fire,{id:'%2',win:'@1',key:'claude-'+sessionId,screen:'Running checks…'}]);
    const view=await card();
    assert.deepEqual(view.lines,['❯ Run the checks.','','I’m checking the build.','Using Bash']);
    assert.deepEqual(view.rows.filter(r=>r.kind==='tool').map(r=>r.text),['Using Bash']);
  }
  append(0,'user',{content:[{type:'tool_result',tool_use_id:'toolu_01',content:'private-result'}]});
  assert.deepEqual((await card()).lines,['❯ Run the checks.','','I’m checking the build.','Used Bash']);
});

test('Codex queue receives one literal message argument and cannot be redirected to a newly hosted pane',async t=>{
  const {env,rows,records,seed}=fixture(t);
  const row=rows[0];
  env.BONFIRE_TEST_CODEX='test-codex';
  const card=await inspectSession(row,async()=>({text:'Ready?'}),{env});
  assert.equal(card.route,'queue');
  const text='line "one"\nline two \\ $HOME ; no shell';
  assert.ok((await sendSession(row,{route:card.route,text},{env})).ok);
  seed([fire,{id:'%4',win:'@4',key:row.key.replace(':','-'),name:'branch'}]);
  assert.ok(!(await sendSession(row,{route:'queue',text},{env})).ok);
  assert.deepEqual(records().filter(r=>r.queue).map(r=>r.queue),[['queue','--thread','abc01-234-xyz','--message',text]]);
});

test('a background job opens hidden and waits for input, interactive Claude stays read only',async t=>{
  const {env,home,rows,records,panes}=fixture(t),row=rows[1];
  fs.mkdirSync(path.join(home,'sessions'));
  const file=path.join(home,'sessions',process.pid+'.json');
  const live=kind=>fs.writeFileSync(file,JSON.stringify({kind,pid:process.pid,sessionId:row.key.split(':')[1],jobId:'job-8'}));
  live('cli');
  const read=async()=>({text:'Can I continue?'});
  assert.equal((await inspectSession(row,read,{env})).route,'elsewhere');
  assert.ok(!(await sendSession(row,{route:'background',text:'please wait'},{env})).ok);
  live('bg');
  assert.equal((await inspectSession(row,read,{env})).route,'background');
  assert.ok((await sendSession(row,{route:'background',text:'go'},{env})).ok);
  const cmds=records().map(e=>e.cmd);
  assert.ok(!cmds.includes('select-pane')&&!cmds.includes('join-pane'));
  assert.ok(cmds.indexOf('capture-pane')<cmds.indexOf('load-buffer'));
  assert.deepEqual(panes()[1].received,[{text:'go'},{key:'Enter'}]);
  assert.equal((await inspectSession(row,async()=>null,{env})).route,'hosted');
});

test('a Claude branch retags the existing pane through pid ancestry and a click docks it without relaunching',async t=>{
  const {env,home,seed,panes,records,rows}=fixture(t);
  env.BONFIRE_SPLIT_TEST_COMMAND='cat';
  const row=rows[1],old='claude-prior';
  seed([fire,{id:'%9',win:'@3',key:old,name:old,pid:280}]);
  fs.mkdirSync(path.join(home,'sessions'));
  const file=path.join(home,'sessions','claude.json');
  const register=sessionId=>fs.writeFileSync(file,JSON.stringify({pid:process.pid,sessionId,kind:'cli'}));
  env.BONFIRE_TEST_PS=process.pid+' 290\n290 280\n280 1';
  register('prior');
  const before=await inspectSession({...row,key:'claude:prior'},async()=>null,{env});
  register(row.key.split(':')[1]);
  assert.ok((await openSession(row,{env})).ok);
  assert.equal(panes()[1].id,before.pane);
  assert.equal(panes()[1].key,row.key.replace(':','-'));
  assert.equal(panes()[1].win,fire.win);
  assert.ok(!records().some(r=>r.cmd==='new-window'));
});

test('fresh Codex panes pick the first matching rollout after start, including a file that appears late',async t=>{
  const {env,home,cwd,seed,panes,rows,records}=fixture(t);
  const row=rows[0],id=row.key.split(':')[1],started=Date.now()-5000;
  seed([fire,{id:'%9',win:'@3',key:'codex-old',name:'old',pid:280,cwd,started}]);
  const dir=path.join(home,'sessions');fs.mkdirSync(dir);
  const write=(id,dt,folder=cwd)=>fs.writeFileSync(path.join(dir,id+'.jsonl'),JSON.stringify({
    timestamp:new Date(started+dt).toISOString(),type:'session_meta',payload:{id,cwd:folder}})+'\n');
  write('prior',-1);write('other',10,'/other');
  assert.equal((await inspectSession(row,async()=>null,{env})).route,'queue');
  write(id,50);write('later',500);
  assert.equal((await inspectSession(row,async()=>null,{env})).pane,'%9');
  assert.ok((await openSession(row,{env})).ok);
  assert.equal(panes()[1].key,'codex-'+id);
  assert.equal(panes()[1].win,fire.win);
  assert.ok(!records().some(r=>r.cmd==='new-window'));
});

test('q detaches only the most active client, with the last detach leaving the parked session intact',async t=>{
  const {env,seed,records,panes}=fixture(t);
  seed([fire,{id:'%9',win:'@8',key:'claude-parked',name:'parked'}]);
  const clients=env.BONFIRE_TEST_TRACE+'.clients';
  fs.writeFileSync(clients,JSON.stringify([['client-old',98],['client-current',100]]));
  assert.equal((await detachClient({env})).remaining,1);
  assert.deepEqual(JSON.parse(fs.readFileSync(clients)),[['client-old',98]]);
  assert.equal(panes()[0].key,'fire');
  assert.equal((await detachClient({env})).remaining,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(clients)),[]);
  assert.deepEqual(records().filter(r=>r.cmd==='detach-client').map(r=>r.rest),[['-t','client-current'],['-t','client-old']]);
  assert.equal(panes()[1].key,'claude-parked');
});

// These use real tmux and real PTYs but never a graphical terminal, a coding
// agent, or a pre-existing socket. Run on a Mac that permits AF_UNIX bind.
function privateServer(t,withFire=false){
  const {env,rows,home}=fixture(t);
  delete env.NODE_OPTIONS;
  env.TMUX_TMPDIR=fs.mkdtempSync(path.join(process.platform==='darwin'?'/private/tmp':os.tmpdir(),'bf-test-'));
  env.BONFIRE_SPLIT_TEST_COMMAND='stty raw -echo && touch "$HOME/ready" && exec cat > "$HOME/received"';
  env.TERM='xterm-256color';
  const prefix=['-L',env.BONFIRE_TMUX_SOCKET,'-f','/dev/null'];
  assert.match(prefix[1],/^bonfire-test-/);
  const tmux=(...args)=>execFileSync('tmux',[...prefix,...args],{env,encoding:'utf8',timeout:3500,stdio:'pipe'}).trim();
  const clients=[];
  let id;
  t.after(()=>{
    for(const client of clients)if(client.exitCode===null)client.kill();
    if(id)try{tmux('kill-server');}catch{}
    fs.rmSync(env.TMUX_TMPDIR,{force:true,recursive:true});
  });
  const cmd=withFire?['env','BONFIRE_PANE=1',process.execPath,path.join(root,'bonfire.mjs'),'--graphics','ansi','--demo']:['sleep','60'];
  try{
    id=tmux('new-session','-d','-s','bonfire','-n','fire','-x','110','-y','36','-P','-F','#{pane_id}',...cmd);
  }catch(e){
    if(e.code==='ENOENT'||/error creating .*?(Operation not permitted|Permission denied)/.test(String(e.stderr))){
      t.skip('private tmux sockets unavailable');return;
    }
    throw e;
  }
  tmux('set-option','-p','-t',id,'@bonfire_key','fire');
  const attach=()=>{
    const client=spawn('tmux',[...prefix,'-C','attach-session','-t','bonfire'],{env,stdio:'pipe'});
    client.stdout.resume();client.stderr.resume();
    clients.push(client);return client;
  };
  return {tmux,env,home,rows,id,attach};
}
async function eventually(check){
  for(let tries=0;tries<120;tries++){
    if(check())return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail('Timed out waiting for '+check.toString());
}

test('private socket delivers a literal multiline reply and each quick key to a hidden cat exactly once',async t=>{
  const server=privateServer(t);if(!server)return;
  const {tmux,env,home,rows,id}=server;
  const row=rows[0];
  assert.ok((await openSession(row,{env})).ok);
  await eventually(()=>fs.existsSync(path.join(home,'ready')));
  assert.ok((await closePanel({env})).ok);
  const {route,pane}=await inspectSession(row,async()=>null,{env});
  assert.equal(route,'hosted');assert.notEqual(pane,id);
  const text="single ' double \" slash \\ ; $(test)\nnext\tline";
  assert.ok((await sendSession(row,{route,pane,text},{env})).ok);
  const received=()=>fs.readFileSync(path.join(home,'received'),'utf8');
  await eventually(()=>received().length>=text.length+1);
  let expected=text+'\r';
  assert.equal(received(),expected);
  for(const [key,bytes] of [['1','1'],['2','2'],['3','3'],['Enter','\r'],['Esc','\x1b']]){
    assert.ok((await sendSession(row,{route,pane,key},{env})).ok);
    expected+=bytes;
    await eventually(()=>received().length>=expected.length);
    assert.equal(received(),expected);
  }
  assert.equal(tmux('list-panes','-t',id,'-F','#{@bonfire_key}'),'fire');
});

test('private socket adopts a changed registry ID in a real pane and docks the original process',async t=>{
  const server=privateServer(t);if(!server)return;
  const {tmux,env,home,rows}=server;
  const row=rows[1];
  fs.mkdirSync(path.join(home,'sessions'),{recursive:true});
  assert.ok((await openSession(row,{env})).ok);
  await eventually(()=>fs.existsSync(path.join(home,'ready')));
  const {pane}=await inspectSession(row,async()=>null,{env});
  const pid=Number(tmux('display-message','-p','-t',pane,'#{pane_pid}'));
  const file=path.join(home,'sessions',pid+'.json');
  for(const sessionId of [row.key.slice(7),'branched']){
    fs.writeFileSync(file,JSON.stringify({pid,kind:'cli',sessionId}));
    assert.ok((await closePanel({env})).ok);
    assert.ok((await openSession({...row,key:'claude:'+sessionId},{env})).ok);
    assert.equal(tmux('display-message','-p','-t',pane,'#{@bonfire_key} #{pane_pid}'),'claude-'+sessionId+' '+pid);
  }
  assert.equal(tmux('list-panes','-a','-F','#{pane_id}').split('\n').length,2);
});

test('two private tmux clients can quit individually, ending only the last fire and keeping the session',async t=>{
  const server=privateServer(t,true);if(!server)return;
  const {tmux,attach,id,env,rows}=server;
  const count=()=>Number(tmux('display-message','-p','-t','bonfire','#{session_attached}'));
  const tags=()=>tmux('list-panes','-a','-F','#{@bonfire_key}').split('\n');
  const first=attach();
  await eventually(()=>count()===1);
  await eventually(()=>tmux('capture-pane','-p','-t',id).includes('Aurora'));
  assert.ok((await openSession(rows[0],{env})).ok);
  assert.ok((await closePanel({env})).ok);
  await new Promise(resolve=>setTimeout(resolve,1100));
  const second=attach();
  await eventually(()=>count()===2);
  second.stdin.write('send-keys -t '+id+' q\n');
  await eventually(()=>count()===1&&second.exitCode!==null);
  assert.equal(first.exitCode,null);
  assert.ok(tags().includes('fire'));
  first.stdin.write('send-keys -t '+id+' q\n');
  await eventually(()=>count()===0&&first.exitCode!==null&&!tags().includes('fire'));
  assert.deepEqual(tags(),[rows[0].key.replace(':','-')]);
});

test('a changed Claude registry identity invalidates an old draft before any paste or quick key',async t=>{
  const {home,rows,seed,panes,env,records}=fixture(t);
  const row=rows[1];
  seed([fire,{id:'%4',win:'@4',key:row.key.replace(':','-'),name:'prior',pid:process.pid}]);
  const card=await inspectSession(row,async()=>null,{env});
  fs.mkdirSync(path.join(home,'sessions'));
  fs.writeFileSync(path.join(home,'sessions',process.pid+'.json'),JSON.stringify({sessionId:'new-branch',pid:process.pid,kind:'cli'}));
  const entry={route:card.route,pane:card.pane};
  assert.equal((await sendSession(row,{...entry,text:'Do not send'},{env})).ok,false);
  assert.equal((await sendSession(row,{...entry,key:'Enter'},{env})).ok,false);
  assert.equal(panes()[1].key,'claude-new-branch');
  assert.ok(!records().some(r=>['load-buffer','paste-buffer','send-keys'].includes(r.cmd)));
});

test('starting either tool uses the selected folder and focuses the same pane after its first real ID arrives',async t=>{
  for(const tool of ['claude','codex']){
    const {home,env,cwd,panes,records}=fixture(t);
    env.BONFIRE_SPLIT_TEST_COMMAND='cat';
    env.BONFIRE_TEST_NEW_PID=String(process.pid);
    const result=await startSession(tool,cwd,{env});
    assert.ok(result.ok,result.note);
    const pane=panes()[1];
    assert.equal(pane.id,result.pane);
    assert.equal(pane.cwd,cwd);
    assert.equal(pane.win,fire.win);
    assert.ok(pane.key.startsWith(tool+'-new-'));
    assert.equal(records().find(e=>e.cmd==='select-pane').rest.at(-1),pane.id);
    assert.equal(records().find(e=>e.args).args[2],tool);
    assert.ok(!records().some(e=>e.lsof));
    const dir=path.join(home,'sessions');
    fs.mkdirSync(dir);
    if(tool==='claude')fs.writeFileSync(path.join(dir,process.pid+'.json'),JSON.stringify({pid:process.pid,kind:'cli',sessionId:'first'}));
    else fs.writeFileSync(path.join(dir,'first.jsonl'),JSON.stringify({type:'session_meta',timestamp:new Date(pane.started+10).toISOString(),payload:{id:'first',cwd}})+'\n');
    const card=await inspectSession({key:tool+':first',tool,name:'New',cwd},async()=>null,{env});
    assert.equal(card.route,'hosted');
    assert.equal(card.pane,pane.id);
    assert.equal(panes()[1].key,tool+'-first');
    assert.equal(records().filter(e=>e.cmd==='new-window').length,1);
    assert.ok(!(await startSession(tool,path.join(home,'missing'),{env})).ok);
  }
});

test('private socket starts the chosen tool substitute in the selected folder with keyboard focus',async t=>{
  const server=privateServer(t);if(!server)return;
  const {tmux,env,home,rows,id}=server;
  const cwd=rows[0].cwd;
  const result=await startSession('claude',cwd,{env});
  assert.ok(result.ok,result.note);
  await eventually(()=>fs.existsSync(path.join(home,'ready')));
  const target=result.pane;
  assert.equal(tmux('display-message','-p','-t',target,'#{pane_active}'),'1');
  assert.equal(fs.realpathSync(tmux('display-message','-p','-t',target,'#{pane_current_path}')),fs.realpathSync(cwd));
  assert.equal(tmux('list-panes','-t',id,'-F','#{pane_id}').split('\n').length,2);
  const pid=Number(tmux('display-message','-p','-t',target,'#{pane_pid}'));
  const dir=path.join(home,'sessions');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,pid+'.json'),JSON.stringify({pid,kind:'cli',sessionId:'first'}));
  assert.equal((await inspectSession({tool:'claude',key:'claude:first',cwd},async()=>null,{env})).pane,target);
  assert.equal(tmux('display-message','-p','-t',target,'#{@bonfire_key}'),'claude-first');
});

async function idleChild(t,ignore=false){
  const fixtureData=fixture(t);
  const {env,home,rows}=fixtureData;
  const child=spawn(process.execPath,['-e',
    'process.on("SIGTERM",()=>{'+(ignore?'':'setTimeout(()=>process.exit(0),220);')+'});process.stdout.write("ready");setInterval(()=>{},1000);'],
    {env,stdio:['ignore','pipe','pipe']});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const exit=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGKILL');await exit;
    }
  });
  await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('error',reject);});
  env.BONFIRE_TEST_MOVE_PID=String(child.pid);
  const row={...rows[1],pid:child.pid};
  const dir=path.join(home,'sessions');fs.mkdirSync(dir);
  const status=value=>fs.writeFileSync(path.join(dir,child.pid+'.json'),JSON.stringify({
    pid:child.pid,kind:'cli',sessionId:row.key.slice(7),status:value}));
  status('idle');
  return {...fixtureData,child,row,status};
}

test('move previews validate a supplied PID, idle status and process identity without acting',async t=>{
  const {env,run,child,row,status,records}=await idleChild(t);
  const preview=pid=>run('move','--tool','claude','--id',row.key.slice(7),'--dry-run','--confirm-pid',String(pid));
  const wrong=preview(child.pid+1);
  assert.equal(wrong.status,1);
  assert.match(JSON.parse(wrong.stdout).note,/confirm this move/);
  assert.equal((await moveSession(row,child.pid+1,{env,dryRun:true})).ok,false);
  status('busy');
  assert.equal(preview(child.pid).status,1);
  status('idle');
  const result=await moveSession(row,child.pid,{env,dryRun:true});
  assert.equal(result.ok,true);
  assert.equal(result.pid,child.pid);
  assert.ok(records().some(e=>e.args?.includes('--dry-run')&&e.args.includes('--confirm-pid')));
  env.BONFIRE_TEST_MOVE_PID=String(child.pid+1);
  assert.match(JSON.parse(preview(child.pid).stdout).note,/Nothing was closed/);
  assert.equal(child.exitCode,null);
  assert.ok(!records().some(e=>e.cmd));
});

test('Move here dry run has no side effect, busy or changed targets are refused, and resumption waits for exit',async t=>{
  const {env,run,child,row,status,records,panes}=await idleChild(t);
  const result=run('move','--tool','claude','--id',row.key.slice(7),'--dry-run');
  assert.equal(result.status,0);
  const dry=JSON.parse(result.stdout);
  assert.equal(dry.pid,child.pid);assert.equal(dry.run,'claude --resume '+row.key.slice(7));
  assert.equal(records().filter(e=>e.cmd).length,0);
  const inspect=()=>inspectSession(row,async()=>null,{env});
  assert.equal((await inspect()).movePid,child.pid);
  status('busy');
  assert.equal((await inspect()).movePid,undefined);
  assert.equal((await moveSession(row,child.pid,{env})).ok,false);
  status('idle');
  assert.equal((await moveSession(row,child.pid+1,{env})).ok,false);
  assert.equal(child.exitCode,null);
  assert.ok(!records().some(e=>e.cmd==='new-window'));
  const start=Date.now();
  const moved=await moveSession(row,child.pid,{env});
  assert.ok(moved.ok,moved.note);
  assert.ok(Date.now()-start>=200);
  assert.equal(child.exitCode,0);
  assert.equal(records().filter(e=>e.cmd==='new-window').length,1);
  assert.equal(panes()[1].key,row.key.replace(':','-'));
  assert.equal(panes()[1].win,fire.win);
});

test('Move here aborts after five seconds if the original dummy process stays alive',async t=>{
  const {env,child,row,records}=await idleChild(t,true);
  const start=Date.now();
  const result=await moveSession(row,child.pid,{env});
  assert.ok(!result.ok);
  assert.match(result.note,/did not exit/);
  assert.ok(Date.now()-start>=5000);
  assert.equal(child.exitCode,null);
  assert.ok(!records().some(e=>['new-window','join-pane','swap-pane'].includes(e.cmd)));
});
