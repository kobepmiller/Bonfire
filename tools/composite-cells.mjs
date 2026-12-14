// Overlay the same cell runs the TTY receives on a rendered framebuffer.
// render-review supplies the offscreen Core Graphics surface and label().
import {changedRuns} from '../cells.mjs';

export function compositeCells(cells,w,h,{columns,rows}){
  const cw=w/columns,ch=h/rows;
  const fontSize=Math.min(cw/.602,ch*.86);
  const fills=[],text=[];
  for(const run of changedRuns(null,cells)){
    const {x,y,width,bg,fg,bold}=run;
    const left=Math.round(x*cw),right=Math.round((x+width)*cw);
    const top=Math.round(y*ch),bottom=Math.round((y+1)*ch);
    const color=c=>'CGContextSetRGBFillColor(g,'+[c>>16,c>>8&255,c&255].map(v=>v/255)+',1);';
    fills.push(color(bg),'CGContextFillRect(g,CGRectMake('+[left,top,right-left,bottom-top]+'));');
    if(!run.text.trim())continue;
    const args=[JSON.stringify(run.text),bold?'"Menlo-Bold"':'"Menlo"',fontSize,x*cw,(y+.5)*ch,0,width*cw];
    text.push(color(fg),'label('+args+');');
  }
  return fills.concat(text).join('\n');
}
