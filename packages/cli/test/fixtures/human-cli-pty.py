"""Exercise the compiled CLI through a real terminal, without external packages."""
import errno,json,os,pty,select,subprocess,sys,time,termios
config=json.load(sys.stdin)
master,slave=pty.openpty()
before=termios.tcgetattr(slave)
env=dict(os.environ)
for key in list(env):
    if key.startswith(('CODEX','CLAUDE','CURSOR','GITHUB_','BUILDKITE','JENKINS')) or key in ('CI','CONTINUOUS_INTEGRATION','TF_BUILD','AGENT_ID','DESIGNCANVAS_SKILL_ENTRY'):
        env.pop(key,None)
env.update(config['env'])
child=subprocess.Popen(config['command'],cwd=config['cwd'],env=env,stdin=slave,stdout=slave,stderr=slave,close_fds=True)
out=b''; sent=False; deadline=time.monotonic()+20
try:
    while time.monotonic()<deadline:
        if select.select([master],[],[],.05)[0]:
            try: out+=os.read(master,65536)
            except OSError as e:
                if e.errno!=errno.EIO: raise
        if not sent and b'Choose a task' in out:
            if config.get('inspect'):
                assert not os.path.exists(config['inspect']), 'Orca side effect before selection'
            os.write(master,config.get('keys','').encode()); sent=True
        if child.poll() is not None: break
    if child.poll() is None:
        child.kill(); child.wait(); raise RuntimeError('CLI terminal timed out: '+repr(out))
    while select.select([master],[],[],.05)[0]:
        try:
            part=os.read(master,65536)
            if not part: break
            out+=part
        except OSError: break
    print(json.dumps({'output':out.decode(errors='replace'),'exitCode':child.returncode,'restored':termios.tcgetattr(slave)==before,'sent':sent}))
finally:
    if child.poll() is None: child.kill(); child.wait()
    os.close(master); os.close(slave)
