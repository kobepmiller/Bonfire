// Produce an offline, synthetic example using the live app's exact shaders,
// heat calculation, placement and timing. No server or local session access.
import {webPage} from '../display.mjs';
import fs from 'node:fs';
import { fireLevel, fireName, fireState, makeChange } from '../usage.mjs';
const dir=new URL('../dist/',import.meta.url);
fs.mkdirSync(dir,{recursive:true});
const source=webPage();
const sample=`
const rateSlider=document.querySelector('#rate');
let elapsed=0, ticks=0, carry=0;
let selectedWindow=0;
const preview=(index=selectedWindow,charges=[])=>{
  selectedWindow=index;
  const rate=Number(rateSlider.value);
  const fire=fireState(rate*1.25,rate*10);
  const active=rate>0;
  const total=[25.20,64.38,113.61][index]+elapsed;
  const windows=['1h','6h','24h'];
  S={index,windows,window:windows[index],words:['the last hour','the last 6 hours','the last day'][index],
     ...fire,total,tokens:Math.floor(total*12400),nBurning:Number(active),reading:null,
     sessions:[{name:'Sample session',key:'sample',tool:'codex',burning:active,spent:total,
      perMin:rate,charges,status:active?money(rate)+'/min':'idle'}]};
  renderState();
  document.getElementById('price').textContent=money(rate)+'/min';
  $('hint').textContent='Offline demo   ·   Drag the slider to change the flow   ·   1  2  3   Change window';
};
rateSlider.oninput=()=>preview();
setInterval(()=>{
  const rate=Number(rateSlider.value);
  const charges=[];
  if (++ticks%30===0 && rate>0) {
    const usd=rate/2;
    const change=makeChange(usd,carry);
    carry=change.carry;
    charges.push({usd,pieces:change.pieces});
    elapsed+=usd;
  }
  preview(selectedWindow,charges);
},1000);
addEventListener('keydown',e=>{ if(/^[123]$/.test(e.key)) preview(+e.key-1); });
preview();
`;
const html=source.replace('const pending=new Map();', 'const pending=new Map();\n'+[fireLevel,fireName,fireState,makeChange].map(f=>String(f).replace(/^export /,'')).join('\n'))
  .replace('<title>Bonfire</title>','<title>Bonfire · Interactive demo</title>')
  .replace('Live session spend','Demo  <input type="range" id="rate" aria-label="Sample dollars per minute" min="0" max="12" step="0.01" value="0.22"> <output style="font-size:14px" id="price"></output>')
  .replace(/if\(!streamed\){\s*const events = new EventSource[\s\S]*?(?=\/\/ --+ WebGL plumbing)/,()=>sample+'\n')
  .replace(/async function jump\(key\)[\s\S]*?(?=function renderQuiet)/, "function jump(){dismissPeek();toast('This is a sample session.');} function readPeek(){return {text:'The new fire lighting is ready. Would you like to see the campfire or the ember first?'};}\n")
  .replace(/const token = [\s\S]*?(?=const money =)/,'')
  .replace(/b.onclick = .*;/,'b.onclick = () => preview(i);');
if (/fetch\(|new EventSource/.test(html)) throw Error('Unexpected transport in offline preview');
new Function(html.split('<script>')[1].split('</script>')[0]);
fs.writeFileSync(new URL('Bonfire-Web-Preview.html',dir),html);
