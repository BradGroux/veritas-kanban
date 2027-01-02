# Environment settings for `vk`

`vk` reads these settings. `vk serve` also reads `PORT`. Command options win over settings.

At startup, `vk serve` names any other `VERITAS_` setting it finds and ignores it. Check those names for typing mistakes. It never prints a value.

| Setting | Use |
| --- | --- |
| `VERITAS_DATA` | Workspace folder. `--data` wins. |
| `VERITAS_SAVE_MIB` | Largest save, from 8 to 64 MiB. |
| `VERITAS_TEAM_HOST` | Enrolled private host name for a team workspace. |
| `VERITAS_APPS_HOST` | Public host name for hosted apps. Turns on their separate address. |
| `VERITAS_APPS_PORT` | Local port for the hosted app address. Default 7031. |
| `VERITAS_AGENT_TOKEN_FILE` | Private file that holds the token for `vk mcp --agent` and `vk agent wake`. |
| `VERITAS_WAKE_ITEMS` | Set by `vk agent wake` for your command: how many items wait. |
| `VERITAS_LINK_SESSION` | Private file that holds the `vk` client session. |
| `VERITAS_REVIEWERS` | Review registry file. |
| `VERITAS_GIT_REPOSITORIES` | Local repositories allowed as Git evidence. |
| `VERITAS_CHROME` | Absolute path to Chrome or Chromium. |
| `VERITAS_CHECKLIST_PY` | Installed Python for the reviewed checklist worker. |
| `VERITAS_DEMO_RUNNER` | Set to `1` to allow the demo runner. |
| `VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS` | Daily agent request limit for workflows. |
| `VERITAS_NATIVE_LOOPBACK_CHAT` | Set to `1` to allow model endpoints on this computer. |
| `VERITAS_NATIVE_LOOPBACK_CA` | Certificate file for a local HTTPS model endpoint. |
| `VERITAS_MODEL_URL` | Personal Chat model endpoint. |
| `VERITAS_MODEL_NAME` | Personal Chat model name. |
| `VERITAS_MODEL_TOKEN` | Personal Chat model credential. |
| `VERITAS_HARNESS_URL` | Personal harness endpoint. |
| `VERITAS_HARNESS_NAME` | Personal harness model name. |
| `VERITAS_HARNESS_TOKEN` | Personal harness credential. |
| `VERITAS_TEAM_MODEL_URL` | Shared team model endpoint. |
| `VERITAS_TEAM_MODEL_NAME` | Shared team model name. |
| `VERITAS_TEAM_MODEL_TOKEN` | Shared team model credential. |
| `VERITAS_TEAM_MODEL_EXTRA_MODELS` | More model names on the shared team endpoint. |
| `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` | Monthly request limit for the shared team model. |
| `VERITAS_TEAM_PERSONAL_OPENAI` | Set to `1` to let members connect their own OpenAI key. |
| `VERITAS_TEAM_PERSONAL_GEMINI` | Set to `1` to let members connect their own Gemini key. |
| `VERITAS_TEAM_GEMINI_CLOUD_PROJECT` | Google Cloud project for members' Gemini keys. |
| `VERITAS_TEAM_GOOGLE_CLIENT_ID` | Google sign-in client ID. |
| `VERITAS_TEAM_GOOGLE_CLIENT_SECRET` | Google sign-in client secret. |
| `VERITAS_TEAM_GOOGLE_PROJECT` | Google sign-in quota project. |
| `VERITAS_TEAM_GOOGLE_MODEL` | Gemini model for Google sign-in and Gemini keys. |
| `VERITAS_NATIVE_PI` | Set to `1` to allow the local Pi reviewer. |
| `VERITAS_NATIVE_PI_EXECUTABLE` | Pi executable path. |
| `VERITAS_NATIVE_PI_SHA256` | Approved Pi executable checksum. |
| `VERITAS_NATIVE_PI_MODEL` | Pi model. |
| `VERITAS_NATIVE_PI_MODEL_PORT` | Local port for the Pi model. |
| `VERITAS_NATIVE_PI_WORKTREE` | Git worktree that Pi may read. |
| `VERITAS_NATIVE_PI_REVISION` | Approved commit of the Pi worktree. |
| `VERITAS_NATIVE_REX` | Set to `1` to allow the local Rex viewer. |
| `VERITAS_NATIVE_REX_EXECUTABLE` | Rex executable path. |
| `VERITAS_NATIVE_REX_SHA256` | Approved Rex executable checksum. |
| `VERITAS_NATIVE_REX_SOCKET` | Rex socket path. |
| `VERITAS_NATIVE_REX_RELAY` | `vk` executable that Rex starts for the viewer. |
| `VERITAS_NATIVE_REX_WORKTREE` | Git worktree shown in Rex. |
| `VERITAS_NATIVE_REX_REVISION` | Approved commit of the Rex worktree. |
| `VERITAS_ADMIN_KEY` | Removed. `vk serve` refuses to start while it is set. |
| `VERITAS_API_KEYS` | Removed. `vk serve` refuses to start while it is set. |
| `VERITAS_AUTH_LOCALHOST_BYPASS` | Removed. `vk serve` refuses to start while it is set. |

See [model and provider settings](../../../crates/veritas-api/src/task/providers/README.md) for accepted values, costs and limits. Keep tokens, client secrets and session files private.

The `VERITAS_SYNTHETIC_` names in the developer guides turn on test providers. They work only in test builds made with `--features fixtures`. Packages never include them.
