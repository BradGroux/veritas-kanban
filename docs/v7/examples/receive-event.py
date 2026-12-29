"""Pull at most one event from a local VERITAS subscriber into a private SQLite file."""
import argparse
import getpass
import hashlib
import hmac
import json
import os
from pathlib import Path
import runpy
import sqlite3
import sys

call = runpy.run_path(str(Path(__file__).with_name('task-caller.py')))['call']


def verified(response, code, caps):
    raw = response['body'].encode('utf-8')
    signature = hmac.new(code.encode(), raw, hashlib.sha256).hexdigest()
    if len(raw) > 4096 or not hmac.compare_digest(signature, response['signature']):
        raise ValueError('Check the event signature.')
    item = json.loads(raw)
    epoch, seq = item['id'].split('.')
    if (item['version'] != 1 or epoch != caps['cursor'].split('.')[0] or
            not seq.isdecimal() or item['receipt'] != caps['grantId'] + '.' + seq or
            not item['types'] or not set(item['types']) <= set(caps['subscriber']) or
            set(item['fields']) != set(caps['fields'])):
        raise ValueError('Check the event version, grant and fields.')
    return item


def receive(port, workspace, code, db):
    def send(command, **fields):
        return call(port, workspace, code, command, **fields)

    caps = send('discover')
    if caps['version'] != 1 or not caps.get('subscriber'):
        raise ValueError('Use a version 1 subscriber grant.')
    if caps.get('pairing'):
        return {'status': 'Verify subscriber in Settings, then run again', 'pairing': caps['pairing']}
    page = send('next', cursor=caps['cursor'])
    if 'body' not in page:
        return page
    event = verified(page, code, caps)
    # A lost acknowledgement may cause redelivery with a different attempt number.
    with db:
        db.execute('CREATE TABLE IF NOT EXISTS events (workspace TEXT, receipt TEXT, '
                   'body TEXT, PRIMARY KEY(workspace,receipt))')
        inserted = db.execute('INSERT OR IGNORE INTO events VALUES (?,?,?)',
                              (workspace, event['receipt'], page['body'])).rowcount
    result = send('ack', event=event['id'], attempt=event['attempt'])
    return dict(result, receipt=event['receipt'], inserted=bool(inserted))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('port', type=int)
    parser.add_argument('workspace')
    parser.add_argument('database')
    args = parser.parse_args()
    os.umask(0o077)
    code = getpass.getpass('Subscriber code: ') if sys.stdin.isatty() else sys.stdin.readline().strip()
    db = sqlite3.connect(args.database)
    try:
        print(json.dumps(receive(args.port, args.workspace, code, db)))
    except (OSError, ValueError, sqlite3.Error, KeyError) as error:
        raise SystemExit('No confirmed delivery. Check the grant, host and local file before retrying.') from error
    finally:
        db.close()
