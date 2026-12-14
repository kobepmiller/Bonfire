import fs from 'node:fs';
import {execFile} from 'node:child_process';

export const QUICK_KEYS=['1','2','3','Enter','Esc'];
export const TURN_MS=30*60*1000;
export const CACHE_MS=2000;
export const LOG_LIMIT=32*1024*1024;
const BLOCK_SIZE=256*1024, LARGE_LINE=64*1024, MESSAGES=30;

export function cleanReply(value){
  if(typeof value!=='string')return '';
  return Array.from(value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'')).slice(0,4000).join('');
}
function screenLines(value){
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'')
    .replace(/\t/g,'    ').split('\n').map(s=>s.trimEnd());
}
export function screenText(value){
  return screenLines(value).filter(Boolean).slice(-12).join('\n');
}

// Claude writes hard line breaks that survive tmux capture-pane -J. Only
// join plain text aligned with the text after the current block's marker.
function claudeBlocks(lines){
  const blocks=[];
  let column=0;
  for(const line of lines){
    if(!line){column=0;continue;}
    const marker=line.match(/^\s*(?:[⏺●•◦○▪‣✓✔✅☑✗✘❯›⎿⏵→↳]|[─-╿]+|(?:[-*+>]|\d+[.)])(?=\s))\s*/u);
    const text=line.trimStart();
    if(!marker&&column&&line.length-text.length===column){
      blocks[blocks.length-1]+=' '+text;
    }else{
      blocks.push(line);
      column=marker?Array.from(marker[0]).length:0;
    }
  }
  return blocks;
}

// Strip the live editor before taking the tail. A selected numbered option
// is part of the conversation and must remain visible beside the quick keys.
export function hostedText(value,tool){
  const lines=screenLines(value);
  const prompt=line=>/^\s*[│┃║]?\s*[❯›>](?!\s*\d+[.)]\s)/u.test(line);
  const rule=line=>{
    const dashes=line.match(/[─━═╌╍┄┅┈┉-]/gu)?.length||0;
    return dashes>=5&&dashes>=line.trim().length*.6;
  };
  let cut=lines.findLastIndex((line,i)=>{
    if(!rule(line))return false;
    const next=lines.slice(i+1,i+4);
    const at=next.findIndex(prompt);
    // A Codex timing divider can sit just above a short answer.
    return at>=0&&(tool!=='codex'||next.slice(0,at).every(l=>/^[\s│┃║]*$/u.test(l)));
  });
  if(tool==='codex'&&cut<0){
    // Codex also uses an unboxed › prompt above its model/shortcut footer.
    // Keep earlier user turns when the pane is showing a response or menu.
    const at=lines.findLastIndex(prompt);
    if(at>=0&&lines.slice(at+1).every(line=>!line||rule(line)||
      /(?:\bcontext\b|\d+%\s+left|\bshortcuts\b|gpt-\d|codex[-\s]|esc to interrupt|^\s*Tip:)/i.test(line)))cut=at;
  }
  const tail=lines.slice(0,cut<0?lines.length:cut);
  const tip=/^\s*(?:[^\p{L}\p{N}\s]\ufe0f?\s*)?Tip:/iu;
  const spinner=line=>/^\s*(?:[^\p{L}\p{N}\s]\ufe0f?\s*\p{L}+(?:…|\.{3})\s*\(|[⠁-⣿]|•\s+(?:Working\b|.*esc to interrupt))/iu.test(line)
    && /(?:\d+(?:\.\d+)?[hms]\b|\d+:\d\d)/i.test(line);
  while(tail.length){
    const last=tail.at(-1);
    if(last&&!tip.test(last)&&!spinner(last))break;
    tail.pop();
  }
  if(!tail.length)return screenText(value);
  return (tool==='claude'?claudeBlocks(tail):tail.filter(Boolean)).slice(-12).join('\n');
}
export function numbered(text){
  const lines=text.split('\n');
  const prompt=lines.findLastIndex(line=>/^\s*[❯›>]\s*(?!\d[.)])(?:[^\s]|$)/u.test(line));
  const choices=lines.slice(prompt+1).map(s=>s.match(/^\s*[❯›>→●◯○]?\s*(\d)[.)]\s+/u)?.[1]);
  return choices.includes('1')&&choices.includes('2');
}
// Return just the question and choices. Everything else on the live screen
// (including command previews and anything being typed) stays in the pane.
export function numberedPrompt(screen){
  const text=screenText(screen);
  if(!numbered(text))return;
  const lines=text.split('\n');
  const option=/^\s*[❯›>→●◯○]?\s*(\d)[.)]\s+/u;
  const start=lines.findLastIndex(line=>line.match(option)?.[1]==='1');
  const question=lines.slice(0,start).findLast(line=>line.endsWith('?'));
  const choices=lines.slice(start).filter(line=>option.test(line));
  return [question,...choices].filter(Boolean).join('\n');
}
export function ready(text){
  return !numbered(text)&&text.split('\n').slice(-5).some(line=>/^\s*[❯›>]\s*/u.test(line));
}
export function assistantText(o){
  let parts,kind;
  if(o.type==='assistant'&&!o.isSidechain&&o.message?.role==='assistant'&&o.message.model!=='<synthetic>'){
    parts=o.message.content;kind='text';
  }else if(o.type==='event_msg'&&o.payload?.type==='agent_message'){
    return typeof o.payload.message==='string'?o.payload.message:'';
  }else if(o.type==='response_item'&&o.payload?.type==='message'&&o.payload.role==='assistant'){
    parts=o.payload.content;kind='output_text';
  }
  if(typeof parts==='string')return parts;
  if(!Array.isArray(parts))return '';
  return parts.filter(p=>p?.type===kind&&typeof p.text==='string').map(p=>p.text).join('\n');
}

