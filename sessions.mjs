import {execFile,execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {QUICK_KEYS,cleanReply} from './triage.mjs';

const split=fileURLToPath(new URL('./split.mjs',import.meta.url));
const missing='Install tmux to open sessions here (brew install tmux).';
const failure=note=>({ok:false,note});
const unavailable=stderr=>failure(/\btmux ENOENT\b/.test(stderr)?missing:'Could not reach tmux. Check that the fire is running and try again.');

// A terminal is required for the interactive tmux client. execFileSync
// passes through the TTY while the launcher waits for the user to detach.
export function attachSessions(){
  try {
    execFileSync(process.execPath,[split,'attach'],{stdio:['inherit','inherit','pipe'],shell:false});
  } catch(error) {
    console.error(unavailable(error.stderr).note);
    process.exitCode=1;
  }
}

function launch(s,options,command='open',entry){
  // Only IDs from local session rows can reach the helper. The browser
  // supplies a lookup key, never an executable, arguments or working directory.
  const match=/^(codex|claude):([\w][\w-]*)$/.exec(s.key);
  if(!match||match[1]!==s.tool)return failure('That session cannot be reopened from here.');
  const cwd=s.cwd||'',name=s.name||match[2];
  if(typeof cwd!=='string'||typeof name!=='string'||/[\x00-\x1f\x7f]/.test(cwd+name))
    return failure('That session cannot be reopened from here.');
  const args=[command,'--tool',s.tool,'--id',match[2],'--cwd',cwd,'--name',name];
  if(s.tool==='claude'&&s.jobId&&s.yourTurn)args.push('--job',s.jobId);
  if(entry){
    args.push('--route',entry.route,'--pane',entry.pane||'');
    if(command==='key')args.push('--key',entry.key);
  }
  if(options?.dryRun)args.push('--dry-run');
  if(command==='move'&&options.pid!==undefined)args.push('--confirm-pid',String(options.pid));
  return helper(args,options);
}

function helper(args,{execute=execFile,env=process.env,input}={}){
  return new Promise(resolve=>{
    const child=execute(process.execPath,[split,...args],{env,shell:false,timeout:12500},(error,stdout,stderr)=>{
      // The helper returns useful JSON even on a refused open (exit 1).
      try {
        const result=JSON.parse(stdout);
        if(typeof result.ok==='boolean' && typeof result.note==='string')
          return resolve(result);
      }catch{}
      resolve(unavailable(stderr||error?.message));
    });
    if(input!==undefined&&child?.stdin){
      child.stdin.on('error',()=>{});
      child.stdin.end(input);
    }
  });
}

// Run the fire inside a layout that can dock a session beside it (tmux).
// Returns false when that is not possible here, and the caller draws the fire
// directly instead.
export function hostPanel(args){
  const fire=fileURLToPath(new URL('./bonfire.mjs',import.meta.url));
  const done=spawnSync(process.execPath,[split,'host','--',process.execPath,fire,...args],{stdio:'inherit',shell:false});
  if(done.error||done.status===2)return false;
  process.exitCode=done.status??0;
  return true;
}

// Keep opens and closes in input order, even if a session takes time to start.
let previous=Promise.resolve();
function enqueue(action){
  previous=previous.then(action).catch(()=>unavailable(''));
  return previous;
}
export function closePanel(options){
  return enqueue(()=>helper(['close'],options));
}
export function openSession(session,options){
  if(!session)return Promise.resolve(failure('This session is no longer in the window.'));
  if(session.key.startsWith('demo:'))return Promise.resolve(failure('Sample sessions cannot be opened.'));
  return enqueue(()=>launch(session,options));
}

export function startSession(tool,cwd,options){
  if(!['claude','codex'].includes(tool)||typeof cwd!=='string'||!cwd||/[\x00-\x1f\x7f]/.test(cwd))
    return Promise.resolve(failure('Select an agent and a project folder.'));
  return enqueue(()=>helper(['start','--tool',tool,'--cwd',cwd],options));
}
export function moveSession(session,pid,options){
  const discoverPid=options?.dryRun&&pid===undefined;
  if(session?.tool!=='claude'||!discoverPid&&(!Number.isInteger(pid)||pid!==session.pid))
    return Promise.resolve(failure('This session changed. Reopen its card.'));
  return enqueue(()=>launch(session,{...options,pid},'move'));
}
export function detachClient(options){
  return helper(['quit'],options);
}
export async function inspectSession(session,read,options){
  if(!session||!['claude','codex'].includes(session.tool))return null;
  const [view,item]=await Promise.all([launch(session,options,'inspect'),read(session.key)]);
  const result={...item,route:view?.route||'offline'};
  if(view?.route==='hosted')Object.assign(result,{pane:view.pane,numbered:view.numbered,prompt:view.prompt});
  if(view?.movePid)result.movePid=view.movePid;
  return result;
}
export function sendSession(session,entry,options){
  if(!session||!entry||!['queue','background','hosted'].includes(entry.route)||
    (entry.route==='hosted'&&!/^%\d+$/.test(entry.pane)))return Promise.resolve(failure('Reopen the card to reply.'));
  if(entry.key!=null){
    if(!QUICK_KEYS.includes(entry.key)||entry.route!=='hosted')return Promise.resolve(failure('Invalid quick key.'));
    return enqueue(()=>launch(session,options,'key',entry));
  }
  const input=cleanReply(entry.text);
  if(!input.trim())return Promise.resolve(failure('Type a reply first.'));
  return enqueue(()=>launch(session,{...options,input},'reply',entry));
}
export async function sessionRequest(req,res,url,visible,open=openSession){
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST'){
    res.setHeader('Allow','POST');
    return res.writeHead(405).end();
  }
  if(req.headers.origin && req.headers.origin!=='http://'+req.headers.host)
    return res.writeHead(403).end();
  const key=url.searchParams.get('key');
  const session=visible.find(s=>s.key===key);
  if(!session)return res.writeHead(404).end(JSON.stringify(failure('This session is no longer in the window.')));
  res.end(JSON.stringify(await open(session)));
}
