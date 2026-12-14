import fs from 'node:fs';

// This operates only on the integer cents already assigned by makeChange.
// When the scene is full, retain one balance per source, including its
// launch point. Never round dollar amounts again or move a coin in flight.
export class FlightBudget {
  waiting=new Map();

  take(inFlight,entries) {
    let free=Math.max(0,40-inFlight);
    if(!this.waiting.size && entries.reduce((n,e)=>n+e.pieces.length,0)<=free)return entries;

    for(const {source,pieces,large} of entries){
      const cents=pieces.reduce((n,p)=>n+p.cents*p.count,0);
      if(!cents)continue;
      let batch=this.waiting.get(source.key);
      if(!batch){
        batch={source,cents:0,large:false};
        this.waiting.set(source.key,batch);
      }
      batch.cents+=cents;
      batch.large||=large;
    }

    // Distribute newly available slots in FIFO order. A stack represents
    // one denomination; any remaining denominations get another turn.
    const result=[];
    while(free && this.waiting.size){
      const [key,batch]=this.waiting.entries().next().value;
      this.waiting.delete(key);
      const cents=[1000,500,100,25,10,5,1].find(d=>d<=batch.cents);
      const count=Math.floor(batch.cents/cents);
      batch.cents-=cents*count;
      result.push({source:batch.source,pieces:[{cents,count}],large:batch.large||cents>=100});
      if(batch.cents)this.waiting.set(key,batch);
      free--;
    }
    return result;
  }
}

// Format display copies only. Drafts, live permission prompts and the
// underlying transcript always retain their original punctuation.
export function conversationText(text){
  return text
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*)$/gm,(_,title)=>title.replace(/[ \t]+#+[ \t]*$/,''))
    .replace(/!?\[([^\[\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,'$1')
    .replace(/(?<![\\*])(\*{1,3})(?![\s*])([^*\n]+?)(?<!\s)\1(?!\*)/g,'$2')
    .replace(/`+/g,'');
}

// The column of the first word, including nested lists and selected choices.
export function conversationPrefix(line){
  return line.match(/^[ \t]*(?:[❯›>→][ \t]+)?(?:(?:[-*+•◦▪‣●]|\d+[.)])[ \t]+)?/u)[0];
}

// Bundle shared display code into each self-contained page. The stream,
// offline demo and native review renderer have no HTTP module loader.
export function webPage(){
  const html=fs.readFileSync(new URL('./web.html',import.meta.url),'utf8');
  return html.replace('/* FLIGHT_BUDGET */',()=>FlightBudget.toString())
    .replace('/* CONVERSATION_TEXT */',()=>conversationText.toString()+'\n'+conversationPrefix.toString());
}
