"""Browser change-feed and published capability checks on disposable hosts."""

FEED = "/api/changes"
CAPABILITIES = "/api/connections/capabilities"
BROWSERS = {"owner", "admin", "member", "reviewer", "viewer"}
FEED_SCENARIOS = {"paged-replay", "conditional-page", "expired-cursor"}
BROWSER_CAPABILITIES = {"published-200", "published-401", "published-404", "published-406"}
READER_CAPABILITIES = {"published-403", "published-429"}


def supported(case):
    route, actor, scene = case["route"], case["actor"], case["scenario"]
    if route == "GET " + FEED:
        return actor in BROWSERS and scene in FEED_SCENARIOS
    return route == "GET " + CAPABILITIES and (
        actor == "owner" and scene in BROWSER_CAPABILITIES
        or actor == "reader-grant" and scene in READER_CAPABILITIES
    )


def capabilities(result, workspace):
    summary, body, cookie = result
    return summary["status"] == 200 and not cookie and isinstance(body, dict) and type(body.get("version")) is int and body == {
        "version": 1, "workspace": workspace, "direction": "read",
        "caller": ["changes.read"], "subscriber": [], "worker": [], "reviewer": [],
        "changes": {"path": FEED, "maxPage": 200},
    }


def proved(result, status, valid):
    summary, _, cookie = result
    summary["feedContract"] = summary["status"] == status and bool(valid) and not cookie
    return result


class BrowserFeedFixture:
    def __init__(self, fixture, readers, fresh, budget=1000, read=None):
        self.fixture = fixture
        self.readers = readers
        self.fresh = fresh
        self.budget = budget
        self.read = read if read is not None else readers["read_http"]
        self.browsers = {}
        self.donor = None

    def foreign(self):
        if self.donor is None:
            self.donor = self.fresh()
        return self.donor

    def protocol(self, fixture):
        return self.readers["ReaderFixture"](fixture, self.foreign, budget=self.budget, read=self.read)

    def browser(self, actor):
        if actor not in self.browsers:
            # Paging creates fixed task titles. Use a separate workspace per
            # role so each browser reads its own newly committed events.
            fixture = self.fixture if actor == "owner" else self.fresh()
            fixture.start_owner()
            if not fixture.session:
                return None, None
            headers = fixture.join_role(actor)
            if not headers:
                return None, None
            self.browsers[actor] = (self.protocol(fixture), headers)
        return self.browsers[actor]

    def browser_page(self, actor, scene):
        reader, headers = self.browser(actor)
        if not reader:
            return None
        if scene == "paged-replay":
            result = reader.paging(headers)
        elif scene == "conditional-page":
            result = reader.conditional(headers)
        else:
            result = reader.valid_then_guard(headers, "cursor")
        if result is not None:
            result[0]["feedContract"] = result[0].get("readerContract") is True
        return result

    def browser_capabilities(self, scene):
        reader, owner = self.browser("owner")
        if not reader:
            return None
        headers = {**owner, "X-Veritas-Connection-Version": "1"}
        initial = reader.get(headers, CAPABILITIES)
        if not capabilities(initial, reader.workspace):
            return proved(initial, 200, False)
        if scene == "published-200":
            return proved(initial, 200, True)
        if scene == "published-401":
            # Revoke a different fixture's valid browser and replay its exact
            # headers. Retain the primary owner for subsequent controls.
            expired = self.fresh()
            expired.start_owner()
            if not expired.session:
                return None
            isolated = self.protocol(expired)
            expired_headers = {**expired.session, "X-Veritas-Connection-Version": "1"}
            if not capabilities(isolated.get(expired_headers, CAPABILITIES), isolated.workspace):
                return None
            logout, _, _ = expired.revoke_browser("owner", expired.session)
            if logout["status"] != 200:
                return None
            result, status = isolated.get(expired_headers, CAPABILITIES), 401
        elif scene == "published-404":
            donor = reader.foreign_projection()
            if not donor:
                return None
            workspace, _ = donor
            result = reader.get({**headers, "X-Veritas-Workspace": workspace}, CAPABILITIES)
            status = 404
        else:
            result = reader.get({**headers, "X-Veritas-Connection-Version": "2"}, CAPABILITIES)
            status = 406
        return proved(result, status, capabilities(reader.get(headers, CAPABILITIES), reader.workspace))

    def reader_capabilities(self, scene):
        reader, _ = self.browser("owner")
        if not reader:
            return None
        with reader.grant() as (grant, headers):
            if not grant:
                return None
            initial = reader.get(headers, CAPABILITIES)
            if not capabilities(initial, reader.workspace):
                return proved(initial, 200, False)
            if scene == "published-403":
                paused = reader.manage(manage="pause", id=grant["id"])
                if not paused or paused.get("reader", {}).get("paused") is not True:
                    return None
                denied = reader.get(headers, CAPABILITIES)
                resumed = reader.manage(manage="resume", id=grant["id"])
                return proved(denied, 403, bool(resumed and resumed.get("reader", {}).get("paused") is False
                                                and capabilities(reader.get(headers, CAPABILITIES), reader.workspace)))
            if grant.get("remaining") != self.budget or self.budget < 1:
                return None
            # The initial capability request spends one grant read. Spend the
            # rest through the same route and check the owner's remaining balance.
            for _ in range(self.budget - 1):
                result = reader.get(headers, CAPABILITIES)
                if not capabilities(result, reader.workspace):
                    return proved(result, 429, False)
            exhausted = reader.get(headers, CAPABILITIES)
            state = reader.manage(manage="list")
            rows = [] if not state else [row for row in state.get("readers", []) if row.get("id") == grant["id"]]
            return proved(exhausted, 429, len(rows) == 1 and rows[0].get("remaining") == 0
                          and rows[0].get("spend") == 0 and "code" not in rows[0])

    def capture(self, case):
        if not supported(case):
            return None
        actor, scene = case["actor"], case["scenario"]
        if case["route"] == "GET " + FEED:
            return self.browser_page(actor, scene)
        if actor == "reader-grant":
            return self.reader_capabilities(scene)
        return self.browser_capabilities(scene)
