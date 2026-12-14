import { prepareHistory, stateAt } from './usage.mjs';

// Synthetic logs for --demo only. Use the same pricing-independent model,
// source activity, change, and decay as the live and replay readers.
export function demo(index, seconds, previous = seconds) {
  const rows = [
    ['Aurora renderer', 'codex', 'gpt-6.3-astra', 9.72, 428302],
    ['Build the command palette', 'claude', 'claude-sonnet-5', 5.43, 231053],
    ['Fix flaky integration tests', 'codex', 'gpt-6.2-sol', 2.11, 168402],
    ['Documentation', 'claude', 'claude-opus-5', 0.75, 45208],
    ['Inventory dashboard', 'codex', 'gpt-6.3-astra', 4.82, 234040],
    ['Refactor cache keys', 'claude', 'claude-sonnet-5', 1.06, 60712],
    ['Audit color contrast', 'codex', 'gpt-6.3-astra', 0.38, 15842],
    ['Search ranking', 'claude', 'claude-opus-5', 2.59, 156802],
  ];
  const events = [];
  rows.forEach(([name,tool,model,spent,tokens],i) => {
    function add(t, usd, count) {
      events.push({ key:'demo:'+i, name, tool, model, t:t*1000, usd, tokens:count });
    }
    for (const [age,factor] of [[-27000,5.24],[-9000,2.69],[-900-i*200,1]]) {
      add(age,spent*factor,Math.round(tokens*factor));
    }
    if (i>1) return;
    const prices = i ? [0.08,0.27,0.12,0.53] : [0.12,0.29,1.25,0.15];
    for (let j=Math.max(-18,Math.floor(seconds/5)-720); j*5-i*2 <= seconds; j++) {
      const cost=prices[(j%4+4)%4];
      add(j*5-i*2,cost,Math.round(cost*12000));
    }
  });
  return stateAt(prepareHistory(events),seconds*1000,index,{after:previous*1000});
}

// Synthetic previews keep demo mode independent of the user's transcripts.
export function demoPreview(key){
  const examples=[
    'The aurora now moves in smooth curtains. Both review sizes passed. Should I keep the brighter version?',
    'Keyboard navigation is ready. I can add recent commands next, or keep the list alphabetical.',
    'The flaky integration test passed 20 runs in a row. I traced it to a timer that survived cleanup.',
    'I updated the setup instructions and checked the examples.',
  ];
  const index=Number(key.split(':').at(-1))||0;
  return {t:Date.now()-45000,text:examples[index%examples.length]};
}
