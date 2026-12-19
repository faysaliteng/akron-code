#!/usr/bin/env python3
# Usage: vm-exec.py '<powershell command>' [timeout_s]
# Run one PowerShell command in the Windows 11 test VM through the Akron Desktop guest agent (RPC port).
import glob, json, os, socket, sys, uuid
# The newest running Akron Desktop VM (each VM writes /tmp/akron-vm-<id>/endpoints.json).
ep = sorted(glob.glob('/tmp/akron-vm-*/endpoints.json'), key=os.path.getmtime)[-1]
port = json.load(open(ep))['agentExecTCPPort']
cmd = sys.argv[1]; timeout = float(sys.argv[2]) if len(sys.argv) > 2 else 120
s = socket.create_connection(('127.0.0.1', port), timeout=timeout)
s.sendall((json.dumps({'cmd': 'exec', 'id': str(uuid.uuid4()), 'command': cmd, 'shell': 'powershell'}) + '\n').encode())
buf = b''
while b'\n' not in buf:
    c = s.recv(65536)
    if not c: break
    buf += c
r = json.loads(buf.split(b'\n')[0] or b'{}')
for k in ('stdout', 'output', 'stderr', 'exitCode', 'error'):
    if r.get(k) not in (None, ''): print(f'[{k}]', r[k] if isinstance(r[k], str) else json.dumps(r[k]))
if not any(r.get(k) for k in ('stdout','output','stderr','error')): print(json.dumps(r)[:2000])
