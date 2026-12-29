"""Exercise the public queue against the disposable HTTP host after a lost reply."""
from pathlib import Path
import json
import runpy
import sys

client = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'docs/v7/examples/offline_tasks.py'))
port, workspace, path, grant, revision = sys.argv[1:]
code = sys.stdin.readline().strip()
queue = client['Queue'](path)
key = queue.draft(workspace, grant, '0', revision, 'Review launch timing')
queue.local(key, 'confirm')
queue.db.close()
queue = client['Queue'](path)
sent = []


def host(command, **data):
    result = client['call'](int(port), workspace, code, command, **data)
    if command == 'submit':
        sent.append(result)
        raise ConnectionError('Lost the response after acceptance')
    return result


try:
    queue.connect(key, host, 'send')
except ConnectionError:
    assert queue.get(key)['state'] == 'uncertain'
else:
    raise AssertionError('Expected a lost reply')
queue.db.close()
queue = client['Queue'](path)
recovered = queue.connect(key, host, 'send')
assert sent == [recovered] and recovered['status'] == 'pending approval'
assert queue.connect(key, host, 'check') == recovered
cancelled = queue.connect(key, host, 'cancel')
assert cancelled['status'] == 'cancelled'
print(json.dumps(cancelled))
queue.db.close()
