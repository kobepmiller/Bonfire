import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {setTimeout as wait} from 'node:timers/promises';
import {Dashboard,runTerminal,streamFrame} from '../terminal.mjs';
import {changedRuns,paintCells,streamLayers} from '../cells.mjs';
import {demo} from '../demo.mjs';

test('streamed cards are local terminal cells, with a picture fallback and a fully transparent cleanup',async t=>{
  for(const [cols,rows] of [[157,45],[100,38],[78,45]]){
    const ui=new Dashboard({mode:'kitty',picture:false,preview:()=>({route:'hosted',pane:'%2',text:'Hello\nReady?\x1b]0;ignored\x07'}),
      send:async()=>({note:'Reply delivered'})});
    t.after(()=>ui.dismiss());
    ui.receive(demo(0,0));
    const draw=()=>streamLayers(ui.draw(cols,rows,0,true));
    ui.hover=ui.current.key;
    await ui.preview(ui.current.key);
    const {page,cells}=draw();
    assert.ok(page.sessions[0].hovered);
    assert.equal(page.preview,null);
    assert.doesNotMatch(JSON.stringify(page),/Ready/);
    assert.ok(cells.y>=rows*.15&&cells.rows.length<=rows*.70);
    assert.equal(cells.width,Math.round(cols*(cols<100?.90:.62)));
    assert.ok(cells.rows.every(row=>row.length===cells.width&&row.every(c=>c.bg!==undefined)));
    const printed=paintCells(null,cells);
    assert.match(printed,/48;2;/);
    assert.match(printed,/Write a reply/);
    assert.doesNotMatch(printed,/Ptmux|\x1b\]0;/);
    assert.equal(paintCells(cells,draw().cells),'');
    ui.picture=true;
    assert.ok(draw().page.preview);
    assert.equal(draw().cells,null);
    ui.picture=false;
    ui.reply();ui.edit('Yes');
    const draft=draw().cells;
    assert.match(paintCells(null,draft),/Yes█/);
    ui.edit('!');
    const change=paintCells(draft,draw().cells);
    assert.match(change,/!█/);
    assert.doesNotMatch(change,/Ready|Hello/);
    await ui.edit('\r');
    const note=draw();
    assert.equal(note.page.toast,null);
    assert.match(paintCells(null,note.cells),/Reply delivered/);
    ui.toastUntil=0;
    assert.equal(draw().cells,null);
    const clear=paintCells(cells,null);
    const expected=cells.rows.map((_,i)=>'\x1b['+(cells.y+i+1)+';'+(cells.x+1)+'H\x1b[0m'+' '.repeat(cells.width)).join('');
    assert.equal(clear,expected+'\x1b[0m');
    assert.equal([...changedRuns(cells,null)].length,cells.rows.length);
  }
  assert.match(streamFrame('a',{columns:80,rows:24},12,0),/,z=-1073741825,/);
});

// Track the pane's ordinary cursor, SGR, erase and text writes independently
// of the images sent to the outer terminal through tmux.
function paneGrid(columns,rows){
  const opaque=new Uint8Array(columns*rows),text=Array(opaque.length).fill(' ');
  const frameCounts=[];
  let pos=0,bg=0;
  function write(chunk){
    if(chunk.startsWith('\x1bPtmux;')){
      if(chunk.includes('_Ga=T,'))frameCounts.push(countOutside());
      return;
    }
    for(const [,args,op,char] of chunk.matchAll(/\x1b\[([?>]?[\d;]*)([a-zA-Z])|([^\x1b])/gu)){
      if(char){text[pos]=char;opaque[pos++]=bg;continue;}
      if(/^[?>]/.test(args))continue;
      const codes=args.split(';').map(Number);
      if(op==='H')pos=(codes[0]-1)*columns+codes[1]-1;
      if(op==='J'&&args==='2'){opaque.fill(bg);text.fill(' ');}
      if(op==='m')for(let i=0;i<codes.length;i++){
        const code=codes[i];
        if(code===0||code===49)bg=0;
        if((code>=40&&code<=47)||(code>=100&&code<=107))bg=1;
        if(code===48||code===38){
          if(code===48)bg=1;
          i+=codes[i+1]===2?4:2;
        }
      }
    }
  }
  function countOutside(card){
    let count=0;
    for(let i=0;i<opaque.length;i++){
      const x=i%columns,y=Math.floor(i/columns);
      const inside=card&&x>=card.x&&x<card.x+card.width&&y>=card.y&&y<card.y+card.rows.length;
      if(inside)assert.equal(opaque[i],1);
      else count+=opaque[i];
    }
    return count;
  }
  return Object.assign(new EventEmitter(),{columns,rows,write,countOutside,text,frameCounts});
}

test('stream readiness clears warm-up blocks before the first image and after retry, leaving zero background cells outside the card',async t=>{
  const output=paneGrid(78,30),input=new PassThrough();
  input.setRawMode=()=>{};
  const host=Object.assign(new EventEmitter(),{stdin:input,stdout:output,env:{BONFIRE_PANE:'1'}});
  const streams=[],grid={columns:78,rows:29}; // include the unused last pane row
  class Renderer {
    constructor(out,callbacks){Object.assign(this,callbacks,{grid});}
    start(){streams.push(this);}
    update(page){this.page=page;}
    close(){}
    report(){return '';}
  }
  const state=demo(0,0),preview=()=>({route:'hosted',text:'Ready.'});
  const ref=new Dashboard({mode:'kitty',picture:false,preview});
  ref.receive(state);
  await ref.preview(ref.current.key);
  const card=streamLayers(ref.draw(grid.columns,grid.rows,0,true)).cells;
  ref.dismiss();
  const until=async check=>{
    const end=Date.now()+5000;
    while(!check()){assert.ok(Date.now()<end,'timed out waiting for terminal output');await wait(10);}
  };
  t.after(()=>{host.emit('SIGTERM');input.destroy();});
  runTerminal({mode:'kitty',stream:true,picture:false},{start:receive=>receive(state),stop(){},preview},assert.fail,host,Renderer);
  for(let attempt=0;attempt<2;attempt++){
    await until(()=>streams[attempt]&&output.countOutside()>0);
    const stream=streams[attempt];
    stream.ready();
    // Deliver immediately, before the slower dashboard timer gets a turn.
    stream.draw('YWJj',grid);
    assert.equal(output.countOutside(),0);
    assert.ok(output.text.every(c=>c===' '));
    await until(()=>stream.page);
    assert.equal(output.countOutside(),0);
    input.write('p');
    await until(()=>output.text.includes('╭'));
    assert.equal(output.countOutside(card),0);
    stream.draw('YWJj',grid);
    assert.equal(output.countOutside(card),0);
    assert.deepEqual(output.frameCounts.splice(0),[0,card.width*card.rows.length]);
    input.write('?');
    await until(()=>stream.page.panel?.kind==='help');
    assert.equal(output.countOutside(),0);
    input.write('?');
    if(!attempt)stream.fallback();
  }
});
