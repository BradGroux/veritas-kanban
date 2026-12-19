# Nodecode with Codex CLI

The optional `nodecode-codex` agent profile uses Codex CLI **0.162.1** with Nodecode's OpenAI-compatible Responses endpoint, `https://api.nodecode.ai/v1` (see the [Nodecode Cyber v1 documentation](https://nodecode.ai/docs/cyber)). Existing agents and defaults are unchanged. Other harnesses are unverified for this profile.

## Configure the profile

Install the pinned CLI and make its `codex` executable available to the Veritas server. Create an API key (`sk-nc-...`) at [nodecode.ai/account/keys](https://nodecode.ai/account/keys) and configure `NODECODE_API_KEY` in the server's existing environment-secret mechanism. Do not paste the key into an agent's arguments, model, name, ordinary configuration, or task description. The profile uses the reference `env:NODECODE_API_KEY`; the key value goes only into the selected harness's boot environment. The integration does not save a key or create a new credential store.

In **Settings -> Agents**, add an agent using the existing form:

| Field              | Value                                                                              |
| ------------------ | ---------------------------------------------------------------------------------- |
| Name               | A name for this Nodecode agent                                                     |
| Type Slug          | `nodecode-codex`                                                                   |
| Command            | `codex`                                                                            |
| Arguments          | `exec`                                                                             |
| Provider           | `codex-cli`                                                                        |
| Model              | An explicitly selected Nodecode model identifier (for example `nodecode-cyber-v1`) |
| Sandbox and budget | Your intended existing policies                                                    |

The model is required for this profile, even though the generic form also supports agents with an optional model. For example, `nodecode-cyber-v1` (1,048,576 context / 131,072 max output) has the required fixed-model identifier shape; it is not an implicit default or a promise of account availability. The server rejects missing models, `auto`, invalid identifiers, raw credential flags, non-`codex-cli` providers, and custom CLI arguments before saving configuration.

Equivalent `agents` entry:

```json
{
  "type": "nodecode-codex",
  "name": "Nodecode",
  "command": "codex",
  "args": ["exec"],
  "provider": "codex-cli",
  "model": "nodecode-cyber-v1",
  "enabled": true
}
```

## Boundaries and readiness

Veritas owns the endpoint, protocol, retry cap and credential reference for `nodecode-codex`. It binds `https://api.nodecode.ai/v1`, `wire_api="responses"`, `requires_openai_auth=false`, `supports_websockets=false`, `stream_max_retries=0`, and `env_key="NODECODE_API_KEY"`. Ordinary `codex-cli` agents do not receive `NODECODE_API_KEY`, `orcarouter-codex` does not receive `NODECODE_API_KEY`, and `nodecode-codex` excludes ambient OpenAI credentials and endpoint/account overrides. Existing admission, approval, sandbox, tool mediation, egress and budget controls remain active.

This first profile is for managed task execution. The workflow engine has no Codex CLI execution adapter; referencing `nodecode-codex` in a workflow fails before runtime probing or dispatch, including when a provider is omitted or changed to the SDK. It must not silently route that profile through another backend.

Readiness checks that `codex` resolves, reports `codex-cli 0.162.1`, and has `NODECODE_API_KEY` set in the server environment. An existing OpenAI CLI login does not authenticate Nodecode. A present key confirms local server configuration, not live API acceptance. A different CLI version fails readiness as an incompatible build and is blocked before launch.

This baseline uses a single fixed model with no fallback chain. Interrupted streams are not automatically replayed. Requested model and launch boundaries are recorded in the run manifest; billing cost is not invented when not reported by the harness.

## Compatibility checks and data handling

The unit tests verify configuration validation, credential isolation, readiness, manifest compilation and managed task admission without credentials or network access.

The opted-in synthetic CLI test exercises the real `codex` binary with a temporary worktree, a synthetic key and an owned localhost server. It covers a successful shell-tool round trip, rejected authentication, rate limiting, an interrupted stream without a repeated request, and cancellation. It requires the pinned CLI (`codex-cli 0.162.1`) and never contacts the live API:

```bash
VK_NODECODE_CODEX_COMPATIBILITY=1 pnpm --filter @veritas-kanban/server exec vitest run src/__tests__/nodecode-codex-compatibility.test.ts
```

A live acceptance run requires an explicitly configured `NODECODE_API_KEY`, an enabled model and operator opt-in. Record the CLI version, requested model, measured usage and unavailable cost fields. Keep raw provider output and credential values out of committed fixtures and public reports. Synthetic localhost tests and executable version checks are separate evidence from a live run.

Enabling this profile sends task content to Nodecode (operated by Foresight Labs in the Netherlands under GDPR with memory-only zero data retention). Review [Nodecode's zero data retention documentation](https://nodecode.ai/zero-data-retention) and [Cyber v1 documentation](https://nodecode.ai/docs/cyber) before opting in.

## Disable or remove

Disable the agent in Settings before selecting another agent for new tasks. Use the normal run controls for work already in progress; changing configuration is not proof of cancellation. Remove the optional agent when it is no longer needed, then remove `NODECODE_API_KEY` through the same operator-managed mechanism that supplied it. Existing tasks, artifacts, other agents and defaults remain retained. Any provider-side credential revocation is a separate operator action.
