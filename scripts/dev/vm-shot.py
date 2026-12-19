#!/usr/bin/env python3
"""Screenshot of the newest Akron Desktop VM's screen through QEMU's QMP socket.
Usage: vm-shot.py <out.png>"""
import glob, json, os, socket, subprocess, sys, tempfile
out = sys.argv[1]
d = max(glob.glob('/tmp/akron-vm-*/'), key=os.path.getmtime)
s = socket.socket(socket.AF_UNIX); s.connect(d + 'qmp.sock'); f = s.makefile('rw')
f.readline()
def cmd(c, **a):
    f.write(json.dumps({'execute': c, 'arguments': a} if a else {'execute': c}) + '\n'); f.flush()
    while True:
        r = json.loads(f.readline())
        if 'return' in r or 'error' in r: return r
cmd('qmp_capabilities')
ppm = tempfile.mktemp(suffix='.ppm')
r = cmd('screendump', filename=ppm)
if 'error' in r: sys.exit(str(r))
subprocess.run(['sips', '-s', 'format', 'png', ppm, '--out', out], check=True, capture_output=True)
os.remove(ppm); print(out)
