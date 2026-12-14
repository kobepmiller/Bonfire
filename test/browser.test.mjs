import {Dashboard} from '../terminal.mjs';
import {demo} from '../demo.mjs';
import {webPage} from '../display.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {fireState,makeChange} from '../usage.mjs';

const load = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
function simulate(html,offline,stream=false,transport={}){
  let now=0,reader,draws=0;
  const instances={};
  class El {
    constructor(){this.style={};this.children=[];this.classList={add(){},remove(){}};this.value='0.22';}
    set innerHTML(v){this.children=[new El(),new El(),new El()];}
    append(x){this.children.push(x);}
    animate(frames){this.motion=frames;}
    getAnimations(){return [{cancel:()=>{this.motion=null;}}];}
    get lastElementChild(){return {remove:()=>this.children.pop()};}
    replaceChildren(...x){this.children=x;}
    getBoundingClientRect(){return {left:170,width:180,bottom:132};}
    getContext(kind){
      if(kind==='webgl2')return gl;
      const el=this;
      return new Proxy({
        createLinearGradient:()=>({addColorStop(){}}),
        clearRect(){el.paint=[];},
        fillText(text,x,y,maxWidth){
          if(el.paint)el.paint.push({text,x,y,maxWidth,px:parseFloat(this.font.match(/[\d.]+px/)[0]),color:this.fillStyle});
        }
      },{get(obj,k){return obj[k]||(()=>{});}});
    }
  }
  const gl=new Proxy({getProgramParameter:(_,p)=>p==='ACTIVE_UNIFORMS'?0:1,getShaderParameter:()=>true,
    drawArrays:()=>draws++,getExtension:()=>null},{get(obj,k){return obj[k] || (k===k.toUpperCase()?k:()=>({}));}});
  const get=id=>instances[id]??=new El();
  const context=vm.createContext({console,...transport,bonfireTerminal:stream,performance:{now:()=>now},location:{search:'?t=test'},URLSearchParams,
    setInterval(fn){reader=fn;},addEventListener(){},requestAnimationFrame(){},
    EventSource:class {constructor(){reader=this;}},innerWidth:1160,innerHeight:780,devicePixelRatio:1,
    document:{body:{},getElementById:get,createElement:()=>new El(),querySelector:s=>get(s.slice(1))}});
  vm.runInContext(html.split('<script>')[1].split('</script>')[0],context);
  const frame=vm.runInContext('()=>{frame();return {level,height,coalLevel,cold,emberLick,surge,flare,pulse,fade,rollTo,anchors,cents:bills.reduce((n,b)=>n+b.cents*b.count,0),items:bills.map(b=>[b.key,b.cents,b.coin,b.born])}}',context);
  return {get,
    resize(w,h){context.innerWidth=w;context.innerHeight=h;},
    get draws(){return draws;},
    get composes(){return !!reader;},
    launch(){
      const info=vm.runInContext(`({
        size:billData[8],
        paths:bills.map(b=>({life:b.life,start:b.from[1],early:position(b,.12)[1]}))
      })`,context);
      return JSON.parse(JSON.stringify(info));
    },
    tick(ms=65){now+=ms;return JSON.parse(JSON.stringify(frame()));},
    send(data){if(stream)context.setBonfireState(data);else if(offline) reader();else reader.onmessage({data:JSON.stringify(data)});}
  };
}
function sample(amount,rate=0.22){
  const sessions=Array.from({length:16},(_,i)=>({
    key:String(i),name:'Source '+i,tool:'codex',spent:0.20,charges:[],status:'paused',burning:false
  }));
  const source=sessions[13];
  source.burning=true;
  source.status='$'+rate+'/min';
  if(amount) source.charges=[{usd:amount,pieces:makeChange(amount).pieces}];
  return {...fireState(rate*1.25,rate*10),sessions,windows:['1h','6h','24h'],window:'1h',
      nBurning:1,reading:null,total:25.20};
}

