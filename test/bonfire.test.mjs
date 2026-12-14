import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { usd, fireLevel, fireName, fireState, makeChange, prepareHistory, stateAt, replayFrame, replayRange } from '../usage.mjs';
import { demo } from '../demo.mjs';
import { Dashboard, chooseGraphics, blocks } from '../terminal.mjs';

test('prices cached input, output and long prompts',()=>{
  assert.equal(usd('gpt-6.3-astra',100000,100000,0,0,10000),1.24);
  assert.equal(usd('gpt-6.3-astra',200000,100000,0,0,10000),3.88);
  assert.equal(usd('unknown',2,0,0,0,0),null);
});

test('reader discovers a session, skips duplicate usage, follows appends, handles unknown models and updates window',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-fixture-'));
  const env={...process.env,HOME:home,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude')};
  const codex=path.join(env.CODEX_HOME,'sessions'), claude=path.join(env.CLAUDE_CONFIG_DIR,'projects');
  for(const dir of [codex,claude,path.join(home,'.bonfire')]) fs.mkdirSync(dir,{recursive:true});
  const now=Date.now(),timestamp=new Date(now-1000).toISOString();
  const line=o=>JSON.stringify(o)+'\n';
  const tokens=n=>({timestamp,type:'event_msg',payload:{type:'token_count',info:{
    total_token_usage:{total_tokens:n},last_token_usage:{input_tokens:1000,cached_input_tokens:500,output_tokens:100,total_tokens:1100}
  }}});
  const file=path.join(codex,'new.jsonl');
  fs.writeFileSync(file,[{type:'session_meta',payload:{id:'id1',cwd:'/tmp/fixture'}},{type:'turn_context',payload:{model:'gpt-6.3-astra'}},tokens(1100),tokens(1100)].map(line).join('')+'{"type":');
  fs.writeFileSync(path.join(env.CODEX_HOME,'session_index.jsonl'),line({id:'id1',thread_name:'Demo\x1b[2J case'}));
  fs.writeFileSync(path.join(claude,'usage.jsonl'),line({sessionId:'a',timestamp,message:{id:'msg',usage:{input_tokens:500},model:'new-unknown'}}));
  fs.writeFileSync(path.join(home,'.bonfire','feed.jsonl'),line({usd:2,label:'older',ts:new Date(now-3*3600000).toISOString()}));
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{bonfireReader:true}});
  t.after(async()=>{await worker.terminate();fs.rmSync(home,{recursive:true,force:true});});
  function waitFor(check) {
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('reader timeout')),7000);
      const next=s=>{if(check(s)){clearTimeout(timeout);worker.off('message',next);resolve(s);}};
      worker.on('message',next);
    });
  }
  const s=await waitFor(s=>s.reading===null);
  assert.equal(s.total,0.0082);
  assert.equal(s.nBurning,1);
  assert.equal(s.unpriced,1);
  assert.equal(s.tokens,1600);
  const codexRow=s.sessions.find(x=>x.tool==='codex');
  assert.equal(codexRow.charges.length,0);
  assert.equal(s.level,fireLevel(s.ratePerMin));
  assert.equal(s.sessions.find(x=>x.tool==='codex').name,'Demo[2J case');
  fs.appendFileSync(file,'"ignored"}\n'+line(tokens(2200)));
  const live=await waitFor(s=>s.tokens===2700);
  assert.equal(live.total,0.0164);
  assert.deepEqual(live.sessions.find(s=>s.tool==='codex').charges[0].pieces,[{cents:1,count:1}]);
  worker.postMessage(1);
  const wide=await waitFor(s=>s.index===1);
  assert.equal(wide.sessions.length,3);
  assert.equal(wide.total,2.0164);
  assert.ok(wide.sessions.find(x=>x.tool==='feed').level<1e-15);
  assert.ok(wide.sessions.every(s=>!s.charges.length));
  assert.ok(Math.abs(wide.level-live.level)<0.001);
});

