// Local, opt-in by terminal capability. The page gets the dashboard's
// presentation data over a private CDP pipe. No extra log reader or HTTP port.
import {webPage} from './display.mjs';
import {spawn} from 'node:child_process';
import {randomInt} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const FRAME_MS=1000/22, TARGET=1280*1024; // sharp enough to read labels: about one frame pixel per screen point
const image=(keys,payload='')=>'\x1b_G'+keys+';'+payload+'\x1b\\';
const filename=file=>Buffer.from(file).toString('base64');
const probePNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const executable=()=>[
  ...['Google Chrome','Chromium','Microsoft Edge','Brave Browser'].flatMap(app=>
    ['/Applications',path.join(os.homedir(),'Applications')].map(dir=>path.join(dir,app+'.app','Contents','MacOS',app))),
  '/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser','/snap/bin/chromium'
].find(p=>{try{fs.accessSync(p,fs.constants.X_OK);return true;}catch{return false;}});

// Fit only complete terminal cells, excluding any partial strip at the
// bottom or right. If cell metrics are unavailable, the TTY grid itself
// supplies the integer bounds. Source PNG resolution is independent of
// placement and can still adapt to the bandwidth budget.
export function completeGrid(output,px,py,cellW,cellH){
  function axis(reported,pixels,cell){
    const count=Math.max(1,Math.floor(reported));
    if(!pixels)return [count,cell?count*cell:0];
    const step=cell||Math.floor(pixels/count);
    if(step<1||step>pixels)return [count,0];
    const whole=Math.min(count,Math.floor(pixels/step));
    return [whole,whole*step];
  }
  const [columns,width]=axis(output.columns||80,px,cellW);
  const [rows,height]=axis(output.rows||24,py,cellH);
  return {columns,rows,width,height};
}
export function dimensions(cols,rows,px,py,area=1450000){
  const density=px/cols>13?2:1;
  const width=(px||cols*9)/density,height=(py||rows*18)/density;
  const scale=Math.min(1,Math.sqrt(area/(width*height)));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}
export function adjustedArea(area,bytes){
  if(bytes>=TARGET*.78&&bytes<=TARGET*1.21)return area;
  const ratio=Math.max(.65,Math.min(1.35,TARGET/bytes));
  return Math.round(Math.max(260000,Math.min(1450000,area*ratio)));
}

// CDP pipe records are NUL-delimited and may span arbitrary chunks.
export class Pipe {
  constructor(child,event,fail){
    this.write=child.stdio[3];this.next=0;this.waiting=new Map();
    const read=child.stdio[4];
    let text='';
    read.setEncoding('utf8');
    read.on('data',chunk=>{
      text+=chunk;
      let at;
      try{
        while((at=text.indexOf('\0'))!==-1){
          const m=JSON.parse(text.slice(0,at));
          text=text.slice(at+1);
          if(!m.id){event(m);continue;}
          const call=this.waiting.get(m.id);
          if(!call)continue;
          this.waiting.delete(m.id);
          if(m.error)call.reject(new Error(m.error.message));
          else call.resolve(m.result);
        }
      }catch(err){fail(err);}
    });
    child.on('error',fail);this.write.on('error',fail);read.on('error',fail);
    child.on('exit',()=>fail(new Error('Renderer exited')));
  }
  send(method,params={},sessionId=this.sessionId){
    if(this.closed)return Promise.reject(new Error("Stream closed"));
    const id=++this.next;
    return new Promise((resolve,reject)=>{
      this.waiting.set(id,{resolve,reject});
      this.write.write(JSON.stringify({id,method,params,sessionId:sessionId??undefined})+'\0');
    });
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    this.write.end();
    for(const call of this.waiting.values())call.reject(new Error('Stream closed'));
    this.waiting.clear();
  }
}

