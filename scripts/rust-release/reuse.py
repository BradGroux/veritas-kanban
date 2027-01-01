"""Decide which earlier results a later change leaves valid. Unknown paths invalidate everything."""
import subprocess

from inventory import require

EVERY = frozenset(range(1, 13))
# The numbers are the must-pass checks approved in #2641. The longest matching prefix wins.
RULES = {
    "docs/": {10}, "site/": {10}, "README.md": {10}, "CHANGELOG.md": {10},
    "docs/mac/": {7, 10},
    # These files are compiled into the worker and CLI.
    "docs/v7/examples/": {4, 8, 10}, "docs/v7/rust/reference/": {4, 8, 10},
    "docs/v7/rust/release/": {12}, "scripts/rust-release/": {12},
    "mac/": {7},
    "standalone/public/": {5, 7, 8}, "standalone/personal-worker.js": {5, 7, 8},
    "crates/veritas-browser/": {5, 7, 8},
    "crates/veritas-mac-bridge/": {5, 7},
    "crates/veritas-worker/": {4, 8, 9},
    "crates/veritas-cli/": {2, 6, 8},
    "crates/veritas-api/": {2, 3, 4, 5, 6, 7, 8, 9},
    "crates/veritas-storage/": {1, 2, 3, 4, 5, 6, 7, 8, 9},
    "crates/veritas-core/": set(range(1, 10)),
    "Cargo.lock": {*range(1, 10), 11}, "pnpm-lock.yaml": {*range(1, 10), 11},
    "packaging/native/": {8},
}


def affected(paths):
    """Return the must-pass checks that a set of changed files invalidates."""
    result = set()
    for path in paths:
        matches = [rule for rule in RULES if path == rule or (rule.endswith("/") and path.startswith(rule))]
        result |= RULES[max(matches, key=len)] if matches else EVERY
    # Final sign-off always runs on the candidate.
    return result | {12}


def changed_paths(root, earlier, candidate):
    def git(*args):
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True)
    require(git("merge-base", "--is-ancestor", earlier, candidate).returncode == 0,
            "Reused result comes from a commit outside the candidate history")
    listing = git("diff", "--name-only", "--no-renames", "-z", earlier, candidate)
    require(listing.returncode == 0, "Could not compare the reused result with the candidate")
    return [path for path in listing.stdout.split("\0") if path]