test('browser collapses quiet sessions and emits change once from the matching active card',()=>{
  const ui=simulate(webPage(),false);
  ui.send(sample(.12));
  ui.send(sample(.1));
  const chips=ui.get('sessions').children;
  assert.equal(chips.length,1);
  assert.equal(chips[0].className,'chip burning');
  assert.equal(chips[0].sourceKey,'13');
  assert.equal(ui.get('quietLabel').textContent,'Quiet (15)');
  assert.equal(ui.get('quietList').children.length,15);
  assert.equal(ui.get('quietList').children.at(-1).children[0].textContent,'Source 15');
  const f=ui.tick();
  assert.equal(f.height,0);
  assert.ok(f.coalLevel>0);
  assert.deepEqual(f.items.map(([key,cents,coin])=>[key,cents,coin]),
    [['13',10,true],['13',1,true],['13',1,true],['13',10,true]]);
  for(let j=0;j<60;j++){
    ui.send(sample(0));
    const t=ui.tick(1000);
    assert.equal(t.height,0);
    if(j>1)assert.equal(t.items.length,0);
  }
  assert.match(ui.get('status').textContent,/EMBER/);
  ui.send(sample(15.20,9));
  const hot=ui.tick();
  assert.ok(hot.height>0);
  assert.deepEqual(hot.items.map(p=>p[1]),[1000,500,10,10]);
  assert.equal(hot.items.filter(p=>!p[2]).length,2);
  ui.send(sample(0));
  assert.equal(ui.tick().height,0);
  const paused=sample(0);
  paused.sessions[13].burning=false;
  paused.nBurning=0;
  ui.send(paused);
  assert.equal(ui.get('sessions').children.length,0);
  assert.equal(ui.get('quietLabel').textContent,'Quiet (16)');
  const next=sample(.12);
  next.sessions[3].burning=true;
  next.sessions[3].charges=[{usd:.05,pieces:makeChange(.05).pieces}];
  ui.send(next);
  assert.deepEqual(ui.get('sessions').children.map(c=>c.sourceKey),['3','13']);
  const launched=ui.tick().items.slice(-4);
  assert.deepEqual(launched.map(p=>p[0]),['3','13','13','13']);
});

test('offline demo opens at low flow and responds to its slider',{skip:!process.env.CHECK_PREVIEW},()=>{
  const ui=simulate(load('dist/Bonfire-Web-Preview.html'),true);
  assert.equal(ui.tick().height,0);
  for(let i=0;i<30;i++) ui.send();
  assert.deepEqual(ui.tick().items.map(p=>p[1]),[10,1]);
  ui.get('rate').value=6;
  ui.get('rate').oninput();
  for(let i=0;i<40;i++)ui.tick();
  assert.ok(ui.tick().level>0.8);
});

test('stream renderer skips the server, keeps source positions, switches windows and budgets the frame rate',()=>{
  const ui=simulate(webPage(),false,true);
  assert.equal(ui.composes,false);
  const data=sample(0,2);
  data.counter='$25.20';data.index=0;data.sessions=[
    {key:'a',name:'Left',number:'01',rate:'$1/min',tint:0xe9acff,x:.2,alpha:1,charges:[]},
    {key:'b',name:'Right',number:'02',rate:'$1/min',tint:0x99ffff,x:.8,alpha:1,
      charges:[{usd:.12,pieces:makeChange(.12).pieces}]}
  ];
  ui.send(data);
  const opened=ui.tick(50);
  assert.ok(opened.anchors[0][0]<0&&opened.anchors[1][0]>0);
  assert.deepEqual(opened.items.map(x=>x[0]),['b','b','b']);
  assert.equal(opened.rollTo,'$25.20');
  for(const hz of [60,90,120]){
    let rendered=0;
    for(let i=0;i<hz;i++){
      const before=ui.draws;ui.tick(1000/hz);
      rendered+=Number(ui.draws>before);
    }
    assert.ok(rendered>=20&&rendered<=24,'rate at '+hz+' Hz was '+rendered);
  }
  data.sessions[1].charges=[];
  ui.send({...data,index:1,counter:'$125.32',total:125.32});
  const switched=ui.tick(60);
  assert.equal(switched.rollTo,'$125.32');
  assert.ok(switched.fade>0);
  assert.equal(switched.surge,0);
  for(let i=0;i<12;i++)ui.tick(60);
  assert.equal(ui.tick(60).fade,0);
  ui.send({...data,...fireState(12.5,100),index:1});
  assert.ok(ui.tick(60).surge>0);
  ui.send({...data,...fireState(.25,2),index:1});
  const low=ui.tick(60);
  assert.equal(low.height,0);assert.ok(low.pulse>0);
});

test('a sub-cent charge can flare the coals without emitting a piece or lighting a flame',()=>{
  const ui=simulate(webPage(),false);
  ui.send(sample(.003,.2));
  const f=ui.tick();
  assert.equal(f.height,0);assert.ok(f.flare>0);
  assert.deepEqual(f.items,[]);
});