// undefined = metadata, null = the next transcript action ended the call.
// Only allow a tool identifier, never data from arguments, inputs or results.
function toolName(name){
  if(typeof name!=='string')return null;
  if(/^mcp(?:__|[.:/])/i.test(name))name=name.split(/__|[.:/]/).at(-1);
  return /^[a-zA-Z0-9_.:-]{1,128}$/.test(name)?name:null;
}
export function toolActivity(o){
  if(o.isSidechain)return;
  let name;
  if(o.type==='assistant'){
    const parts=o.message?.content;
    const last=Array.isArray(parts)?parts.at(-1):null;
    if(['tool_use','server_tool_use'].includes(last?.type))name=last.name;
  }else if(o.type==='response_item'){
    const p=o.payload;
    if(['function_call','custom_tool_call','tool_call','mcp_tool_call'].includes(p?.type))name=p.name??p.tool;
    if(p?.type==='web_search_call')name='web_search';
  }else if(o.type==='event_msg'){
    if(!['agent_message','task_complete','task_started','user_message','turn_aborted','exec_command_end','mcp_tool_call_end'].includes(o.payload?.type))return;
  }else if(o.type!=='user')return;
  return toolName(name);
}

// Only retain public text and validated tool identifiers. Never serialize
// a transcript record, tool input, result, or hidden reasoning into the card.
function promptPart(value){
  const text=value.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi,' ').trim();
  if(/^(?:<task-notification\b|\[SYSTEM NOTIFICATION\b|This session is being continued from a previous conversation\b)/i.test(text))return '';
  if(/^(?:<hook[-_](?:additional[-_])?(?:context|output)\b|\[?hook (?:additional )?context[:\]]|(?:SessionStart|UserPromptSubmit|PreToolUse|PostToolUse) hook\b)/i.test(text))return '';
  if(/^(?:<(?:environment_context|permissions instructions|system-reminder|local-command|command-name|INSTRUCTIONS>|turn_aborted)|# AGENTS\.md instructions)/i.test(text))return '';
  return text;
}

function personText(o){
  const p=o.payload;
  let source;
  if(o.type==='user'&&o.message?.role==='user')source=o.message.content;
  else if(o.type==='event_msg'&&p?.type==='user_message')source=p.message;
  else if(o.type==='response_item'&&p?.type==='message'&&p.role==='user')source=p.content;
  const text=typeof source==='string'?promptPart(source):Array.isArray(source)?source
    .filter(part=>['input_text','text'].includes(part?.type)&&typeof part.text==='string')
    .map(part=>promptPart(part.text)).join(' '):'';
  return screenLines(text).join(' ').replace(/\s+/g,' ').trim();
}

export function transcriptRecord(o,key,position){
  if(!o||o.isSidechain||o.message?.model==='<synthetic>')return;
  if(o.isMeta||o.isCompactSummary||o.message?.isMeta||o.message?.isCompactSummary||o.payload?.isMeta||o.payload?.isCompactSummary)return;
  const claude=key.startsWith('claude:');
  if(claude){
    if(!['user','assistant'].includes(o.type)||o.sessionId&&key!=='claude:'+o.sessionId)return;
  }else if(!['event_msg','response_item'].includes(o.type))return;
  const t=Date.parse(o.timestamp);
  if(!Number.isFinite(t))return;
  const entries=[];
  const add=(role,text)=>{
    if(role==='assistant'&&/^\s*<system-reminder\b/i.test(text)&&!promptPart(text))return;
    if(text)entries.push({role,text,id:(o.uuid||o.payload?.call_id||t+'@'+position)+':'+role+':'+entries.length});
  };
  add('user',personText(o));
  const tool=toolActivity(o);
  if(claude&&o.type==='assistant'&&o.message?.role==='assistant'&&Array.isArray(o.message.content)){
    for(const part of o.message.content){
      if(part?.type==='text'&&typeof part.text==='string')add('assistant',screenLines(part.text).join('\n').trimEnd());
      if(['tool_use','server_tool_use'].includes(part?.type))add('tool',toolName(part.name));
    }
  }else{
    add('assistant',screenLines(assistantText(o)).join('\n').trimEnd());
    add('tool',tool);
  }
  if(entries.length||tool!==undefined)return {t,entries,tool,source:o.type};
}

// Consume newest first so both replay and the live reader can stop as soon
// as we have enough public messages. Tool calls don't spend that budget.
function recent(records,now){
  const entries=[];
  let tool,previous,count=0;
  scan: for(const record of records){
    if(record.t>now)continue;
    if(tool===undefined)tool=record.tool;
    for(let i=record.entries.length-1;i>=0;i--){
      const entry=record.entries[i];
      // Codex logs both an event and a response item for the same message.
      if(entry.role!=='tool'&&previous&&previous!==record.source&&
        entries.at(-1)?.role===entry.role&&entries.at(-1)?.text===entry.text){
        previous=null;
        continue;
      }
      entries.push({...entry,t:record.t});
      previous=record.source;
      if(entry.role!=='tool'&&++count===MESSAGES)break scan;
    }
  }
  if(!entries.length)return null;
  const turns=[],calls=new Map();
  let firstCall;
  function finishCalls(){
    if(!calls.size)return;
    const text=Array.from(calls,([name,n])=>n>1?name+' '+n+' times':name).join(', ');
    turns.push({...firstCall,text});
    calls.clear();
  }
  for(const entry of entries.reverse()){
    if(entry.role==='tool'){
      if(!calls.size)firstCall=entry;
      calls.set(entry.text,(calls.get(entry.text)||0)+1);
    }else{
      finishCalls();
      turns.push(entry);
    }
  }
  finishCalls();
  const msg=turns.findLast(e=>e.role==='assistant');
  return {turns,...(msg?{text:msg.text,t:msg.t}:{}),...(tool?{tool}:{})};
}

export function conversation(records,now){
  function* backwards(){
    for(let i=records.length-1;i>=0;i--)yield records[i];
  }
  return recent(backwards(),now);
}

// Read successive blocks backwards, keeping split JSON and UTF-8 characters
// intact. Only a torn last line can need bytes from a previous poll.
function* linesBackwards(fd,from,size,partial){
  const prefix=partial?.length||0;
  const buffer=Buffer.allocUnsafe(size-from+prefix);
  let end=buffer.length;
  for(let right=end;right>prefix;){
    const left=Math.max(prefix,right-BLOCK_SIZE);
    const position=from+left-prefix;
    if(fs.readSync(fd,buffer,left,right-left,position)!==right-left)throw Error('Log changed during read');
    const block=buffer.subarray(left,right);
    for(let i=block.length;i>0;){
      i=block.lastIndexOf(10,i-1);
      if(i<0)break;
      const start=left+i+1;
      if(start<end)yield {line:buffer.subarray(start,end),position:position+i+1};
      end=start-1;
    }
    right=left;
  }
  // The 32 MiB boundary may land in the middle of a record.
  if(from>0&&size-from===LOG_LIMIT)return;
  if(prefix)partial.copy(buffer);
  if(end)yield {line:buffer.subarray(0,end),position:from-prefix};
}

function largeMessage(head){
  // Inspect the envelope without decoding a base64 image or tool output.
  if(/"type"\s*:\s*"(?:assistant|agent_message)"|"role"\s*:\s*"assistant"/.test(head))return true;
  if(/"type"\s*:\s*"user_message"/.test(head))return /"message"\s*:\s*"/.test(head);
  return /"(?:type|role)"\s*:\s*"user"/.test(head)&&head.match(/"content"\s*:\s*(\S)/)?.[1]==='"';
}

const transcriptCache=new Map();
export function readTail(file,key,now=Date.now()){
  if(!file||file.includes('/subagents/'))return null;
  let fd;
  try{
    fd=fs.openSync(file,'r');
    const {size,mtimeMs,ino}=fs.fstatSync(fd);
    const prior=transcriptCache.get(key);
    const same=prior?.file===file&&prior.ino===ino&&now>=prior.now&&now<prior.next;
    if(same&&prior.size===size&&prior.mtimeMs===mtimeMs)return prior.item;
    const append=same&&size>prior.size&&size-prior.size<LOG_LIMIT;
    const from=append?prior.size:Math.max(0,size-LOG_LIMIT);
    const cache={file,size,mtimeMs,ino,now,next:append?prior.next:Infinity,records:[]};
    function* records(){
      for(const {line,position} of linesBackwards(fd,from,size,append&&prior.partial)){
        if(line.length>LARGE_LINE){
          const head=line.toString('latin1',0,2048);
          if(!largeMessage(head)){
            // An image result still ends the preceding tool's active state.
            if(!cache.records.length&&/"type"\s*:\s*"(?:tool_result|function_call_output|custom_tool_call_output)"/.test(head)){
              const done={position,entries:[],tool:null};
              cache.records.push(done);
              yield done;
            }
            continue;
          }
        }
        let o;
        try{o=JSON.parse(line.toString('utf8'));}catch{
          if(position+line.length===size)cache.partial=Buffer.from(line);
          continue;
        }
        if(o?.type==='session_meta'){
          const id=o.payload?.id||o.payload?.session_id;
          if(id&&key!=='codex:'+id)throw Error('Mismatched session');
        }
        const record=transcriptRecord(o,key,position);
        if(!record)continue;
        if(record.t>now){cache.next=Math.min(cache.next,record.t);continue;}
        if(!record.entries.length&&cache.records.length)continue;
        record.position=position;
        cache.records.push(record);
        yield record;
      }
      if(append)for(const record of prior.records){
        if(record.position<size-LOG_LIMIT)break;
        if(!record.entries.length&&cache.records.length)continue;
        cache.records.push(record);
        yield record;
      }
    }
    cache.item=recent(records(),now);
    transcriptCache.delete(key);
    transcriptCache.set(key,cache);
    if(transcriptCache.size>12)transcriptCache.delete(transcriptCache.keys().next().value);
    return cache.item;
  }catch{return null;}finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function agentStates(data){
  const states=new Map();
  const rows=Array.isArray(data)?data:data?.agents;
  if(Array.isArray(rows))for(const agent of rows){
    for(const id of [agent?.sessionId,agent?.session_id,agent?.id,agent?.jobId,agent?.job_id]){
      const jobId=agent.jobId||agent.job_id||agent.id;
      if(id)states.set(id,{state:agent.state,jobId});
    }
  }
  return states;
}
export function pollAgents(callback){
  const env={...process.env,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1'};
  // A test process never invokes an installed agent.
  if((env.NODE_TEST_CONTEXT||env.BONFIRE_SPLIT_TEST_COMMAND)&&!env.BONFIRE_TEST_CLAUDE)return callback(new Map());
  execFile(env.BONFIRE_TEST_CLAUDE||'claude',['agents','--json'],{timeout:4000,env},(err,out)=>{
    let states=new Map();
    if(!err)try{states=agentStates(JSON.parse(out));}catch{}
    callback(states);
  });
}
export function endedTurn(s,registry,agents){
  if(!s.complete||s.replied>=s.complete)return;
  if(s.tool==='codex')return s.complete;
  if(s.tool!=='claude')return;
  const state=(agents.get(s.id)||agents.get(registry?.jobId))?.state;
  if(registry?.kind==='bg'||state)return ['blocked','done'].includes(state)?s.complete:undefined;
  if(registry?.status==='idle')return s.complete;
}
