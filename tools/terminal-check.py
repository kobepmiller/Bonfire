"""Exercise the actual CLI in a pseudo-terminal, including resize and cleanup."""
import json, tempfile, uuid
import os, pty, select, signal, subprocess, time, struct, termios, fcntl, sys, base64, re, zlib
from pathlib import Path
root = Path(__file__).resolve().parents[1]
executable = sys.argv[1:] or ['node',str(root / 'bonfire.mjs')]

# All cases select the pixel transport explicitly. A test must never launch
# a browser even when run from a graphics-capable terminal.
def interrupt(signum, frame):
    raise SystemExit(128 + signum)
for sig in (signal.SIGHUP, signal.SIGTERM):
    signal.signal(sig, interrupt)

def run(mode, live=False, fixture=None):
    master, slave=pty.openpty()
    def resize(w,h):
        fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",h,w,0,0))
    resize(114,34)
    env=os.environ.copy()
    for key in ('TMUX','TMUX_PANE','BONFIRE_PANE','BONFIRE_CELL','BONFIRE_TEST_MISSING','BONFIRE_TEST_HOST'):
        env.pop(key,None)
    env.update(BONFIRE_TMUX_SOCKET='bonfire-test-'+uuid.uuid4().hex[:8],BONFIRE_SPLIT_TEST_COMMAND='exec sleep 20')
    if fixture:
        trace=fixture/'events.jsonl'
        attached=Path(str(trace)+'.clients')
        attached.write_text(json.dumps([['first',100],['second',200]]))
        env.update(HOME=str(fixture),CODEX_HOME=str(fixture),CLAUDE_CONFIG_DIR=str(fixture),BONFIRE_PANE='1',
            BONFIRE_TEST_TRACE=str(trace),
            NODE_OPTIONS='--require="'+str(root/'tools/tmux-standin.cjs')+'"')
    proc=subprocess.Popen(executable+['--graphics',mode]+([] if live or fixture else ['--demo']),
        stdin=slave,stdout=slave,stderr=slave,env=env,start_new_session=True)
    screen={}
    carry=b''
    def get(wait,key=b''):
        nonlocal carry
        if key: os.write(master,key)
        data=bytearray()
        until=time.monotonic()+wait
        while time.monotonic()<until:
            if select.select([master],[],[],0.08)[0]: data.extend(os.read(master,65536))
            if proc.poll()!=None: break
        if mode!='kitty':
            *frames,carry=(carry+data).split(b'\x1b[?2026l')
            for frame in frames:
                if b'\x1b[2J' in frame: screen.clear()
                lines=re.split(rb'\x1b\[(\d+);1H',frame)
                for pos,line in zip(lines[1::2],lines[2::2]): screen[int(pos)]=line
        return bytes(data)
    def image_frames(data):
        parts=[]
        for header,payload in re.findall(rb'\x1b_G([^;]*);([^\x1b]*)\x1b\\',data):
            if header.startswith(b'a=T'):
                parts=[]
                values=dict(k.split(b'=') for k in header.split(b','))
            elif not parts: continue
            assert len(payload)<=4096
            parts.append(payload)
            if header.endswith(b'm=0'):
                raw=zlib.decompress(base64.b64decode(b''.join(parts)))
                assert len(raw)==3*int(values[b's'])*int(values[b'v'])
                yield values,raw
                parts=[]
    def check_panel(key,pattern,opened=True):
        data=get(0.32,key)
        if mode=='kitty':
            frames=list(image_frames(data))
            assert frames, 'missing frame'
            _,raw=frames[-1]
            # Table and help share an opaque panel background inside the image.
            assert (raw.count(bytes.fromhex('0a0c1c'))>10000)==opened,key
        else:
            # The PTY can still hold earlier frames when a key is sent.
            # Check the current screen after all completed redraws.
            data=b''.join(screen.values())
            if opened: assert pattern in data, (mode,key,pattern)
            else: assert b'ACTIVITY' not in data and b'Controls' not in data, (mode,key)
        return data
    try:
        assert select.select([master],[],[],6)[0], 'no terminal output'
        data=get(1.65 if live else 0.7)
        assert b'\x1b[?1049h' in data and b'\x1b[?1003h' in data
        native=re.sub(rb'\x1b_G[^\x1b]*\x1b\\',b'',data)
        assert b'BONFIRE' not in native and b'ACTIVITY' not in native and b'help' not in native
        if mode=='kitty':
            frames=list(image_frames(data))
            assert frames
            values,_=frames[-1]
            assert (int(values[b'c']),int(values[b'r']))==(114,34)
            assert b'a=d,d=I' in data
        else:
            assert '▀'.encode() in data
            if mode=='256': assert b'48;2;' not in data
        if fixture:
            assert b'Click fixture' in data
            assert b'Can I continue?' not in data
            hover=get(.8,b'\x1b[<35;45;3M')
            assert b'Can I continue?' in hover and b'Write a reply' in hover
            calls=[json.loads(l)['args'][0] for l in trace.read_text().splitlines() if '"args"' in l]
            assert calls==['inspect'], 'hover opened a session'
            get(.2,b'\x1b[<35;1;30M')
            # A split SGR packet, hover, press, drag and release form one click.
            get(.1,b'\x1b[<35;45;3M\x1b[<0;45;')
            got=get(.65,b'3M\x1b[<32;46;3M\x1b[<0;46;3m')
            assert b'Opened Click fixture.' in got
            calls=[json.loads(l)['args'] for l in trace.read_text().splitlines() if '\"args\"' in l]
            assert [c for c in calls if c[0]!='inspect']==[['open','--tool','codex','--id','test-pty-123','--cwd',str(fixture),'--name','Click fixture']],calls
            got=get(.6,b'x')
            assert b'Side panel hidden.' in got
            events=[json.loads(l) for l in trace.read_text().splitlines()]
            assert [e['args'][0] for e in events if 'args' in e and e['args'][0]!='inspect']==['open','close']
            assert sum(e.get('cmd')=='break-pane' for e in events)==1
            get(1.05)  # The next lookup observes the newly hosted pane.
            assert b'Send key' in get(.55,b'p')
            assert b'Esc cancel' in get(.4,b'r')
            get(.2,b"q1's dollars $15\\\x1b[13;2uline two\x1b[200~\nline three\x1b[201~")
            assert b'Sent to Click fixture' in get(.7,b'\r')
            events=[json.loads(l) for l in trace.read_text().splitlines()]
            assert [e['args'][0] for e in events if 'args' in e and e['args'][0]!='inspect']==['open','close','reply']
            sessions=json.loads(Path(str(trace)+'.panes').read_text())
            assert sessions[1]['received']==[{'text':"q1's dollars $15\\\nline two\nline three"},{'key':'Enter'}]
            assert sum(e.get('cmd')=='new-window' for e in events)==1
            chooser=get(.4,b'n')
            assert b'New session' in chooser and b'Choose an agent' in chooser
            assert b'Started Codex.' in get(.75,b'\x1b[C\r')
            starts=[json.loads(l)['args'] for l in trace.read_text().splitlines() if '"args":["start"' in l]
            assert starts==[['start','--tool','codex','--cwd',str(fixture)]],starts
            first=get(.55,b'q')
            assert proc.poll() is None and b'\x1b[?1049l' not in first
            assert json.loads(attached.read_text())==[['first',100]]
        elif live:
            data=check_panel(b's',b'Sessions')
            assert b'Demo' not in data
            assert b'Codex' in data or b'Claude' in data
        else:
            if mode!='kitty':
                assert b'Aurora renderer' in data and b'$40.35' in data
                assert b'Fix flaky integration tests' not in data
            check_panel(b's',b'ACTIVITY')
            check_panel(b's',None,False)
            check_panel(b'?',b'Controls')
            check_panel(b'?',None,False)
            # Arrow selection and focus work with the table closed.
            get(0.23,b'\x1b[B\r')
            data=check_panel(b's',b'Focused session')
            if mode!='kitty': assert b'Build the command palette' in data
            check_panel(b'f',b'Fix flaky integration tests')
            check_panel(b'\x1b',None,False)
            get(0.21,b'\x1b[<35;25;2M')
            result=get(0.3,b'\x1b[<0;25;2M\x1b[<0;25;2m')
            if mode!='kitty': assert b'Sample sessions cannot be opened.' in result
            check_panel(b's',b'Sessions')
            check_panel(b'\r',b'Fix flaky integration tests')
            check_panel(b's',None,False)
            # Mouse press on the middle pill at 114 columns, then all three shortcuts.
            for key,window in [(b'\x1b[<0;106;3M',b'6h'),(b'3',b'24h'),(b'2',b'6h'),(b'1',b'1h')]:
                get(0.2,key)
                check_panel(b's',b'Sessions   '+window)
                check_panel(b's',None,False)
            get(0.3,b'm')
            get(0.3,b'm')
            resize(80,24)
            proc.send_signal(28)
            resized=get(0.3)
            if mode=='kitty':
                values,_=list(image_frames(resized))[-1]
                assert (int(values[b'c']),int(values[b'r']))==(80,24)
            else: assert b'Aurora renderer' in resized
        out=get(0.5,b'q')
        proc.wait(timeout=2)
        for _ in range(32):
            if not select.select([master],[],[],0)[0]: break
            piece=os.read(master,65536)
            if not piece: break
            out+=piece
        assert proc.returncode==0 and b'\x1b[?1049l' in out and b'\x1b[?1003l' in out,proc.returncode
        if fixture:
            assert json.loads(attached.read_text())==[]
            assert json.loads(Path(str(trace)+'.panes').read_text())[1]['key']=='codex-test-pty-123'
        print(mode,'click' if fixture else 'live' if live else 'demo','passed')
    finally:
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        finally:
            os.close(master)
            os.close(slave)
with tempfile.TemporaryDirectory(prefix='bonfire-click-') as directory:
    fixture=Path(directory)
    (fixture/'sessions').mkdir()
    (fixture/'session_index.jsonl').write_text(json.dumps({'id':'test-pty-123','thread_name':'Click fixture'})+'\n')
    rows=[{'type':'session_meta','payload':{'id':'test-pty-123','cwd':directory,'model':'gpt-6.3-astra'}},
        {'timestamp':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'type':'event_msg','payload':
            {'type':'token_count','info':{'last_token_usage':{'input_tokens':5000,'output_tokens':200}}}}]
    rows.append({'timestamp':rows[1]['timestamp'],'type':'event_msg','payload':
        {'type':'agent_message','message':'All tests passed. Can I continue?'}})
    (fixture/'sessions'/'test.jsonl').write_text(''.join(json.dumps(row)+'\n' for row in rows))
    run('ansi',fixture=fixture)
for mode in ['kitty','ansi','256']: run(mode)
if os.getenv('BONFIRE_CHECK_LIVE'): run('ansi',True)
