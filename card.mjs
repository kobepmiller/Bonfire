import {QUICK_KEYS,cleanReply} from './triage.mjs';
import {conversationText,conversationPrefix} from './display.mjs';

// Input is modal: even ordinary fire shortcuts are plain text while drafting.
export function editDraft(target,key){
  const text=Array.from(target.draft),i=target.cursor;
  if(key==='\x7f'||key==='\b'){if(i){text.splice(i-1,1);target.cursor--;}}
  else if(key==='\x1b[3~')text.splice(i,1);
  else if(key==='\x1b[D')target.cursor=Math.max(0,i-1);
  else if(key==='\x1b[C')target.cursor=Math.min(text.length,i+1);
  else if(key==='\x1b[H'||key==='\x01')target.cursor=0;
  else if(key==='\x1b[F'||key==='\x05')target.cursor=text.length;
  else if(!key.startsWith('\x1b')){
    const add=Array.from(cleanReply(key)).slice(0,4000-text.length);
    text.splice(i,0,...add);
    target.cursor+=add.length;
  }
  target.draft=text.join('');
}

// Estimate canvas advances in monospace cells before allocating click areas.
function glyphWidth(c,proportional){
  if(/[\u2e80-\u9fff\uac00-\ud7af\uff01-\uff60]|\p{Extended_Pictographic}/u.test(c))return 2;
  if(!proportional)return 1;
  if(/[MWmw@%]/.test(c))return 1.7;
  if(/[Iijlft .,:'·]/.test(c))return .62;
  return /[A-Z]/.test(c)?1.35:1;
}

// A paragraph keeps its left edge. List markers and prompts sit to the
// left of their text, even for a nested or multi-digit numbered choice.
function wrap(text,n,hanging=false,proportional=false){
  return text.split('\n').flatMap(line=>{
    const result=[];
    const indent=hanging?' '.repeat(Math.min(n-2,conversationPrefix(line).length)):'';
    let prefix='';
    while(line){
      let end=0,used=prefix.length;
      for(const c of line){
        used+=glyphWidth(c,proportional);
        if(used>n)break;
        end+=c.length;
      }
      if(end===line.length)break;
      const space=line.lastIndexOf(' ',end);
      const cut=space>(prefix?0:indent.length)?space:end;
      result.push(prefix+line.slice(0,cut).trimEnd());
      line=line.slice(cut).trimStart();
      prefix=indent;
    }
    return result.concat(prefix+line);
  });
}
export const writable=item=>['queue','background','hosted'].includes(item?.route)&&!item.numbered;

function conversationRows(peek,n,stream,native,readable){
  const {item}=peek;
  const key=[n,stream,native].join(':');
  if(peek.wrap?.item===item&&peek.wrap.key===key)return peek.wrap.rows;
  const turns=item?.turns?.length?item.turns:[
    {role:'assistant',text:item?.text||(item?.tool?'':'No messages recorded yet.')}
  ];
  const rows=[];
  for(const turn of turns){
    const id=turn.id??turn.text.slice(0,64);
    const text=readable(turn.role==='tool'?turn.text:conversationText(turn.text));
    if(!text)continue;
    const user=turn.role==='user',previous=rows.at(-1);
    // A run of tools belongs to the response. Keep the separator in the
    // scrollable body so paging and the position marker count it too.
    if(previous?.text&&user!==(previous.kind==='user')&&!text.startsWith('\n')){
      rows.push({kind:'gap',text:'',id:id+':before'});
    }
    if(turn.role!=='tool'){
      const value=user?(native||stream?'❯ ':'> ')+text:text;
      const parts=wrap(value,n,true,!user&&stream&&item?.route!=='hosted');
      parts.forEach((text,i)=>rows.push({kind:user?'user':'body',text,id:id+':'+i}));
    }else{
      const current=turn===turns.at(-1)&&turn.text===item?.tool;
      const raw=(current?'Using ':'Used ')+text.replace(/\s+/g,' ');
      let first='',width=0;
      for(const c of raw){
        width+=glyphWidth(c,false);
        const more=first.length+c.length<raw.length;
        if(width>(more?n-1:n)){first+='…';break;}
        first+=c;
      }
      rows.push({kind:turn.role,id,text:first});
    }
  }
  peek.wrap={key,item,rows};
  return rows;
}

export function cardLayout(peek,s,width,rows,stream,now,native=false){
  const item=peek.item||{};
  const {route}=item;
  const hosted=route==='hosted',editing=peek.draft!==undefined;
  const status=s.yourTurn?s.status:s.burning?'burning':s.status||'quiet';
  const agent=s.tool==='codex'?'Codex':'Claude';
  const age=Math.max(0,Math.floor((now-item.t)/1000));
  const when=hosted?'Hosted':!item.t?'Transcript':age<60?'just now':age<3600?Math.floor(age/60)+'m ago':Math.floor(age/3600)+'h ago';
  const n=width-(stream?3:4);
  const readable=text=>stream||native?text:text.replace(/[❯›→]/g,'>').replace(/[•◦▪‣●]/g,'-').replace(/[^\x20-\x7e\n]/gu,'?');
  const title=wrap(readable(s.name),n,false,stream);
  if(title.length>2)title.splice(1,Infinity,title[1].slice(0,n-1)+'…');
  const wrapped=conversationRows(peek,n,stream,native,readable);
  const activity=item.tool&&!item.turns?.length;
  const card=[],actions=[];
  const line=(kind,text='')=>card.push({kind,text});
  const canReply=writable(item);
  let input=[];
  if(editing){
    const chars=Array.from(peek.draft);
    const cursor=native?'█':stream?'▏':'|';
    chars.splice(peek.cursor,0,cursor);
    const parts=wrap(readable(chars.join('').replace(/\t/g,'    ')),n-2,true);
    const active=parts.findIndex(l=>l.includes(cursor));
    const visible=Math.max(1,Math.min(5,rows-title.length-Number(!!activity)-5));
    const from=Math.max(0,Math.min(parts.length-visible,active-1));
    input=parts.slice(from,from+visible);
  }
  const confirm=!!peek.confirm&&item.moveToken===peek.confirm;
  const canMove=route==='elsewhere'&&!!item.moveToken;
  const warnings=confirm?wrap('Closes it in the other tab and reopens it here.',n):[];
  const foot=warnings.length+Number(!!activity)+(hosted&&!editing?1:0)+(editing?input.length+1:1);
  const room=rows-title.length-foot-2;
  const prompt=hosted&&item.numbered&&item.prompt?wrap(readable(item.prompt),n,true):[];
  const pinned=prompt.length>room-1?prompt.slice(-Math.max(1,room-1)):prompt;
  const limit=Math.max(1,room-pinned.length);
  const max=peek.maxOffset=Math.max(0,wrapped.length-limit);
  const previous=peek.viewport;
  const end=wrapped.at(-1)?.id;
  let offset=peek.offset||0;
  // An offset alone drifts as new rows arrive or a turn ages out. Keep
  // the visible first line pinned to its message and wrapped line number.
  if(offset>0&&previous&&(previous.rows!==wrapped||previous.limit!==limit)){
    const index=wrapped.findIndex(row=>row.id===previous.top);
    offset=max-Math.max(0,index);
    if(end!==previous.end)peek.newBelow=true;
  }
  peek.offset=offset=Math.max(0,Math.min(max,offset));
  if(!offset)peek.newBelow=false;
  const visible=wrapped.slice(max-offset,max-offset+limit);
  peek.viewport={top:visible[0]?.id,end,rows:wrapped,limit};
  const lines=visible.map(row=>row.text);
  for(const part of title)line('title',part);
  const source=hosted?'Hosted':route==='background'?'Background':'Transcript';
  const meta=agent+' · '+source+' · '+status;
  line('meta',meta+(max?(n<36?' · ↕':' · scroll'):''));
  if(activity)line('activity','Using '+(item.tool.length>n-6?item.tool.slice(0,n-7)+'…':item.tool));
  for(const {kind,text} of visible)line(kind,text);
  for(const text of pinned)line('prompt',text);
  line('gap');
  if(hosted&&!editing){
    const label=n>=35?'Send key':'';
    const extra=n-label.length-5;
    let text=label;
    for(const [i,key] of QUICK_KEYS.entries()){
      const step=Math.floor(extra/QUICK_KEYS.length)+Number(i<extra%QUICK_KEYS.length);
      const span=step+(key==='Enter'?3:key==='Esc'?2:0);
      actions.push({action:'quick',press:key,row:card.length,x:text.length+(stream?1.5:2),w:span});
      const keycap='['+key+']';
      text+=keycap.padStart(Math.floor((span+keycap.length)/2)).padEnd(span);
    }
    line('keys',text);
    card.at(-1).label=label;
  }
  if(editing){
    for(const part of input)line('input',' '+part);
    line('hint',peek.sending?'Sending…':n<36?'Enter send    Esc cancel':'Enter send   Shift+Enter line   Esc cancel');
  }else if(canReply){
    actions.push({action:'reply',row:card.length,x:0,w:width});
    line('reply','R   Write a reply…');
  }else if(canMove){
    if(confirm){
      for(const part of warnings)line('warning',part);
      const half=Math.floor(width/2);
      actions.push({action:'cancel',row:card.length,x:0,w:half},{action:'confirm',row:card.length,x:half,w:width-half});
      line('confirm','  Cancel'.padEnd(half)+'  Move here');
    }else{
      actions.push({action:'move',row:card.length,x:0,w:width});
      line('move','Open in another tab'.padEnd(n-12)+'[Move here]');
    }
  }else{
    line('hint',item.numbered?'Numbered prompt · use a key above':
      route==='elsewhere'?'Open in another tab':route==='demo'?'Sample session':
      route==='replay'?'Replay · read only':'Preview only');
  }
  return {width,rows:card,lines,actions,agent:agent+(max?' · scroll':''),when,hosted,canReply,editing,offset,max,newBelow:peek.newBelow};
}

// Layout and hit boxes share the same cell coordinates in every renderer.
export function chooserLayout(choice,cols,height){
  const width=Math.min(56,cols-2),n=width-4,half=Math.floor(width/2);
  const rows=[],actions=[];
  const add=(kind,text='',props)=>rows.push({kind,text,...props});
  const tall=height>=28;
  add('title','New session');
  add('meta','Choose an agent and a recent folder');
  if(tall)add('gap');
  const selected=choice.tool==='claude'?0:1;
  for(let i=0;i<2;i++)actions.push({action:'tool',press:i,x:i*half,w:half,row:rows.length});
  add('tools',(selected?'  Claude':'• Claude').padEnd(half)+(selected?'• Codex':'  Codex'),{selected});
  if(tall)add('gap');
  choice.folders.forEach((cwd,i)=>{
    const home=process.env.HOME;
    let label=home&&cwd.startsWith(home+'/')?'~'+cwd.slice(home.length):cwd;
    if(label.length>n-5)label='…'+label.slice(-(n-6));
    const current=i===choice.index;
    const text=(current?'> ':'  ')+(i+1)+'  '+label;
    actions.push({action:'folder',press:i,x:0,w:width,row:rows.length,h:tall?2:1});
    add('folder',text,{current,label,index:i,span:tall?2:1});
    if(tall)add('gap');
  });
  if(!choice.folders.length)add('body','No recent project folders found.');
  if(tall)add('gap');
  if(choice.folders.length){
    actions.push({action:'start',x:0,w:width,row:rows.length});
    add('start',choice.pending?'Starting…':'Enter   Start session');
  }
  add('hint','← → Agent     ↑ ↓ Folder     Esc Cancel');
  return {width,rows,actions,chooser:true};
}
