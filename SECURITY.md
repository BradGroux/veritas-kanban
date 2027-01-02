# Security Policy

## Reporting a Vulnerability

We take security seriously. If you discover a vulnerability, please report it responsibly.

**Do NOT open a public GitHub issue for security vulnerabilities.**

Instead, email us at:

📧 **[contact@digitalmeld.io](mailto:contact@digitalmeld.io)**

### What to Include

- A description of the vulnerability
- Steps to reproduce the issue
- The potential impact
- Any suggested fixes (if applicable)

### Response Timeline

| Step               | Timeline                                         |
| ------------------ | ------------------------------------------------ |
| **Acknowledgment** | Within **48 hours** of your report               |
| **Fix timeline**   | Communicated within **7 days** of acknowledgment |
| **Resolution**     | As quickly as possible, depending on severity    |

We will work with you to understand the issue and coordinate disclosure.

## Repository Secret Hygiene

Keep the entire data directory, client sessions, exports and backups outside
the checkout. The Rust host stores private records in `veritas-rust.sqlite`
in the directory selected by `--data`, then `VERITAS_DATA`, with `.data` as
the default. Treat SQLite journals, staged copies and
`before-schema-*.sqlite` upgrade snapshots as private too. Protect the file
selected by `VERITAS_LINK_SESSION` like a password.

The Node reference host uses `veritas.sqlite` and `private-reviews.sqlite`.
Earlier installations may also have password and recovery-key hashes in
`.veritas-kanban/security.json`. Git ignores these standard runtime names.
Run the tracked-file check below before sharing changes. It checks known
filenames. It cannot recognize arbitrary session paths, renamed copies or
custom backup names.

```bash
pnpm check:security-artifacts
```

Deleting a sensitive file in a later commit does not remove it from Git
history. If authentication material is ever tracked, treat it as exposed:

1. Determine whether it belongs to a real installation.
2. Rotate or invalidate the affected password, recovery key, sessions, and
   related credentials before relying on repository cleanup.
3. Review reachable history, forks, and clones and make an explicit decision
   about coordinated history rewriting versus retaining the invalidated blob.
4. Record sensitive evidence in a private security advisory, not a public
   issue, commit message, test fixture, or log.

GitHub secret scanning and push protection should remain enabled for the
repository. The tracked-file guard complements those services because generic
password and recovery-key hashes may not match provider-specific signatures.

## What the Audit History Proves

The audit history records who did what, as VERITAS saw it. VERITAS can't edit
an entry, and a security change fails if its entry can't be saved. Old entries
leave only after an owner sets a history limit, and that choice stays on
record.

It doesn't prove that nobody changed the database file. Anyone who can write
to that file, including the server's account and an administrator of the
computer, can change history without leaving an entry. To detect that, [save a
digest](docs/v7/rust/NATIVE.md#check-the-audit-history) somewhere that account
can't write to, and compare it later. A digest covers entries made before it.
It can't show a change made before it was saved, or recover the original text.

## CI Supply Chain Integrity

Every external GitHub Action and reusable workflow reference must use a full
40-character commit SHA followed by a readable release comment. Local actions
under `./.github/actions/` are reviewed with the repository and do not need a
remote revision. Docker actions must use a complete SHA-256 image digest.

Run the local policy check before submitting a workflow change.

```bash
pnpm check:actions-pinned
```

Dependabot retains the `github-actions` ecosystem entry so reviewed updates can
advance both the immutable commit and its release comment.

## Continuous Security Gates

The `Security Gates` workflow defines CodeQL and gitleaks jobs for pull requests, main branch updates and weekly runs. Those definitions alone provide no scan results. Check repository rules and actual results before merging. Record any missing evidence privately.

Run `pnpm check:security-gates` to check workflow policy and `pnpm check:gitleaks` to scan the reviewed tree and verify detection of a synthetic secret. Neither command runs hosted CodeQL.

Brad Groux owns Dependabot and GitHub security alert triage. New dependency,
code-scanning, or secret-scanning alerts must be reviewed privately within two
working days. Confirm exploitability and affected releases before opening a
public issue. Track confirmed vulnerabilities in a private GitHub security
advisory, prioritize critical and high findings for the next safe patch, and
record false positives at the narrowest available fingerprint or path. Do not
disable a detector class to clear a gate.

Dependabot vulnerability alerts and security updates, GitHub secret scanning,
and push protection must remain enabled. Brad Groux reviews dependency updates. The
[Dependabot configuration](.github/dependabot.yml) sets schedules and labels.

Run the repository controls locally with:

```bash
pnpm check:security-gates
pnpm check:gitleaks
```

## Scope

This policy applies to:

- The **VERITAS 7** application (all components)
- Direct dependencies used by the application
- The official deployment infrastructure

### Out of Scope

- Third-party services or applications that integrate with VERITAS 7
- Vulnerabilities in dependencies that have already been publicly disclosed with upstream fixes available
- Social engineering attacks

## Supported Versions

Maintenance of VERITAS Kanban 6.4 and earlier versions has ended. Use the
[7.0 migration guide](docs/MIGRATION.md) to preserve your data. Report issues
that affect VERITAS 7 privately, including problems with migration or recovery.

## Recognition

We value the security research community. With your permission, we will acknowledge your contribution in our release notes when a vulnerability is fixed.

Thank you for helping keep Veritas Kanban and its users safe.
