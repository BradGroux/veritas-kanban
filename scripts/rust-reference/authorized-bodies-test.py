"""Request parser contract checks without starting a server."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

module = runpy.run_path(str(Path(__file__).with_name("authorized-collect.py")))
plan, rows = module["plan_input"]()
bodies = module["BODIES"]


class BodyCases(unittest.TestCase):
    def test_exact_and_chunked_byte_counts(self):
        for budget in {128 * 1024, 8 * 1024**2, 9 * 1024**2}:
            exact, status = bodies["packet"]("body-exact", budget)
            self.assertEqual((len(exact), status), (budget, 400))
            extra, status = bodies["packet"]("chunked-body-over", budget)
            self.assertEqual((len(extra), status), (budget + 1, 413))
            self.assertEqual(b"".join(bodies["chunks"](extra)), extra)

    def test_isolated_cases(self):
        chosen = {slug for slug, case in plan["cases"].items()
                  if module["LEDGER"]["body_case"](case, plan["routes"][case["route"]])}
        self.assertLessEqual(chosen, plan["collectorCases"].keys())
        self.assertIn("POST /api/save|anonymous|configured-body-without-session", chosen)
        self.assertIn("POST /api/native/jobs|owner|chunked-body-over", chosen)
        self.assertIn("POST /api/connections/caller/v1/discover|caller-grant|body-exact", chosen)
        self.assertNotIn("POST /api/save|owner|body-exact", chosen)
        for slug in chosen:
            route = plan["cases"][slug]["route"]
            self.assertNotIn(rows[route]["path"], module["LEDGER"]["HOST_ACTIONS"])

    def test_check_exact_error_and_no_cookie_without_retaining_response(self):
        probe = bodies["probe"]
        with patch.dict(probe.__globals__, HTTPConnection=unittest.mock.Mock()) as context:
            client = context["HTTPConnection"].return_value
            response = client.getresponse.return_value
            headers = {"Content-Type": "application/json"}
            response.getheader.side_effect = headers.get
            def check():
                summary, payload, cookie = probe(8080, "/api/save", {}, "body-over", 8 * 1024**2)
                self.assertEqual((payload, cookie), ({}, None))
                self.assertNotIn("private", str(summary))
                return summary["parser"]
            response.status = 413
            response.read.return_value = b'{"error":"private"}'
            self.assertFalse(check())
            response.read.return_value = b'{"error":"Workspace exceeds 8 MiB."}'
            self.assertTrue(check())
            response.status = 400
            self.assertFalse(check())
            response.status = 413
            headers["Set-Cookie"] = "private"
            self.assertFalse(check())
            self.assertEqual(client.close.call_count, 4)


if __name__ == "__main__":
    unittest.main()
