import {cardLayout,chooserLayout,editDraft,writable} from './card.mjs';
import {paintCells,streamLayers} from './cells.mjs';
import {QUICK_KEYS} from './triage.mjs';
import { openSession, closePanel, detachClient } from './sessions.mjs';
import { TerminalStream } from './hd.mjs';
import { execFile } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Scene, mix as fadeColor } from './scene.mjs';
import { WINDOWS, money, fireName } from './usage.mjs';

const ESC = '\x1b';
const CSI = ESC+'[';
const go = (x,y) => CSI+y+';'+x+'H';
const imageCommand = (keys,payload='') => ESC+'_G'+keys+';'+payload+ESC+'\\';
const base = 0x0a0c1c, selected = 0x20213a, label = 0x9299b6, pale = 0xf3f2ed;
const orange = 0xff9a4d, yellow = 0xffd379, quiet = 0x7e86a4;
const accents=[0x65f7c2,0xc0a2ff,0xff9a64,0x63d8ff,0xff85bf,0xffdc67,0xa8e983,0x93aaff];
const clip = (s,n) => n<1 ? '' : s.length>n ? s.slice(0,n-1)+'…' : s;
const pad = (s,n) => clip(s,n).padEnd(n);
const isSource=s=>(s.burning||s.yourTurn) && s.spent>0;
const formatRate=n=>(n>0 && n<0.005?'<$0.01':money(n))+'/min';
function shortName(name,limit) {
  const full=name.trim().replace(/\s+/g,' ');
  return clip(full,limit);
}
const estimate = s => s.unpriced && !s.spent ? '—' : money(s.spent)+(s.unpriced?'*':'');
const clean = s => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g,'');
const colors256 = [0,95,135,175,215,255];
function nearest(n) {
  return n<48 ? 0 : n<115 ? 1 : Math.min(5,Math.floor((n-35)/40+0.5));
}
function xterm(c) {
  const r=c>>16,g=c>>8&255,b=c&255, i=nearest(r),j=nearest(g),k=nearest(b);
  const a=Math.min(23,Math.max(0,Math.round(((r+g+b)/3-8)/10))), grey=8+a*10;
  const neutral=(r-grey)**2+(g-grey)**2+(b-grey)**2;
  const colored=(r-colors256[i])**2+(g-colors256[j])**2+(b-colors256[k])**2;
  return neutral<colored ? 232+a : 16+36*i+6*j+k;
}
function color(c,back=false,limited=false) {
  const code=back?48:38;
  return CSI+code+(limited?';5;'+xterm(c):';2;'+(c>>16)+';'+(c>>8&255)+';'+(c&255))+'m';
}

export function blocks(buf,w,h,limited=false,labels=[],panel=null,toast=null) {
  const lines=[];
  for(let y=0;y<h;y+=2) {
    let out='', fg=-1,bg=-1;
    const layer=toast?.lines[y/2-toast.y]?toast:panel;
    const over=layer?.lines[y/2-layer.y];
    const tags=labels.filter(tag=>tag.y===y/2 && (!over || tag.x+tag.text.length<=layer.x || tag.x>=layer.x+over.text.length));
    if(over) tags.push({...over,x:layer.x,alpha:1});
    for(let x=0;x<w;x++) {
      const a=buf[y*w+x], b=buf[(y+1)*w+x];
      const tag=tags.length && tags.find(o=>o.x===x);
      if(tag) {
        const ink=fadeColor(base,tag.tint,tag.alpha);
        bg=tag.bg??base;
        out+=color(ink,false,limited)+color(bg,true,limited)+tag.text;
        fg=ink;
        x+=tag.text.length-1;
        continue;
      }
      if (b!==bg) { out+=color(b,true,limited); bg=b; }
      if(a===b) out+=' ';
      else {
        if (a!==fg) {out+=color(a,false,limited); fg=a;}
        out+='▀';
      }
    }
    lines.push(out);
  }
  return lines;
}

export function kitty(buf,w,h,cols,rows,id) {
  const data=Buffer.allocUnsafe(3*buf.length);
  let i=0;
  for(const p of buf) {data[i++]=p>>16; data[i++]=p>>8; data[i++]=p;}
  const b64=deflateSync(data,{level:1}).toString('base64');
  let out='';
  for(let pos=0;pos<b64.length;pos+=4096) {
    const header=pos===0
      ? 'a=T,f=24,t=d,o=z,s='+w+',v='+h+',c='+cols+',r='+rows+',i='+id+',p=1,C=1,q=2,' : 'q=2,';
    out+=imageCommand(header+'m='+(pos+4096<b64.length?1:0),b64.slice(pos,pos+4096));
  }
  return out;
}

export function chooseGraphics(env) {
  // Inside Bonfire's own side-panel layout, tmux sits in front of a terminal the launcher already vetted.
  if (env.BONFIRE_PANE==='1') return 'kitty';
  if (!env.TMUX && !env.STY && !env.SSH_CONNECTION &&
    (/^(ghostty|kitty)$/i.test(env.TERM_PROGRAM||'') || /^xterm-(ghostty|kitty)$/.test(env.TERM||''))) return 'kitty';
  return env.TERM_PROGRAM==='Apple_Terminal' && !env.COLORTERM ? '256' : 'ansi';
}

function focusStats(state,s) {
  if (!s) return state;
  return {...state,total:s.spent,level:s.level,nBurning:Number(s.burning),ratePerMin:s.perMin,
    coalLevel:s.coalLevel,flameHeight:s.flameHeight,tokens:s.tokens,fire:fireName(s.level),unpriced:s.unpriced,focus:true,focusKey:s.key,fresh:s.fresh};
}