test('modes, resize, focus and all windows produce correctly sized frames',()=>{
  assert.equal(chooseGraphics({TERM_PROGRAM:'ghostty'}),'kitty');
  assert.equal(chooseGraphics({TERM_PROGRAM:'Apple_Terminal'}),'256');
  assert.equal(chooseGraphics({TERM_PROGRAM:'ghostty',TMUX:'1'}),'ansi');
  const session={key:'codex:1',name:'Test',status:'active',model:'demo',spent:0.52,perMin:0.6,tokens:1455,level:0.4,burning:true,fresh:0.2,tool:'codex'};
  const ui=new Dashboard({mode:'ansi'});
  for(const [width,height] of [[48,15],[80,24],[132,42],[220,55]]) {
    for(const index of [0,1,2]) {
      ui.receive({sessions:[session],index,reading:null,ratePerMin:0.6,tokens:1455,nBurning:1,level:0.4,total:0.52});
      ui.select(session.key);
      for(const kind of [null,'sessions','help']) {
        ui.panel=kind;
        const {rows,w,h,pixels,text,panel}=ui.draw(width,height,0.07);
        assert.equal(rows,height);
        assert.equal(pixels.length,w*h);
        assert.equal(panel?.kind??null,kind);
        for(const s of blocks(pixels,w,h,false,text,panel)) assert.equal(unstyle(s).length,width);
      }
    }
  }
});

const event=(t,usd,key='a')=>({t,usd,key,name:'Source '+key});
test('six sample rates and all tier boundaries',()=>{
  const levels=[[0.22,0.14],[0.75,0.32],[1.70,0.50],[3.30,0.66],[6,0.81],[9,0.92]];
  for(const [flow,wanted] of levels) {
    const f=fireState(flow*1.25,flow*10);
    assert.equal(+f.level.toFixed(2),wanted);
    assert.equal(f.flameHeight,flow===0.22?0:f.level**1.6);
  }
  for(const [threshold,name] of [[0,'cold ashes'],[0.02,'ember'],[0.15,'small fire'],
    [0.4,'campfire'],[0.7,'bonfire'],[0.9,'inferno']]) assert.equal(fireName(threshold),name);
  assert.equal(fireLevel(12),1);
  assert.equal(fireLevel(1000),1);
});

test('75 second heat, 600 second coals and 120 second activity are independent of the counter',()=>{
  const h=prepareHistory([event(-7200000,100),event(-1000,0.1,'b'),event(0,0.175),
    {...event(0,0,'u'),tokens:1e9,unpriced:true},event(120001,15)]);
  const f=stateAt(h,0);
  assert.equal(f.fire,'ember');
  assert.equal(f.flameHeight,0);
  assert.equal(f.nBurning,2);
  assert.equal(+f.ratePerMin.toFixed(2),0.22);
  assert.equal(stateAt(h,0,1).level,f.level);
  assert.equal(stateAt(h,0,2).coalHeat,f.coalHeat);
  assert.ok(stateAt(h,0,2).total>100);
  const later=stateAt(h,75000);
  assert.ok(Math.abs(later.heat-f.heat/Math.E)<1e-10);
  assert.ok(Math.abs(later.coalHeat-f.coalHeat*Math.exp(-75/600))<1e-10);
  assert.equal(stateAt(h,119999).nBurning,1);
  assert.equal(stateAt(h,120000).nBurning,0);
  assert.equal(stateAt(h,120000).sessions.length,3);
  assert.equal(stateAt(h,120001).fire,'inferno');
  const cooling=prepareHistory([event(0,1)]);
  assert.ok(stateAt(cooling,0).flameHeight>0);
  assert.equal(stateAt(cooling,120000).flameHeight,0);
  assert.equal(stateAt(cooling,600000).coalHeat,1/Math.E);
  assert.ok(stateAt(cooling,1200000).coalLevel<stateAt(cooling,600000).coalLevel);
});

test('exact greedy change for small to very large charges, with at most 12 sprites',()=>{
  for(const [amount,expected] of [
    [0.12,[10,1,1]],[0.29,[25,1,1,1,1]],[3.19,[100,100,100,10,5,1,1,1,1]],
    [15.20,[1000,500,10,10]],[0.22,[10,10,1,1]],[0.001,[]],
  ]) assert.deepEqual(makeChange(amount).pieces,expected.map(cents=>({cents,count:1})));
  for(const cents of [499,999,1499,1520,99999]) {
    const change=makeChange(cents/100);
    assert.ok(change.pieces.length<=12);
    assert.ok(change.pieces.every(p=>p.cents<=1000));
    assert.equal(change.pieces.reduce((sum,p)=>sum+p.cents*p.count,0),cents);
  }
  // The mix of charges determines piece counts at the same flow.
  const batch=[.06,.06,.05,.05].flatMap(n=>makeChange(n).pieces);
  assert.ok(batch.every(p=>p.cents<100));
  assert.equal(batch.length,6);
  const fast=[...Array(27).fill(.12),5,1,.25].flatMap(n=>makeChange(n).pieces);
  assert.equal(fast.length,84);
  assert.equal(fast.filter(p=>p.cents>=100).length,2);
});

