"""Two independent local stores connected to the disposable HTTP host."""
from pathlib import Path
import json
import runpy
import sys

client = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'docs/v7/examples/offline_tasks.py'))
port, workspace, path, grant, revision = sys.argv[1:]
code = sys.stdin.readline().strip()
queue = client['Queue'](path)
peer = client['Queue'](path + '.peer')
title = 'Review launch timing'
key = queue.draft(workspace, grant, '0', revision, title)
attempts = []
accepted = []


def host(command, **data):
    if command == 'submit':
        attempts.append(data['request'])
        if len(attempts) == 1:
            raise ConnectionError('Disconnected before transmission')
    result = client['call'](int(port), workspace, code, command, **data)
    if command == 'submit':
        accepted.append(result)
        if len(accepted) == 1:
            raise ConnectionError('Lost the response after acceptance')
    return result


def blocked(store, request):
    try:
        store.connect(request, host, 'send')
    except ValueError:
        return
    raise AssertionError('Unexpected submission')


blocked(queue, key)
deleted = peer.draft(workspace, grant, '0', revision, 'Deleted draft')
peer.local(deleted, 'delete')
blocked(peer, deleted)
queue.local(key, 'confirm')
queue.change(queue.get(key), 'confirmed', expiry=1)
blocked(queue, key)
assert not attempts
queue.local(key, 'confirm')
for index in range(2):
    queue.db.close()
    queue = client['Queue'](path)
    try:
        queue.connect(key, host, 'send')
    except ConnectionError:
        assert queue.get(key)['state'] == 'uncertain'
        assert len(accepted) == index
    else:
        raise AssertionError('Expected an interrupted request')

# A second client retries the exact same confirmed work with the same key.
peer.draft(workspace, grant, '0', revision, title, key)
peer.local(key, 'confirm')
replay = peer.connect(key, host, 'send')
assert accepted == [replay, replay] and replay['status'] == 'pending approval'
queue.db.close()
queue = client['Queue'](path)
assert queue.connect(key, host, 'check') == replay
assert attempts == [attempts[0]] * 3
cancelled = queue.connect(key, host, 'cancel')
assert cancelled['status'] == 'cancelled'
assert peer.connect(key, host, 'check') == cancelled
assert len(host('history')['receipts']) == 1
print(json.dumps(cancelled))
peer.db.close()
queue.db.close()
