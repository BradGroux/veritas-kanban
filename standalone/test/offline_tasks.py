from pathlib import Path
import runpy
import tempfile
import unittest

module=runpy.run_path(str(Path(__file__).resolve().parents[2]/'docs/v7/examples/offline_tasks.py'))
Queue=module['Queue']
class Offline(unittest.TestCase):
    def test_reconfirm_lost_request(self):
        queue = Queue(':memory:')
        self.addCleanup(queue.db.close)
        key = queue.draft('w','g','0','3','Check the price')
        queue.local(key,'confirm')
        calls = []
        def host(op, **data):
            calls.append(op)
            if op == 'discover':
                return dict(grantId='g',project='0',caller=['task.create'],expires=module['now']()+60000,revision=3)
            if op == 'history':
                return {'receipts': []}
            if op == 'submit':
                self.assertEqual(data['request']['key'], key)
                if calls.count('submit') == 1:
                    raise OSError('No reply')
                return dict(id='r', requestKey=key, status='pending approval')
            self.fail(op)
        self.assertRaises(OSError, queue.connect, key, host, 'send')
        queue.change(queue.get(key),'uncertain',expiry=1)
        self.assertRaises(ValueError, queue.connect, key, host, 'send')
        self.assertEqual(calls.count('submit'), 1)
        queue.local(key,'confirm')
        self.assertEqual(queue.get(key)['state'],'uncertain')
        self.assertRaises(ValueError, queue.local, key, 'delete')
        self.assertRaises(ValueError, queue.local, key, 'correct','Other','4')
        self.assertEqual(queue.connect(key, host, 'send')['id'], 'r')
        self.assertEqual(calls[-3:], ['discover','history','submit'])

    def test_recovery(self):
        with tempfile.TemporaryDirectory() as path:
            a,b=[Queue(Path(path)/name) for name in ('a','b')]
            self.addCleanup(a.db.close)
            self.addCleanup(b.db.close)
            receipts={}
            attempts=[]
            def host(op,**data):
                if op=='discover':
                    return dict(grantId='g',project='0',caller=['task.create'],expires=module['now']()+60000,revision=3)
                if op=='history':
                    return {'receipts':list(receipts.values())}
                if op=='status':
                    return receipts[data['job']]
                if op=='submit':
                    key=data['request']['key']
                    attempts.append(key)
                    if len(attempts)==1:
                        raise OSError('disconnected before acceptance')
                    receipts.setdefault(key,dict(id=key,seq=1,requestKey=key,status='pending approval'))
                    if len(attempts)==2:
                        raise OSError('disconnected after acceptance')
                    return receipts[key]
            key=a.draft('w','g','0','2','Check rates')
            self.assertRaises(ValueError,a.connect,key,host,'send')
            a.local(key,'confirm')
            self.assertRaises(ValueError,a.connect,key,host,'send')
            a.local(key,'correct','Check launch rates','3')
            self.assertEqual(a.get(key)['state'],'draft')
            a.local(key,'confirm')
            a.change(a.get(key),'confirmed',expiry=1)
            self.assertRaises(ValueError,a.connect,key,host,'send')
            a.local(key,'confirm')
            for _ in range(2):
                self.assertRaises(OSError,a.connect,key,host,'send')
                self.assertRaises(ValueError,a.local,key,'delete')
            self.assertEqual(a.connect(key,host,'check')['status'],'pending approval')
            b.draft('w','g','0','3','Check launch rates',key)
            b.local(key,'confirm')
            b.connect(key,host,'send')
            self.assertEqual(len(receipts),1)
            receipts[key].update(status='succeeded',result='VK-1@4')
            for q in [a,b]:
                self.assertEqual(q.connect(key,host,'check')['result'],'VK-1@4')
            gone=a.draft('w','g','0','3','Do not send')
            a.local(gone,'delete')
            self.assertRaises(ValueError,a.connect,gone,host,'send')
            self.assertEqual(len(a.rows()),1)
if __name__=='__main__':
    unittest.main()
