import {FlightBudget} from './display.mjs';

const GLYPH = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
};

// Five-bit rows for the small labels drawn inside the RGB scene. ANSI
// terminals use their own font at the same positions.
const letters={
  A:'0e11111f111111',B:'1e11111e11111e',C:'0f10101010100f',D:'1e11111111111e',
  E:'1f10101e10101f',F:'1f10101e101010',G:'0f10101311110f',H:'1111111f111111',
  I:'0e04040404040e',J:'0702020212120c',K:'11121418141211',L:'1010101010101f',
  M:'111b1515111111',N:'11191513111111',O:'0e11111111110e',P:'1e11111e101010',
  Q:'0e11111115120d',R:'1e11111e141211',S:'0f10100e01011e',T:'1f040404040404',
  U:'1111111111110e',V:'11111111110a04',W:'1111111515150a',X:'11110a040a1111',
  Y:'11110a04040404',Z:'1f01020408101f',
  a:'00000e010f110f',b:'10101e1111111e',c:'00000f1010100f',d:'01010f1111110f',
  e:'00000e111f100e',f:'0304040e040404',g:'00000f110f010e',h:'10101e11111111',
  i:'04000c0404040e',j:'0200060202120c',k:'101011121c1211',l:'0c04040404040e',
  m:'00001a15151515',n:'00001e11111111',o:'00000e1111110e',p:'00001e111e1010',
  q:'00000f110f0101',r:'00001619101010',s:'00000f100e011e',t:'04040e04040403',
  u:'0000111111110f',v:'00001111110a04',w:'0000111115150a',x:'0000110a040a11',
  y:'000011110f010e',z:'00001f0204081f',
  '*':'000a041f040a00','/':'01010204081010','-':'0000001f000000','_':'0000000000001f','+':'0004041f040400',
  '(':'02040808080402',')':'08040202020408','<':'00020408040200','>':'00080402040800',
  '#':'0a0a1f0a1f0a0a','…':'00000000000015',':':'00040000000400','!':'04040404040004',
  '"':'0a0a0000000000','%':'11120204080911',
  '?':'0e110102040004','&':'0c12140c15120d',"'":'04040800000000','@':'0e11151716100e',
};
for(const [key,code] of Object.entries(letters)) {
  GLYPH[key]=code.match(/../g).map(v=>parseInt(v,16).toString(2).padStart(5,'0'));
}

// A small software renderer shared by the RGB and half-block displays.
// Colors stay packed as 0xRRGGBB until the terminal transport encodes them.
const TAU = 2 * Math.PI;
const clamp = n => Math.max(0, Math.min(1, n));
const lerp = (a,b,t) => a + (b-a)*t;
const ease = t => (t = clamp(t), t*t*(3-2*t));
const rgb = (r,g,b) => (r<<16) | (g<<8) | b;
export function mix(a,b,t) {
  return rgb(lerp(a>>16,b>>16,t), lerp(a>>8&255,b>>8&255,t), lerp(a&255,b&255,t));
}
function add(a,b,t) {
  return rgb(Math.min(255,(a>>16)+(b>>16)*t), Math.min(255,(a>>8&255)+(b>>8&255)*t), Math.min(255,(a&255)+(b&255)*t));
}
function hash(n) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function noise(x,y=0) {
  const i = Math.floor(x), j = Math.floor(y);
  const k = i + j*913, a = ease(x-i), b = ease(y-j);
  return lerp(lerp(hash(k),hash(k+1),a),lerp(hash(k+913),hash(k+914),a),b);
}
function ramp(colors,x) {
  const u = clamp(x)*(colors.length-1), i = Math.min(colors.length-2,Math.floor(u));
  return mix(colors[i],colors[i+1],u-i);
}
// Midnight, northern lights and the last light of day.
const skies = [
  [0x0a0c27,0x24245d,0x77468a,0xf78b8b,0xbeb8ff,0x494384,0x29295c,0x121635,0x090b21,0x66417e,0x7d78d6,0xffecc9],
  [0x040e23,0x0b304f,0x156a87,0x93f5cc,0x64f9c9,0x275774,0x153954,0x0c1c36,0x041024,0x164960,0x44e9c2,0xe3fffa],
  [0x190e34,0x552258,0xd24c65,0xffbd77,0xffbd8d,0x853962,0x4f2550,0x271537,0x100e24,0x9e3d59,0xf39675,0xffdc89],
];
const fireColors = Array.from({length:256},(_,i) =>
  ramp([0x721035,0xde1935,0xff3820,0xff7212,0xffad1d,0xffdf48,0xfff39c,0xffffe6],i/255));
const note = [
  'aaaaaaaaaaaaaaaaa',
  'abbbbbbbbbbbbbbba',
  'abcbbbabbbabbbcba',
  'abbbbacaaacabbbba',
  'abbabacaacababbba',
  'abbbbacaaccabbbba',
  'abcbbbabbbabbbcba',
  'abbbbbbbbbbbbbbba',
  'aaaaaaaaaaaaaaaaa',
];
// Hanging lamp with a brass rim, shaded glass, and a warm wick.
const lantern = [
  '0000011100000',
  '0000120210000',
  '0001122211000',
  '0013333333100',
  '0122222222210',
  '0015555555100',
  '0013456543100',
  '0013457543100',
  '0013577753100',
  '0013577753100',
  '0013456543100',
  '0013344433100',
  '0125555555210',
  '0012222222100',
  '0000111110000',
];
const coin = [
  '..aaa..',
  '.abbba.',
  'abcbdda',
  'abcddda',
  'abbbbda',
  '.addda.',
  '..aaa..',
];

