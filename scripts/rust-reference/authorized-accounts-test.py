"""Deterministic tests for the disposable account and connection fixtures."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

HERE = Path(__file__).resolve().parent
ACCOUNTS = runpy.run_path(str(HERE / "authorized-accounts.py"))
WORKSPACE = "20000000-0000-4000-8000-000000000001"
ACTOR = "40000000-0000-4000-8000-000000000001"
TOKEN = "a" * 43
FLAGS = "; SameSite=Lax; HttpOnly; Path=/; Max-Age=1209600"


def case(route, actor, scenario):
    return {"route": route, "actor": actor, "scenario": scenario}


def reply(status, body=None, cookie=None):
    return {"status": status}, {} if body is None else body, cookie


class AuthorizedAccountsTest(unittest.TestCase):
    def setUp(self):
        self.fixture = Mock()
        self.fixture.session = {"Cookie": "vk7=" + "b" * 43, "X-Veritas-User": ACTOR,
                                "X-Veritas-Workspace": WORKSPACE}
        self.fresh = Mock(return_value=self.fixture)
        self.accounts = ACCOUNTS["Accounts"](self.fresh, {}, {}, "node")

    def test_supported_cases_preserve_role_and_cookie_scope(self):
        for route, actor, scene in (
            ("POST /api/login", "login-user", "local-cookie"),
            ("POST /api/recover", "recovery-holder", "local-cookie"),
            ("POST /api/password", "owner", "local-cookie"),
            ("POST /api/password", "reviewer", "valid"),
            ("POST /api/connections/owner", "owner", "unknown-version"),
            ("POST /api/connections/reader", "owner", "reader-rotate"),
            ("GET /api/agent/summary", "owner", "wrong-credential-class"),
        ):
            self.assertTrue(ACCOUNTS["supported"](case(route, actor, scene)))
        for unsupported in (
            case("POST /api/login", "team-owner", "team-cookie"),
            case("POST /api/connections/owner", "viewer", "valid"),
            case("GET /api/agent/summary", "totals-token", "valid"),
        ):
            self.assertFalse(ACCOUNTS["supported"](unsupported))

    def test_cookie_attributes_and_workspace_namespace(self):
        local = "vk7=" + TOKEN
        native = "vk7_preview_" + WORKSPACE.replace("-", "") + "=" + TOKEN
        validate = ACCOUNTS["check_cookie"]
        self.assertEqual(validate(local + FLAGS, "node", WORKSPACE), local)
        self.assertEqual(validate(native + FLAGS, "native", WORKSPACE), native)
        self.assertIsNone(validate(local + FLAGS, "native", WORKSPACE))
        self.assertIsNone(validate(native + FLAGS + "; Secure", "native", WORKSPACE))
        self.assertIsNone(validate(local + FLAGS.replace("; HttpOnly", ""), "node", WORKSPACE))
        self.assertIsNone(validate(local + FLAGS + "; Path=/", "node", WORKSPACE))

    def test_successful_login_creates_a_valid_second_browser(self):
        account = {"workspace": WORKSPACE, "slot": 0, "accounts": [{"id": ACTOR}]}
        self.fixture.call.side_effect = [
            reply(200, {"actor": ACTOR}, "vk7=" + TOKEN + FLAGS),
            reply(200, account),
            reply(200, account),
        ]
        outcome = self.accounts.capture(case("POST /api/login", "login-user", "local-cookie"))
        self.assertTrue(outcome[0]["accountContract"])
        self.fresh.assert_called_once()
        calls = [call.args for call in self.fixture.call.call_args_list]
        self.assertEqual(calls[0], ("/api/login", {}, {}))
        self.assertEqual(calls[1], ("/api/state",))
        self.assertEqual(self.fixture.call.call_args_list[1].kwargs["headers"]["Cookie"], "vk7=" + TOKEN)
        self.assertEqual(self.fixture.call.call_args_list[2].kwargs["headers"], self.fixture.session)

    def test_management_version_uses_a_real_owner_and_a_valid_control(self):
        self.fixture.call.side_effect = [reply(200, {"readers": []}), reply(406), reply(200, {"readers": []})]
        outcome = self.accounts.capture(case("POST /api/connections/reader", "owner", "missing-version"))
        self.assertTrue(outcome[0]["accountContract"])
        bodies = [call.args[1] for call in self.fixture.call.call_args_list]
        self.assertEqual(bodies, [
            {"workspace": WORKSPACE, "manage": "list", "version": 1},
            {"workspace": WORKSPACE, "manage": "list"},
            {"workspace": WORKSPACE, "manage": "list", "version": 1},
        ])

    def test_browser_cookie_only_is_not_a_totals_token(self):
        grant = {"Authorization": "Bearer fixture-owner-issued-grant"}
        aggregate = {"agent": "fixture totals grant", "counts": [1, 0, 0, 0]}
        self.fixture.grant_headers.return_value = grant
        self.fixture.call.side_effect = [reply(200, aggregate), reply(401), reply(200, aggregate)]
        denied = self.accounts.capture(case("GET /api/agent/summary", "owner", "wrong-credential-class"))
        self.assertTrue(denied[0]["accountContract"])
        self.assertEqual([call.kwargs["headers"] for call in self.fixture.call.call_args_list],
                         [grant, self.fixture.session, grant])

    def test_reader_listing_must_not_return_a_secret(self):
        reader = {
            "id": "fixture-reader", "actor": ACTOR, "paused": False, "expires": 123,
            "remaining": 1000, "scope": "changes.read", "projects": "all",
            "fields": ACCOUNTS["READER_FIELDS"], "spend": 0,
        }
        validate = ACCOUNTS["reader_status"]
        self.assertTrue(validate(reader, "fixture-reader", ACTOR, False))
        self.assertFalse(validate({**reader, "code": TOKEN}, "fixture-reader", ACTOR, False))
        self.assertFalse(validate({**reader, "actor": "other"}, "fixture-reader", ACTOR, False))


if __name__ == "__main__":
    unittest.main()