test('multi-dollar notes clear the lantern before reaching full size and burst on impact',()=>{
  const ui=simulate(webPage(),false);
  ui.send(sample(3.12,4.5));
  const f=ui.tick();
  assert.deepEqual(f.items.map(x=>x[1]),[100,100,100,10,1,1]);
  const {size,paths}=ui.launch();
  assert.ok(size<.06);
  for(let i=0;i<3;i++){
    assert.ok(f.items[i+1][3]-f.items[i][3]>.16);
    assert.ok(paths[i].early<paths[i].start);
  }
  assert.ok(paths.every(p=>p.life>1.8));
  const landed=ui.tick(paths[0].life*870);
  assert.ok(landed.flare>0);
  assert.equal(landed.items.length,6);
  assert.equal(ui.tick(3200).items.length,0);
});

test('rolling digits stay visible and settle immediately on rapid changes',()=>{
  const ui=simulate(webPage(),false);
  const send=(total,dt)=>{
    ui.send({...sample(0),total});ui.tick(dt);
    const digits=ui.get('counter').children;
    assert.equal(digits.map(d=>d.textContent).join(''),'$'+total.toFixed(2));
    for(const d of digits)for(const key of d.motion||[])assert.equal(key.opacity??1,1);
    return digits;
  };
  send(130.16,100);
  const slow=send(137.16,500);
  assert.ok(slow[3].motion);
  for(let i=0;i<20;i++){
    const fast=send(138.16+i,60);
    assert.ok(!fast[3].motion);
  }
});

test('browser condenses a replay spike without changing the charged cents or source',()=>{
  const ui=simulate(webPage(),false);
  const data=sample(0,10);
  data.sessions[13].charges=Array.from({length:200},()=>({usd:.12,pieces:makeChange(.12).pieces}));
  ui.send(data);
  const frame=ui.tick();
  assert.ok(frame.items.length<=40);
  assert.equal(frame.cents,2400);
  assert.ok(frame.items.every(([key,c])=>key==='13'&&c>=100));
  assert.equal(ui.tick(4000).cents,0);
});

test('cold ash does not glow when prior coal heat remains, ember briefly flickers without a sustained flame',()=>{
  const ui=simulate(webPage(),false);
  ui.send({...sample(0,0),sessions:[],nBurning:0,coalLevel:.84});
  let f=ui.tick();
  assert.ok(f.cold);
  assert.equal(f.emberLick,0);
  ui.send(sample(0,.2));
  let licks=0;
  for(let i=0;i<53;i++){
    f=ui.tick(100);
    assert.equal(f.cold,false);
    assert.equal(f.height,0);
    if(f.emberLick>0)licks++;
  }
  assert.ok(licks>0&&licks<10);
});

test('stream paints the selected pill and keeps the rolling total and caption above the bottom 4%',()=>{
  const app=simulate(webPage(),false,true);
  const ui=new Dashboard({mode:'kitty',demo:true});
  const sizes=[[905,680],[1504,867],...Array.from({length:37},(_,i)=>[960+i*20,720])];
  for(const [n,[w,h]] of sizes.entries()){
    const index=n%3,cols=Math.floor(w/9),rows=Math.floor(h/18);
    ui.receive(demo(index,0));
    const data=ui.draw(cols,rows,.05,true);
    app.resize(w,h);
    app.send(data);
    app.tick();
    const paint=app.get('hud').paint,unit=Math.min(w/1310,h/766);
    const total=paint.filter(p=>p.color==='#ffe6b9');
    assert.equal(total.map(p=>p.text).join(''),data.counter);
    const caption=paint.filter(p=>p.text==='burned in '+data.words);
    assert.equal(caption.length,2);
    for(const p of [...total,...caption])assert.ok((p.y+.6*p.px)*unit<=.96*h,w+'x'+h);
    for(const [i,b] of data.switcher.buttons.entries()){
      const label=paint.find(p=>p.text===b.label);
      assert.equal(label.color,i===index?'#24191c':'#dfebff');
      const x=label.x*unit/w,y=label.y*unit/h;
      assert.ok(x>b.x && x<b.x+data.switcher.width);
      assert.ok(y>data.switcher.y && y<data.switcher.y+data.switcher.height);
    }
  }
});