export class Dashboard {
  constructor({mode='ansi',still=false,session='',demo=false,replay=null,noPanel=false,preview=null,send=null,create=null,open=openSession,hide=closePanel,invalidate=()=>{},picture=process.env.BONFIRE_CARD==='picture'}={}) {
    const disabled=()=>({ok:false,note:'The side panel is disabled. Run bonfire without --no-panel to use it.'});
    this.launch=noPanel?disabled:open;
    this.hide=noPanel?disabled:hide;
    this.invalidate=invalidate;
    this.lookup=preview;
    this.create=create;
    this.chooser=null;
    this.send=send;
    this.noPanel=noPanel;
    this.peek=null;
    this.hover='';
    this.openRevision=0;
    this.toastUntil=0;
    this.alerts=[];
    this.mode=mode;
    this.picture=picture;
    this.still=still;
    this.wanted=session;
    this.preferred=process.env.CODEX_THREAD_ID;
    this.demo=demo;
    this.replay=replay;
    this.choice='';
    this.cursor='';
    this.focus='';
    this.offset=0;
    this.hits=[];
    this.hidden=false;
    this.panel=null;
    this.note='';
    this.until=0;
    this.tints=new Map();
    this.numbers=new Map();
    this.slots=new Map();
    this.charges=new Map();
    this.state={sessions:[],index:0,level:0,total:0,tokens:0,nBurning:0,reading:0,ratePerMin:0};
  }
  receive(state) {
    if(state.alerts)this.alerts.push(...state.alerts);
    const list=this.arrange(state.sessions), has=key=>this.numbers.has(key);
    this.state={...state,sessions:list};
    if(this.chooser&&(!state.canStart||this.demo||this.replay))this.chooser=null;
    if (this.focus && !has(this.focus)) {
      this.focus='';
      this.say('Session outside this window. Showing all sessions.');
    }
    if (this.hover && !has(this.hover)) this.hover='';
    if(this.peek && (!has(this.peek.key)||state.index!==this.peek.index))this.dismiss();
    if (this.choice && !has(this.choice)) this.choice='';
    if (!this.choice && !this.demo && this.preferred && this.tints.has('codex:'+this.preferred)) {
      this.choice='codex:'+this.preferred;
    }
    if (this.wanted) {
      const match=list.find(s=>s.key===this.wanted || s.key.split(':').slice(1).join(':')===this.wanted);
      if (match) {
        this.focus=this.choice=match.key;
        this.wanted='';
      } else if (state.reading===null) {
        if(this.missed!==state.index) this.say('Session not found. Try 2 or 3 for a longer window.');
        this.missed=state.index;
      }
    }
  }
  get current() {return this.state.sessions.find(s=>s.key===this.choice) || this.state.sessions[0];}
  say(message,ms=4600) {this.note=message;this.until=Date.now()+ms;}
  move(dir) {
    this.dismiss();
    const list=this.state.sessions;
    if (!list.length) return;
    const i=list.indexOf(this.current);
    this.wanted='';
    this.choice=list[(i+dir+list.length)%list.length].key;
    if(this.focus) this.focus=this.choice;
    this.cursor=this.choice;
    this.until=0;
    if(!this.panel && !this.hidden && !this.tints.has(this.choice))
      this.say(this.numbers.get(this.choice)+'  '+this.current.name,1100);
  }
  select(key) {
    this.dismiss();
    if (!key) return;
    this.wanted='';
    this.choice=key;
    this.focus=this.focus===key?'':key;
    this.cursor='';
    this.until=0;
    if(this.focus && !this.panel && !this.hidden && !isSource(this.current))
      this.say('Focus  '+this.current.name,1100);
  }
  // Stable colors are independent of spend rank. Use the same order for
  // keyboard selection, table numbers and lantern labels.
  arrange(rows) {
    const present=new Set(rows.map(s=>s.key));
    for(const key of this.slots.keys()) if(!present.has(key)) this.slots.delete(key);
    const taken=new Set(this.slots.values());
    for(const s of rows) {
      if(!this.slots.has(s.key)) {
        let slot=0;
        while(taken.has(slot)) slot++;
        this.slots.set(s.key,slot);
        taken.add(slot);
      }
      if(s.charges?.length && isSource(s)) {
        const pending=this.charges.get(s.key)||[];
        pending.push(...s.charges);
        this.charges.set(s.key,pending);
      }
    }
    const bySlot=(a,b)=>this.slots.get(a.key)-this.slots.get(b.key);
    const lit=rows.filter(isSource);
    const hot=lit.filter(s=>!s.yourTurn).sort((a,b)=>b.perMin-a.perMin||bySlot(a,b));
    const waiting=lit.filter(s=>s.yourTurn).sort((a,b)=>b.yourTurn-a.yourTurn);
    const active=[...hot,...waiting];
    const visible=[...hot.slice(0,4).sort(bySlot),...waiting].slice(0,4);
    const list=[...visible,...active.slice(4),...rows.filter(s=>!isSource(s))];
    this.numbers=new Map(list.map((s,i)=>[s.key,String(i+1).padStart(2,'0')]));
    // Avoid duplicate lantern colors even after old sessions leave the window.
    const colors=new Map();
    for(const s of visible) if(this.tints.has(s.key)) colors.set(s.key,this.tints.get(s.key));
    for(const s of visible) if(!colors.has(s.key)) colors.set(s.key,accents.find(c=>![...colors.values()].includes(c)));
    this.tints=colors;
    return list;
  }
  tint(s) {
    return isSource(s) ? this.tints.get(s.key)??accents[4+this.slots.get(s.key)%4] : quiet;
  }
  // Express button bounds in terminal cells first. Both the image and the
  // SGR mouse decoder use the same rectangle, even at a reduced PNG size.
  windowSwitch(cols,rows,stream) {
    const width=Math.max(4,Math.round(cols*.036));
    const below=!stream && cols<110;
    const height=stream?Math.max(2,Math.round(rows*.045)):1;
    const left=cols-Math.max(1,Math.round(cols*.02))-width*WINDOWS.length;
    const top=below?Math.round(rows*.08)+1:Math.max(0,Math.round(rows*.079-height/2));
    const buttons=WINDOWS.map(({label},index)=>{
      const x=left+width*index;
      for(let y=top;y<top+height;y++){
        this.hits.push({x:x+1,y:y+1,w:width,action:'window',index});
      }
      return {label,x:x/cols};
    });
    return {buttons,below,y:top/rows,width:width/cols,height:height/rows};
  }
  hitAt(x,y) {
    return this.hits.find(o=>o.y===y && x>=o.x && x<o.x+o.w);
  }
  dismiss() {
    clearTimeout(this.peekTimer);clearTimeout(this.leaveTimer);this.leaveTimer=null;
    this.peek=null;
    this.hover='';
  }
  preview(key,delay=0) {
    clearTimeout(this.leaveTimer);
    if(!key||!this.lookup||this.hidden||this.panel==='help')return;
    const session=this.state.sessions.find(s=>s.key===key);
    if(!session||!['claude','codex'].includes(session.tool))return;
    clearTimeout(this.peekTimer);
    const target=this.peek={key,index:this.state.index};
    const refresh=async()=>{
      let item;
      try{item=await this.lookup(key);}catch{item=null;}
      // Ignore an old worker reply after the pointer or session changes.
      if(this.peek!==target)return;
      if(target.draft!==undefined)return;
      if(target.confirm&&target.confirm!==item?.moveToken)target.confirm=null;
      target.item=item;
      this.invalidate();
      this.peekTimer=setTimeout(refresh,2000).unref();
    };
    if(delay)this.peekTimer=setTimeout(refresh,delay).unref();
    else return refresh();
  }
  point(x,y) {
    this.pointer={x,y};
    if(this.chooser||this.peek?.confirm||this.peek?.draft!==undefined||this.peek?.sending)return false;
    const hit=this.hitAt(x,y);
    const key=hit?.key||'';
    if(key===this.hover)return false;
    clearTimeout(this.leaveTimer);this.leaveTimer=null;
    if(key&&key===this.peek?.key){this.hover=key;return true;}
    if(!key&&this.peek?.item!==undefined){
      this.hover='';
      this.leaveTimer=setTimeout(()=>{this.dismiss();this.invalidate();},300).unref();
      return true;
    }
    this.dismiss();
    this.hover=key;
    if(key){
      this.preview(key,400);
      if(this.peek&&hit.position!=null)this.peek.anchor={x:hit.x,y:hit.y};
    }
    return true;
  }
  mouse(packet,request){
    const match=packet.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
    if(!match)return 0;
    const code=+match[1],x=+match[2],y=+match[3];
    this.pointer={x,y};
    if(match[4]==='M'){
      if(code&64)this.scroll(x,y,code&1?1:-1);
      else if(code&32){if(!this.point(x,y))return match[0].length;}
      else if(code===0)this.click(x,y,request);
      this.invalidate();
    }
    return match[0].length;
  }
  overCard(x,y){
    const hit=this.hitAt(x,y);
    return this.peek?.item!==undefined&&hit?.key===this.peek.key&&hit.action!=='open';
  }
  scrollCard(amount){
    const p=this.peek;
    clearTimeout(this.leaveTimer);this.leaveTimer=null;
    p.offset=Math.max(0,Math.min(p.maxOffset||0,(p.offset||0)+amount));
    if(!p.offset)p.newBelow=false;
  }
  pageKey(key){
    const {x,y}=this.pointer||{};
    if(!this.overCard(x,y))return false;
    const lines=this.peek.viewport?.limit||1;
    if(key===CSI+'5~')this.scrollCard(lines);
    else if(key===CSI+'6~')this.scrollCard(-lines);
    else if([CSI+'H',ESC+'OH',CSI+'1~',CSI+'7~'].includes(key))this.scrollCard(Infinity);
    else if([CSI+'F',ESC+'OF',CSI+'4~',CSI+'8~'].includes(key))this.scrollCard(-Infinity);
    else return false;
    return true;
  }
  scroll(x,y,dir) {
    if(this.chooser)return this.choose(dir>0?CSI+'B':CSI+'A');
    if(this.overCard(x,y))this.scrollCard(-dir*3);
    else if(!this.peek?.confirm&&!this.peek?.sending&&this.peek?.draft===undefined)this.move(dir);
  }
  reply() {
    const p=this.peek;
    if(!writable(p?.item)||this.hidden||this.demo||this.noPanel||this.replay||p.sending||p.draft!==undefined)return;
    clearTimeout(this.leaveTimer);clearTimeout(this.peekTimer);
    p.draft='';p.cursor=0;
    this.invalidate();
  }
  edit(key){
    const p=this.peek;
    if(p?.draft===undefined||p.sending)return;
    if(key===ESC){this.dismiss();return;}
    if(key==='\r')return this.submit();
    editDraft(p,key);
  }
  async submit(press) {
    const p=this.peek;
    if(!p||p.sending||!this.send||this.hidden||this.noPanel||this.demo||this.replay)return;
    const {route,pane}=p.item||{};
    if(press?route!=='hosted'||!QUICK_KEYS.includes(press):!writable(p.item)||!p.draft?.trim())return;
    p.sending=true;
    clearTimeout(this.leaveTimer);clearTimeout(this.peekTimer);
    const entry={route,pane,...(press?{key:press}:{text:p.draft})};
    await this.showResult(this.send(p.key,entry),this.tints.get(p.key)??0xaec7ff);
    if(this.peek===p)this.dismiss();
    this.invalidate();
  }
  newSession(){
    if(!this.state.canStart||!this.create||this.noPanel||this.replay||this.demo)return;
    this.dismiss();this.panel=null;this.hidden=false;this.until=0;
    this.chooser={tool:'claude',index:0,folders:(this.state.folders||[]).slice(0,5)};
    this.invalidate();
  }
  choose(key){
    const c=this.chooser;
    if(!c||c.pending)return;
    if(key===ESC)this.chooser=null;
    else if([CSI+'D',CSI+'C','\t'].includes(key))c.tool=c.tool==='claude'?'codex':'claude';
    else if(key===CSI+'A'||key==='k')c.index=Math.max(0,c.index-1);
    else if(key===CSI+'B'||key==='j')c.index=Math.max(0,Math.min(c.folders.length-1,c.index+1));
    else if(/^[1-5]$/.test(key)&&c.folders[+key-1])c.index=+key-1;
    else if((key==='\r'||key==='\n')&&c.folders[c.index]){
      c.pending=true;
      return this.showResult(this.create(c.tool,c.folders[c.index])).finally(()=>{
        if(c===this.chooser)this.chooser=null;
        this.invalidate();
      });
    }
    this.invalidate();
  }
  requestMove(){
    const p=this.peek;
    if(!p?.item?.moveToken||p.item.route!=='elsewhere'||this.noPanel||this.demo||this.replay||!this.send)return;
    clearTimeout(this.leaveTimer);this.leaveTimer=null;
    p.confirm=p.item.moveToken;
    this.invalidate();
  }
  confirmMove(){
    const p=this.peek;
    if(!p?.confirm||p.sending||p.confirm!==p.item?.moveToken)return;
    p.sending=true;
    this.dismiss();
    return this.showResult(this.send(p.key,{moveToken:p.confirm}),this.tints.get(p.key)??0xaec7ff);
  }
  click(x,y,request) {
    if(this.peek?.draft!==undefined||this.peek?.sending)return;
    const hit=this.hitAt(x,y);
    if(this.chooser){
      if(this.chooser.pending)return;
      if(hit?.action==='tool')this.chooser.tool=hit.press?'codex':'claude';
      if(hit?.action==='folder')this.chooser.index=hit.press;
      if(hit?.action==='start')return this.choose('\r');
      if(hit?.action==='new')this.chooser=null;
      return;
    }
    if(this.peek?.confirm){
      if(hit?.action==='confirm'&&hit.key===this.peek.key)return this.confirmMove();
      if(hit?.action==='cancel')this.dismiss();
      return;
    }
    if(hit?.action==='new')return this.newSession();
    if(hit?.action==='move'&&this.peek?.key===hit.key)return this.requestMove();
    if(hit?.action==='window'){this.dismiss();return request(hit.index);}
    if(hit?.action==='reply'&&this.peek?.key===hit.key)return this.reply();
    if(hit?.action==='quick'&&this.peek?.key===hit.key)return this.submit(hit.press);
    if(hit?.action==='open')return this.open(hit.key);
  }
  enter() {
    if(this.panel==='sessions')return this.open(this.current?.key);
    if(!this.panel)this.select(this.current?.key);
  }
  async open(key) {
    if(!key)return;
    const session=this.state.sessions.find(s=>s.key===key);
    if(!session)return;
    this.dismiss();
    this.choice=key;
    this.cursor=this.wanted='';
    return this.showResult(this.launch(session));
  }
  hidePanel() {
    this.dismiss();
    return this.showResult(this.hide());
  }
  async showResult(result,cardTint) {
    const revision=++this.openRevision;
    const {note}=await result;
    if(revision!==this.openRevision)return;
    this.toastNote=clean(note);
    this.toastTint=cardTint;
    this.toastUntil=Date.now()+6000;
    this.invalidate();
  }
  makeToast(width,height,hd,stream) {
    if(Date.now()>=this.toastUntil){
      if(!this.alerts.length)return null;
      this.toastNote=clean(this.alerts.shift());this.toastUntil=Date.now()+6000;
      this.toastTint=undefined;
    }
    const w=hd?this.scene.w:width,h=hd?this.scene.h:height;
    const cw=hd?6:1,ch=hd?12:1;
    const max=Math.min(78,stream?width-6:Math.floor(w/cw)-4);
    const lines=[];
    let rest=this.toastNote;
    while(rest.length>max){
      const space=rest.lastIndexOf(' ',max);
      const cut=space>max/2?space:max;
      lines.push(rest.slice(0,cut));
      rest=rest.slice(cut).trimStart();
    }
    lines.push(rest);
    if(stream){
      if(!this.picture&&this.toastTint!==undefined){
        const widthCells=Math.max(...lines.map(line=>line.length))+4;
        return {native:true,tint:this.toastTint,lines,x:Math.floor((width-widthCells)/2),y:Math.ceil(height*.16),width:widthCells};
      }
      return {lines};
    }
    const size=Math.max(...lines.map(l=>l.length));
    const x=Math.floor((w-(size+2)*cw)/2), y=Math.floor(h*.36);
    return {x,y,cw,ch,lines:lines.map(text=>({text:' '+text.padEnd(size)+' ',tint:yellow,bg:base}))};
  }
  sources(width,rows,focus,hd,stream,switcher) {
    const active=(focus?[focus]:this.state.sessions).filter(isSource);
    const shown=active.slice(0,4), count=shown.length;
    const extra=active.length-count;
    const marker=extra?'+'+extra:'';
    // Work in pixels for the bitmap font, cells for native terminal text.
    // Kitty's bitmap is capped at 720px even on very wide terminals.
    const span=this.scene.w, scale=span/width, char=hd?6:1;
    const pitchRatio=.37, labelRatio=.195;
    // On narrow grids the minimum four cells per pill can enter that space.
    const allowNew=this.state.canStart&&!this.demo&&!this.noPanel&&!this.replay;
    const end=switcher.buttons[0].x-.014;
    const newWidth=Math.max(3,Math.ceil(width*.037));
    const newLeft=Math.floor(width*end)-newWidth;
    const limit=allowNew?newLeft/width-.012:end;
    const reserve=count>2 || (stream && count===2 && limit<(1+pitchRatio+labelRatio)/2);
    const right=(!switcher.below&&reserve||allowNew&&(!stream||reserve))?Math.floor(span*limit):span;
    const available=right-(extra?(marker.length+2)*char:0);
    const pitch=Math.min(available/(count||1),stream?span*pitchRatio:Math.max(31*char,span*pitchRatio));
    const lampW=this.scene.lampWidth();
    const gap=hd?Math.min(12,Math.floor(pitch*.06)):1;
    const room=Math.max(4,Math.floor((pitch-lampW-gap)/char));
    const now=this.state.replay?.now??Date.now();
    const labels=[];
    const y=Math.max(0,Math.round(rows*.08)-1);
    let add;
    if(allowNew){
      const h=stream?Math.max(2,Math.ceil(rows*.06)):1;
      const top=Math.max(0,Math.round(rows*.079-h/2));
      for(let i=0;i<h;i++)this.hits.push({x:newLeft+1,y:top+i+1,w:newWidth,action:'new'});
      add={x:(newLeft+newWidth/2)/width,y:stream?.079:(top+h/2)/rows,width:newWidth/width,height:h/rows};
      if(!stream)labels.push({x:newLeft,y:top,text:'[+]',tint:0x8ef5dd,alpha:1});
    }
    const lanes=shown.map((s,i)=>{
      const number=this.numbers.get(s.key);
      const prefix=this.cursor===s.key && !focus && !this.panel?'>'+number:number;
      const name=this.hidden?'':shortName(s.name,stream?22:Math.max(1,Math.min(22,room-prefix.length-1)));
      const heading=(prefix+' '+name).trim();
      const rate=s.yourTurn?s.status:formatRate(s.perMin);
      const age=now-s.lastSpend;
      const alpha=!s.yourTurn&&age>115000 && age<120000?(120000-age)/5000:1;
      const tint=this.tint(s), hovered=this.hover===s.key;
      const used=stream?Math.min(pitch,span*labelRatio):lampW+gap+Math.min(25,room)*char;
      const left=Math.floor((available-used)/2+pitch*(i-(count-1)/2));
      const x=left+(stream?Math.round(span*.019):Math.floor(lampW/2)),tx=left+lampW+gap;
      const shortRate=rate.replace('/min','/m');
      const lines=[heading,rate.length<=room?rate:shortRate.length<=room?shortRate:shortRate.replace('$0.','$.')];
      lines.forEach((str,j)=>labels.push({x:tx/scale,y:y+j,text:clip(str,room),tint:hovered?0xfff7df:tint,bg:hovered?fadeColor(base,tint,.25):base,alpha,key:s.key}));
      for(let j=0;j<Math.max(2,Math.ceil(rows*.15));j++) {
        this.hits.push({x:Math.floor(left/scale)+1,y:1+j,w:Math.ceil(used/scale),key:s.key,action:'open'});
      }
      const labelWidth=stream?(left+used-x)/span:undefined;
      return {key:s.key,number,name,rate,yourTurn:s.yourTurn,x:x/span,labelWidth,tint,hovered,alpha,charges:this.charges.get(s.key)||[]};
    });
    const overflow=[];
    if(extra) {
      const x=right-(marker.length+1)*char;
      labels.push({x:x/scale,y,text:marker,tint:label,alpha:1});
      for(const s of active.slice(4)) overflow.push({
        key:s.key,x:(x+marker.length*char/2)/span,tint:this.tint(s),charges:this.charges.get(s.key)||[],
      });
    }
    this.charges.clear();
    return {lanes,overflow,labels,add};
  }
  togglePanel(kind) {
    this.dismiss();
    this.panel=this.panel===kind?null:kind;
    this.until=0;
    if(this.panel==='sessions') this.hidden=false;
  }
  sessionLines(width,focus) {
    const {state}=this, list=state.sessions;
    const window=WINDOWS[state.index];
    const replay=state.replay;
    const status=replay?(replay.done?'Done':'Replay '+replay.speed+'x')+' '+new Date(replay.now).toTimeString().slice(0,8)
      :this.demo?'Demo':state.reading!=null?'Scanning '+state.reading+'%':'Live';
    const title=(focus?'Focused session':'Sessions')+'   '+window.label;
    const lines=[{text:pad(title,width-status.length)+status,tint:yellow}];
    if(!list.length) {
      lines.push({text:state.reading!=null?'Reading local sessions…':'No usage in '+window.words+'.'});
    } else {
      const count=focus?1:6, view=Math.max(0,list.indexOf(this.current));
      this.offset=Math.max(0,Math.min(this.offset,view,list.length-count));
      if(view>=this.offset+count) this.offset=view-count+1;
      const visible=focus?[focus]:list.slice(this.offset,this.offset+count);
      const idW=Math.max(4,String(list.length).length+2);
      const toolW=width>=60?10:7, costW=width>=60?13:9, rateW=width>=60?16:11;
      const nameW=width-idW-toolW-costW-rateW;
      const fields=(name,agent,activity,cost)=>pad(name,nameW-1)+' '+pad(agent,toolW)+
        pad(activity,rateW-1)+' '+clip(cost,costW).padStart(costW);
      lines.push({text:' '.repeat(idW)+fields('NAME','AGENT','ACTIVITY','EST. COST'),tint:quiet});
      for(const s of visible) {
        const picked=s===this.current;
        const number=this.numbers.get(s.key);
        const tool=s.tool==='codex'?'Codex':s.tool==='claude'?'Claude':'Feed';
        const activity=s.burning&&!s.yourTurn?formatRate(s.perMin):s.status;
        const text=(picked?'>':' ')+number.padStart(idW-2)+' '+fields(s.name,tool,activity,estimate(s));
        const hover=s.key===this.hover;
        lines.push({text,key:s.key,tint:hover?pale:this.tint(s),bg:hover?0x30405c:picked?selected:base});
      }
      if(focus) {
        lines.push({text:'    '+(focus.tokens||0).toLocaleString('en-US')+' tokens',tint:label});
      } else if(list.length>count) {
        const below=list.length-this.offset-visible.length;
        const more=[this.offset?this.offset+' above':'',below?'+'+below+' more':''].filter(Boolean).join('   ');
        lines.push({text:'    '+more,tint:quiet});
      }
    }
    if(state.unreadable) lines.push({text:state.unreadable+' files unavailable',tint:orange});
    return lines;
  }
  makePanel(width,height,focus,hd,stream) {
    const message=Date.now()<this.until?this.note:'';
    if(!this.panel && !message) return null;
    const w=hd?this.scene.w:width, h=hd?this.scene.h:height;
    const kind=this.panel||'message';
    const dock=kind==='sessions';
    // The stream has a scalable typeface. Keep its bounds in scene coordinates
    // so keyboard focus, mouse hits and the overlay all use the same rows.
    const cw=dock&&stream?w*.363/61:hd?6:1;
    const ch=dock&&stream?Math.max(h/height,h*.025):hd?12:1;
    const max=Math.floor(w/cw)-4;
    const tableWidth=stream?59:Math.min(59,Math.max(45,Math.floor(w*.58/cw)-2));
    const size=Math.min(max,dock?tableWidth:kind==='help'?43:message.length);
    let lines;
    if(kind==='sessions') lines=this.sessionLines(size,focus);
    else if(kind==='help') {
      lines=[
        {text:'Controls',tint:yellow},
        {text:'N / +      Start a session'},
        {text:'Click a lantern to open beside the fire.'},
        {text:'Hover or P to read. R to write a reply.'},
        {text:'V          Stream card: '+(this.picture?'picture':'terminal text')},
        {text:'Wheel / PgUp PgDn / Home End   Scroll card'},
        {text:'X          Hide panel, keep session alive'},
        {text:'S          Sessions (arrows, Enter opens)'},
        {text:'F          Focus or return'},
        {text:'1  2  3    Last hour, 6 hours, 24 hours'},
        {text:'C          Copy resume command'},
        {text:'H          Hide or show names and previews'},
        {text:'M          Toggle motion'},
        {text:'G          Graphics mode ('+this.mode+')'},
        ...(this.replay?[]:[{text:'D          Toggle demo'}]),
        {text:'? / Esc    Close controls'},
        {text:'Q          Close this tab'},
      ];
    } else lines=[{text:message,tint:yellow}];
    if(this.panel && message) lines.push({text:message,tint:orange});
    const x=dock?Math.floor(cw):Math.floor((w-(size+2)*cw)/2);
    const y=dock?Math.max(0,Math.floor(h-(lines.length+1)*ch)):
      Math.floor(kind==='message'?h*.56:(h-lines.length*ch)/2);
    lines=lines.map((line,i)=>{
      if(line.key) {
        const start=Math.round((y+i*ch)*height/h)+1;
        const end=Math.round((y+(i+1)*ch)*height/h);
        for(let row=start;row<=end;row++) this.hits.push({
          x:Math.floor(x*width/w)+1,y:row,w:Math.ceil((size+2)*cw*width/w),key:line.key,action:'open',position:i,
        });
      }
      return {tint:pale,bg:base,...line,text:' '+pad(clean(line.text),size)+' '};
    });
    return {kind,x,y,cw,ch,lines};
  }
  previewCard(cols,rows,hd,stream) {
    const chooser=this.chooser;
    if(!chooser&&(this.peek?.item===undefined||this.hidden||this.panel==='help'))return null;
    const key=this.peek?.key;
    const session=this.state.sessions.find(s=>s.key===key);
    if(!chooser&&!session)return null;
    // A charge can reorder the lanterns. Keep the card under the pointer
    // until it closes or the pane changes size.
    if(!chooser&&(this.peek.origin?.cols!==cols||this.peek.origin?.rows!==rows)){
      const lamp=this.hits.find(hit=>hit.key===key&&hit.position==null);
      this.peek.origin={cols,rows,lamp};
    }
    const lamp=this.peek?.origin?.lamp;
    if(stream&&!chooser&&!this.picture){
      const width=Math.round(cols*(cols<100?.90:.62));
      const maxHeight=Math.floor(rows*.70);
      const layout=cardLayout(this.peek,session,width,maxHeight-2,false,this.state.replay?.now??Date.now(),true);
      const anchor=this.peek.anchor||lamp;
      const center=anchor?anchor.x-1+(anchor.w||0)/2:cols/2;
      const x=Math.max(1,Math.min(cols-width-1,Math.round(center-width/2)));
      const height=layout.rows.length+2,top=Math.ceil(rows*.15);
      const y=Math.max(top,Math.min(rows-height-1,this.peek.anchor?anchor.y-height-1:top));
      const tint=this.tints.get(key)??0xaec7ff;
      for(let i=0;i<height;i++)this.hits.unshift({x:x+1,y:y+i+1,w:width,key,action:'preview'});
      for(const a of layout.actions)this.hits.unshift({...a,key,x:x+a.x+1,y:y+a.row+2});
      return {...layout,key,native:true,x,y,tint,height};
    }
    const raster=hd&&!stream;
    const W=raster?this.scene.w:cols,H=raster?this.scene.h:rows;
    const scale=raster&&!chooser&&W>=400&&H>=360?2:1;
    let cw=raster?6*scale:1,ch=raster?12*scale:1;
    let maxCols=Math.floor(W/cw),maxRows=Math.min(rows,Math.floor(H/ch));
    if(!chooser){
      // A docked pane may be taller than it is wide. Keep the same type
      // scale and let the card occupy more of that narrower scene.
      const fraction=Math.min(.90,Math.max(.62,1.6*rows/cols));
      if(stream){
        maxCols=Math.max(28,Math.floor(W*fraction/2));
        maxRows=Math.max(10,Math.round(.60*H/2-.53));
        cw=W*fraction/maxCols;
        ch=Math.min(2,.60*H/(maxRows+.53));
      }else{
        maxCols=Math.min(maxCols-2,Math.max(34,Math.floor(maxCols*fraction)));
        maxRows=Math.max(10,Math.floor(.60*maxRows));
      }
    }
    const layout=chooser?chooserLayout(chooser,maxCols,maxRows):
      cardLayout(this.peek,session,maxCols,maxRows,stream,this.state.replay?.now??Date.now());
    const {width,rows:content,actions}=layout;
    const anchor=this.peek?.anchor||lamp;
    const height=(content.length+(stream?.53:0))*ch;
    const left=anchor?(anchor.x-1+(anchor.w||0)/2)*W/cols-width*cw/2:cw;
    const x=chooser?Math.floor(W-(width+1)*cw):Math.max(cw,Math.floor(Math.min(W-(width+1)*cw,left)));
    const belowLamps=Math.ceil(Math.ceil(rows*.15)*H/rows);
    const top=this.peek?.anchor?Math.round(anchor.y*H/rows):belowLamps;
    const y=Math.max(chooser?0:belowLamps,Math.min(top,H-height-ch,this.peek?.anchor&&top+height>=H?top-height-ch:Infinity));
    const tint=chooser?0x65f7c2:isSource(session)?this.tint(session):0xaec7ff;
    const hit=(start,end,left,w,action,press)=>{
      const first=Math.round((y+start*ch)*rows/H)+1;
      const last=Math.max(first,Math.round((y+end*ch)*rows/H));
      for(let row=first;row<=last;row++)this.hits.unshift({
        key,x:Math.floor((x+left*cw)*cols/W)+1,y:row,w:Math.ceil(w*cw*cols/W),action,press
      });
    };
    hit(0,content.length+(stream?.53:0),0,width,'preview');
    for(const a of actions)hit(a.row,a.row+(a.h||1),a.x,a.w,a.action,a.press);
    if(stream)return {key,...layout,tint,x:x/W,y:y/H,width:width*cw/W,columns:width,height:height/H};
    const lines=content.map(({kind,text,current})=>({
      text:'  '+pad(text,width-4)+'  ',
      tint:current||['title','keys','reply','move','activity','start','tools'].includes(kind)?tint:['confirm','warning','prompt'].includes(kind)?yellow:['meta','hint','user','tool'].includes(kind)?label:pale,
      bg:current||['title','reply','keys','input','tools','start','confirm','move'].includes(kind)?selected:base
    }));
    if(layout.max){
      const i=Math.round((lines.length-1)*(1-layout.offset/layout.max));
      lines[i].text=lines[i].text.slice(0,-1)+'|';
      if(layout.newBelow)lines.at(-1).text=pad(lines.at(-1).text.trimEnd(),width-11)+' new below ';
    }
    return {x,y,cw,ch,lines,scale};
  }
  draw(width,height,dt,stream=false) {
    const {state,mode}=this, hd=mode==='kitty';
    const focus=state.sessions.find(s=>s.key===this.focus);
    const stats=focusStats(state,focus);
    this.hits=[];
    const scale=hd?Math.min(5.5,720/width,Math.max(264/width,432/(2*height))):1;
    const w=Math.round(width*scale), h=Math.round(2*height*scale);
    if(!this.scene) this.scene=new Scene(w,h);
    else if(this.scene.w!==w || this.scene.h!==h) this.scene.resize(w,h);
    const switcher=this.windowSwitch(width,height,stream);
    const {lanes,overflow,labels,add}=this.sources(width,height,focus,hd,stream,switcher);
    const counter=state.unpriced && !state.total?'Unpriced':money(state.total)+(state.unpriced?'*':'');
    const panel=this.makePanel(width,height,focus,hd,stream);
    const preview=this.previewCard(width,height,hd,stream);
    const toast=preview?(stream?null:preview):this.makeToast(width,height,hd,stream);
    if(stream) {
      const {level,flameHeight,coalLevel,nBurning,fire}=stats;
      const sessions=[...lanes,...overflow.map(s=>({...s,overflow:true}))];
      const selected=this.cursor&&!this.focus&&!this.panel?this.cursor:'';
      for(const lane of lanes)if(lane.key===selected)lane.number='>'+lane.number;
      return {w,h,switcher,add,level,flameHeight,coalLevel,nBurning,fire,index:state.index,total:state.total,
        still:this.still,words:WINDOWS[state.index].words,counter,panel,toast,preview,sessions,lanes,overflow};
    }
    const pixels=this.scene.frame(dt,{...stats,lanes,overflow,labels:hd?labels:[],width,rows:height,
      counter:hd?counter:null,switcher:hd?switcher:null,panel:hd?panel:null,toast:hd?toast:null},this.still);
    const text=hd?[]:[...labels,{x:Math.floor((width-counter.length)/2),y:Math.floor(height*.23),
      text:counter,tint:yellow,alpha:1}];
    if(!hd)switcher.buttons.forEach(({label,x},i)=>{
      const active=i===state.index;
      const cells=Math.round(switcher.width*width);
      const padded=label.padStart(Math.ceil((cells+label.length)*.5)).padEnd(cells);
      text.push({x:Math.round(x*width),y:Math.round(switcher.y*height),
        text:padded,tint:active?base:pale,bg:active?yellow:selected,alpha:1});
    });
    return {pixels,w,h,rows:height,add,lanes,labels,overflow,counter,panel,toast,text,switcher};
  }
}

