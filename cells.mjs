// The stream is a background image. Keep the text grid local to the pane.
// Coordinates in this module are zero based, including the outer border.
const base=0x0b1428, bar=0x182744, ink=0xeaf2ff, dim=0x9eafc9, gold=0xffd18a;
const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const glyphs=text=>/^[\x20-\x7e]*$/.test(text)?text:Array.from(segments.segment(text),g=>g.segment);
const wide=/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Emoji_Presentation}|\ufe0f/u;

function block(x,y,width,lines,tint,card){
  const rows=[];
  function row(){
    const cells=Array.from({length:width},()=>({ch:' ',fg:ink,bg:base}));
    rows.push(cells);
    return (start,text,fg=tint,bg=base,bold=false,end=width)=>{
      let i=start;
      for(const ch of glyphs(text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' '))){
        const size=wide.test(ch)?2:1;
        if(i+size>end)break;
        if(/^\p{Mark}/u.test(ch))continue;
        cells[i++]={ch,fg,bg,bold};
        if(size===2)cells[i++]={ch:'',fg,bg,bold};
      }
    };
  }
  const edge='─'.repeat(width-2);
  row()(0,'╭'+edge+'╮');
  for(const {kind,text} of lines){
    const put=row();
    put(0,'│');put(width-1,'│');
    const header=kind==='title',button=['reply','keys','confirm','move'].includes(kind);
    const fill=header||button||kind==='input'?bar:base;
    const fg=header||button||kind==='activity'?tint:kind==='warning'||kind==='prompt'?gold:
      ['meta','hint','user','tool'].includes(kind)?dim:ink;
    if(fill!==base)put(1,' '.repeat(width-2),fg,fill);
    put(2,text,fg,fill,header||button,width-2);
    if(kind==='input')put(1,'▏',tint,bar,true);
  }
  const bottom=row();
  bottom(0,'╰'+edge+'╯');
  if(card?.max){
    const index=1+Math.round((lines.length-1)*(1-card.offset/card.max));
    rows[index][width-1].ch='█';
    const label=card.newBelow?' ↓ new below ':' '+(card.max-card.offset+1)+' / '+(card.max+1)+' ';
    bottom(width-label.length-3,label,card.newBelow?gold:tint,base,true);
  }
  return {x,y,width,rows};
}

export function streamLayers(frame){
  const {lanes,overflow,...page}=frame;
  const card=page.preview;
  if(card?.native){
    page.preview=null;
    return {page,cells:block(card.x,card.y,card.width,card.rows,card.tint,card)};
  }
  const toast=page.toast;
  if(toast?.native){
    page.toast=null;
    return {page,cells:block(toast.x,toast.y,toast.width,toast.lines.map(text=>({kind:'body',text})),toast.tint)};
  }
  return {page,cells:null};
}

function same(a,b){
  return a===b||!!(a&&b&&a.ch===b.ch&&a.fg===b.fg&&a.bg===b.bg&&a.bold===b.bold);
}

// Emit only changed runs, including plain default-background spaces where
// a card moved, shrank or disappeared. An unchanged frame costs zero bytes.
export function* changedRuns(previous,next){
  if(!previous&&!next)return;
  const top=Math.min(previous?.y??Infinity,next?.y??Infinity);
  const bottom=Math.max(previous?previous.y+previous.rows.length:0,next?next.y+next.rows.length:0);
  const start=Math.min(previous?.x??Infinity,next?.x??Infinity);
  const end=Math.max(previous?previous.x+previous.width:0,next?next.x+next.width:0);
  for(let y=top;y<bottom;y++){
    const before=previous?.rows[y-previous.y],after=next?.rows[y-next.y];
    let run;
    for(let x=start;x<end;x++){
      const old=before?.[x-previous.x],cell=after?.[x-next.x];
      const changed=!same(old,cell);
      if(run&&(!changed||run.fg!==cell?.fg||run.bg!==cell?.bg||run.bold!==cell?.bold)){
        yield run;run=null;
      }
      if(!changed)continue;
      run??={x,y,fg:cell?.fg,bg:cell?.bg,bold:cell?.bold,text:'',width:0};
      run.text+=cell?.ch??' ';
      run.width++;
    }
    if(run)yield run;
  }
}

const rgb=c=>[c>>16,c>>8&255,c&255].join(';');
export function paintCells(previous,next){
  let out='';
  for(const {x,y,fg,bg,bold,text} of changedRuns(previous,next)){
    out+='\x1b['+(y+1)+';'+(x+1)+'H\x1b[0';
    if(bg!==undefined)out+=(bold?';1':'')+';38;2;'+rgb(fg)+';48;2;'+rgb(bg);
    out+='m'+text;
  }
  return out?out+'\x1b[0m':'';
}