export class TerminalStream {
  constructor(output,{ready,fallback,draw},deps={}){
    this.env=deps.env??process.env;
    this.measure=deps.measure??(this.env.BONFIRE_STATS==='1');
    this.output=output;this.ready=ready;this.fallback=fallback;this.draw=draw;
    this.spawn=deps.spawn||spawn;this.exe=deps.exe||executable();
    this.id=randomInt(10000,0x7ffffffe);this.area=1450000;
    this.sequence=0;this.due=0;this.bytes=0;this.samples=0;
    this.fail=(why)=>{
      if(this.closed)return;
      // Optional trail for diagnosing a stream that falls back to blocks.
      if(this.env.BONFIRE_LOG){
        try{fs.appendFileSync(this.env.BONFIRE_LOG,new Date().toISOString()+' stream stopped after '+(this.sequence||0)+' frames: '+(why?.message||why||'timeout or renderer event')+'\n');}catch{}
      }
      this.close();this.fallback();
    };
  }
  start(){
    if(!this.exe)return this.fail('no supported browser found');
    try{
      this.root=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-'));
      if(this.env.BONFIRE_PANE==='1'){
        // Side-panel layout: tmux sits between us and the terminal, so the probe's
        // answer cannot come back. The launcher only picks this layout on terminals
        // that read pictures from temp files, and passes the cell size it measured.
        const cell=/^(\d+)x(\d+)$/.exec(this.env.BONFIRE_CELL||'');
        this.cell=cell&&+cell[1]>0&&+cell[2]>0?[+cell[1],+cell[2]]:null;
        this.paneResized();
        this.timeout=setTimeout(this.fail,12000);
        this.launch().catch(this.fail);
        return;
      }
      const file=path.join(this.root,'tty-graphics-protocol-probe.png');
      fs.writeFileSync(file,Buffer.from(probePNG,'base64'),{mode:0o600});
      this.timeout=setTimeout(this.fail,650);
      this.output.write('\x1b[16t\x1b[14t'+image('a=q,f=100,t=t,i='+this.id,filename(file)));
    }catch(err){this.fail(err);}
  }
  answer(id,ok){
    if(this.closed||this.child||Number(id)!==this.id)return;
    if(!ok)return this.fail();
    clearTimeout(this.timeout);
    this.timeout=setTimeout(this.fail,12000);
    this.launch().catch(this.fail);
  }
  get grid(){
    return completeGrid(this.output,this.px,this.py,this.cellW,this.cellH);
  }
  cellSize(width,height){
    this.cellW=width;this.cellH=height;
    if(this.live)this.fit().catch(this.fail);
  }
  size(px,py){
    this.px=px;this.py=py;
    if(!px||!py)this.cellW=this.cellH=0;
    if(this.live)this.fit().catch(this.fail);
  }
  paneResized(){
    if(this.cell){
      [this.cellW,this.cellH]=this.cell;
      this.px=(this.output.columns||80)*this.cellW;this.py=(this.output.rows||24)*this.cellH;
    }
    if(this.live)this.fit().catch(this.fail);
  }
  async fit(){
    const grid=this.grid;
    const {width,height}=dimensions(grid.columns,grid.rows,grid.width,grid.height,this.area);
    if(width===this.width&&height===this.height)return;
    this.png=null;
    this.width=width;this.height=height;
    await this.pipe.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  }
  async launch(){
    const args=['--headless=new','--remote-debugging-pipe','--user-data-dir='+path.join(this.root,'profile'),
      '--no-first-run','--no-default-browser-check','--disable-extensions','--disable-background-networking',
      '--disable-sync','--mute-audio','--hide-scrollbars','about:blank'];
    this.child=this.spawn(this.exe,args,{stdio:['ignore','ignore','ignore','pipe','pipe']});
    const pipe=this.pipe=new Pipe(this.child,m=>this.event(m),this.fail);
    const {targetId}=await pipe.send('Target.createTarget',{url:'about:blank'});
    pipe.sessionId=(await pipe.send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
    await pipe.send('Page.enable');
    await this.fit();
    const {frameTree}=await pipe.send('Page.getFrameTree');
    const html=webPage()
      .replace('<script>','<script>globalThis.bonfireTerminal=true;');
    await pipe.send('Page.setDocumentContent',{frameId:frameTree.frame.id,html});
    const check=await pipe.send('Runtime.evaluate',{expression:
      "typeof setBonfireState==='function' && !!gl && !gl.isContextLost() && !document.getElementById('err').textContent"});
    if(!check.result?.value)throw Error('WebGL unavailable');
    await pipe.send('Page.bringToFront');
    if(this.closed)return;
    // Docking may have changed the pane size during page initialization.
    this.live=true;
    await this.fit();
    if(this.closed)return;
    this.ready();
    await pipe.send('Page.startScreencast',{format:'png',everyNthFrame:1});
    if(this.closed)return;
    this.clock=setInterval(()=>this.flush(),8);
    if(this.measure){
      this.measureCPU();
      this.cpuTimer=setInterval(()=>this.measureCPU(),2000);
    }
  }
  async measureCPU(){
    // Browser-level CDP only includes the processes belonging to this profile.
    // Count elapsed CPU per process rather than treating a renderer exit as
    // negative CPU time. Some Chromium builds omit this optional endpoint.
    if(this.sampling||this.closed)return;
    this.sampling=true;
    try{
      const {processInfo}=await this.pipe.send('SystemInfo.getProcessInfo',{},null);
      const now=performance.now();
      const times=new Map(processInfo.map(p=>[p.id,p.cpuTime]));
      if(this.lastTimes){
        for(const [pid,time] of times)this.cpuSeconds+=Math.max(0,time-(this.lastTimes.get(pid)??time));
      }else{
        this.cpuStart=now;
        this.cpuSeconds=0;
      }
      this.cpuEnd=now;this.lastTimes=times;
    }catch{clearInterval(this.cpuTimer);}
    finally{this.sampling=false;}
  }
  report(now=performance.now()){
    if(!this.measure||!this.sent)return '';
    const elapsed=(now-this.firstFrame)/1000;
    const fps=(this.sent-1)/Math.max(.001,elapsed);
    const kib=this.totalBytes/this.sent/1024;
    const cpu=this.cpuEnd>this.cpuStart
      ?' · '+(1000*this.cpuSeconds/(this.cpuEnd-this.cpuStart)).toFixed(2)+' browser CPU cores':'';
    return 'Bonfire stream · '+fps.toFixed(1)+' fps · '+Math.round(kib)+' KiB/frame · '+
      this.width+'×'+this.height+cpu;
  }
  update(state){
    if(!this.live||this.closed)return;
    this.pipe.send('Runtime.evaluate',{expression:'setBonfireState('+JSON.stringify(state)+')'})
      .then(result=>{if(result.exceptionDetails)this.fail(result.exceptionDetails.text);}).catch(this.fail);
  }
  event(m){
    if(this.closed||m.sessionId!==this.pipe.sessionId)return;
    if(m.method==='Inspector.targetCrashed'||m.method==='Inspector.detached')return this.fail(m.method);
    if(m.method!=='Page.screencastFrame')return;
    this.pipe.send('Page.screencastFrameAck',{sessionId:m.params.sessionId}).catch(this.fail);
    this.png=m.params.data;
    clearTimeout(this.timeout);
    this.timeout=setTimeout(this.fail,5000);
  }
  flush(now=performance.now()){
    if(this.closed||!this.png||now<this.due||this.output.writableNeedDrain)return;
    const grid=this.grid;
    if(grid.columns<48||grid.rows<15)return;
    this.due=Math.max(now,this.due+FRAME_MS);
    if(this.due===now)this.due+=FRAME_MS;
    const file=n=>path.join(this.root,'tty-graphics-protocol-'+n+'.png');
    // Pace to the terminal. It deletes each frame once it has read it, so a
    // frame from a few sends ago that is still on disk means it is behind
    // (common for a moment right after launch). Wait for it instead of piling
    // up, and give up only if it never catches up.
    if(this.sequence>5&&fs.existsSync(file(this.sequence-5))){
      if(!fs.existsSync(file(this.sequence))){
        // Newer frames were read, so the old ones were simply skipped: clear them.
        for(let n=this.sequence-5;n<this.sequence;n++)fs.rmSync(file(n),{force:true});
      }else{
        this.behind??=now;
        if(now-this.behind>10000)return this.fail('the terminal is not reading the temp-file frames');
        return;
      }
    }
    this.behind=null;
    const png=Buffer.from(this.png,'base64');this.png=null;
    try{
      const next=file(++this.sequence);
      fs.writeFileSync(next,png,{mode:0o600});
      this.draw(filename(next),grid);
    }catch(err){return this.fail(err);}
    if(this.measure){
      this.firstFrame??=now;
      this.sent=(this.sent||0)+1;this.totalBytes=(this.totalBytes||0)+png.length;
    }
    this.bytes+=png.length;
    if(++this.samples===44){
      this.area=adjustedArea(this.width*this.height,this.bytes/this.samples);
      this.bytes=this.samples=0;
      this.fit().catch(this.fail);
    }
  }
  close(){
    if(this.closed)return;
    this.closed=true;this.live=false;
    clearTimeout(this.timeout);clearInterval(this.clock);clearInterval(this.cpuTimer);this.pipe?.close();
    const clean=()=>{if(this.root)fs.rm(this.root,{force:true,recursive:true,maxRetries:4},()=>{});};
    if(this.child?.pid&&this.child.exitCode===null&&this.child.signalCode===null){
      // Reap our private renderer even if shutdown races with CDP startup.
      const force=setTimeout(()=>{
        if(this.child.exitCode===null&&!this.child.signalCode)this.child.kill('SIGKILL');
      },1200);
      this.child.once('exit',()=>{clearTimeout(force);clean();});
      this.child.kill('SIGTERM');
    }else clean();
  }
}