test('stream cards double the type, wrap without squeezing, and keep quick keys aligned below the lantern',async t=>{
  const app=simulate(webPage(),false,true);
  const question='Should I compare the staging totals with the latest production snapshot before switching over?';
  const ui=new Dashboard({mode:'kitty',picture:true,preview:()=>({route:'hosted',pane:'%2',
    text:'Earlier update\n'.repeat(12)+question})});
  t.after(()=>ui.dismiss());
  ui.receive(demo(0,0));
  for(const [w,h,cols,rows,fraction] of [[1504,867,157,45,.62],[905,680,100,38,.62],[752,867,78,45,.90]]){
    app.resize(w,h);
    for(const {key} of ui.draw(cols,rows,0,true).lanes){
      await ui.preview(key);
      const frame=ui.draw(cols,rows,0,true),card=frame.preview;
      assert.ok(Math.abs(card.width-fraction)<.001);
      assert.ok(card.height<=.60001&&card.y>=.15&&card.y+card.height<=1);
      assert.ok(card.x>=0&&card.x+card.width<=1);
      const lane=frame.lanes.find(s=>s.key===key);
      assert.equal(ui.hitAt(Math.floor(lane.x*cols)+1,Math.floor(rows*.079)+1).action,'open');
      const tail=card.lines.slice(card.lines.findIndex(line=>line.startsWith('Should')));
      assert.equal(tail.map(line=>line.trim()).join(' '),question);
      assert.ok(tail.length>1&&tail.slice(1).every(line=>!line.startsWith(' ')));
      app.send(frame);app.tick();
      const labels=app.get('hud').paint;
      const body=labels.filter(l=>l.color==='#ebf2ff');
      const priorSize=Math.min(h/rows*.77,w/cols*1.55)*.97;
      assert.equal(body.length,card.lines.length);
      for(const line of body){
        assert.ok(line.px>=2*priorSize);
        assert.equal(line.maxWidth,undefined);
        assert.ok(line.x+line.text.length*.603*line.px<=(card.x+card.width)*w);
      }
      for(const press of ['1','2','3','Enter','Esc']){
        const keycap=labels.find(l=>l.color==='#edf5ff'&&l.text===press);
        const hit=ui.hitAt(Math.floor(keycap.x*cols/w)+1,Math.floor(keycap.y*rows/h)+1);
        assert.equal(hit?.press,press);
      }
      ui.reply();ui.edit('Yes, please compare row counts only.\nLeave production unchanged.');
      const reply=ui.draw(cols,rows,0,true).preview;
      assert.ok(reply.height<=.60001);
      assert.match(reply.rows.find(r=>r.kind==='input').text,/Yes, please/);
      assert.ok(reply.rows.some(r=>r.kind==='input'&&r.text.includes('unchanged.')));
      ui.dismiss();
    }
  }
});

test('browser active card and quiet row each POST once and display the returned note',async()=>{
  const calls=[];
  let delay=0;
  const ui=simulate(webPage(),false,false,{
    async fetch(url,opts){
      calls.push([url,opts.method]);
      return {json:async()=>({ok:true,note:'Opened session '+calls.length})};
    },
    setTimeout(fn,ms){delay=ms;},clearTimeout(){}
  });
  const data=sample(0);
  data.sessions[13].key='codex:123-xyz';
  data.sessions[0].key='claude:321-abc';
  ui.send(data);
  ui.send(data);
  await ui.get('sessions').children[0].onclick();
  assert.equal(ui.get('toast').textContent,'Opened session 1');
  assert.equal(delay,6000);
  ui.get('quiet').open=true;
  await ui.get('quietList').children[0].onclick();
  assert.equal(ui.get('quiet').open,false);
  assert.equal(ui.get('toast').textContent,'Opened session 2');
  assert.deepEqual(calls,[['/jump?t=test&key=codex%3A123-xyz','POST'],['/jump?t=test&key=claude%3A321-abc','POST']]);
});

test('stream draws the open note above the fire, even while the session list is visible',async()=>{
  const app=simulate(webPage(),false,true);
  const ui=new Dashboard({mode:'kitty',open:async()=>({ok:true,note:'Opened Atlas search.'})});
  ui.receive(demo(0,0));
  const draw=()=>ui.draw(100,38,.05,true);
  const x=Math.floor(draw().lanes[0].x*100)+1;
  ui.point(x,4);
  await ui.click(x,4,assert.fail);
  ui.togglePanel('sessions');
  app.resize(905,680);
  app.send(draw());app.tick();
  const labels=app.get('hud').paint;
  const note=labels.filter(l=>l.text==='Opened Atlas search.');
  assert.equal(note.length,1);
  assert.ok(note[0].y<680*.35);
  assert.ok(labels.some(l=>l.text.includes('ACTIVITY')));
  ui.toastUntil=0;
  app.send(draw());app.tick();
  assert.ok(!app.get('hud').paint.some(l=>l.text==='Opened Atlas search.'));
});