const clearImage = id=>imageCommand('a=d,d=I,i='+id+',q=2');
const through=text=>ESC+'Ptmux;'+text.replaceAll(ESC,ESC+ESC)+ESC+'\\';
const removeImage=(id,pane)=>id?(pane?through(clearImage(id)):clearImage(id)):'';

// Send the entire replacement as a single passthrough sequence so tmux
// doesn't move the insertion point in the neighboring coding pane.
export function streamFrame(file,{columns,rows},nextID,shown,origin) {
  const keys='a=T,t=t,f=100,c='+columns+',r='+rows+',i='+nextID+',p=1,C=1,z=-1073741825,q=2';
  const frame=imageCommand(keys,file)+(shown?clearImage(shown):'');
  if(origin)return through(ESC+'7'+go(origin[1],origin[0])+frame+ESC+'8');
  return CSI+'?2026h'+go(1,1)+frame+CSI+'?2026l';
}

export function paneStatus(reply,watched) {
  const match=/^(\d+),(\d+),(\d+)$/.exec(reply.trim());
  if(!match)return null;
  const attached=Number(match[3])>0;
  return {origin:[+match[1]+1,+match[2]+1],watched:watched||attached,detached:watched&&!attached};
}

export function runTerminal(opts,source,copy,host=process,Stream=TerminalStream) {
  const {stdin:input,stdout:output,env}=host;
  const ui=new Dashboard({...opts,preview:source.preview,send:source.send,create:source.create,invalidate:()=>{dirty=true;}});
  const id=1+Math.floor(Math.random()*0x7ffffffe);
  let shown=0, lastLines=[], lastCells=null, dirty=true, reset=true, quitting=false, scanTimer;
  let prev=performance.now(), next=prev;
  let stream,streaming=false,streamSent=0,overlayExpiry=0;
  // Side-panel layout: tmux owns the screen, so pictures are handed straight to
  // the outer terminal (tmux passthrough) at this pane's corner.
  const pane=env.BONFIRE_PANE==='1';
  let origin=[1,1],watched=false,retries=0,desired=ui.mode;
  let locating=false,locationTimer,retryTimer,healthyTimer;
  function locate(){
    if(!pane||!env.TMUX_PANE||locating||quitting)return;
    locating=true;
    const args=['display-message','-p','-t',env.TMUX_PANE,'#{pane_top},#{pane_left},#{session_attached}'];
    if(env.BONFIRE_TMUX_SOCKET)args.unshift('-L',env.BONFIRE_TMUX_SOCKET);
    execFile(env.BONFIRE_TMUX_BIN||'tmux',args,{timeout:1500},(err,out)=>{
      locating=false;
      if(err||quitting)return;
      const status=paneStatus(out,watched);
      if(!status)return;
      origin=status.origin;
      watched=status.watched;
      if(status.detached)close();
    });
  }
  function pixelMode(){
    clearTimeout(retryTimer);clearTimeout(healthyTimer);
    stream?.close();stream=null;streaming=false;reset=dirty=true;
    // Inline kitty images cannot pass through tmux. Keep blocks on screen
    // while the renderer connects and when motion has been paused.
    ui.mode=pane&&desired==='kitty'?'ansi':desired;
  }
  function resetSurface(){
    const remove=removeImage(shown,pane);
    shown=0;lastLines=[];lastCells=null;reset=false;
    // Reset attributes before erasing the entire local pane, including any
    // partial row outside the image grid. Only images use passthrough.
    return remove+CSI+'0m'+CSI+'2J'+go(1,1);
  }
  function startStream(){
    if(quitting||ui.still||stream||desired!=='kitty')return;
    if(pane)ui.mode='ansi';
    stream=new Stream(output,{
      ready(){
        if(quitting)return;
        // The first image can beat the dashboard timer on startup and retry.
        // Queue the clear now so warm-up blocks cannot obscure that image.
        output.write(CSI+'?2026h'+resetSurface()+CSI+'?2026l');
        ui.mode='kitty';streaming=dirty=true;
        if(pane)healthyTimer=setTimeout(()=>{retries=0;},60000).unref();
      },
      fallback(){
        pixelMode();
        if(pane&&!quitting&&!ui.still&&desired==='kitty'&&retries<5){
          retries++;
          retryTimer=setTimeout(startStream,2500).unref();
        }
      },
      draw(file,grid){
        if(quitting||!streaming)return;
        const nextID=shown===id?id+1:id;
        output.write(streamFrame(file,grid,nextID,shown,pane?origin:null));
        shown=nextID;
      }
    });
    stream.start();
  }
  function setMode(m){
    desired=m;retries=0;
    pixelMode();
    if(opts.stream&&!ui.still)startStream();
  }
  function request(i) {source.window(i);}
  source.start(state=>{ui.failed=false;ui.receive(state);dirty=true;},err=>{ui.failed=true;ui.say('Reader stopped. '+err.message,60000);dirty=true;});
  function close() {
    if(quitting) return;
    quitting=true;
    ui.dismiss();
    const stats=stream?.report();
    stream?.close();
    clearInterval(scanTimer);clearInterval(locationTimer);
    clearTimeout(retryTimer);clearTimeout(healthyTimer);
    source.stop();
    if(input.isTTY && !input.destroyed) input.setRawMode(false);
    input.pause();
    if(output.destroyed)return;
    output.write(removeImage(shown,pane)+CSI+'?2026l'+CSI+'?1003l'+CSI+'?1000l'+CSI+'?1006l'+CSI+'?2004l'+CSI+'>4m'+CSI+'0m'+CSI+'?25h'+CSI+'?1049l');
    if(stats)output.write(stats+'\r\n');
  }
  function frame() {
    const now=performance.now(), grid=streaming?stream.grid:output;
    const width=grid.columns||80,height=grid.rows||24;
    if(overlayExpiry && overlayExpiry<=Date.now()){
      overlayExpiry=0;dirty=true;
    }
    if(quitting || output.writableNeedDrain || now<next || (ui.still && !dirty)) return;
    const dt=Math.min(0.14,(now-prev)/1000);
    prev=now;
    next=now+(ui.still?100:ui.mode==='kitty'?44:58);
    if(streaming && !dirty && now-streamSent<1800)return;
    dirty=false;
    const at=Date.now();
    overlayExpiry=Math.min(ui.until>at?ui.until:Infinity,ui.toastUntil>at?ui.toastUntil:Infinity);
    let out=CSI+'?2026h';
    if(reset)out+=resetSurface();
    if(width<48 || height<15) {
      output.write(out+go(1,1)+clip('Bonfire needs 48 × 15. Resize or press q.',width)+CSI+'?2026l');
      return;
    }
    if(streaming){
      const {page,cells}=streamLayers(ui.draw(width,height,dt,true));
      out+=paintCells(lastCells,cells);
      lastCells=cells;
      if(out!==CSI+'?2026h')output.write(out+CSI+'?2026l');
      stream.update(page);
      streamSent=now;
      return;
    }
    const frame=ui.draw(width,height,dt);
    const lines=[];
    if(ui.mode==='kitty') {
      // Keep the previous picture visible until the next one is complete.
      const nextID=shown===id?id+1:id;
      out+=go(1,1)+kitty(frame.pixels,frame.w,frame.h,width,frame.rows,nextID);
      out+=removeImage(shown,pane);
      shown=nextID;
    } else lines.push(...blocks(frame.pixels,frame.w,frame.h,ui.mode==='256',frame.text,frame.panel,frame.toast));
    lines.forEach((s,i)=>{if(s!==lastLines[i]) out+=go(1,i+1)+s;});
    lastLines=lines;
    output.write(out+CSI+'0m'+CSI+'?2026l');
  }
  input.setRawMode(true);
  input.resume();
  let pending='',detaching=false;
  input.setEncoding('utf8');
  async function quitHere(){
    if(!pane)return close();
    if(detaching)return;
    detaching=true;
    const result=await detachClient();
    detaching=false;
    if(!result.ok){ui.say(result.note);dirty=true;}
    else if(result.remaining===0)close();
    else locate();
  }
  input.on('data',buf=>{
    pending+=buf.toString();
    while(pending.length && !quitting) {
      if(pending.startsWith(CSI+'200~')){
        const end=pending.indexOf(CSI+'201~',6);
        if(end<0)break;
        const text=pending.slice(6,end);
        pending=pending.slice(end+6);
        if(ui.peek?.draft!==undefined&&!ui.peek.sending){
          editDraft(ui.peek,text.replace(/\x1b/g,'').replace(/\r\n?/g,'\n'));
          dirty=true;
        }
        continue;
      }
      // All-motion reporting supplies hover even without a button held.
      // Only invalidate the stream when the pointer changes targets.
      const mouse=ui.mouse(pending,request);
      if(mouse){pending=pending.slice(mouse);continue;}
      dirty=true;
      // Graphics and size replies can arrive split across multiple reads.
      if(pending.startsWith(ESC+'_G')){
        const end=pending.indexOf(ESC+'\\',3);
        if(end<0)break;
        const answer=pending.slice(3,end).match(/(?:^|,)i=(\d+)[^;]*;(.*)/);
        if(answer)stream?.answer(answer[1],answer[2]==='OK');
        pending=pending.slice(end+2);continue;
      }
      if(pending===ESC+'_'||/^\x1b\[[46](?:;[\d;]*)?$/.test(pending))break;
      const size=pending.match(/^\x1b\[([46]);(\d+);(\d+)t/);
      if(size){
        if(size[1]==='6')stream?.cellSize(+size[3],+size[2]);
        else stream?.size(+size[3],+size[2]);
        pending=pending.slice(size[0].length);continue;
      }
      if (pending===ESC && ui.chooser) {ui.choose(ESC);pending='';continue;}
      if (pending===ESC && ui.peek) {ui.dismiss();pending='';continue;}
      if (pending===ESC && ui.panel) {ui.togglePanel(ui.panel);pending='';continue;}
      if (/^\x1b(?:\[<?[0-9;]*)?$/.test(pending)) break;
      if(pending===ESC+'O')break;
      const match=pending.match(/^\x1b(?:\[[0-9;]*[A-Za-z~]|O[HF])/);
      const key=match?match[0]:String.fromCodePoint(pending.codePointAt(0));
      pending=pending.slice(key.length);
      if(ui.pageKey(key))continue;
      if(ui.peek?.draft!==undefined){
        if(key===CSI+'13;2u'||key===CSI+'27;2;13~'||key==='\n')ui.edit('\n');
        else if(key===CSI+'13u'||key===CSI+'13;1u')ui.edit('\r');
        else ui.edit(key);
        continue;
      }
      if(['q','Q','\x03','\x04'].includes(key)) { pending='';quitHere();return; }
      if(ui.chooser){ui.choose(key);continue;}
      if(ui.peek?.confirm){
        if(key==='\r'||key==='\n')ui.confirmMove();
        continue;
      }
      if(key==='n'||key==='N'||key==='+'){ui.newSession();continue;}
      if(/^[123]$/.test(key)) request(+key-1);
      if (key===CSI+'A' || key==='k') ui.move(-1);
      if (key===CSI+'B' || key==='j') ui.move(1);
      if (key===CSI+'C') request((ui.state.index+1)%3);
      if (key===CSI+'D') request((ui.state.index+2)%3);
      if (key==='\r' || key==='\n') ui.enter();
      if (key==='p' || key==='P') {if(ui.peek)ui.dismiss();else ui.preview(ui.hover||ui.current?.key);}
      if (key==='r' || key==='R') ui.reply();
      if (key==='x' || key==='X') ui.hidePanel();
      if (key==='f') ui.select(ui.current?.key);
      if (key==='s' || key==='S') ui.togglePanel('sessions');
      if (key==='?') ui.togglePanel('help');
      if (key==='h') {ui.dismiss();ui.hidden=!ui.hidden;ui.panel=null;ui.until=0;}
      if (key==='m') {ui.still=!ui.still;
        setMode(desired);
        ui.say(ui.still?'Motion paused':'Motion on',1800);}
      if (key==='g') {setMode({kitty:'ansi',ansi:'256','256':'kitty'}[desired]);ui.say('Graphics · '+ui.mode,1800);}
      if (key==='v'||key==='V') ui.picture=!ui.picture;
      if (key==='d' && !ui.replay) {
        ui.dismiss();ui.demo=!ui.demo;ui.choice=ui.focus=ui.wanted='';
        source.toggle(ui.demo);
        ui.say(ui.demo?'Sample sessions • press d for live data':'Reading local sessions…',2500);
      }
      if (key==='c' && ui.current) {
        if(ui.demo) ui.say('Sample sessions cannot be resumed.');
        else copy(ui.current,msg=>{ui.say(msg);dirty=true;});
      }
    }
  });
  for (const signal of ['SIGINT','SIGTERM','SIGHUP']) host.on(signal,close);
  host.on('exit',close);
  input.on('end',close);
  input.on('close',close);
  output.on('close',close);
  output.on('error',close);
  output.on('resize',()=>{
    reset=dirty=true;
    ui.hits=[];
    if(ui.peek?.draft===undefined)ui.dismiss();
    if(stream&&pane){stream.paneResized();locate();}
    else if(stream){stream.size(0,0);output.write(CSI+'16t'+CSI+'14t');}
  });
  output.write(CSI+'?1049h'+CSI+'?25l'+CSI+'?1000h'+CSI+'?1003h'+CSI+'?1006h'+CSI+'?2004h'+CSI+'>4;2m');
  if(pane){locate();locationTimer=setInterval(locate,2000).unref();}
  if(opts.stream && !ui.still)startStream();
  else if(pane)pixelMode();
  scanTimer=setInterval(frame,16);
  frame();
}
