"""VERITAS worker v1. Read one JSON request from standard input. No network calls."""
import json
import re
import sys

request = json.loads(sys.stdin.buffer.read(100000))
if request['command'] == 'discover':
    print(json.dumps(dict(name='Checklist reader', version=1, actions=['checklist.open'],
                          cancel=True, maxBytes=16000, cents=0)))
elif request['command'] == 'execute' and request['input']['action'] == 'checklist.open':
    lines = request['input']['text'].split('\n')
    text = '\n'.join(line.strip() for line in lines if re.match(r'^ *[-*] \[ \] +\S',line))
    print(json.dumps(dict(attempt=request['attempt'], output=text)))
else:
    sys.exit('Unsupported operation')