test('browser hover reads on demand, keeps text literal and replies only to the displayed session',async()=>{
  const calls=[],timers=new Map(),bodies=[];
  const ui=simulate(webPage(),false,false,{
    async fetch(url,opts){
      calls.push([url,opts.method]);
      if(opts.body)bodies.push(JSON.parse(opts.body));
      return {json:async()=>url.startsWith('/preview')?{item:{route:url.includes('quiet')?'elsewhere':'hosted',pane:'%2',text:'<b>Ship it?</b>'}}:{note:'Sent.'}};
    },
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(ms){timers.delete(ms);}
  });
  const data=sample(0);
  data.sessions[13].key='codex:abc';
  data.sessions[0].key='claude:quiet';
  data.sessions[0].tool='claude';
  ui.get('peek').hidden=true;
  ui.send(data);
  const button=ui.get('sessions').children[0];
  button.onpointerenter();
  assert.deepEqual(calls,[]);
  await timers.get(400)();
  assert.equal(ui.get('peek').hidden,false);
  assert.equal(ui.get('peekBody').children[0].textContent,'<b>Ship it?</b>');
  assert.deepEqual(calls,[['/preview?t=test&key=codex%3Aabc','POST']]);
  button.onpointerleave();
  ui.get('peek').onpointerenter();
  assert.equal(timers.has(300),false);
  assert.equal(ui.get('peekKeys').children.length,5);
  await ui.get('peekReply').onclick();
  assert.equal(calls.length,1);
  const input=ui.get('peekInput');
  input.value="Yes, please.\nRun it now.";
  await input.onkeydown({key:'Enter',shiftKey:true});
  assert.equal(calls.length,1);
  await input.onkeydown({key:'Enter',preventDefault(){}});
  assert.deepEqual(bodies,[{route:'hosted',pane:'%2',text:"Yes, please.\nRun it now."}]);
  assert.equal(ui.get('peek').hidden,true);
  assert.equal(ui.get('peekBody').textContent,'');
  assert.equal(timers.has(2000),false);
  assert.deepEqual(calls[1],['/reply?t=test&key=codex%3Aabc','POST']);
  ui.get('quiet').open=true;
  ui.get('quietList').children[0].onfocus();
  await timers.get(400)();
  assert.deepEqual(calls[2],['/preview?t=test&key=claude%3Aquiet','POST']);
  assert.match(ui.get('peekMeta').textContent,/Claude/);
  assert.equal(ui.get('peekReply').hidden,true);
  assert.match(ui.get('peekNote').textContent,/another tab/);
  data.sessions[0].burning=true;
  ui.send(data);
  assert.equal(ui.get('peek').hidden,true);
  assert.equal(calls.length,3);
});


test('waiting cards follow spending sessions, overflow stays accessible and sends through the shared marker',()=>{
  const ui=simulate(webPage(),false);
  const data=sample(.12);
  for(let i=0;i<6;i++){
    Object.assign(data.sessions[i],{burning:true,perMin:i+1,charges:[{usd:.05,pieces:makeChange(.05).pieces}]});
  }
  data.sessions[13].perMin=.2;
  ui.send(data);
  assert.equal(ui.get('sessions').children.length,4);
  assert.match(ui.get('quietLabel').textContent,/^\+3/);
  assert.equal(ui.tick().cents,42);
  for(let i=0;i<6;i++)Object.assign(data.sessions[i],{burning:false,yourTurn:i+1,charges:[],status:'your turn 4m'});
  data.sessions[13].charges=[];
  ui.send(data);
  const chips=ui.get('sessions').children;
  assert.deepEqual(chips.map(c=>c.sourceKey),['13','5','4','3']);
  assert.match(chips[1].className,/waiting/);
  assert.equal(chips[1].children[1].textContent,'your turn 4m');
});