test('sub-cent carry is isolated per session, preserved before replay and independent of input order',()=>{
  const records=Object.freeze([event(20,.004,'b'),event(10,.006),event(30,.004),event(40,.006,'b')].map(Object.freeze));
  const h=prepareHistory(records);
  assert.deepEqual(h.map(e=>e.pieces.length),[0,0,1,1]);
  const a=stateAt(h,30,0,{after:20});
  assert.deepEqual(a,stateAt(h,30,0,{after:20}));
  assert.equal(a.sessions[0].charges[0].pieces[0].cents,1);
  assert.ok(stateAt(h,30,2,{after:30}).sessions.every(s=>!s.charges.length));
});

test('busiest rolling hour spans clock boundaries, respects 7 days and includes each charge exactly once',()=>{
  const H=3600000, until=200*H;
  const h=prepareHistory([event(1,999),event(100*H,1),event(100*H+59*60000,7),
    event(101*H+4000,10),event(101*H+4000,2,'b'),event(101*H+59*60000,3),event(until,100)]);
  const r=replayRange(h,until,{busiest:true});
  assert.equal(r.total,19);
  assert.equal(r.start,100*H+59*60000);
  assert.equal(r.end-r.start,H);
  assert.equal(r.speed,30);
  const a=replayFrame(h,r,0,0,r.start-1);
  assert.equal(a.sessions[0].fresh,7);
  assert.equal(a.sessions[0].spent,8);
  const b=replayFrame(h,r,3000,1,a.replay.now);
  assert.equal(b.sessions.flatMap(s=>s.charges).length,2);
  assert.equal(b.replay.now,r.start+90000);
  const c=replayFrame(h,r,120000,0,b.replay.now);
  assert.equal(c.replay.done,true);
  assert.equal(c.total,19);
  assert.equal(c.sessions.flatMap(s=>s.charges).length,0);
  assert.equal(replayRange(h,until,{from:199*H,speed:2}).speed,2);
  assert.equal(replayRange(h,until).start,until-H);
  assert.throws(()=>replayRange(h,until,{from:0}));
});

