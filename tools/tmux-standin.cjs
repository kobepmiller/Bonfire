// The tests run the real CLI and split.mjs in fresh child processes. Keep a
// tiny pane model on disk so a later open/close sees exactly what was docked.
const path=require('node:path');
if(path.basename(process.argv[1]||'')==='split.mjs'){
  const fs=require('node:fs');
  const cp=require('node:child_process');
  const {BONFIRE_TEST_TRACE:trace,BONFIRE_SPLIT_TEST_COMMAND:dummy,BONFIRE_TMUX_SOCKET:socket}=process.env;
  if(!trace||!dummy||!socket?.startsWith('bonfire-test-'))throw Error('Expected an isolated test socket');
  const record=entry=>fs.appendFileSync(trace,JSON.stringify(entry)+'\n');
  record({args:process.argv.slice(2)});
  const state=trace+'.panes';
  const panes=fs.existsSync(state)?JSON.parse(fs.readFileSync(state,'utf8')):
    [{id:'%1',win:'@1',name:'fire',key:'fire',width:120}];
  const save=()=>fs.writeFileSync(state,JSON.stringify(panes));
  const fail=(message,status=1)=>{throw Object.assign(Error(message),{status});};
  if(process.env.BONFIRE_TEST_HOST)Object.defineProperty(process.stdout,'isTTY',{value:true});
  const realExec=cp.execFileSync;
  let buffer;
  function tmux(exe,args,options) {
    if(exe===process.env.BONFIRE_TEST_CODEX&&args[0]==='queue'){
      record({queue:args});return '';
    }
    if(path.basename(exe)==='lsof'){
      record({lsof:args});
      if(process.env.BONFIRE_TEST_LIVE===args.at(-1))return '';
      fail('No owner');
    }
    if(path.basename(exe)==='ps')return args.includes('-axo')?process.env.BONFIRE_TEST_PS||'':'ttys123';
    if(path.basename(exe)!=='tmux'||args[0]!=='-L'||args[1]!==socket)throw Error('Unexpected invocation');
    const [cmd,...rest]=args.slice(2);
    record({socket,cmd,rest});
    if(process.env.BONFIRE_TEST_MISSING)throw Object.assign(Error('spawnSync tmux ENOENT'),{code:'ENOENT'});
    const opt=flag=>rest.includes(flag)?rest[rest.indexOf(flag)+1]:null;
    const pane=flag=>panes.find(p=>p.id===opt(flag))||fail('Pane not found');
    const windowFor=p=>panes.filter(q=>p.win===q.win);
    const next=prefix=>prefix+(1+Math.max(0,...panes.map(p=>Number((prefix==='%'?p.id:p.win).slice(1)))));
    switch(cmd){
      case 'has-session':
        if(opt('-t')!=='bonfire'||!panes.length)fail('No session');
        break;
      case 'list-panes':
        return panes.map(p=>[p.id,p.win,p.key||'',p.name,p.width||120,p.pid||'',p.started||'',p.cwd||''].join('\t')).join('\n');
      case 'list-clients':return JSON.parse(fs.readFileSync(trace+'.clients','utf8')).map(c=>c.join('\t')).join('\n');
      case 'display-message':return process.env.BONFIRE_TEST_CLIENT||'';
      case 'detach-client':{
        const clients=JSON.parse(fs.readFileSync(trace+'.clients','utf8'));
        if(!opt('-t')||opt('-s'))fail('Unsafe detach');
        fs.writeFileSync(trace+'.clients',JSON.stringify(clients.filter(c=>c[0]!==opt('-t'))));
        break;
      }
      case 'capture-pane':return pane('-t').screen||'';
      case 'list-commands':return 'paste-buffer [-dprS]';
      case 'load-buffer':
        buffer={name:opt('-b'),text:options.input};
        break;
      case 'paste-buffer':{
        if(!buffer||opt('-b')!==buffer.name||!rest.includes('-p')||!rest.includes('-d')||!rest.includes('-r'))fail('Incorrect paste');
        const data=dummy==='cat'?realExec('/bin/cat',[],{input:buffer.text,encoding:'utf8'}):buffer.text;
        const p=pane('-t');
        (p.received??=[]).push({text:data});
        buffer=null;
        break;
      }
      case 'send-keys':(pane('-t').received??=[]).push({key:rest.at(-1)});break;
      case 'new-session':
      case 'new-window':{
        const name=opt('-n');
        if(name!=='fire'&&!rest.at(-1).includes('; '+dummy+' || '))fail('Missing dummy override');
        const item={id:next('%'),win:next('@'),key:'',name,cwd:opt('-c'),pid:Number(process.env.BONFIRE_TEST_NEW_PID)||undefined,screen:process.env.BONFIRE_TEST_SCREEN||'❯ '};
        panes.push(item);
        save();
        return item.id;
      }
      case 'set-option':
        if(rest.includes('-p')&&rest.at(-2)==='@bonfire_key')pane('-t').key=rest.at(-1);
        if(rest.includes('-p')&&rest.at(-2)==='@bonfire_started')pane('-t').started=Number(rest.at(-1));
        break;
      case 'join-pane':{
        const from=pane('-s'),to=pane('-t');
        if(from.win===to.win||to.key!=='fire'||!rest.includes('-h'))fail('Invalid join');
        from.win=to.win;
        from.name=to.name;
        break;
      }
      case 'swap-pane':{
        const from=pane('-s'),to=pane('-t');
        if(from.win===to.win||to.key==='fire'||!rest.includes('-d'))fail('Invalid swap');
        [to.win,from.win]=[from.win,to.win];
        [to.name,from.name]=[from.name,to.name];
        break;
      }
      case 'break-pane':{
        const from=pane('-s');
        if(windowFor(from).length<2||from.key==='fire')fail('Invalid break');
        from.win=next('@');from.name=opt('-n');
        break;
      }
      case 'rename-window':for(const p of windowFor(pane('-t')))p.name=rest.at(-1);break;
      case 'select-pane':case 'select-window':pane('-t');break;
      case 'attach-session':return {status:0};
      default:fail('Unexpected tmux command '+cmd);
    }
    save();
    return '';
  }
  cp.execFileSync=cp.spawnSync=tmux;
  require('node:module').syncBuiltinESMExports();
}
