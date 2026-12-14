import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {TerminalStream,dimensions,adjustedArea,completeGrid} from '../hd.mjs';
import {Dashboard,chooseGraphics,paneStatus,streamFrame} from '../terminal.mjs';
import {prepareHistory,stateAt} from '../usage.mjs';

test('a failed kitty file query never starts a renderer',()=>{
  let failed=0,request;
  const hd=new TerminalStream({write:v=>request=v},{fallback:()=>failed++},
    {env:{},exe:'fake',spawn:()=>assert.fail('unexpected child')});
  hd.start();
  assert.match(request,/16t\x1b\[14t\x1b_Ga=q,f=100,t=t,i=\d+;/);
  hd.answer(hd.id+1,true);
  assert.equal(failed,0);
  hd.answer(hd.id,false);
  assert.equal(failed,1);
  assert.ok(hd.closed);
});

test('CDP pipe delivers newest PNG after foregrounding only the headless target, with bounded output',async t=>{
  const methods=[],files=[],output={columns:155,rows:45,write(){}};
  const child=new EventEmitter();
  child.stdio=[null,null,null,new PassThrough(),new PassThrough()];
  const send=m=>{
    const text=JSON.stringify(m)+'\0';
    child.stdio[4].write(text.slice(0,7));
    child.stdio[4].write(text.slice(7));
  };
  const results={
    'Target.createTarget':{targetId:'page'},'Target.attachToTarget':{sessionId:'tab'},
    'Page.getFrameTree':{frameTree:{frame:{id:'root'}}},'Runtime.evaluate':{result:{value:true}}
  };
  child.stdio[3].on('data',data=>{
    const m=JSON.parse(data.toString().slice(0,-1));
    methods.push(m);
    queueMicrotask(()=>send({id:m.id,result:results[m.method]||{}}));
  });
  let ready=false,failed=0,args;
  const hd=new TerminalStream(output,{ready(){ready=true;},fallback(){failed++;},
    draw(filename,grid){
      const file=Buffer.from(filename,'base64').toString();
      files.push({file,grid,payload:fs.readFileSync(file,'utf8'),mode:fs.statSync(file).mode&0o777});
      fs.unlinkSync(file);
    }},{env:{},exe:'fake',spawn:(_,a)=>{args=a;return child;}});
  t.after(()=>hd.close());
  hd.start();hd.size(3008,1734);hd.answer(hd.id,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(failed,0);assert.ok(ready);
  assert.equal(hd.area,1450000);
  assert.ok(args.includes('--headless=new')&&args.includes('--remote-debugging-pipe'));
  const names=methods.map(m=>m.method);
  assert.ok(names.indexOf('Page.bringToFront')>0);
  assert.ok(names.indexOf('Page.bringToFront')<names.indexOf('Page.startScreencast'));
  assert.equal(methods.at(-1).params.format,'png');
  const doc=methods.find(m=>m.method==='Page.setDocumentContent');
  assert.match(doc.params.html,/<script>globalThis.bonfireTerminal=true;/);
  const push=s=>send({sessionId:'tab',method:'Page.screencastFrame',params:{sessionId:32,data:Buffer.from(s).toString('base64')}});
  push('stale');push('latest');hd.flush(50);
  assert.equal(files[0].payload,'latest');assert.equal(files[0].mode,0o600);
  assert.match(path.basename(files[0].file),/tty-graphics-protocol/);
  output.writableNeedDrain=true;push('queued');hd.flush(99);
  output.writableNeedDrain=false;push('replacement');hd.flush(100);
  assert.deepEqual(files.map(f=>f.payload),['latest','replacement']);
  const initial=files.length;
  for(let time=101;time<=1100;time+=8){push('test');hd.flush(time);}
  assert.ok(files.length-initial>=20&&files.length-initial<=24);
  assert.equal(methods.filter(m=>m.method==='Page.screencastFrameAck').length,129);
  Object.assign(output,{columns:100,rows:38});
  hd.size(0,0);hd.cellSize(18,36);hd.size(1810,1360);
  push('resized');hd.flush(1200);
  assert.deepEqual(files.at(-1).grid,{columns:100,rows:37,width:1800,height:1332});
  assert.equal(hd.width,900);assert.equal(hd.height,666);
  child.emit('exit',1);
  assert.ok(hd.closed);assert.equal(failed,1);
});
test('stream pacing waits for a slow terminal, clears skipped frames and times out only after a continuous 10 s stall',t=>{
  const files=[];
  let failures=0;
  const hd=new TerminalStream({columns:100,rows:38},{
    draw:encoded=>files.push(Buffer.from(encoded,'base64').toString()),
    fallback:()=>failures++,
  },{env:{},exe:'fake',spawn:assert.fail});
  hd.root=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-pace-'));
  t.after(()=>hd.close());
  const send=ms=>{
    hd.png=Buffer.from('frame '+ms).toString('base64');
    hd.flush(ms);
  };

  // With frame 1 still unread five sends later, no more files should pile up.
  for(let ms=100;ms<=9700;ms+=100)send(ms);
  assert.equal(files.length,6);
  assert.equal(fs.readdirSync(hd.root).length,6);
  assert.equal(failures,0);

  // Reading just the newest file unblocks the pending frame and discards skipped ones.
  fs.unlinkSync(files[5]);
  hd.flush(9800);
  assert.equal(files.length,7);
  assert.equal(fs.readFileSync(files[6],'utf8'),'frame 9700');
  assert.ok(files.slice(0,6).every(file=>!fs.existsSync(file)));

  // A second stall starts at 10400 ms and gets a fresh ten-second grace period.
  for(let ms=9900;ms<=20300;ms+=100)send(ms);
  assert.equal(files.length,12);
  assert.equal(failures,0);
  send(20500);
  assert.equal(failures,1);
  assert.ok(hd.closed);
});

test('stream starts at screen points and targets 1,280 KiB within the area cap',()=>{
  const target=1280*1024,max=1450000;
  assert.deepEqual(dimensions(167,48,3008,1734),{width:1504,height:867});
  const big=dimensions(240,72,5120,2880);
  assert.ok(Math.abs(big.width*big.height-max)<2000);
  assert.ok(Math.abs(big.width/big.height-16/9)<.003);
  for(const bpp of [.46,1.1,1.74]){
    let area=max;
    for(let i=0;i<8;i++)area=adjustedArea(area,area*bpp);
    if(max*bpp<target*.78) assert.equal(area,max);
    else assert.ok(Math.abs(area*bpp/target-1)<.23);
    assert.equal(area,adjustedArea(area,target));
  }
});

test('streamed frames use the same lanterns, counter, keyboard focus and panels without pixel rendering',()=>{
  const history=prepareHistory(Array.from({length:8},(_,i)=>({
    t:i<5?0:-150000,usd:(i+1)*.12,key:'session-'+i,name:'Session '+i,tool:'codex'
  })));
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(stateAt(history,0,0,{after:-1}));
  const shot=()=>ui.draw(157,45,.04,true);
  const f=shot();
  assert.equal(f.lanes.length,4);assert.equal(f.overflow.length,1);
  assert.equal(f.sessions.filter(s=>s.overflow).length,1);
  assert.equal(f.sessions.flatMap(s=>s.charges).length,5);
  assert.equal(f.panel,null);
  assert.ok(!f.pixels);
  assert.equal(shot().sessions.flatMap(s=>s.charges).length,0);
  ui.move(1);ui.select(ui.current.key);
  const focused=shot();
  assert.equal(focused.counter,f.counter);assert.equal(focused.sessions.length,1);
  assert.equal(focused.sessions[0].key,ui.focus);
  ui.togglePanel('sessions');assert.equal(shot().panel.kind,'sessions');
  ui.togglePanel('help');assert.equal(shot().panel.kind,'help');
  ui.togglePanel('help');assert.equal(shot().panel,null);
  ui.receive(stateAt(history,120000));
  assert.equal(shot().sessions.length,0);
});

test('optional stream diagnostics use browser process deltas and count only delivered frames',async()=>{
  const stream=new TerminalStream({}, {}, {exe:'fake',measure:true});
  let value=1;
  stream.pipe={async send(method,params,session){
    assert.equal(method,'SystemInfo.getProcessInfo');assert.equal(session,null);
    return {processInfo:[{id:123,cpuTime:value},{id:value===1?42:43,cpuTime:50}]};
  }};
  await stream.measureCPU();
  value=1.6;
  await stream.measureCPU();
  Object.assign(stream,{cpuStart:0,cpuEnd:2000,firstFrame:0,sent:45,totalBytes:45*1280*1024,width:1270,height:730});
  assert.match(stream.report(2000),/22.0 fps · 1280 KiB\/frame · 1270×730 · 0.30 browser CPU cores/);
  stream.measure=false;
  assert.equal(stream.report(2000),'');
});

test('closing during startup releases the probe, child, timers and pipe without starting a stream',async t=>{
  const child=new EventEmitter();
  child.stdio=[null,null,null,new PassThrough(),new PassThrough()];
  Object.assign(child,{pid:10,exitCode:null,signalCode:null});
  let stopped=0;
  child.kill=signal=>{
    child.signalCode=signal;stopped++;
    child.emit('exit',null,signal);
  };
  const stream=new TerminalStream({write(){}},{ready:()=>assert.fail('unexpected startup'),fallback:()=>assert.fail('unexpected fallback')},
    {env:{},exe:'mock',spawn:()=>child});
  t.after(()=>stream.close());
  stream.start();stream.answer(stream.id,true);
  assert.ok(stream.pipe.waiting.size);
  stream.close();stream.close();
  for(let i=0;fs.existsSync(stream.root)&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(stopped,1);
  assert.equal(fs.existsSync(stream.root),false);
  assert.equal(stream.pipe.waiting.size,0);
  assert.ok(stream.pipe.write.writableEnded);
  assert.equal(stream.live,false);
});

test('stream placement uses complete cells across resizes and Retina scale',()=>{
  const output={columns:100,rows:38};
  assert.deepEqual(completeGrid(output,905,680,9,18),{columns:100,rows:37,width:900,height:666});
  assert.deepEqual(completeGrid(output,1810,1360,18,36),{columns:100,rows:37,width:1800,height:1332});
  assert.deepEqual(completeGrid(output,910,691,9,18),{columns:100,rows:38,width:900,height:684});
  assert.deepEqual(completeGrid(output,905,680),{columns:100,rows:38,width:900,height:646});
  assert.deepEqual(completeGrid(output,0,0,9,18),{columns:100,rows:38,width:900,height:684});
  assert.deepEqual(completeGrid(output),{columns:100,rows:38,width:0,height:0});
});

test('window buttons match terminal mouse cells, including with four lanterns and overflow',()=>{
  const history=prepareHistory(Array.from({length:6},(_,i)=>({
    t:0,key:String(i),name:'Inventory platform integration '+i,usd:.12
  })));
  for(const [cols,rows] of [[100,38],[157,45],[210,45],[48,15]]){
    for(const [mode,stream] of [['kitty',true],['kitty',false],['ansi',false]]){
      const ui=new Dashboard({mode});
      ui.receive(stateAt(history,0,1));
      const frame=ui.draw(cols,rows,.05,stream);
      const {buttons,y,width,height}=frame.switcher;
      assert.deepEqual(buttons.map(b=>b.label),['1h','6h','24h']);
      assert.equal(frame.panel,null);
      if(stream){
        assert.equal(frame.index,1);
        assert.equal(frame.overflow.length,2);
        assert.ok(frame.lanes.every(l=>l.x+l.labelWidth<=buttons[0].x));
        assert.ok(frame.overflow[0].x<buttons[0].x);
      }
      for(const [index,button] of buttons.entries()){
        for(let r=0;r<Math.round(height*rows);r++)for(let c=0;c<Math.round(width*cols);c++){
          const selected=[];
          ui.click(Math.round(button.x*cols)+1+c,Math.round(y*rows)+1+r,i=>selected.push(i));
          assert.deepEqual(selected,[index]);
          assert.ok(!ui.focus);
        }
      }
    }
  }
});

test('two active session labels leave the window switch clear on the smallest grids',()=>{
  const history=prepareHistory(['one','two'].map(key=>({key,name:'Inventory platform '+key,t:0,usd:.12})));
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(stateAt(history,0,0));
  for(let cols=48;cols<=110;cols++){
    const {lanes,switcher}=ui.draw(cols,Math.floor(cols/3),.05,true);
    assert.equal(lanes.length,2);
    assert.ok(lanes[1].x+lanes[1].labelWidth<switcher.buttons[0].x);
  }
});

test('a pane frame saves and restores the outer cursor and escapes both kitty commands once',()=>{
  assert.equal(chooseGraphics({TMUX:'test',BONFIRE_PANE:'1'}),'kitty');
  const first=paneStatus('0,0,0\n',false);
  assert.deepEqual(first,{origin:[1,1],watched:false,detached:false});
  const active=paneStatus('2,5,1',first.watched);
  assert.deepEqual(active,{origin:[3,6],watched:true,detached:false});
  assert.equal(paneStatus('',true),null);
  assert.ok(paneStatus('0,0,0',active.watched).detached);
  const grid={columns:58,rows:35};
  const frame=streamFrame('YWJj',grid,32,31,active.origin);
  assert.equal(frame,
    '\x1bPtmux;\x1b\x1b7\x1b\x1b[3;6H'+
    '\x1b\x1b_Ga=T,t=t,f=100,c=58,r=35,i=32,p=1,C=1,z=-1073741825,q=2;YWJj\x1b\x1b\\'+
    '\x1b\x1b_Ga=d,d=I,i=31,q=2;\x1b\x1b\\\x1b\x1b8\x1b\\');
  const full=streamFrame('YWJj',{columns:117,rows:35},31,0,first.origin);
  assert.ok(full.includes('[1;1H')&&full.includes('c=117,r=35')&&!full.includes('a=d'));
  assert.ok(!streamFrame('YWJj',grid,32,31,null).includes('Ptmux;'));
});

test('pane mode skips the file probe, refits to whole cells when docking, and logs failures',async t=>{
  const output={columns:117,rows:35,write:()=>assert.fail('probe sent inside tmux')};
  const env={BONFIRE_PANE:'1',BONFIRE_CELL:'18x36'};
  const methods=[];
  let launches=0,failed=0;
  const hd=new TerminalStream(output,{fallback(){failed++;}},
    {env,exe:'mock',spawn:()=>assert.fail('must not spawn a renderer')});
  t.after(()=>hd.close());
  hd.launch=async()=>{
    launches++;
    hd.pipe={send:async(method,params)=>methods.push({method,params}),close(){}};
    hd.live=true;
    await hd.fit();
  };
  hd.start();
  assert.equal(launches,1);
  assert.deepEqual(hd.grid,{columns:117,rows:35,width:2106,height:1260});
  assert.equal(hd.width,1053);
  hd.png='stale';
  output.columns=58;
  hd.paneResized();
  assert.equal(hd.png,null);
  assert.equal(hd.width,522);
  assert.equal(hd.height,630);
  output.columns=117;
  hd.paneResized();
  assert.deepEqual(methods.map(m=>m.params.width),[1053,522,1053]);
  const log=path.join(path.dirname(hd.root),path.basename(hd.root)+'.log');
  t.after(()=>fs.rmSync(log,{force:true}));
  env.BONFIRE_LOG=log;
  hd.fail(new Error('test failure'));
  hd.fail('second failure');
  assert.equal(failed,1);
  assert.match(fs.readFileSync(log,'utf8'),/0 frames: test failure\n$/);
});