const unstyle=line=>line.replace(/\x1b\[[0-9;]*m/g,'');
test('only spend in the last 120 seconds creates a lantern, and each throw keeps its own source',()=>{
  const h=prepareHistory([...Array.from({length:17},(_,i)=>event(-200000,.01,'s'+i)),
    event(0,.12,'s12'),event(25,.10,'s3'),{...event(30,0,'unpriced'),tokens:8000,unpriced:true}]);
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(stateAt(h,0,0,{after:-1}));
  ui.receive(stateAt(h,30,0,{after:0}));
  const view=ui.draw(116,36,.05);
  assert.equal(view.panel,null);
  assert.equal(view.rows,36);
  assert.equal(ui.scene.streams.size,2);
  assert.deepEqual(view.lanes.map(l=>l.key),['s12','s3']);
  assert.deepEqual([...new Set(ui.hits.filter(hit=>hit.action==='open' && hit.position==null).map(h=>h.key))],['s12','s3']);
  assert.equal(ui.scene.heat.some(x=>x>0),false);
  assert.deepEqual(ui.scene.items.map(p=>p.cents),[10,1,1,10]);
  assert.deepEqual(ui.scene.items.map(p=>p.key),['s12','s12','s12','s3']);
  for(const piece of ui.scene.items) {
    const source=view.lanes.find(l=>l.key===piece.key);
    assert.equal(piece.x,source.x);
    assert.equal(piece.tint,source.tint);
  }
  ui.draw(116,36,.05);
  assert.equal(ui.scene.items.length,4);
  ui.receive({...stateAt(h,118000),replay:{now:118000,speed:30}});
  const fading=ui.draw(116,36,.1);
  assert.ok(fading.lanes.every(l=>l.alpha>0 && l.alpha<1));
  ui.receive(stateAt(h,120000));
  assert.deepEqual(ui.draw(116,36,.1).lanes.map(l=>l.key),['s3']);
  ui.receive(stateAt(h,120025));
  const empty=ui.draw(116,36,.1);
  assert.equal(ui.scene.items.length,0);
  assert.equal(ui.scene.streams.size,0);
  assert.equal(empty.labels.length,0);
  ui.select('s3');
  assert.equal(ui.draw(116,36,.1).lanes.length,0);
});

test('four highest rates get evenly spaced lanterns, with extra throws at the +N marker',()=>{
  const h=prepareHistory([.01,.9,.02,.6,.1,.4,.2].map((usd,i)=>event(0,usd,String(i))));
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(stateAt(h,0,0,{after:-1}));
  const f=ui.draw(116,36,.05);
  assert.deepEqual(f.lanes.map(l=>l.key),['1','3','5','6']);
  assert.equal(ui.scene.streams.size,4);
  assert.ok(f.labels.some(tag=>tag.text==='+3'));
  const gaps=f.lanes.slice(1).map((s,i)=>s.x-f.lanes[i].x);
  assert.ok(Math.max(...gaps)-Math.min(...gaps)<=1/116+1e-8);
  assert.equal(new Set(ui.scene.items.map(p=>p.key)).size,7);
  for(const lane of f.overflow) assert.equal(ui.scene.items.find(p=>p.key===lane.key).x,lane.x);
  for(const [width,height] of [[48,15],[80,24],[220,55]]) {
    const resized=ui.draw(width,height,.05);
    const rates=resized.labels.filter(tag=>tag.text.includes('$'));
    assert.equal(rates.length,4);
    assert.ok(rates.every(tag=>/\/m(in)?$/.test(tag.text)));
    assert.ok(resized.labels.every(tag=>Math.round(tag.x*resized.w/width)+6*tag.text.length<=resized.w));
  }
  ui.select('0');
  assert.deepEqual(ui.draw(116,36,.05).lanes.map(l=>l.key),['0']);
});

test('edge-to-edge scene, centered total, matching lantern labels and optional overlays',()=>{
  for(const mode of ['kitty','ansi','256']) {
    const ui=new Dashboard({mode,demo:true});
    const state=demo(0,0);
    ui.receive(state);
    const f=ui.draw(116,36,.1);
    assert.equal(f.panel,null);
    assert.equal(f.rows,36);
    assert.equal(f.counter,'$40.35');
    assert.equal(f.lanes.length,2);
    assert.equal(ui.state.sessions.length,8);
    assert.equal(ui.hits.filter(h=>h.position!=null).length,0);
    assert.equal(f.h,mode==='kitty'?396:72);
    const original=Buffer.from(f.pixels.buffer).toString('base64');
    const lines=frame=>blocks(frame.pixels,frame.w,frame.h,mode==='256',frame.text,frame.panel).map(unstyle);
    if(mode!=='kitty') {
      const scene=lines(f);
      assert.ok(scene.some(line=>line.includes('01 Aurora renderer')));
      assert.ok(scene.every(line=>line.length===116));
      assert.equal(scene.filter(line=>line.includes('$40.35')).length,1);
      assert.doesNotMatch(scene.join(' '),/BONFIRE|ACTIVITY|EST. COST|select|help|quit/i);
    }
    ui.togglePanel('sessions');
    const table=ui.draw(116,36,0);
    assert.equal(table.panel.kind,'sessions');
    assert.equal(table.rows,f.rows);
    assert.equal(table.w,f.w);
    assert.equal(table.h,f.h);
    const entries=table.panel.lines;
    assert.ok(entries.some(row=>row.text.includes('+2 more')));
    assert.equal(ui.hits.filter(h=>h.position!=null).map(h=>h.key).filter((k,i,a)=>a.indexOf(k)===i).length,6);
    if(mode!=='kitty') assert.match(lines(table).join(' '),/ACTIVITY +EST. COST/);
    else assert.ok(Buffer.from(table.pixels.buffer).toString('base64')!==original);
    for(const l of f.lanes){
      assert.ok(l.name.length<=22);
      assert.ok(f.labels.some(tag=>tag.text===l.number+' '+l.name && tag.tint===l.tint));
      assert.ok(f.labels.some(tag=>tag.text===l.rate && tag.tint===l.tint));
      const entry=entries.find(row=>row.key===l.key);
      assert.ok(entry.text.includes(l.number+' '+ui.state.sessions.find(s=>s.key===l.key).name));
      assert.equal(entry.tint,l.tint);
    }
    for(let j=0;j<7;j++) ui.move(1);
    const last=ui.draw(116,36,.1);
    assert.ok(last.panel.lines.some(s=>s.text.includes('Search ranking')));
    ui.select(ui.current.key);
    const solo=ui.draw(116,36,.1);
    assert.ok(solo.panel.lines.some(s=>s.text.includes('tokens')));
    assert.equal(solo.lanes.length,0);
    assert.equal(solo.counter,f.counter);
    ui.togglePanel('sessions');
    assert.equal(ui.draw(116,36,.1).panel,null);
    ui.togglePanel('help');
    const help=ui.draw(116,36,.1);
    assert.equal(help.panel.kind,'help');
    assert.ok(help.panel.lines.some(row=>row.text.includes('Enter')));
    assert.ok(!help.panel.lines.some(row=>row.text.includes('Search ranking')));
    ui.togglePanel('help');
    assert.equal(ui.draw(116,36,.1).panel,null);
  }
});

test('session selection and window changes work without opening either menu',()=>{
  const ui=new Dashboard({mode:'kitty',demo:true});
  ui.receive(demo(0,0));
  ui.move(1);
  ui.select(ui.current.key);
  assert.equal(ui.focus,'demo:1');
  for(const i of [1,2,0]) {
    const state=demo(i,0);
    ui.receive(state);
    const f=ui.draw(116,36,.1);
    assert.equal(ui.panel,null);
    assert.equal(f.lanes.length,1);
    assert.equal(f.lanes[0].key,ui.focus);
    assert.equal(f.counter,'$'+state.total.toFixed(2));
    assert.equal(ui.scene.index,i);
  }
  ui.select(ui.current.key);
  assert.equal(ui.draw(116,36,.1).lanes.length,2);
});

test('a hot fire dies back to glowing coals with two sessions still active',()=>{
  const ui=new Dashboard({mode:'ansi'});
  ui.receive(demo(0,0));
  for(let i=0;i<30;i++) ui.draw(80,24,.1);
  assert.ok(ui.scene.heat.some(x=>x>0));
  ui.receive(stateAt(prepareHistory([event(0,.12),event(0,.155,'b')]),0,2));
  for(let i=0;i<30;i++) ui.draw(80,24,.1);
  assert.ok(ui.scene.level>0 && ui.scene.level<.15);
  assert.ok(ui.scene.coalLevel>0);
  assert.equal(ui.scene.streams.size,2);
  assert.equal(ui.scene.heat.some(x=>x>0),false);
  assert.equal(ui.scene.items.length,0);
});

test('replay worker scans only local logs and deduplicates forked Claude responses',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-replay-'));
  const env={...process.env,HOME:home,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude')};
  const dir=path.join(env.CLAUDE_CONFIG_DIR,'projects');
  fs.mkdirSync(dir,{recursive:true});
  const from=Date.now()-100000;
  const log=(sessionId,t,id,output_tokens)=>JSON.stringify({
    sessionId,timestamp:new Date(t).toISOString(),message:{id,model:'claude-opus-5-5',usage:{output_tokens}}
  })+'\n';
  fs.writeFileSync(path.join(dir,'original.jsonl'),log('original',from-1000,'prev',300)+log('original',from,'repeated',6000));
  await new Promise(resolve=>setTimeout(resolve,30));
  fs.writeFileSync(path.join(dir,'fork.jsonl'),log('fork',from,'repeated',6000)+log('fork',from+50000,'new',14500));
  const worker=new Worker(new URL('../usage.mjs',import.meta.url),{env,workerData:{
    bonfireReader:true,index:0,replay:{from,speed:1000}
  }});
  t.after(async()=>{await worker.terminate();fs.rmSync(home,{recursive:true,force:true});});
  const frames=[];
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('replay timeout')),5000);
    worker.on('error',reject);
    worker.on('message',frame=>{
      if(!frame.replay)return;
      frames.push(frame);
      if(frame.replay.done){clearTimeout(timeout);resolve();}
    });
  });
  const charges=frames.flatMap(f=>f.sessions.flatMap(s=>s.charges.map(c=>[s.key,c.usd])));
  assert.deepEqual(charges,[['claude:original',.12],['claude:fork',.29]]);
  assert.equal(frames[0].replay.now,from);
  assert.ok(Math.abs(frames.at(-1).total-.416)<1e-8);
  assert.ok(Math.abs(frames.at(-1).replay.total-.41)<1e-8);
});
