#!/usr/bin/env node
// Bonfire's side panel: your coding sessions, one at a time, beside the fire.
//
//   node split.mjs host -- <command that draws the fire>
//       Take over this tab: the fire on the left, room for a session on the right.
//   node split.mjs open --tool claude|codex --id ID [--cwd DIR] [--name NAME] [--dry-run]
//       Show that session in the side panel: swap to it if it is already running
//       here, otherwise reopen it here. Prints {"ok":true|false,"note":"..."}.
//   node split.mjs close      Hide the side panel. The session keeps running.
//   node split.mjs stop       Close everything, sessions included.
//
// tmux keeps the sessions alive and arranges the tab. It runs on its own socket
// ("bonfire"), so it never touches a tmux setup you already have.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {discoverPane,currentClaude} from './identity.mjs';
import {cleanReply,screenText,numberedPrompt,numbered,ready,QUICK_KEYS} from './triage.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const SOCKET = process.env.BONFIRE_TMUX_SOCKET || 'bonfire';
const SESSION = 'bonfire';
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';

const tmux = (...args) => execFileSync(TMUX, ['-L', SOCKET, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quiet = (...args) => {
  try { return tmux(...args); }
  catch (err) {
    // A missing executable is different from a server with no fire yet.
    if (err.code === 'ENOENT') throw err;
    return null;
  }
};
const quote = (s) => "'" + String(s).replaceAll("'", "'\\''") + "'";
const say = (ok, note, extra = {}) => { console.log(JSON.stringify({ ok, note, ...extra })); process.exit(ok ? 0 : 1); };
const running = () => quiet('has-session', '-t', SESSION) !== null;

// Every pane carries a tag: "fire" for the fire, "tool-id" for a session.
function panes() {
  const out = tmux('list-panes', '-a', '-F', '#{pane_id}\t#{window_id}\t#{@bonfire_key}\t#{window_name}\t#{pane_width}\t#{pane_pid}\t#{@bonfire_started}\t#{pane_current_path}');
  return out.split('\n').filter(Boolean).map((line) => {
    const [id, win, key, name, width, pid, started, cwd] = line.split('\t');
    // Sessions opened by an earlier version carry no tag, but their window is named the same way.
    return { id, win, pid:Number(pid), started:Number(started), cwd, width:Number(width), key: key || (/^(claude|codex)-[\w-]+$/.test(name || '') ? name : '') };
  });
}

function layout() {
  const all = running() ? panes() : [];
  const fire = all.find(p => p.key === 'fire');
  const slot = fire && all.find(p => p.win === fire.win && p.id !== fire.id && /^(claude|codex)-/.test(p.key));
  return {all, fire, slot};
}

function configure() {
  for (const [key, value] of [
    ['mouse', 'on'], // click a pane to type in it, drag the divider to resize
    ['escape-time', '0'], // no lag on the Escape key
    ['status', 'off'], // Bonfire's lanterns are the tab bar
    ['focus-events', 'on'],
    ['extended-keys', 'on'], // Shift+Enter and friends reach the coding agent
    ['set-clipboard', 'on'],
    ['history-limit', '50000'],
    ['allow-passthrough', 'on'], // lets the fire hand its picture to the terminal
    ['default-terminal', 'tmux-256color'],
    ['pane-border-style', 'fg=#1b2033'],
    ['pane-active-border-style', 'fg=#39405e'],
  ]) quiet('set-option', '-g', key, value);
  quiet('set-option', '-as', 'terminal-features', ',*:RGB:extkeys');
}

// A Claude Code session that is running right now has a small record on disk.
function claudeRegistry() {
  const records=[];
  const dir = path.join(CLAUDE_DIR, 'sessions');
  let names;
  try { names = fs.readdirSync(dir); } catch { return records; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (!/^[\w][\w-]*$/.test(r.sessionId||'') || !Number.isInteger(r.pid) || r.pid <= 0) continue;
      process.kill(r.pid, 0);
      records.push(r);
    } catch {} // Skip stale or partially written records individually.
  }
  return records;
}
const ttyOf = (pid) => {
  try { return execFileSync('ps', ['-o', 'tty=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

// Codex keeps no such record, but a session that is loaded somewhere still has
// its log file held open by a Codex process.
function liveCodex(id) {
  const stack = [path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && (e.name === id + '.jsonl' || e.name.endsWith('-' + id + '.jsonl'))) {
        try { execFileSync('lsof', ['--', p], { stdio: 'ignore', timeout: 2000 }); return true; }
        catch (err) {
          if (err.status !== 1) say(false, 'Could not check whether this Codex session is open in another tab.');
        }
      }
    }
  }
  return false;
}

// The size of one character cell in pixels, asked from the terminal before tmux
// takes over, so the fire knows how sharp to draw.
function cellSize() {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return resolve('');
    const done = (value) => {
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      resolve(value);
    };
    let reply = '';
    const onData = (d) => {
      reply = (reply + d.toString()).slice(-128);
      const m = /\x1b\[6;(\d+);(\d+)t/.exec(reply);
      if (m) done(`${m[2]}x${m[1]}`);
    };
    const timer = setTimeout(() => done(''), 350);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
    process.stdout.write('\x1b[16t');
  });
}

function idleInteractive(record){
  return record?.status==='idle'&&record.kind!=='bg'&&!record.jobId&&record.pid>1;
}
function verifyProcess(pid){
  // A stale registry file can name a recycled PID. Only an actual Claude
  // executable, or the explicitly pinned test child, may receive a signal.
  if(process.env.BONFIRE_SPLIT_TEST_COMMAND)
    return SOCKET.startsWith('bonfire-test-')&&String(pid)===process.env.BONFIRE_TEST_MOVE_PID;
  try{
    const command=execFileSync('ps',['-p',String(pid),'-o','comm='],{encoding:'utf8',timeout:1000}).trim();
    return /^claude(?:\.exe)?$/i.test(path.basename(command))||/\/claude\/versions\/[\d.]+$/.test(command);
  }catch{return false;}
}
function checkMoveTarget(id,pid){
  const current=claudeRegistry().filter(r=>r.sessionId===id);
  if(current.length!==1||!idleInteractive(current[0])||current[0].pid!==pid||!verifyProcess(pid))
    say(false,'That session changed or is busy. Nothing was closed.');
}
async function releaseClaude(id,pid){
  try{process.kill(pid,'SIGTERM');}catch{say(false,'Could not close the original session.');}
  const deadline=Date.now()+5000;
  while(true){
    try{process.kill(pid,0);}catch(err){
      if(err.code==='ESRCH')break;
      say(false,'Could not confirm that the original session closed.');
    }
    if(Date.now()>=deadline)say(false,'The original session did not exit in 5 seconds. No second copy was started.');
    await wait(80);
  }
  if(claudeRegistry().some(r=>r.sessionId===id))say(false,'This session is already running again.');
}

function capture(pane){
  return tmux('capture-pane','-p','-J','-t',pane.id);
}
function sendText(target,key,text){
  const current=panes().find(p=>p.id===target.id);
  if(current?.key!==key)say(false,'Session changed. Reopen the card before sending.');
  if(numbered(screenText(capture(target))))say(false,'A numbered prompt is visible. Use the quick keys.');
  const buffer='bonfire-'+randomUUID();
  execFileSync(TMUX,['-L',SOCKET,'load-buffer','-b',buffer,'-'],{input:text,stdio:['pipe','pipe','pipe'],timeout:2000});
  try{
    // Recent tmux versions sanitize controls by default. The reply has
    // already been cleaned, so keep literal tabs and line breaks intact.
    const raw=/[\t\n]/.test(text)&&/\[-[a-zA-Z]*S/.test(quiet('list-commands','paste-buffer')||'');
    tmux('paste-buffer','-p','-d','-r',...(raw?['-S']:[]),'-b',buffer,'-t',target.id);
  }catch(e){quiet('delete-buffer','-b',buffer);throw e;}
  tmux('send-keys','-t',target.id,'Enter');
}

const [command, ...rest] = process.argv.slice(2);
async function main() {
  if (command === 'host') {
    const fireCommand = rest.slice(1);
    if (process.env.TMUX || rest[0] !== '--' || !fireCommand.length || !process.stdout.isTTY) process.exit(2);
    const cell = await cellSize();
    // new-session -e would pass BONFIRE_PANE on to the coding agents too.
    // Scope these variables to the process that actually renders the fire.
    const env = ['BONFIRE_PANE=1', 'BONFIRE_TMUX_BIN=' + TMUX, 'BONFIRE_TMUX_SOCKET=' + SOCKET,
      'BONFIRE_CARD=' + (process.env.BONFIRE_CARD==='picture'?'picture':'text'),
      'BONFIRE_CELL=' + cell, 'BONFIRE_OUTER=' + (process.env.TERM_PROGRAM || process.env.TERM || '')];
    const run = 'exec env ' + [...env, ...fireCommand].map(quote).join(' ');
    const size = ['-x', String(process.stdout.columns || 120), '-y', String(process.stdout.rows || 40)];
    const exists = running();
    // A second invocation must not tear down an attached fire, or destroy
    // the session by removing its last pane before creating the next one.
    let fire = exists && panes().find(p => p.key === 'fire')?.id;
    // A requested demo or replay must never expose an existing live view.
    if (fire && fireCommand.some(arg => ['--demo','--replay','--session','--window'].includes(arg))) process.exit(2);
    if (!fire) {
      const create = exists ? ['new-window', '-d', '-t', SESSION + ':', '-n', 'fire']
        : ['new-session', '-d', '-s', SESSION, '-n', 'fire', ...size];
      fire = tmux(...create, '-P', '-F', '#{pane_id}', run);
      tmux('set-option', '-p', '-t', fire, '@bonfire_key', 'fire');
    }
    configure(); // A server left over from an earlier version may lack these settings.
    tmux('select-window', '-t', fire);
    const done = spawnSync(TMUX, ['-L', SOCKET, 'attach-session', '-t', SESSION], { stdio: 'inherit' });
    process.exit(done.status === 2 ? 1 : done.status ?? 1);
  } else if (command === 'attach') {
    if (!running()) say(false, 'Nothing to show yet. Run bonfire first.');
    const done = spawnSync(TMUX, ['-L', SOCKET, 'attach-session', '-t', SESSION], { stdio: 'inherit' });
    process.exit(done.status ?? 1);
  } else if (command === 'stop') {
    quiet('kill-server');
    say(true, 'Closed Bonfire and the sessions it was holding.');
  } else if (command === 'close') {
    const {slot} = layout();
    if (!slot) say(true, 'The side panel is already closed.');
    tmux('break-pane', '-d', '-s', slot.id, '-n', slot.key || 'session');
    say(true, 'Side panel hidden. The session keeps running.');
  } else if (command === 'quit') {
    const clients=()=>tmux('list-clients','-t',SESSION,'-F','#{client_name}\t#{client_activity}')
      .split('\n').filter(Boolean).map(row=>row.split('\t')).sort((a,b)=>Number(b[1])-Number(a[1]));
    const list=clients();
    if(!list.length)say(true,'No attached clients.',{remaining:0});
    let client=list[0][0];
    if(list.length>1&&list[0][1]===list[1][1]){
      // client_activity is rounded to seconds. tmux resolves its default
      // client using the full activity timestamp.
      const best=quiet('display-message','-p','-t',SESSION,'#{client_name}');
      if(!list.some(([name,t])=>name===best&&t===list[0][1]))say(false,'Press q again to detach this tab.');
      client=best;
    }
    tmux('detach-client','-t',client);
    say(true,'Detached this tab.',{remaining:clients().length});
  } else if (['open','inspect','reply','key','start','move'].includes(command)) {
    const options = new Map();
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (flag === '--dry-run') options.set(flag, true);
      else if (['--tool','--id','--cwd','--name','--pane','--route','--key','--job','--confirm-pid'].includes(flag) && i+1 < rest.length) options.set(flag, rest[++i]);
      else say(false, 'Invalid session arguments.');
    }
    const start=command==='start',move=command==='move',dock=start||move||command==='open';
    const tool=options.get('--tool'),id=start?'new-'+randomUUID():options.get('--id')||'',cwd=options.get('--cwd');
    const name=start?(tool==='claude'?'Claude':'Codex'):options.get('--name')||id,dry=options.has('--dry-run');
    if(move&&tool!=='claude')say(false,'Only idle Claude sessions can move.');
    if((start||move&&cwd)&&(!cwd||!path.isAbsolute(cwd)||/[\x00-\x1f\x7f]/.test(cwd)||!fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory()))
      say(false,'Choose an existing project folder.');
    if (!['claude', 'codex'].includes(tool) || !/^[\w][\w-]*$/.test(id)) say(false, 'That session cannot be reopened from here.');
    const key = `${tool}-${id}`; // the whole id: Codex ids made close together share their first characters
    let {all, fire, slot} = dry ? {all:[]} : layout();
    if (dock&&!fire && !dry) say(false, 'No fire pane is available. Run bonfire in Ghostty or kitty to open sessions beside the fire.');
    let target = all.find((p) => p.key === key);
    const registry=tool==='claude'&&!start?claudeRegistry():[];
    const job=options.get('--job');
    const live=registry.find(r=>r.sessionId===id)||
      (tool==='claude'&&job&&/^[\w][\w-]*$/.test(job)?{kind:'bg',jobId:job}:null);
    if(target&&tool==='claude'&&!live){
      const current=currentClaude(target,registry);
      if(current&&current!==id){
        tmux('set-option','-p','-t',target.id,'@bonfire_key','claude-'+current);
        if(target.win!==fire?.win)quiet('rename-window','-t',target.id,'claude-'+current);
        say(false,'Session changed. Reopen the card before sending.');
      }
    }
    const background=live&&(live.kind==='bg'||(live.jobId&&!/^[a-z0-9/]+$/i.test(ttyOf(live.pid))));
    if(!target&&!dry&&!start){
      target=discoverPane(all,tool,id,live,cwd);
      if(target){
        tmux('set-option','-p','-t',target.id,'@bonfire_key',key);
        target.key=key;
        if(target.win===fire?.win)slot=target;
        if(target.win!==fire?.win)quiet('rename-window','-t',target.id,key);
      }
    }
    const route=target?'hosted':tool==='codex'?'queue':background?'background':live?'elsewhere':'offline';
    const fresh = !target;
    if(command==='inspect'){
      const prompt=target?numberedPrompt(capture(target)):undefined;
      const mayMove=route==='elsewhere'&&idleInteractive(live)&&!!fire&&!!(slot||fire.width>=50);
      say(true,'',{route,pane:target?.id,prompt,numbered:!!prompt,movePid:mayMove?live.pid:undefined});
    }
    let text;
    if(!dock){
      if(dry||options.get('--route')!==route||options.get('--pane')!==(target?.id||''))
        say(false,'Session changed. Reopen the card before sending.');
      if(command==='key'){
        const press=options.get('--key');
        if(!target||!QUICK_KEYS.includes(press))say(false,'That key is unavailable.');
        tmux('send-keys','-t',target.id,press==='Esc'?'Escape':press);
        say(true,'Sent '+press+' to '+name);
      }
      text=cleanReply(fs.readFileSync(0,'utf8'));
      if(!text.trim())say(false,'Type a reply first.');
      if(route==='queue'){
        const test=process.env.BONFIRE_SPLIT_TEST_COMMAND;
        const exe=test?process.env.BONFIRE_TEST_CODEX:'codex';
        if(!exe)say(false,'No test queue configured.');
        try{
          const message=text.startsWith('-')?['--message='+text]:['--message',text];
          execFileSync(exe,['queue','--thread',id,...message],{stdio:'pipe',timeout:8000});
        }catch{say(false,'Could not queue a reply for '+name+'.');}
        say(true,'Sent to '+name);
      }
      if(!target&&(!background||!fire))say(false,live?name+' is open in another tab.':'Open the session beside the fire first.');
    }
    if (dock&&!dry && !slot && fire.width && fire.width < 50)
      say(false, 'Widen the tab to make room for a side panel.');

    if(move){
      if(route!=='elsewhere'||!idleInteractive(live))say(false,'Only idle Claude sessions in another tab can move.');
      // A bare preview discovers the PID. Any supplied confirmation must match.
      if((!dry||options.has('--confirm-pid'))&&Number(options.get('--confirm-pid'))!==live.pid)
        say(false,'Reopen the card and confirm this move.');
      checkMoveTarget(id,live.pid);
      if(dry)say(true,'Would move '+name+'.',{pid:live.pid,run:'claude --resume '+id});
      await releaseClaude(id,live.pid);
      ({fire,slot,all}=layout());
      if(!fire||all.some(p=>p.key===key))say(false,'The layout changed. Open the session from the fire.');
    }
    if (!target) {
      // Never start a second copy of a session that is open somewhere else.
      let run = tool === 'claude' ? `claude --resume ${id}` : `codex resume ${id}`;
      if(start)run=tool;
      if (!start && tool === 'codex' && liveCodex(id)) say(false, `${name} is open in another tab. Close it there, then click again to open it here.`);
      if (live&&!move) {
        if (background) {
          // A background session is attached by its job id (what `claude agents` lists), not by its conversation id.
          if (!/^\w[\w-]*$/.test(live.jobId || '')) say(false, `${name} is running in the background, but its job id is missing, so it cannot be opened here.`);
          run = `claude attach ${live.jobId}`;
        } else say(false, `${name} is open in another tab. Close it there, then click again to open it here.`);
      }
      if (dry) say(true, `Would open ${name}.`, { run });
      if (process.env.BONFIRE_SPLIT_TEST_COMMAND) run = process.env.BONFIRE_SPLIT_TEST_COMMAND; // tests never touch a real session
      // If the command fails, keep the pane up so the reason is readable instead of the pane vanishing.
      run = `printf '\\033]2;%s\\007' ${quote(name)}; ${run} || { printf '\\n  That session did not open (the reason is above). Press Enter to close this.\\n'; read -r _; }`;
      const args = ['new-window', '-d', '-t', `${SESSION}:`, '-n', key];
      if (cwd && fs.existsSync(cwd)) args.push('-c', cwd);
      const started=Date.now();
      target = { id: tmux(...args, '-P', '-F', '#{pane_id}', run), key };
      tmux('set-option', '-p', '-t', target.id, '@bonfire_key', key);
      tmux('set-option', '-p', '-t', target.id, '@bonfire_started', String(started));
    }
    if(command==='reply'){
      if(fresh){
        const end=Date.now()+8000;
        while(!ready(screenText(capture(target)))){
          if(Date.now()>=end)say(false,'No input prompt appeared. Open the panel to check the session.');
          await wait(150);
        }
      }
      sendText(target,key,text);
      say(true,'Sent to '+name);
    }
    if (!fresh) tmux('set-option', '-p', '-t', target.id, '@bonfire_key', key); // tag sessions adopted from an earlier version

    // Keep the fire at its 48-column minimum on smaller terminals.
    const panelSize = fire.width && fire.width < 98 ? String(Math.max(1,fire.width-49)) : '50%';
    if (!slot) tmux('join-pane', '-h', '-l', panelSize, '-s', target.id, '-t', fire.id); // dock it to the right of the fire
    else if (slot.id !== target.id) {
      tmux('swap-pane', '-d', '-s', target.id, '-t', slot.id); // the one that was showing goes back out of sight
      quiet('rename-window', '-t', slot.id, slot.key || 'session');
    }
    tmux('select-pane', '-t', target.id);
    if(start)say(true,'Started '+name+'.',{pane:target.id});
    say(true, (move?'Moved':fresh?'Opened':'Showing')+' '+name+'.');
  } else {
    console.error('Usage: split.mjs host -- COMMAND | open --tool claude|codex --id ID [--cwd DIR] [--name NAME] [--dry-run] | start --tool claude|codex --cwd DIR | move --tool claude --id ID --dry-run | close | attach | stop');
    process.exit(1);
  }
}

try {
  await main();
} catch (error) {
  if (command === 'host') process.exit(2);
  const note = error.code === 'ENOENT' ? 'Install tmux to open sessions here (brew install tmux).'
    : 'Could not update the side panel. Check that the fire is running and try again.';
  say(false, note);
}
