// Render sample frames using exactly the same dashboard as the TTY.
import { Dashboard } from '../terminal.mjs';
import { demo } from '../demo.mjs';
import { prepareHistory, stateAt } from '../usage.mjs';
import { once } from 'node:events';
const ui = new Dashboard({mode:'kitty',demo:true});
const fps=15;
if(process.argv.includes('--sessions')) ui.togglePanel('sessions');
if(process.argv.includes('--help')) ui.togglePanel('help');
const embers=process.argv.includes('--embers');
for(let i=-42;i<(process.argv.includes('--animate')?fps*10:1);i++){
  const at=i/fps;
  const index=at<3.3?0:at<5.6?1:at<7.8?2:0;
  const sample=embers ? stateAt(prepareHistory([
    {key:'demo:0',tool:'codex',name:'Aurora renderer',t:-14000,usd:0.15,tokens:1450},
    {key:'demo:1',tool:'claude',name:'Build the command palette',t:-3000,usd:0.156,tokens:880},
    {key:'demo:2',tool:'codex',name:'Integration tests',t:-900000,usd:2.11,tokens:20032}
  ]),0,index) : demo(index,at+0.54,at+0.54-1/fps);
  ui.receive(sample);
  if (i===94 || i===113) ui.select(ui.current.key);
  const {w,h,pixels}=ui.draw(116,36,1/fps);
  if (i<0) continue;
  process.stdout.write(JSON.stringify({w,h})+'\n');
  if(!process.stdout.write(Buffer.from(pixels.buffer))) await once(process.stdout,'drain');
}
