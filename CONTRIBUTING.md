# Contributing to Veritas Kanban

Start Rust work with the [release plan](docs/v7/rust/README.md). Compare each port with the existing implementation and keep its acceptance checks. Use the native build for candidate changes and the reference build for comparison.

Thanks for your interest in contributing! This guide will help you get started.

## Contributing to 7.0

Read [AGENTS.md](AGENTS.md) and the [engineering standards](docs/v7/STANDARDS.md). Follow the [native setup](README.md#quick-start) or the [Mac build](mac/README.md#build-and-check). Keep verification local. Document the user journey, including error recovery.

For Mac client changes, update the [provider matrix](docs/v7/PROVIDERS.md) and the [support and privacy pages](mac/STORE.md). Regenerate the Markdown copies before signing. A new web page cannot update Help inside an existing signed app.

## Local development

Build the native server and CLI with `cargo build --locked -p veritas-cli`. The native processes run without Node. The frozen web client and server reference live in `standalone/`, the Mac build in `mac/` and the optional coding action in `mac/runner/`. These tools have separate npm lockfiles. To run the reference server for comparison, use Node.js 24 or newer with the following commands.

```sh
cd standalone
npm ci
npm start
```

In another terminal at the repository root, run a focused diagnostic for the behavior you changed. For example, to check draft recovery, run `cd standalone && node --test test/drafts.test.js`. Use disposable data. For changes involving an older installation, follow the [migration runbook](docs/MIGRATION.md).

Maintenance of 6.4 and earlier versions has ended. For historical setup details when rehearsing a migration, see the [earlier workspace guide](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/CONTRIBUTING.md).

## Development workflow

### Scope and Verification Budget

Keep one independently shippable behavior per issue and pull request. Link separate work as follow-ups. Revisit scope when a second subsystem becomes necessary.

Select local tests for the changed behavior and its dependencies. Check workflow triggers before pushing, opening a PR or merging. Get maintainer approval before any remote test. Record commands, results and untested cases in the pull request. Do not use raw test count as a quality measure. Avoid repeating a passing check when its inputs are unchanged.

Review the changed behavior once before committing. Check failure and recovery paths, fix defects and rerun the affected checks. Run browser or API smoke tests only at an explicit integration or release milestone for the affected surface. Run all standalone tests when selection is uncertain. Otherwise reserve the full suite for an explicit integration or release milestone. See [release acceptance](docs/v7/RELEASE-AUDIT.md) for the evidence needed before release.

### Coordinating changes

Assign one contributor to each file at a time. Coordinate handoffs before editing a shared file. Confirm the local evidence and required repository checks before merging each branch. Rebase the next branch on the result, inspect conflict resolution and verify the affected behavior.

## Commit Conventions

We follow [Conventional Commits](https://www.conventionalcommits.org/).

### Format

```
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

### Types

| Type       | Description                                         |
| ---------- | --------------------------------------------------- |
| `feat`     | A new feature                                       |
| `fix`      | A bug fix                                           |
| `docs`     | Documentation changes                               |
| `style`    | Code style (formatting, semicolons, etc.)           |
| `refactor` | Code change that doesn't fix a bug or add a feature |
| `perf`     | Performance improvement                             |
| `test`     | Adding or updating tests                            |
| `build`    | Build system or dependency changes                  |
| `ci`       | CI/CD configuration changes                         |
| `chore`    | Other changes (no src or test modification)         |

### Examples

```
feat(board): add drag-and-drop column reordering
fix(api): handle empty task list in export endpoint
docs: update README with deployment instructions
```

## Pull Request Process

1. **Fork** the repo and create your branch from `main`.
2. **Branch naming:** Use descriptive names like `feat/task-filters`, `fix/login-redirect`, `docs/api-reference`.
3. **Open a PR** against `main`.
4. **Fill out the PR template** — describe changes, link related issues, include screenshots for UI changes.
5. **Attach verification evidence** from local runs. Report any missing checks.
6. **Request review** — a maintainer will review and may request changes.
7. **Address feedback** — push additional commits as needed.
8. **Merge** — once approved, a maintainer will merge.

## Questions

Ask for help in [Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Follow the [security policy](SECURITY.md) for private reports.
