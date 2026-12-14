// Record the real application's WebGL draw calls and the 2D atlas/HUD, then
// run them in a private CGL framebuffer. Never start a browser or read logs.
import {webPage} from '../display.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fireState,makeChange} from '../usage.mjs';
import {conversation} from '../triage.mjs';
import {Dashboard} from '../terminal.mjs';
import {streamLayers} from '../cells.mjs';
import {compositeCells} from './composite-cells.mjs';

const states={
  cold:[0,0],ember:[.2,1],campfire:[2,2],inferno:[10,4],
  'five-dollar':[5.8,2],'tier-change':[4.5,3]
};
const names=process.argv.slice(2).filter(x=>!x.startsWith('--'));
const quick=process.argv.includes('--quick');
const overlay=process.argv.includes('--sessions');
const interaction=process.argv.includes('--interaction');
const preview=process.argv.includes('--preview');
const reviewCards=process.argv.includes('--cards');
const phase2=reviewCards||process.argv.includes('--phase2');
const triage=phase2||process.argv.includes('--phase1');
const cards=['hosted-card','not-hosted-card','reply','quick-keys'];
if(!reviewCards)cards.unshift('your-turn');
if(phase2&&!reviewCards)cards.push('chooser','move-confirmation','tool-activity');
if(phase2)cards.push('scrolled');
const sizes={
  '905x680':{w:905,h:680,columns:100,rows:38},
  '1504x867':{w:1504,h:867,columns:157,rows:45},
  '752x867':{w:752,h:867,columns:78,rows:45},
};
const selected=process.argv.find(v=>v.startsWith('--size='))?.slice(7);
if(selected&&!sizes[selected])throw Error('Choose --size=905x680, --size=1504x867 or --size=752x867');
if(triage&&names.some(name=>!cards.includes(name)))throw Error('Choose a session review frame.');
const root=fileURLToPath(new URL(quick||overlay||interaction||preview?'../dist/proofs/':'../dist/review/',import.meta.url));
let w,h,dest,grid;
const html=webPage();
const js=html.split('<script>')[1].split('</script>')[0]
  .replace(/function program\(vs, fs\)[\s\S]*?(?=function mesh\()/,'');
const native=fs.readFileSync(new URL('./review-gl.c',import.meta.url),'utf8');
const work=fs.mkdtempSync(path.join(os.tmpdir(),'bonfire-review-'));

let commands='',hud='',serial=0,record=true;
const emit=s=>{if(record)commands+=s+'\n';};
const id=prefix=>prefix+(++serial);
const quote=JSON.stringify;
function program(vs,fs){
  const p=id('program');
  const src=s=>quote('#version 410 core\n'+s.replaceAll('highp ','').replaceAll(/\bnoise\(/g,'snoise('));
  emit('GLuint '+p+'=shaderProgram('+src(vs)+','+src(fs)+');');
  return {p,u:new Proxy({},{get:(_,k)=>'glGetUniformLocation('+p+',"'+k+'")'})};
}
function generate(type){
  const name=id('obj');
  emit('GLuint '+name+';glGen'+type+'s(1,&'+name+');');
  return name;
}
const gl=new Proxy({
  getExtension:k=>k==='EXT_color_buffer_float'?{}:null,
  createTexture:()=>generate('Texture'),createBuffer:()=>generate('Buffer'),
  createVertexArray:()=>generate('VertexArray'),createFramebuffer:()=>generate('Framebuffer'),
  createRenderbuffer:()=>generate('Renderbuffer'),
  bindVertexArray:v=>emit('glBindVertexArray('+(v||'defaultVAO')+');'),
  bindFramebuffer:(t,v)=>emit('glBindFramebuffer('+t+','+(v||'fbo')+');'),
  bufferData(t,data,hint){
    if(!record)return;
    const f=id('data');
    fs.writeFileSync(path.join(work,f),new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
    emit('loadData('+t+',"'+f+'",'+data.byteLength+','+hint+');');
  },
  vertexAttribPointer:(i,n,k,d,s,o)=>emit('glVertexAttribPointer('+[i,n,k,0,s,'(void*)'+o]+');'),
  clear:()=>emit('glClear(GL_COLOR_BUFFER_BIT|GL_DEPTH_BUFFER_BIT);'),
  pixelStorei(){}, // the native canvas already uses OpenGL's Y direction
  texImage2D(...args){
    if(args.length===6){
      const c=args[5];
      emit('glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA8,'+c.width+','+c.height+',0,GL_RGBA,GL_UNSIGNED_BYTE,CGBitmapContextGetData(g));CGContextRelease(g);');
    } else emit('glTexImage2D('+args.slice(0,-1)+',NULL);');
  },
  uniformMatrix4fv:(u,b,v)=>emit('glUniformMatrix4fv('+u+',1,0,(GLfloat[]){'+v+'});'),
  uniform3fv:(u,v)=>emit('glUniform3fv('+u+',1,(GLfloat[]){'+v+'});')
},{get:(obj,k)=>obj[k]||(k===k.toUpperCase()?'GL_'+k:(...args)=>{
  if(!record)return;
  emit('gl'+k[0].toUpperCase()+k.slice(1)+'('+args.map(v=>v===null?0:typeof v==='boolean'?Number(v):v)+');');
})});

function rgba(c){
  if(c.startsWith('rgba')){const p=c.match(/[\d.]+/g).map(Number);return p.map((x,i)=>i===3?x:x/255);}
  return (c.length===7?c+'ff':c).slice(1).match(/../g).map(x=>parseInt(x,16)/255);
}
function canvas(isHud){
  const draw=s=>{if(isHud)hud+=s+'\n';else emit(s);};
  const cg=(fn,...args)=>draw('CGContext'+fn+'(g'+(args.length?','+args:'')+');');
  const rect=(...a)=>'CGRectMake('+a+')';
  let first=true;
  const ctx={
    fillStyle:'#000000',strokeStyle:'#000000',lineWidth:1,
    set globalAlpha(a){cg('SetAlpha',a);},
    save:()=>cg('SaveGState'),restore:()=>cg('RestoreGState'),
    scale:(...a)=>cg('ScaleCTM',...a),translate:(...a)=>cg('TranslateCTM',...a),rotate:a=>cg('RotateCTM',a),
    beginPath(){first=true;cg('BeginPath');},
    lineTo(x,y){cg(first?'MoveToPoint':'AddLineToPoint',x,y);first=false;},
    arc:(x,y,r,a,b)=>cg('AddArc',x,y,r,a,Math.min(b,Math.PI*2),0),
    ellipse:(x,y,a,b)=>cg('AddEllipseInRect',rect(x-a,y-b,a*2,b*2)),
    clearRect(){},
    createLinearGradient(...points){return {points,colors:[],addColorStop(_,c){this.colors.push(...rgba(c));}};},
    stroke(...a){
      cg('SetRGBStrokeColor',...rgba(this.strokeStyle));cg('SetLineWidth',this.lineWidth);
      if(a.length)cg('StrokeRect',rect(...a));else cg('StrokePath');
    },
    strokeRect(...a){this.stroke(...a);},
    fill(...a){
      const c=this.fillStyle;
      if(c.colors)draw('gradient('+(a.length?a:'0,0,0,0')+',(CGFloat[]){'+c.colors+'},'+c.colors.length/4+','+c.points+');');
      else{
        cg('SetRGBFillColor',...rgba(c));
        if(a.length)cg('FillRect',rect(...a));else cg('FillPath');
      }
    },
    fillRect(...a){this.fill(...a);},
    fillText(s,x,y,maxWidth){
      if(this.shadowBlur && this.shadowColor){
        draw('glow(' + this.shadowBlur + ',(CGFloat[]){' + rgba(this.shadowColor) + '});');
        this.shadowBlur=0;
      }
      const font=/Georgia/.test(this.font)?'Georgia-Bold':/Menlo/.test(this.font)?'Menlo-Bold':'HelveticaNeue-Bold';
      cg('SetRGBFillColor',...rgba(this.fillStyle));
      draw('label('+[quote(s),quote(font),parseFloat(this.font.match(/[\d.]+px/)[0]),x,y,Number(this.textAlign==='center'),maxWidth||0]+');');
    }
  };
  return {getContext(){if(!isHud)emit('surface(NULL,'+this.width+','+this.height+');');return ctx;}};
}

let cellLayer;
function demo(name,rate,count,charges=[]){
  const ui=new Dashboard({mode:'kitty',demo:true,picture:process.argv.includes('--picture')});
  const names=overlay?['Inventory platform rollout','Inventory reports export','Build pipeline','Vector index',
    'Atlas search','Weather widget','Draft review','Typography']:['Atlas search','Lakehouse','Build pipeline','Vector index'];
  const rows=Array.from({length:count+6},(_,i)=>{
    const perMin=i<count?rate*(count-i)/(count*(count+1)/2):0;
    return {name:names[i]||'Quiet',key:'demo-'+i,spent:perMin*4+.21,tool:'codex',perMin,burning:i<count,
      status:'paused '+(3+i)+'m',lastSpend:Date.now(),charges:charges.filter(c=>c.i===i).map(({usd})=>({usd,pieces:makeChange(usd).pieces}))};
  });
  if(triage){
    rows[0].name='Atlas search';
    Object.assign(rows[1],{name:'Lakehouse · schema migration',tool:'claude',burning:false,
      yourTurn:Date.now()-240000,status:'your turn 4m',lastSpend:Date.now()-244000,perMin:0});
  }
  const state={...fireState(rate*1.25,rate*10),index:0,total:rate*4+17.32,nBurning:triage?1:count,sessions:rows};
  if(phase2){
    ui.demo=false;
    ui.create=ui.send=()=>{throw Error('No live actions in review frames');};
    state.canStart=true;
    state.folders=['~/Projects/atlas-search','~/Projects/lakehouse','~/Projects/bonfire','~/Projects/inventory','~/Projects/design-system'];
  }
  ui.receive(state);
  if(overlay)ui.togglePanel('sessions');
  if(interaction&&count){
    ui.hover=rows[0].key;
    ui.toastNote='Opened '+rows[0].name+'.';
    ui.toastUntil=Date.now()+6000;
  }
  if(preview&&count){
    ui.demo=false;
    ui.hover=rows[0].key;
    ui.peek={key:ui.hover,item:{t:Date.now()-90000,text:'The search index is ready. All 28 tests passed. Should I enable fuzzy matching for short queries?'}};
  }
  if(name==='chooser'){
    ui.newSession();
    ui.choose('\t');ui.choose('2');
  }else if(name==='tool-activity'){
    ui.hover=rows[0].key;
    ui.peek={key:ui.hover,item:{route:'queue',tool:'exec_command',text:'The new search index is ready. I’m checking the results against the previous ranking.'}};
  }else if(triage&&cards.includes(name)&&name!=='your-turn'){
    const hosted=!['not-hosted-card','move-confirmation'].includes(name);
    ui.demo=false;
    ui.hover=rows[1].key;
    const entries=[
      ['user','What changed in the event schema?'],
      ['tool','Read'],
      ['assistant','The new schema splits project and account IDs into separate columns. The existing event IDs stay the same.'],
      ['user','Check the staging migration first.'],
      ['assistant','I’ll compare the event, project and account tables against the original snapshot.'],
      ['tool','Bash'],['tool','Read'],['tool','Bash'],['tool','Bash'],['tool','Bash'],
      ['assistant','I found **18,402 events** across 47 projects. Every account and project reference points to an existing row.'],
      ['user','Were any rows dropped?'],
      ['tool','Read'],
      ['assistant','No rows were lost. All 28 checks passed, and the row counts match on all three tables.'],
      ['assistant','Should I run a read-only comparison on production before the cutover?']
    ].map(([role,text],i)=>({role,text,id:String(i)}));
    const {turns}=conversation([{t:0,entries}],0);
    const prompt=name==='quick-keys'?'Run the read-only comparison?\n❯ 1. Yes, run once\n  2. Review the query\n  3. Cancel':undefined;
    ui.peek={key:ui.hover,item:{turns,t:Date.now()-240000,
      route:hosted?'hosted':'elsewhere',pane:hosted?'%3':undefined,numbered:!!prompt,prompt}};
    if(name==='scrolled'){
      const older=[
        ['user','Can we rehearse the migration on a copy?'],
        ['assistant','Yes. I’ll check how recent the staging snapshot is and whether it includes the audit table.'],
        ['tool','Read'],
        ['assistant','Yesterday’s snapshot is complete. The audit log has moved to its own schema since the last rehearsal.'],
        ['user','Use that snapshot and leave the audit log alone.'],
        ['tool','Bash'],
        ['assistant','The copy is ready. I saved the counts for events, projects and accounts so we can check them again after the migration.'],
        ['user','How will we catch duplicate events?'],
        ['assistant','## Migration checks\n1. Group rows by event ID and flag any ID that appears more than once.\n2. Compare the full set of IDs before and after the migration.'],
        ['tool','Read'],
        ['assistant','The old check only counted rows. I added the ID comparison to the staging report.'],
        ['user','Make sure the report is safe to share.'],
        ['assistant','It includes counts and table names only. Any mismatched records stay in the local database.']
      ].map(([role,text],i)=>({role,text,id:'old'+i}));
      ui.peek.item.turns=older.concat(turns);
      ui.draw(grid.columns,grid.rows,0,true);
      ui.scrollCard(Math.ceil(ui.peek.maxOffset/2));
      ui.draw(grid.columns,grid.rows,0,true);
      ui.peek.item={...ui.peek.item,turns:ui.peek.item.turns.concat({id:'last',role:'assistant',text:'The report is ready.'})};
    }
    if(phase2&&!hosted)ui.peek.item.moveToken='sample';
    if(name==='move-confirmation')ui.requestMove();
    if(name==='reply'){
      ui.reply();
      ui.edit('Yes, please compare row counts only.\nLeave production unchanged.');
    }
  }
  const f=ui.draw(grid.columns,grid.rows,0,true);
  const {cells,page}=streamLayers(f);
  cellLayer=cells;
  return {...state,...page};
}
let child, interrupted=false;
for(const signal of ['SIGHUP','SIGINT','SIGTERM'])process.on(signal,()=>{
  interrupted=true;
  child?.kill('SIGTERM');
});
async function run(exe,args){
  if(interrupted)throw Error('Review interrupted');
  await new Promise((resolve,reject)=>{
    child=spawn(exe,args,{cwd:work,stdio:'inherit'});
    child.once('error',reject);
    child.once('close',(code,signal)=>{
      child=null;
      if(code===0)resolve();
      else reject(Error(exe+' stopped ('+(signal||code)+')'));
    });
  });
}
async function render(name){
  if(!states[name])throw Error('Unknown review state '+name);
  const [rate,count]=states[name];
  commands='';hud='';record=true;
  let now=0,seed=1401;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const els={gl:{getContext:()=>gl},hud:canvas(true),sessions:{children:[]}};
  const context=vm.createContext({console,performance:{now:()=>now},program,URLSearchParams,
    location:{search:''},bonfireTerminal:true,Math:Object.assign(Object.create(Math),{random}),
    document:{body:{},getElementById:k=>els[k]||{},createElement:()=>canvas(false)},
    innerWidth:w,innerHeight:h,devicePixelRatio:1,addEventListener(){},requestAnimationFrame(){}});
  vm.runInContext(js,context);
  const advance=vm.runInContext('()=>frame()',context);
  const set=(r,c=[])=>context.setBonfireState(demo(name,r,count,c));
  const impact=name==='five-dollar',tier=name==='tier-change';
  set(tier?3.5:impact?1.8:rate);
  record=false;
  // Simulate at 24 Hz. Only the final frame's GL calls are recorded.
  const end=impact?124:120;
  for(let i=1;i<=end;i++){
    now=i*1000/24;
    if(impact&&i===79)set(rate,[{i:0,usd:5}]);
    if(tier&&i===111)set(rate,[{i:1,usd:1.25}]);
    if(name==='campfire'&&i===103)set(rate,[{i:0,usd:.12}]);
    if(name==='inferno'&&i===88)set(rate,[{i:1,usd:1}]);
    if(name==='inferno'&&i===107)set(rate,[{i:3,usd:.25}]);
    if(i===end){
      record=true;hud='';
      vm.runInContext("buffers=null;overlayKey='';",context);
    }
    advance();
  }
  emit('if(glGetError()!=GL_NO_ERROR){fprintf(stderr,"GL rendering failed\\n");return 1;}');
  // All triage frames share a single instant of the same scene.
  // Repaint the actual HUD on fresh copies of the framebuffer for each.
  const files=[];
  for(const title of triage?(names.length?names:cards):[name]){
    if(triage){
      hud='';
      setCard(title);
    }
    emit('glReadPixels(0,0,W,H,GL_RGBA,GL_UNSIGNED_BYTE,pixels);surface(pixels,W,H);');
    emit(hud);
    if(cellLayer)emit(compositeCells(cellLayer,w,h,grid));
    const file=path.join(dest,title+(overlay?'-sessions':'')+(interaction?'-interaction':'')+(preview?'-preview':'')+'.png');
    files.push(file);
    emit('save('+quote(file)+',pixels,W,H);');
  }
  function setCard(title){
    context.setBonfireState(demo(title,rate,count));
    vm.runInContext('drawOverlay(innerWidth,innerHeight,5)',context);
  }
  fs.writeFileSync(path.join(work,'render.c'),native.replace('// COMMANDS',()=>commands));
  await run('clang',['-DW='+w,'-DH='+h,'-framework','OpenGL','-framework','CoreGraphics','-framework','CoreText',
    '-framework','ImageIO','-framework','CoreFoundation','render.c','-o','render']);
  await run('./render',[]);
  for(const file of files)console.log(file);
}
try {
  for(const size of selected?[selected]:reviewCards?Object.keys(sizes):['905x680','1504x867']){
    grid=sizes[size];
    w=quick?Math.round(grid.w/2):grid.w;
    h=quick?Math.round(grid.h/2):grid.h;
    dest=size==='1504x867'?root:path.join(root,size);
    fs.mkdirSync(dest,{recursive:true});
    for(const name of triage?['campfire']:names.length?names:Object.keys(states))await render(name);
  }
}
finally{fs.rmSync(work,{recursive:true,force:true});}