test('web cards scroll from the header and preserve the top message on refresh',async()=>{
  const timers=new Map();
  const turns=[{role:'user',id:'a',text:'Is it **ready**?'},{role:'assistant',id:'b',text:'## [Checking](report.md).'},{role:'tool',id:'c',text:'Read'}];
  const ui=simulate(webPage(),false,false,{
    async fetch(){return {json:async()=>({item:{route:'hosted',turns}})};},
    getComputedStyle(){return {lineHeight:'20px'};},
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(ms){timers.delete(ms);}
  });
  const box=ui.get('peek'),body=ui.get('peekBody');
  box.hidden=true;
  body.clientHeight=100;body.scrollHeight=300;
  body.replaceChildren=(...rows)=>{
    body.children=rows;
    rows.forEach((s,i)=>{s.offsetTop=i*100;s.offsetHeight=100;});
  };
  ui.send(sample(0));
  ui.get('sessions').children[0].onpointerenter();
  await timers.get(400)();
  assert.deepEqual(body.children.map(r=>r.textContent),['❯ Is it ready?','Checking.','Used Read']);
  assert.equal(body.children[0].style.textIndent,'-2ch');
  assert.equal(body.children[1].style.textIndent,undefined);
  assert.equal(body.scrollTop,body.scrollHeight);
  body.scrollTop=200;
  box.onpointerenter();
  box.onwheel({target:ui.get('peekTitle'),deltaY:-1,preventDefault(){}});
  assert.equal(body.scrollTop,140);
  turns.shift();turns.push({role:'assistant',id:'d',text:'Ready.'});
  await timers.get(2000)();
  assert.equal(body.scrollTop,40);
  assert.match(ui.get('peekBelow').textContent,/new below/);
  body.scrollTop=200;body.onscroll();
  assert.equal(ui.get('peekBelow').textContent,'');
});

test('browser quick keys on a numbered prompt send no message or extra Enter',async()=>{
  const calls=[],timers=new Map();
  const ui=simulate(webPage(),false,false,{
    async fetch(url,opts){
      if(opts.body)calls.push(JSON.parse(opts.body));
      return {json:async()=>({item:{route:'hosted',pane:'%5',numbered:true,prompt:'1. OK\n2. No'},note:'Sent'})};
    },
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(ms){timers.delete(ms);}
  });
  ui.send(sample(0));
  ui.get('sessions').children[0].onpointerenter();
  await timers.get(400)();
  assert.equal(ui.get('peekReply').hidden,true);
  assert.equal(ui.get('peekPrompt').textContent,'1. OK\n2. No');
  const key=ui.get('peekKeys').children[1];
  await Promise.all([key.onclick(),key.onclick()]);
  assert.deepEqual(calls,[{route:'hosted',pane:'%5',key:'2'}]);
});

test('the browser chooser posts the selected local folder token and agent only once',async()=>{
  const calls=[];
  const ui=simulate(webPage(),false,false,{
    async fetch(url,opts){
      calls.push([url,opts.method]);
      return {json:async()=>url.startsWith('/folders')?{folders:[{key:'first',label:'~/One'},{key:'second',label:'~/Two'}]}:{note:'Started Codex.'}};
    },setTimeout(){},clearTimeout(){}
  });
  ui.send({...sample(0),canStart:true});
  assert.equal(ui.get('newSession').hidden,false);
  await ui.get('newSession').onclick();
  ui.get('chooseCodex').onclick();
  ui.get('choices').children[1].onclick();
  await Promise.all([ui.get('chooseStart').onclick(),ui.get('chooseStart').onclick()]);
  assert.deepEqual(calls,[['/folders?t=test&key=list&tool=','POST'],['/start?t=test&key=second&tool=codex','POST']]);
  assert.equal(ui.get('choose').hidden,true);
  assert.equal(ui.get('toast').textContent,'Started Codex.');
});

test('browser card displays the tool name and requires confirmation before sending a move token',async()=>{
  const timers=new Map(),sent=[];
  const ui=simulate(webPage(),false,false,{
    async fetch(url,opts){
      if(opts.body)sent.push(JSON.parse(opts.body));
      return {json:async()=>url.startsWith('/preview')?{item:{route:'elsewhere',tool:'Read',text:'Hello',moveToken:'single-use'}}:{note:'Moved.'}};
    },
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(ms){timers.delete(ms);}
  });
  const data=sample(0);
  data.sessions[13].tool='claude';data.sessions[13].key='claude:s';
  ui.send(data);
  ui.get('sessions').children[0].onpointerenter();
  await timers.get(400)();
  assert.equal(ui.get('peekTool').textContent,'Using Read');
  assert.equal(ui.get('peekMove').hidden,false);
  ui.get('peekMove').onclick();
  assert.equal(ui.get('peekNote').textContent,'Closes it in the other tab and reopens it here.');
  assert.deepEqual(sent,[]);
  await Promise.all([ui.get('confirmMove').onclick(),ui.get('confirmMove').onclick()]);
  assert.deepEqual(sent,[{moveToken:'single-use'}]);
});
