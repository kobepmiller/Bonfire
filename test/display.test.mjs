import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightBudget} from '../display.mjs';
import {makeChange,prepareHistory,stateAt} from '../usage.mjs';
import {Dashboard} from '../terminal.mjs';

const cents=pieces=>pieces.reduce((sum,p)=>sum+p.cents*p.count,0);

test('display change keeps ordinary throws intact, then exchanges and stacks cents per source',()=>{
  const budget=new FlightBudget();
  const input=[{source:{key:'left',x:.1},pieces:makeChange(.12).pieces,large:false}];
  assert.equal(budget.take(37,input),input);
  assert.equal(budget.take(40,Array(100).fill(input[0])).length,0);
  const other={source:{key:'right',x:.8},pieces:makeChange(.07).pieces,large:false};
  const first=budget.take(39,[other]);
  assert.deepEqual(first[0].pieces,[{cents:1000,count:1}]);
  assert.equal(first[0].source.x,.1);
  const remainder=budget.take(0,[]);
  const at=x=>remainder.filter(e=>e.source.x===x).reduce((n,e)=>n+cents(e.pieces),0);
  assert.equal(at(.1),200);
  assert.equal(at(.8),7);
  assert.equal(budget.waiting.size,0);
});

test('a sustained fast replay preserves every session balance through saturation and drain',()=>{
  const budget=new FlightBudget(),expected=new Map(),emitted=new Map();
  let live=[],peak=0;
  const charges=prepareHistory(Array.from({length:5000},(_,i)=>({
    t:i,key:'session-'+i%9,usd:[.123,.259,.001,3.19,15.2,.291,.12][i%7]
  })));
  for(let tick=0;tick<1200;tick++){
    live=live.filter(p=>p.end>tick);
    const entries=charges.slice(25*tick,25*(tick+1)).map(({key,pieces,usd})=>{
      expected.set(key,(expected.get(key)||0)+cents(pieces));
      return {source:{key},pieces,large:usd>=1};
    });
    for(const {source,pieces} of budget.take(live.length,entries)){
      emitted.set(source.key,(emitted.get(source.key)||0)+cents(pieces));
      for(const piece of pieces)live.push({end:tick+(piece.cents>=100?44:25)});
    }
    peak=Math.max(peak,live.length);
    assert.ok(live.length<=40);
    assert.ok(budget.waiting.size<=9);
  }
  assert.equal(peak,40);
  assert.equal(budget.waiting.size,0);
  assert.deepEqual(emitted,expected);
});

test('pixel sprites stay under the same cap with the exact cents of a simultaneous spike',()=>{
  const history=prepareHistory(Array.from({length:140},(_,i)=>({key:'s'+i%4,usd:.29,t:0})));
  const ui=new Dashboard({mode:'kitty'});
  ui.receive(stateAt(history,0,0,{after:-1}));
  ui.draw(116,36,.05);
  assert.ok(ui.scene.items.length<=40);
  assert.equal(cents(ui.scene.items),4060);
  assert.ok(ui.scene.items.some(p=>p.cents===1000));
});

test('the dock leaves the center clear and disambiguates long names in the streamed scene',()=>{
  const ui=new Dashboard({mode:'kitty',demo:true});
  const names=['Inventory platform rollout','Inventory reports export'];
  ui.receive(stateAt(prepareHistory(names.map((name,i)=>({name,key:'s'+i,t:0,usd:.12}))),0));
  ui.togglePanel('sessions');
  const f=ui.draw(157,45,.05,true);
  assert.deepEqual(f.lanes.map(l=>l.name),['Inventory platform ro…','Inventory reports exp…']);
  assert.ok(f.panel.x/f.w<.025);
  assert.ok(f.panel.y/f.h>.7);
  assert.ok(f.panel.x+f.panel.cw*f.panel.lines[0].text.length<f.w*.4);
  assert.ok(ui.hits.filter(h=>h.position!=null).every(h=>h.y>30));
  assert.equal(f.words,'the last hour');
});
