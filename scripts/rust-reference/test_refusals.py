import unittest

from refusals import CODES, sentence


class Refusals(unittest.TestCase):
    def test_keeps_node_replies_and_projects_documented_codes(self):
        node = {"error": "Sign in again."}
        self.assertIs(sentence(401, node), node)
        self.assertEqual(sentence(401, {**node, "code": "sign_in_required", "retryable": False}), node)
        self.assertTrue(CODES["busy"])

    def test_rejects_undocumented_or_incomplete_refusals(self):
        for status, extra in ((400, {"code": "other", "retryable": False}),
                              (503, {"code": "busy", "retryable": False}),
                              (503, {"code": "busy", "retryable": True}),
                              (404, {"code": "not_found", "retryable": False, "request": "unexpected"})):
            with self.assertRaises(ValueError):
                sentence(status, {"error": "No.", **extra})


if __name__ == "__main__":
    unittest.main()
