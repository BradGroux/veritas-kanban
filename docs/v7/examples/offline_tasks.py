"""A local, explicit queue for one OS account. No background transfers."""
import argparse
import getpass
import json
import os
from pathlib import Path
import runpy
import sqlite3
import time
import uuid

call = runpy.run_path(str(Path(__file__).with_name("task-caller.py")))["call"]

def now():
    return int(time.time()*1000)

class Queue:
    def __init__(self, path):
        self.db = sqlite3.connect(path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("""CREATE TABLE IF NOT EXISTS requests(
          id TEXT PRIMARY KEY, workspace TEXT, grant_id TEXT, project TEXT,
          revision TEXT, title TEXT, state TEXT, expiry INTEGER, receipt TEXT)""")

    def rows(self):
        return [dict(row) for row in self.db.execute("SELECT * FROM requests ORDER BY rowid")]

    def get(self, key):
        row = self.db.execute("SELECT * FROM requests WHERE id=?", (key,)).fetchone()
        if not row:
            raise ValueError("Choose a listed request.")
        return dict(row)

    def draft(self, workspace, grant, project, revision, title, key=None):
        if not title.strip() or len(title)>500 or not (project.isdecimal() and revision.isdecimal()):
            raise ValueError("Enter a title, numeric project and revision.")
        key = key or str(uuid.uuid4())
        self.db.execute("INSERT INTO requests VALUES(?,?,?,?,?,?,'draft',0,NULL)",
                        (key,workspace,grant,project,revision,title.strip()))
        return key

    def change(self, row, state, **patch):
        values = dict(row, state=state, **patch)
        count = self.db.execute("""UPDATE requests SET state=?,expiry=?,title=?,revision=?,receipt=?
          WHERE id=? AND state=? AND expiry=? AND title=? AND revision=? AND receipt IS ?""",
          tuple(values[k] for k in ("state","expiry","title","revision","receipt"))+
          tuple(row[k] for k in ("id","state","expiry","title","revision","receipt"))).rowcount
        if count != 1:
            raise ValueError("Request changed. Read the list again.")

    def local(self, key, action, title=None, revision=None):
        row = self.get(key)
        # Renew consent for the exact request only. Keep the mandatory receipt
        # lookup and the ban on correction or deletion until resolved.
        if action == "confirm" and row["state"] == "uncertain":
            self.change(row, "uncertain", expiry=now()+900000)
            return
        if row["state"] not in ("draft","confirmed"):
            raise ValueError("Check the host receipt before changing this request.")
        if action=="confirm":
            self.change(row,"confirmed",expiry=now()+900000)
        elif action=="correct" and title and title.strip() and len(title)<=500 and revision and revision.isdecimal():
            self.change(row,"draft",expiry=0,title=title.strip(),revision=revision)
        elif action=="delete":
            self.change(row,"deleted")
            self.db.execute("DELETE FROM requests WHERE id=? AND state='deleted'",(key,))
        else:
            raise ValueError("Supply the corrected title and revision.")

    def connect(self, key, invoke, action):
        row = self.get(key)
        if row["state"] not in ("confirmed","uncertain","accepted"):
            raise ValueError("Confirm this draft first.")
        if action not in ("send","check","cancel"):
            raise ValueError("Choose send, check or cancel.")
        caps=invoke("discover")
        if (caps["grantId"]!=row["grant_id"] or caps["project"]!=row["project"] or
            "task.create" not in caps["caller"] or caps["expires"]<=now()):
            raise ValueError("Reconnect to the original approved project.")
        request=dict(key=key,edition="1",project=row["project"],action="task.create",
                     fields=dict(revision=row["revision"],title=row["title"]))
        if row["receipt"]:
            receipt=invoke("status",job=json.loads(row["receipt"])["id"])
        elif row["state"]=="uncertain":
            # Never send content just to check whether an expired request arrived.
            before=None
            while True:
                page=invoke("history",**({"before":before} if before else {}))["receipts"]
                receipt=next((r for r in page if r["requestKey"]==key),None)
                if receipt or not page:
                    break
                if before is not None and page[-1]["seq"]>=before:
                    raise ValueError("The history cursor stopped. Check the host.")
                before=page[-1]["seq"]
        else:
            receipt=None
        if action=="cancel":
            if receipt:
                receipt=invoke("cancel",job=receipt["id"])
            elif row["state"]=="confirmed":
                self.change(row,"draft",expiry=0)
                return
            else:
                raise ValueError("The host has no receipt yet. Keep this request for reconciliation.")
        elif not receipt and action=="send":
            if row["expiry"]<=now() or str(caps["revision"])!=row["revision"]:
                raise ValueError("Consent expired or revision changed. Review the request again.")
            self.change(row,"uncertain")
            row=self.get(key)
            receipt=invoke("submit",request=request)
        if receipt:
            if receipt["requestKey"]!=key:
                raise ValueError("The host returned a different request.")
            self.change(row,"accepted",receipt=json.dumps(receipt,sort_keys=True))
        return receipt

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action",choices=["list","draft","correct","confirm","delete","send","check","cancel"])
    parser.add_argument("key",nargs="?")
    for flag in ["workspace","grant","project","revision","title"]:
        parser.add_argument("--"+flag)
    parser.add_argument("--port",type=int)
    args=parser.parse_args()
    os.umask(0o077)
    queue=Queue(Path.home()/".veritas-requests.sqlite")
    if args.action=="list":
        for row in queue.rows():
            print(json.dumps(row))
    elif args.action=="draft":
        if not all([args.workspace,args.grant,args.project,args.revision,args.title]):
            parser.error("Specify workspace, grant, project, revision and title.")
        print(queue.draft(args.workspace,args.grant,args.project,args.revision,args.title))
    elif args.action in ("confirm","correct","delete"):
        queue.local(args.key,args.action,args.title,args.revision)
    else:
        if not args.port:
            parser.error("Specify the local port.")
        workspace=queue.get(args.key)["workspace"]
        code=getpass.getpass("Connection code: ")
        print(json.dumps(queue.connect(args.key,lambda op,**kw:call(args.port,workspace,code,op,**kw),args.action)))

if __name__=="__main__":
    try:
        main()
    except (ValueError, OSError, sqlite3.Error) as error:
        raise SystemExit(str(error))