export class Scene {
  constructor(w,h,seed = 74) {
    this.resize(w,h);
    this.seed = seed;
    this.items = [];
    this.flights=new FlightBudget();
    this.sparks = [];
    this.streams = new Map();
    this.impact = 0;
    this.level = this.height = this.coalLevel = 0;
    this.time = 0;

    this.phase = 1;
    this.palette = skies[0];
    this.target = skies[0];
    this.view = 0;
    this.viewTarget = 0;
    this.zoom = 0;
    this.zoomTarget = 0;
    this.intro = true;
  }
  // A resize changes the raster only. Keep the orbit, particles, colors
  // and time continuous when the session list expands or collapses.
  resize(w,h) {
    this.w=w;
    this.h=h;
    this.pixels=new Uint32Array(w*h);
    this.heat=new Float32Array(w*h);
  }
  random() { return hash(++this.seed); }
  shift(index,focus,direction = 1) {
    this.oldPalette = this.palette;
    this.target = skies[index];
    this.phase = 0;
    this.lastView = this.view;
    this.viewTarget = this.view + direction*(this.intro ? 0.7 : 1.32);
    this.lastZoom = this.zoom;
    this.zoomTarget = focus ? 1 : 0;

    this.impact = 0;
    if (this.level) this.burst(0,0.25+this.level*0.5,0,Math.ceil(36*this.level),0.4+2.3*this.level);
  }
  point(x,y,c) {
    x = Math.round(x); y = Math.round(y);
    if (x>=0 && x<this.w && y>=0 && y<this.h) this.pixels[y*this.w+x] = c;
  }
  span(y,x1,x2,c) {
    y = Math.round(y);
    if (y<0 || y>=this.h) return;
    const a = Math.max(0,Math.round(x1)), b = Math.min(this.w-1,Math.round(x2));
    if (b >= a) this.pixels.fill(c,y*this.w+a,y*this.w+b+1);
  }
  rect(x,y,w,h,c) {
    for (let i=0; i<h; i++) this.span(y+i,x,x+w-1,c);
  }
  line(x,y,u,v,c) {
    const n = Math.ceil(Math.max(Math.abs(x-u),Math.abs(y-v))) || 1;
    for (let i=0; i<=n; i++) this.point(lerp(x,u,i/n),lerp(y,v,i/n),c);
  }
  poly(p,c) {
    const bottom = Math.min(this.h-1,Math.ceil(Math.max(...p.map(q=>q[1]))));
    for (let y=Math.max(0,Math.ceil(Math.min(...p.map(q=>q[1])))); y<=bottom; y++) {
      let a=Infinity,b=-Infinity;
      for (let i=0; i<p.length; i++) {
        const [x1,y1]=p[i], [x2,y2]=p[(i+1)%p.length];
        if ((y1<=y) === (y2<=y)) continue;
        const x = lerp(x1,x2,(y-y1)/(y2-y1));
        a=Math.min(a,x); b=Math.max(b,x);
      }
      this.span(y,a,b,c);
    }
  }
  ellipse(x,y,rx,ry,c) {
    for (let j=Math.ceil(y-ry); j<=y+ry; j++) {
      const d=rx*Math.sqrt(Math.max(0,1-((j-y)/ry)**2));
      this.span(j,x-d,x+d,c);
    }
  }
  glow(x,y,rx,ry,c,power) {
    const w=this.w, buf=this.pixels;
    const x1=Math.min(w-1,x+rx), y1=Math.min(this.h-1,y+ry);
    for (let j=Math.max(0,Math.ceil(y-ry)); j<=y1; j++) {
      const k=1-((j-y)/ry)**2;
      for (let i=Math.max(0,Math.ceil(x-rx)); i<=x1; i++) {
        const a=k-((i-x)/rx)**2;
        if (a>0) buf[j*w+i]=add(buf[j*w+i],c,power*a*a*a);
      }
    }
  }
  pine(x,y,h,c,rim,seed) {
    const dx = x<this.w/2 ? 1 : -1;
    const n = Math.max(3,Math.floor(h/9));
    for (let d=0;d<h;d++) {
      const u=d/h, jitter=hash(seed+d*53);
      let size=0.012*h;
      if (u<0.89) size += (0.026+0.21*u)*h*(0.58+0.42*((u*n)%1))*(0.75+0.32*jitter);
      this.span(y-h+d,x-size,x+size,c);
      if (rim && u<0.89 && jitter>0.46) this.point(x+dx*size,y-h+d,rim);
    }
  }
  landscape(t,clearance,labels) {
    const w=this.w, h=this.h, p=this.palette, buf=this.pixels;
    const pan=this.view*0.055 + 0.015*Math.sin(t*0.22);
    const skyLine=Math.round(h*0.526);
    const shore=Math.round(h*0.692);
    const mx=w*(0.142 - 0.023*Math.sin(pan*11)), r=Math.min(h*0.079,w*.09), my=Math.max(h*0.248,clearance+r);
    for (let y=0;y<skyLine;y++) buf.fill(ramp(p.slice(0,4),y/skyLine),y*w,(y+1)*w);

    // Slow, translucent curtains of light behind the peaks.
    const strength=0.11+0.38*this.aurora;
    for (let x=0;x<w;x++) {
      const u=x/w, v=u*5+pan+t*0.08;
      const ribbon=(0.24+0.09*Math.sin(2*v)+0.04*Math.sin(5.7*v)+0.07*noise(u*15,t*0.14))*h;
      const light=strength*(0.28+0.72*noise(u*90,t*0.33))*(0.5+0.5*Math.sin(v+3));
      for (let y=0;y<ribbon;y++) {
        const i=y*w+x, f=y/ribbon;
        buf[i]=add(buf[i],p[10],light*f*f*ease((1-f)*12));
      }
    }
    for (let i=1;i<w*h/260+24;i++) {
      const x=Math.floor(w*((hash(i*97)+pan*0.06)%1)), y=Math.floor(h*0.41*hash(i+3));
      // Keep high-contrast stars out of the small in-scene lettering.
      if(labels.some(tag=>x>=tag.left-3 && x<tag.left+tag.text.length*6+3 && Math.abs(y-tag.top-3)<7)) continue;
      const pulse=0.5+0.5*Math.sin(t*1.8+i);
      const color=mix(p[1],0xfffbff,(0.35+pulse*0.65)*(1-y/h));
      this.point(x,y,color);
      if (i%21===2 && h>65) {
        const edge=mix(p[1],color,0.56);
        this.line(x-1,y,x+1,y,edge); this.line(x,y-2,x,y+2,edge);
        this.point(x,y,0xfff3dd);
      }
    }
    this.glow(mx,my,r*3.8,r*3.8,p[4],0.36);
    this.glow(mx,my,r*1.67,r*1.67,p[11],0.5);
    this.ellipse(mx,my,r,r,p[11]);
    if (r>=7) {
      for (let j=0;j<12;j++) {
        const angle=hash(j+32)*TAU,d=hash(j+345)*r*0.75;
        this.ellipse(mx+Math.cos(angle)*d,my+Math.sin(angle)*d,r*0.095,r*0.065,mix(p[11],p[3],0.19));
      }
    }
    // Broken bands of cloud. Far layers move less than the foreground.
    for (let i=1;i<=17;i++) {
      const x=((1+hash(i*413)-t*0.003+pan*0.043)%1)*w, y=(0.26+0.16*hash(i*7))*h;
      const len=(0.03+0.08*hash(i*1124))*w;
      this.span(y,x-len*0.6,x+len*0.55,mix(p[2],p[3],0.52));
      if (h>80) this.span(y-1,x-len*0.2,x+len*0.49,mix(p[2],p[3],0.64));
    }
    const streak=(t%9)/1.35;
    if (streak<1) {
      for(let j=0;j<h*0.16;j++) {
        const x=Math.floor(w*(0.96-0.28*streak)+j), y=Math.floor(h*(0.05+0.24*streak)-j*0.38);
        if (y>=0 && x<w) buf[y*w+x]=add(buf[y*w+x],0xfff9de,Math.sin(Math.PI*streak)*(1-j/(h*0.16)));
      }
    }
    for (let k=0;k<3;k++) {
      for (let x=0;x<w;x++) {
        const u=x/w+pan*(0.24+0.21*k);
        const a=u*7.6+3.51*k+0.34;
        const peak=0.19*Math.abs(Math.sin(a*1.2))+0.075*noise(a*3.1)+0.013*noise(a*34);
        const top=Math.round(h*(0.523 - (1-k*0.29)*peak*(0.76+0.32*Math.cos(u*6.28)) + k*0.025));
        const side = Math.cos(a*1.2)*Math.sin(a*1.2);
        const lit=side>0 ? p[5+k] : mix(p[5+k],p[6+k],0.51);
        for (let y=top; y<=skyLine; y++) {
          let c=lit;
          if (!k && y-top<h*(peak-0.196)*(0.39+0.62*noise(a*18)) && noise(a*22,y*0.14)>0.2)
            c=mix(p[5],p[4],side>0?0.65:0.28);
          buf[y*w+x]=c;
        }
      }
    }
    for (let i=0;i<w*0.58;i++) {
      const x=Math.round(w*hash(18*i+7)), u=x/w;
      const height=h*(0.012+hash(147*i+98)*0.096)*(0.34+Math.abs(u-0.5)*1.7);
      this.pine(x,skyLine+1,height,p[7],null,i+1);
    }
    // Moon path and ripples across the lake.
    for (let y=skyLine+1;y<shore;y++) {
      const f=(y-skyLine)/(shore-skyLine), c=mix(p[9],p[7],f*0.84);
      buf.fill(c,y*w,(y+1)*w);
      for (let i=0;i<w/6;i++) {
        const x=hash(y*935+i)*w;
        const wave=0.5+0.5*Math.sin(t*2+i+y*8);
        const m=clamp(1-Math.abs(x-mx)/((0.77+f*1.25)*r));
        this.span(y,x,x+wave*w*0.025,mix(c,m>0 ? p[11]:p[10],(m*0.84+0.11)*wave));
      }
    }
    for (let side of [-1,1]) {
      const edge=side<0 ? 0 : w;
      for (let j=0;j<2;j++) {
        const width=w*(j ? 0.145 : 0.29);
        const color=p[j?8:7];
        const y=shore-h*(j?0.012:0.087);
        this.poly([[edge,y-h*0.16],[edge-side*width,y],[edge,y+h*0.009]],color);
        for(let i=0;i<(j?8:21);i++){
          const u=(i+0.45*hash(i+21))/ (j?8:21);
          const x=edge-side*width*(u+Math.sin(pan*10+i)*0.034);
          this.pine(x,y-h*0.14*(1-u),h*(0.07+0.23*hash(i+3*side+j))*(1.17-u),color,p[6],i);
        }
      }
    }
    // A projecting shelf of rock, with a band of reflected light at the shore.
    for (let x=0;x<w;x++) {
      const u=x/w, y0=Math.round(shore-h*(0.017*noise(13*u+pan)+0.072*(u-0.5)**2));
      for (let y=y0;y<h;y++) buf[y*w+x]=mix(p[7],p[8],clamp((y-y0)*4/h));
      this.point(x,y0,p[6]);
    }
    for(let i=0; i<w*h*0.009; i++) {
      const x=w*hash(351*i+9), y=h*(0.704+hash(374*i+71)*0.29);
      this.span(y,x,x+hash(i+36)*w*0.023, mix(p[8],p[6],hash(i+782)*0.4));
    }
    for (const side of [-1,1]) {
      for(let j=0; j<3; j++) {
        const u=[0.025,0.09,0.141][j]+Math.sin(pan*12+j+side)*0.024;
        const x=w*(side<0?u:1-u);
        const treeH=h*([0.684,0.481,0.31][j] + 0.058*Math.sin(j*2+side*4));
        this.pine(x,h*(0.815-0.043*j),treeH,p[8],mix(p[6],p[7],0.6),121+j);
      }
    }
  }
  // Perspective projection around the fire. Positive z is toward the camera
  // before the orbit. The last two components are magnification and depth.
  project(x,y,z) {
    const depth=8-z*this.cs-x*this.sn;
    const scale=this.unit*8/depth;
    return [this.w/2+(x*this.cs-z*this.sn)*scale, this.base+(1.88-y)*scale-1.88*this.unit,scale,depth];
  }
  hearth(t,front) {
    const rocks=[];
    for(let i=0;i<15;i++){
      const a=TAU*i/15, size=0.19+0.08*hash(i+93);
      const v=this.project(Math.cos(a)*1.59,0.02,Math.sin(a)*1.59);
      const near=v[3]<8;
      if (near===front) rocks.push([v,size,i]);
    }
    const hot=clamp(this.coalLevel*0.64+this.height*0.7);
    for (const [[x,y,s],size,i] of rocks.sort((a,b)=>b[0][3]-a[0][3])) {
      const r=size*s, shade=hash(114+i*10);
      const a=[x-r*1.21,y], b=[x-r*0.72,y-r*0.9], d=[x+r*0.43,y-r], e=[x+r*1.15,y-r*0.22], f=[x+r*0.53,y+r*0.35];
      const c=mix(0x333152,0xa84331,hot*(0.45+0.55*shade));
      this.ellipse(x,y+r*0.25,r*1.42,r*0.38,0x100d1e);
      this.poly([a,b,d,e,f,[x-r*0.63,y+r*0.34]],mix(0x19162d,0x3e1e28,hot));
      this.poly([a,b,d,e,[x+0.18*r,y-r*0.28]],c);
      this.poly([b,d,[x+0.18*r,y-r*0.28]],mix(0x65618e,0xff9643,hot*0.85));
    }
    if (front) return;
    this.ellipse(this.w/2,this.base,1.39*this.unit,0.26*this.unit,mix(0x090816,0x991e17,hot));
    for(let i=0;i<85;i++) {
      const a=TAU*hash(i+245), r=hash(i+266)*1.45;
      const [x,y,s]=this.project(Math.cos(a)*r,0,Math.sin(a)*r);
      const ember=hash(i+881)*(0.82+0.18*Math.sin(i+4*t));
      this.ellipse(x,y,s*0.085,s*0.042,mix(this.cold?0x777889:0x26243b,fireColors[Math.floor(ember*205)],hot));
    }
  }
  // Light the facets of individual split logs and paint their cut ends.
  logs(front) {
    const logs=[];
    for(let i=0;i<7;i++){
      const a=TAU*i/7, c=Math.cos(a), s=Math.sin(a);
      const near=this.project(c,0,s)[3]<8;
      if (near!==front) continue;
      const low=this.project(c*1.23,0.21,s*1.23);
      const high=this.project(c*0.14-s*0.25,0.25+this.level*0.58+hash(i+1)*0.22,s*0.14+c*0.25);
      logs.push([low,high,i]);
    }
    const hot=clamp(this.coalLevel*0.64+this.height*0.7);
    for(const [a,b,i] of logs.sort((a,b)=>b[0][3]-a[0][3])) {
      const [x,y,k]=a, r=k*(0.146+0.048*hash(i+18));
      const d=Math.hypot(x-b[0],y-b[1]) || 1;
      const dx=(y-b[1])/d, dy=(b[0]-x)/d;
      const offset=(p,u)=>[p[0]+dx*r*u,p[1]+dy*r*u];
      const side=dy>0?-1:1;
      this.poly([offset(a,-1),offset(a,1),offset(b,1),offset(b,-1)],0x251322);
      for (let j=0;j<5;j++) {
        const u=(j*0.4-1)*side, v=u+0.4*side;
        const lit=[0x361723,0x522026,0x772923,0xb9421c,0xff8e25][j];
        this.poly([offset(a,u),offset(b,u),offset(b,v),offset(a,v)],mix(0x352838,lit,hot));
        if (hot && j%2) {
          const p=offset(a,u), q=offset(b,v);
          this.line(...p,lerp(p[0],q[0],0.76),lerp(p[1],q[1],0.76),mix(0x39283a,0xff6317,hot*0.9));
        }
      }
      const end=mix(0x725059,0xe56925,hot);
      const width=r*(0.4+Math.abs(k/this.unit-1)*3.15);
      this.ellipse(x,y,width,r,0x311727);
      this.ellipse(x,y,width*0.79,r*0.76,end);
      this.ellipse(x,y,width*0.52,r*0.53,0x732a20);
      this.ellipse(x,y,width*0.29,r*0.31,end);
    }
  }
  coals(t) {
    if(this.cold){
      for(let j=0;j<18;j++){
        const v=j/18, x=this.w/2+this.unit*(.11*Math.sin(v*9-t*1.4)+.12*v);
        this.glow(x,this.base-this.unit*(.42+v*1.6),this.unit*.105,this.unit*.14,0xb5c3d1,.17*(1-v));
      }
    }
    if (this.coalLevel < 0.005) return;
    if(this.ember){
      const lick=Math.max(0,Math.cos(t*1.2))**24;
      for(let j=0;j<7*lick;j++)this.glow(this.w/2+this.unit*(.14+.04*Math.sin(t*8+j)),this.base-this.unit*(.39+j*.046),this.unit*.12,this.unit*.13,0xff7410,.61*lick);
    }
    const power=Math.sqrt(this.coalLevel);
    const size=this.unit;
    this.glow(this.w/2,this.base-size*0.19,1.39*size,0.49*size,0xff3510,(0.61+0.24*this.impact)*power);
    for(let i=1;i<=45;i++) {
      const a=i*2.4, r=0.23+hash(i*10)*0.91;
      const [x,y,k]=this.project(Math.cos(a)*r,0.14+hash(i*267)*0.21,Math.sin(a)*r);
      const light=power*(0.6+0.3*Math.sin(t*(1.5+hash(i)*2)+i)+0.12*this.impact);
      this.glow(x,y,k*0.16,k*0.084,0xff4410,light);
      this.span(y,x,x+k*0.05,mix(0x54202b,0xff9b26,clamp(light)));
    }
  }
  flames(t,front) {
    if (!this.height) {this.heat.fill(0);return;}
    const {w,h,heat,pixels:buf,unit:s}=this;
    const power=0.55+0.45*ease((this.level-0.15)/0.18);
    const height=2.86*this.height*s;
    const radius=s*(0.25+0.87*this.level);
    const base=this.base-0.3*s;
    heat.fill(0);
    // Each plume has a distinct source in the ring, updraft and curling tip.
    for(let i=0;i<(front?7:15);i++) {
      const a=i*2.399, d=(0.33+0.57*this.level)*(front?1:Math.sqrt(i/15));
      const origin=this.project(Math.sin(a)*d,front?0.24:0.36,Math.cos(a)*d);
      if (front && origin[3]>8) continue;
      const swing=t*(2.8+hash(i*584)*2.6)+i*4.8;
      const tall=height*(front?0.32+0.08*Math.sin(swing):1.04-d*0.55+0.122*Math.sin(swing));
      const wide=radius*(front?0.29:0.36+0.12*hash(i+139));
      for (let j=0; j<tall; j++) {
        const y=Math.round(origin[1]-j);
        if(y<0 || y>=h) continue;
        const v=j/tall;
        const tongue=(noise(i*89+v*4.2-t*2.45,i+0.51*t)-0.5);
        const offset=0.38*Math.sin(swing-v*7)+0.25*Math.sin(swing*0.68+v*14)+tongue;
        const cx=lerp(origin[0],w/2,0.46*v) + wide*(offset*(0.4+v)+v*v*0.5);
        const breadth=Math.max(0.68,wide*(1.12-v+0.36*tongue));
        const k=(1.0-v*0.76)*(1.04+0.42*tongue)*ease((1-v)*7);
        for(let x=Math.max(0,Math.ceil(cx-breadth));x<=Math.min(w-1,cx+breadth);x++) {
          const val=k*(1-((x-cx)/breadth)**2);
          const idx=y*w+x;
          heat[idx]=Math.max(heat[idx],val)+0.17*Math.min(heat[idx],val);
        }
      }
    }
    for(let y=Math.max(0,Math.floor(base-height*1.42)); y<Math.min(h,base+s*0.4); y++) {
      for(let x=Math.max(0,Math.floor(w/2-2.1*s)); x<Math.min(w,w/2+2.1*s); x++) {
        const idx=y*w+x;
        if (heat[idx]<=0) continue;
        const v=(base-y)/height;
        const flame=heat[idx] + (noise(x/s*4.8,y/s*4.8+t*6.6)-0.54)*0.38
          + (noise(x/s*1.8,y/s*2.2+t*4.3)-0.47)*0.42 - 0.135;
        if (flame<=0) continue;
        const c=fireColors[Math.floor(255*clamp(flame*(front?0.86:1.14)+0.04-v*0.08))];
        buf[idx]=mix(buf[idx],c,power*clamp(flame*6.8)*(front?0.97:1));
      }
    }
  }
  burst(x,y,z,count,speed,tint=0xfff085) {
    for(let i=0;i<count && this.sparks.length<230;i++) {
      const a=this.random()*TAU, v=this.random()*speed;
      this.sparks.push({x,y,z,tint,age:0,vx:v*Math.cos(a),vy:0.18+this.level+this.random()*speed,vz:v*Math.sin(a),
        life:0.3+this.random()*1.44,seed:this.random()});
    }
  }
  drawSparks(t,dt) {
    for(let n=dt*(0.4*this.coalLevel+this.height*52);(this.height || this.coalLevel>0.02) && this.random()<n;n--) {
      this.burst(this.random()*1.6-0.8,0.12+this.random()*this.level,0,1,0.32+this.level);
    }
    this.sparks=this.sparks.filter(p=>{
      const u=(p.age+=dt)/p.life;
      if (u>=1) return false;
      p.x+=dt*(p.vx+Math.sin(8*p.age+p.seed*17)*0.48);
      p.z+=dt*p.vz;
      p.y+=dt*(p.vy-0.5*p.age);
      const [x,y,s]=this.project(p.x,p.y,p.z);
      const c=mix(p.tint,0xff4a19,u);
      const r=Math.max(0.62,s*0.032);
      this.glow(x,y,5*r,5*r,0xff5723,0.43*(1-u));
      this.line(x,y,x+s*0.018*p.vx,y-s*0.023*p.vy,mix(c,0x723046,u**3));
      return y>-8;
    });
  }
  // Each arc starts at the lantern that launched the piece.
  // The bottom is a point among the coals in the orbiting camera's view.
  sourceSize() {
    return Math.min(this.h*.123,this.w*.08);
  }
  lampWidth() {
    const size=this.sourceSize();
    return size<15?3:13*Math.round(size/15);
  }
  sourceY() {
    return Math.max(1,Math.round(this.h*.08));
  }
  path(lane,u) {
    const side=lane.x-0.5;
    const target=this.project(side*0.66,0.24+this.level*0.84,0.23);
    const curve=Math.sin(u*Math.PI);
    const x=lerp(this.w*lane.x,target[0],ease(u))
      +curve*this.unit*(Math.abs(side)<0.02?0.72:side*0.63);
    const y=lerp(this.sourceY()+this.sourceSize()*0.46,target[1],0.62*u+0.38*u*u);
    return [x,y,this.unit*(0.78+0.32*u)];
  }
  lamp(lane,stream,t) {
    const x=Math.round(this.w*lane.x),y=this.sourceY(),c=lane.tint;
    const pulse=lane.yourTurn?.5+.5*Math.sin(t*1.55):clamp(1-stream.since*3);
    const size=Math.max(2,this.sourceSize());
    this.glow(x,y,size*1.02,size*1.1,c,lane.alpha*(.34+.35*pulse+.04*Math.cos(t*4+x)));
    if(lane.hovered){
      this.glow(x,y,size*1.3,size*1.35,c,.65);
      this.glow(x,y,size*.65,size*.8,0xfff4cd,.55);
    }
    const paint=(x,y,color)=>{
      if(x<0||x>=this.w||y<0||y>=this.h)return;
      const i=y*this.w+x;
      this.pixels[i]=mix(this.pixels[i],color,lane.alpha);
    };
    if(size<15) {
      paint(x,y-1,c);
      paint(x-1,y,c);paint(x,y,0xfff5c7);paint(x+1,y,c);
      paint(x,y+1,c);
      return;
    }
    const tile=this.lampWidth()/13;
    const shades=[0,0x090d21,mix(0x101526,c,.40),mix(0x111329,c,.73),c,mix(c,0xffffff,.38),0xffdc86,0xfff6ce];
    const left=x-Math.floor(6.5*tile),top=y-Math.floor(7.5*tile);
    for(let j=0;j<top;j++) paint(x,j,mix(0x101324,c,.40));
    for(let j=0;j<lantern.length;j++) for(let i=0;i<13;i++) {
      const pixel=+lantern[j][i];
      if(!pixel) continue;
      for(let v=0;v<tile;v++) for(let u=0;u<tile;u++)
        paint(left+i*tile+u,top+j*tile+v,shades[pixel]);
    }
  }
  label({text,left,top,tint,alpha,scale=1}) {
    const dots=[];
    for(let j=0;j<text.length;j++) {
      if(text[j]===' ')continue;
      const glyph=GLYPH[text[j]]||GLYPH['?'];
      for(let v=0;v<7;v++) for(let u=0;u<5;u++) {
        if(glyph[v][u]!=='1')continue;
        for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++){
          const px=left+(j*6+u)*scale+dx,py=top+v*scale+dy;
          if(px<this.w && py<this.h)dots.push(py*this.w+px);
        }
      }
    }
    for(const i of dots) for(const offset of [-1,1,-this.w,this.w]) {
      const j=i+offset;
      if(j>=0 && j<this.pixels.length) this.pixels[j]=mix(this.pixels[j],0x06091c,.80*alpha);
    }
    for(const i of dots) this.pixels[i]=mix(this.pixels[i],tint,alpha);
  }
  windowSwitch({buttons,width,y,height},index) {
    const button=width*this.w;
    const row=Math.round((y+height/2)*this.h);
    const r=Math.max(4,Math.min(7,Math.round(height*this.h*.5)));
    const pill=(x,w,color)=>{
      for(let j=-r;j<=r;j++){
        const inset=r-Math.sqrt(r*r-j*j);
        this.span(row+j,x+inset,x+w-1-inset,color);
      }
    };
    pill(buttons[0].x*this.w,buttons.length*button,0x172139);
    buttons.forEach(({label,x},i)=>{
      const left=x*this.w,active=index===i;
      if(active)pill(left,button,0xffda9e);
      const offset=Math.round(left+(button-label.length*6)/2);
      for(let k=0;k<label.length;k++)GLYPH[label[k]].forEach((bits,v)=>{
        for(let u=0;u<5;u++)if(bits[u]==='1')this.point(offset+k*6+u,row+v-3,active?0x221921:0xdfebff);
      });
    });
  }
  counter(text,t) {
    // Leave the top band for the lanterns and the horizon for flying change.
    const scale=Math.max(1,Math.min(Math.round(this.h/100),Math.floor(.45*this.w/(6*text.length))));
    const width=(text.length*6-1)*scale;
    const left=Math.round((this.w-width)/2);
    const y=Math.round(this.h*.23),top=y-Math.floor(3.5*scale);
    this.glow(this.w/2,y,width*.93,scale*10,0xff7835,.13);
    for(let j=0;j<text.length;j++) {
      const glyph=GLYPH[text[j]];
      if(!glyph) continue;
      const x=left+j*6*scale;
      for(const pass of [0,1]) for(let row=0;row<7;row++) for(let col=0;col<5;col++) {
        if(glyph[row][col]!=='1') continue;
        const a=x+col*scale, b=top+row*scale;
        if(!pass) {
          this.rect(a-1,b-1,scale+2,2*scale+1,0x3f1b31);
          this.rect(a,b+Math.ceil(scale*.65),scale,scale,0xad4827);
        } else {
          const gold=ramp([0xffffe0,0xffe99b,0xffae48],row/6);
          const gleam=clamp(1-Math.abs((t%7)*.58-(a-left)/width-row*.02)*8);
          this.rect(a,b,scale,scale,mix(gold,0xffffff,gleam));
          if(scale>=3 && (!row||glyph[row-1][col]==='0')) this.span(b,a,a+scale-1,0xffffe8);
        }
      }
    }
  }
  overlay({x,y,cw,ch,lines,scale=1}) {
    const w=lines[0].text.length*cw, h=lines.length*ch;
    // Paint into the existing raster so opening a panel never moves the camera.
    for(let v=-5;v<h+5;v++) {
      const inset=Math.max(0,Math.max(-v,v-h+1)-2);
      this.span(y+v,x-2+inset,x+w+1-inset,0x47465f);
      if(v>-5 && v<h+4) this.span(y+v,x-1+inset,x+w-inset,0x0a0c1c);
    }
    lines.forEach((line,i)=>{
      const top=y+i*ch;
      this.rect(x,top,w,ch,line.bg);
      this.label({...line,left:x,top:top+Math.floor((ch-7*scale)/2),alpha:1,scale});
    });
  }
  money(t,dt,lanes,overflow) {
    const active=new Map(lanes.map(l=>[l.key,l]));
    for(const key of this.streams.keys()) if(!active.has(key)) this.streams.delete(key);
    for(const lane of lanes) {
      const stream=this.streams.get(lane.key)||{since:1};
      this.streams.set(lane.key,stream);
      stream.since=lane.charges.length?0:stream.since+dt;
      this.lamp(lane,stream,t);
    }
    // Extra sources share the +N launch point but keep their own identity.
    // A rank change during flight must not move a piece to a different lamp.
    for(const lane of overflow) active.set(lane.key,lane);
    if(dt>0){
      const incoming=[];
      for(const {key,x,tint,charges} of active.values())for(const {pieces,usd} of charges)
        incoming.push({source:{key,x,tint},pieces,large:usd>=1});
      const offsets=new Map();
      for(const {source,pieces} of this.flights.take(this.items.length,incoming)){
        let delay=offsets.get(source.key)||0;
        for(const {cents,count} of pieces){
          const isCoin=cents<100;
          this.items.push({...source,cents,count,isCoin,age:-delay,
            life:(isCoin?0.94:1.55)+0.32*this.random(),seed:this.random()});
          delay+=.064;
        }
        offsets.set(source.key,delay);
      }
    }
    this.items=this.items.filter(p=>{
      if(!active.has(p.key)) return false;
      const u=(p.age+=dt)/p.life;
      if(u<0) return true;
      if(u>=1) {
        const x=(p.x-0.5)*0.66;
        this.burst(x,0.24+this.level*0.84,0.23,2+Math.floor(this.level*9),0.51+this.level*1.46,p.tint);
        this.impact=Math.min(1,this.impact+(p.isCoin?0.42:0.67));
        return false;
      }
      const k=u*TAU+p.seed*10;
      const [x,cy,s]=this.path(p,u);
      const cx=x+(Math.sin(k*1.6)*0.13+(p.seed-0.5)*0.67)*s*Math.sin(u*Math.PI);
      const tint=p.tint;
      for(let j=1;j<8 && u>j*0.013;j++) {
        const [a,b]=this.path(p,u-j*0.013);
        const r=Math.max(0.7,s*(0.074-j*0.006));
        this.glow(a,b,r,r,tint,(1-j/8)*0.5);
      }
      this.glow(cx,cy,s*0.44,s*0.32,tint,0.21);
      const pattern=p.isCoin?coin:note;
      const colors=p.isCoin?(p.cents===1||p.cents===25
        ?{a:0x84500e,b:0xeba831,c:0xffed93,d:0xb7791c}
        :{a:0x626278,b:0xd7dcea,c:0xffffff,d:0x98a4c3})
        :{a:0x134739,b:p.cents===1000?0xefdf99:p.cents===500?0xe2c8ff:0x80ddb0,c:0xf7ffe3};
      const burn=clamp((u-0.78)/0.22);
      const tilt=0.62*Math.sin(k*1.57), co=Math.cos(tilt), si=Math.sin(tilt);
      const sy=p.isCoin?1:0.22+0.78*Math.abs(Math.cos(k*1.6)), sx=p.isCoin?0.22+0.78*Math.abs(Math.sin(k*2)):1;
      const scale=Math.max(p.isCoin?0.33:0.32,s*(p.isCoin?(p.cents===25?0.042:p.cents===5?0.036:0.032):0.035));
      if(p.count>1) this.ellipse(cx,cy+scale*3,scale*(p.isCoin?3:8),scale*2,colors.d||colors.a);
      for (let j=0;j<pattern.length;j++) for (let i=0;i<pattern[j].length;i++) {
        let c=colors[pattern[j][i]];
        if (!c || hash(18*j+i)<burn*burn) continue;
        if(p.isCoin) c=mix(c,0xfff9dc,.83*clamp(1-Math.abs(i-pattern[j].length*(.5+.48*Math.sin(k*2))+.24*j)));
        const a=(i-pattern[j].length/2)*sx, b=(j-pattern.length/2)*sy + (p.isCoin?0:Math.cos(i*0.44+k));
        this.rect(cx+(a*co-b*si)*scale,cy+(a*si+b*co)*scale,Math.ceil(scale*1.18),Math.ceil(scale*1.18),mix(c,0xff6812,burn));
      }
      return true;
    });
  }
  frame(dt,stats,still=false) {
    const index=stats.index, focus=!!stats.focus;
    if (this.index!==index || focus!==this.focus || stats.focusKey!==this.focusKey) {
      this.shift(index,focus,this.index>index || this.focus && !focus ? -1 : 1);
      this.index=index;
      this.focus=focus;
      this.focusKey=stats.focusKey;
    }
    const t=this.time+=still?0:dt;
    this.phase=still?1:Math.min(1,this.phase+dt/1.18);
    const f=ease(this.phase), wave=Math.sin(f*Math.PI);
    this.view=lerp(this.lastView,this.viewTarget,f);
    this.zoom=lerp(this.lastZoom,this.zoomTarget,f);
    this.palette=this.target.map((c,i)=>mix(this.oldPalette[i],c,f));
    this.aurora=clamp((this.palette[10]>>8&255)/107-1.13);
    const orbit=this.view+0.135*Math.sin(t*0.39);
    this.sn=Math.sin(orbit); this.cs=Math.cos(orbit);
    this.unit=Math.min(this.h*(0.167+this.zoom*0.012),this.w*0.18)*(1+0.125*wave);
    this.base=this.h*(0.804+this.zoom*0.017+wave*0.026);
    const target=stats.level;
    this.level+=((target||0)-this.level)*(still?1:1-Math.exp(-dt*3.9));
    // Keep the coal bed visible when the last lantern goes out.
    const blend=still?1:1-Math.exp(-dt*6);
    this.height=stats.nBurning!==0 && stats.flameHeight ? lerp(this.height,stats.flameHeight,blend):0;
    this.cold=stats.fire==='cold ashes';
    this.ember=stats.fire==='ember' && !!stats.nBurning;
    this.coalLevel=this.cold?0:lerp(this.coalLevel,stats.coalLevel||0,blend);
    if (this.level<0.001 && !target) this.level=0;
    if (this.intro && this.phase===1) this.intro=false;
    this.impact*=Math.exp(-dt*6);
    const labels=(stats.labels||[]).map(tag=>({...tag,
      left:Math.round(tag.x*this.w/stats.width),
      top:Math.max(0,Math.round((tag.y+.5)*this.h/stats.rows-3.5)),
    }));
    this.landscape(t,stats.lanes?.length?Math.max(3,2*this.h/stats.rows):0,labels);
    const heat=clamp(this.height*1.1+this.coalLevel*0.22), flicker=0.92+0.15*this.impact+0.08*Math.sin(t*9)*Math.cos(t*6.2);
    const u=this.unit;
    this.glow(this.w/2,this.base-u*0.76,u*3.25,u*3.11,0xff4816,heat*flicker*(0.46+this.level*0.32));
    this.glow(this.w/2,this.base,u*3.5,u*0.74,0xff671c,heat*flicker*0.91);
    for(let i=0;i<11 && this.height;i++) {
      const v=(t*0.19+i/11)%1;
      const x=this.w/2+u*(v*1.1+Math.sin(5*v+3*i)*0.28),y=this.base-u*(1+v*3.6);
      const r=u*(0.35+v*0.72);
      this.glow(x,y,r,r,0xb396af,heat*0.11*Math.sin(Math.PI*v));
    }
    this.hearth(t,false);
    this.logs(false);
    this.flames(t,false);
    this.logs(true);
    this.flames(t,true);
    this.coals(t);
    this.hearth(t,true);
    this.money(t,still?0:dt,stats.lanes||[],stats.overflow||[]);
    this.drawSparks(t,still?0:dt);
    if(stats.counter) this.counter(stats.counter,t);
    for(const tag of labels) this.label(tag);
    if(stats.switcher)this.windowSwitch(stats.switcher,index);
    if(stats.panel) this.overlay(stats.panel);
    if(stats.toast) this.overlay(stats.toast);
    return this.pixels;
  }
}
