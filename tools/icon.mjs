// The app icon uses the same little fire as the terminal.
import {fireState} from '../usage.mjs';
import {Scene} from '../scene.mjs';
import {deflateSync,crc32} from 'node:zlib';
import fs from 'node:fs';
const scene=new Scene(160,160);
for(let i=0;i<38;i++) scene.frame(0.05,{index:0,...fireState(9,20),total:0,nBurning:1});
const word=n=>{const v=Buffer.alloc(4);v.writeUInt32BE(n);return v;};
function chunk(tag,body) {
  const data=Buffer.concat([Buffer.from(tag),body]);
  return Buffer.concat([word(body.length),data,word(crc32(data))]);
}
const header=Buffer.from('89504e470d0a1a0a','hex');
const entries=[];
for(const [key,n] of Object.entries({icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024})){
  const scan=Buffer.alloc(n*(4*n+1));
  for(let y=0;y<n;y++) for(let x=0;x<n;x++){
    const u=(x+0.5)/n-0.5,v=(y+0.5)/n-0.5;
    const i=y*(4*n+1)+4*x+1;
    const edge=0.15-Math.hypot(Math.max(0,Math.abs(u)-0.265),Math.max(0,Math.abs(v)-0.265));
    if(edge<0) continue;
    const c=scene.pixels[Math.floor(80+u*157)+160*Math.floor(92+v*157)];
    scan[i]=c>>16;scan[i+1]=c>>8;scan[i+2]=c;scan[i+3]=Math.round(Math.min(1,edge*n)*255);
  }
  const png=Buffer.concat([header,chunk('IHDR',Buffer.concat([word(n),word(n),Buffer.from([8,6,0,0,0])])),
                          chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
  entries.push(Buffer.from(key),word(8+png.length),png);
}
const body=Buffer.concat(entries);
fs.writeFileSync(process.argv[2],Buffer.concat([Buffer.from('icns'),word(8+body.length),body]));
