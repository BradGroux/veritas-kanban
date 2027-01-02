# AI providers and coding assignments

The [Rust release plan](rust/README.md) removes Node from the core worker requirement. Individual provider tools may have separate prerequisites. Keep the current action installed until its replacement passes on your channel.

Coding work on a Mac is an optional setup for developers. Boards, checklists, the Library, team servers and **Ask AI** work without it.

To get a patch, open a task on the Mac Personal Board and choose **More → Run → Assign coding work**. To discuss a task or draft text, choose **More → Run → Ask AI**. Both work without starting a VERITAS server. Cloud services still need network access and may charge for usage.

If **Run** is missing, open **Settings → General** and check **Product mode**. **Board only** hides agent controls. Choose **Agent ready** to show them. You still need to set up the coding client.

## Transfer a running request

On a local Rust server, sign in as the same owner in both browsers. Open the task’s **Run** section in the second browser and choose **Request control**. In the current browser, check the requesting browser and choose **Transfer control** or **Deny**.

A transfer keeps the original provider request running. The receiving browser controls the request and gets the reply. The former browser loses control. Check **Transfer history** before retrying an interrupted request. The Node reference uses **Accept and restart**. That action sends the message again and may incur another charge.

## Invite an agent to review a result

As the assigned reviewer, open **Results → Review rounds → Check a result** on a shared task. Start with a result and 1–200 checks. Pick two eligible people, then open **Invite agents**. You can take one seat. The task owner and the author of the latest draft brief cannot take a seat. Both people still need to reply. You make the final decision. If you only want suggestions, choose **Ask agents for advice**. [Compare the review options](planning/rounds.md#start-a-round).

If a client you use for coding is missing, ask the server operator to [connect and verify a reviewer](examples/README.md#connect-a-local-reviewer). Installing the Mac coding action does not register a reviewer with your team.

**Use one seat per account.** If ChatGPT, Codex and Pi use the same account, give them the same reviewer identity. VERITAS checks the identities the operator entered. It cannot tell which subscription a tool uses.

### What the review trial verified

In the [subscription trial](https://github.com/BradGroux/veritas-kanban/issues/2487#issuecomment-8174600677), ChatGPT via Codex, Codex CLI, Claude Code and Pi each flagged a missing currency, both alone and in a group. The trial used separate test clients. The group rounds also included simulated replies for Meta Muse and Grok Bot.

Grok Build initially reached its usage limit. After the reset, version 1.0.122 flagged the missing currency both alone and in a group. An HTTP 402 response still leaves the seat unanswered. Check the [latest review results](https://github.com/BradGroux/veritas-kanban/issues/2487) before choosing a required reviewer.

## Set up a coding agent

1. Run `/usr/bin/git --version` in Terminal. If macOS asks for developer tools, install them with `xcode-select --install` and check Git again. Install Node.js 24 or newer with npm and a coding client from the table below. Sign in to the client under the macOS account that runs VERITAS. For GitHub Copilot, start `copilot` in Terminal and use `/login` if prompted. For Codex, use `codex login`. For Grok, use `grok login --oauth`.
2. Install the separate `veritas-run` action. If you installed the app without the source, follow [Install without a source checkout](#install-without-a-source-checkout). If you have a trusted checkout matching the Mac build, read [install.sh](../../mac/runner/install.sh) and [the action](../../mac/runner/), then run `bash mac/runner/install.sh`. This installs a separate user script with a pinned SDK dependency. It starts on demand and exits after the job. The Mac app does not bundle or install the script. The action looks first in the directory of the Node executable it runs, then in Homebrew, standard system directories, `~/.local/bin`, `~/.grok/bin` and `~/.npm-global/bin`. Shell aliases and variables in your interactive terminal may be unavailable.
3. Open Personal Board with Command-1. Create a task with the title “Calculate order totals for multiple units” and put “In price.cjs multiply unit price by quantity. Keep the existing tests.” in the description. Select **GitHub Copilot** and **node --test** under Run. Select **Check setup** and choose a clean Git repository or a registered linked worktree. The folder picker asks permission to run the installed action outside the sandbox. It checks Git, available temporary space, the agent executable and the selected test tool, then lists each part as ready or missing. It sends no task and starts no agent or tests. Sign-in, available credit and service access remain unverified. If the action needs updating, rerun the installer from the matching release. Click **Choose repository…** to review the commit and task before authorizing a run.

   The current action checks the selected folder and its Git registration. It copies that commit into a temporary checkout, even if the main branch points elsewhere. If Git metadata is inaccessible, use a clean clone at the same commit. Older actions require a standalone clone. Pi review has its own detached worktree requirements.
4. Review the agent, task, repository, commit and test command under **More → Run**. Leaving Run or opening the task editor dismisses a pending review. Return to Run and choose the repository again to get a fresh review. Choose **Assign and run** to start. After that, you can switch tasks. Keep the app open. To stop, choose **Cancel run**. A stopped run does not resume automatically.
5. Open **Results → Source files**. Download the patch and test log. Compare the recorded base with `git rev-parse HEAD`. Inspect the changes, including any edits to tests. On a clean review branch at the same revision, run `git apply --check /path/to/change.patch` before `git apply /path/to/change.patch`. Run the tests again before approving.

### Install without a source checkout

Use this if you installed VERITAS from the Mac App Store or a direct download.

1. Find the app version in **VERITAS → About VERITAS**. Download the source archive for that version from [GitHub Releases](https://github.com/BradGroux/veritas-kanban/releases). For 7.0.0, once it is released:

   ```sh
   curl -fsSLO https://github.com/BradGroux/veritas-kanban/archive/refs/tags/v7.0.0.tar.gz
   tar -xzf v7.0.0.tar.gz
   cd veritas-kanban-7.0.0
   ```

2. Read the script with `less mac/runner/install.sh`. It checks for Git, Node.js 24 or newer and npm. It copies the action into `~/Library/Application Scripts/io.digitalmeld.veritas.mac/`, readable only by you, and installs one pinned dependency. It records where Node is. It stores no API keys or tokens and doesn’t change the app.
3. Run `bash mac/runner/install.sh`.
4. Delete the archive and its folder if you like. The installed action stays. Open a task’s **More → Run** and choose **Check setup**.

## Tracking an assignment

On the Mac Personal Board, finish or cancel the active coding assignment before starting another. The runner checks that progress belongs to the active ACP session or Codex turn. A patch and a test log go back to the original task for review. If the task changes while the agent works, VERITAS discards the returned files. Check the task and the agent’s history before retrying. When a run saves successfully, its summary replaces the current work product and the previous text stays in the version history.

Server chat uses a separate queue. Keep the request and its launch ticket together. In the same owner session, run `vk api agent/status --stdin` with a JSON object containing the original `requestId` and `threadId`. Compare the returned `queueId` and `attemptId` with the ticket. A queued request can resume waiting. A running request interrupted by restart needs review before you submit a new one. Choosing the `acp` mode in a server request does not start a Mac coding assignment.

## Live checks for 7.0

Checked January 1, 2027 on an Apple silicon Mac with the 7.0 source, using signed-in accounts and disposable repositories. Each coding client completed a request, a cancel, a four-second time limit, a run with no sign-in and a second request. The original files stayed unchanged and no client process was left running. The signed Mac apps have their own check before release.

| Provider | Version | Result |
| --- | --- | --- |
| Codex CLI, Codex SDK, Codex app-server | Codex 0.180.0 | Passed |
| Claude Code | 2.1.357 | Passed |
| Pi (ChatGPT) | 1.12.0 | Passed |
| GitHub Copilot | 1.0.109 | Passed |
| Grok Build | 1.0.122 | Passed |
| Google Antigravity | 1.6.7 | Passed |
| Buzz Desktop | Bundled Goose with Codex | Passed |
| Hermes | Source build through Copilot | Passed with a wrapper that lets Copilot write only the assigned file |
| OpenClaw | 2026.9.4 with its Codex plugin | Passed with `openai/gpt-5.6-luna`. The default setup found no model. [Set up Codex](#openclaw-with-codex) first |
| Custom ACP | A wrapper around Goose | Passed. Check your own client |
| Pi local review on the server | 1.12.0 standalone build | Passed, including reopening a running request |
| Rex status viewer | 1.1.0-preview.5 | Passed, including reconnecting after Rex restarts |
| Buzz Agent CLI | None | **Not checked live in 7.0.** It needs an API key |
| My OpenAI, My Gemini API, and OpenAI on the Mac | None | **Not checked live in 7.0.** Each needs an API key |
| My Gemini with Google sign-in | None | **Not checked live in 7.0.** It needs a Google Cloud project |

No account reached its usage limit during these checks, so a real quota refusal was not seen. The app marks the unchecked providers where you choose or connect them.

To repeat the checks, run `node mac/runner/live-recovery.mjs` with one or more client IDs. This uses your accounts. For the server, run `node scripts/rust-reference/live-pi.mjs` or `node scripts/rust-reference/live-rex.mjs` with the paths to `vk` and the provider’s executable.

## Build 15 verification

[Signed Mac results](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8131013265) for `dc521e29` used temporary copies of the matching action. If you already use VERITAS, update the action separately. Updating the app leaves your installed script in place.

| Test | Developer ID | TestFlight |
| --- | --- | --- |
| Claude Code, Pi (ChatGPT), GitHub Copilot and Codex CLI | Four patches with passing tests | Four patches with passing tests |
| ChatGPT via Codex | Two saved replies and cancellation | Two saved replies and cancellation |

Each coding assignment changed the calculation in a temporary repository and kept both tests intact. Claude used a CLI on the test account’s search path. The earlier Grok run reached the service but stopped at the usage limit (HTTP 402). Check your plan before retrying. The other clients below have earlier results only.

## Coding clients

[Build 11 completed all 20 coding assignments](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8043695124). The ten original profiles, excluding Claude Code and Pi added in build 15, each completed a task in both the notarized Mac app and TestFlight using the separately installed action. These runs used no VERITAS server. OpenClaw used an isolated local Codex profile.

| Client and profile | What the action starts |
| --- | --- |
| Codex CLI `codex-cli` | `codex exec` in an ephemeral session |
| Pi `pi-cli` | Pi CLI with its ChatGPT login (`openai-codex`) |
| Claude Code `claude-code` | Signed-in Claude Code CLI |
| Codex SDK `codex-sdk` | OpenAI Codex SDK using the installed Codex executable |
| Codex app-server `codex-app-server` | A temporary `codex app-server` process over standard input and output |
| GitHub Copilot `copilot` | GitHub Copilot CLI in ACP mode |
| Grok Build `grok-build` | `grok agent` in stdio mode |
| Hermes `hermes-cli` | Configured `hermes` CLI with a model provider |
| OpenClaw `openclaw` | Local `openclaw agent --local` with a temporary workspace configuration |
| Buzz Desktop `buzz-goose` | Bundled Goose ACP with Codex GPT-5.5 |
| Buzz Agent CLI `buzz-agent` | `buzz-agent` speaking Agent Client Protocol (ACP) over stdio |
| Custom ACP `acp-stdio` | User-supplied `veritas-acp` implementing ACP v1 over stdio |

<details>
<summary>Earlier test results for builds 6–8 and the debug app</summary>

The [debug app](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-7961587165) and signed builds used the clients available at the time. The table records live runs of a disposable two-test project through Mac task assignment. A pass requires a saved patch for the implementation, unchanged test file and passing test log on the same task. Pending means no verified result for that build. An entry in the picker does not establish that the client is installed or signed in.

| Client and profile | What the action starts | Mac debug | Developer ID (6) | TestFlight (6) | Developer ID (7) | TestFlight (7) | Developer ID (8) | TestFlight (8) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Codex CLI `codex-cli` | `codex exec` in an ephemeral session | Passed | Passed | Passed | Passed | Passed | Passed | Passed |
| Codex SDK `codex-sdk` | OpenAI Codex SDK using the installed Codex executable | Passed | Passed | Passed | Passed | Passed | Passed | Passed |
| Codex app-server `codex-app-server` | A temporary `codex app-server` process over standard input and output | Passed | Passed | Passed | Passed | Passed | Passed | Passed |
| GitHub Copilot `copilot` | GitHub Copilot CLI in ACP mode | Passed | Passed | Passed | Passed | Passed | Passed | Passed |
| Grok Build `grok-build` | `grok agent` in stdio mode | Passed | Passed | Passed on retry | Passed | Passed | Passed | Passed |
| Hermes `hermes-cli` | Configured `hermes` CLI with a model provider | Needs client and provider | Pending | Pending | Passed | Passed | Passed | Passed |
| OpenClaw `openclaw` | Local `openclaw agent --local` with a temporary workspace configuration | Pending | Passed with isolated Codex profile | Passed with isolated Codex profile | Passed | Passed | Passed | Passed |
| Buzz Desktop `buzz-goose` | Bundled Goose ACP with Codex GPT-5.5 | Pending | Passed with Codex | Passed with Codex | Passed | Passed | Passed | Passed |
| Buzz Agent CLI `buzz-agent` | `buzz-agent` speaking Agent Client Protocol (ACP) over stdio | Needs executable | Pending | Pending | Connection closed | Connection closed | Passed with updated action | Passed with updated action |
| Custom ACP `acp-stdio` | User-supplied `veritas-acp` implementing ACP v1 over stdio | Pending | Passed with Buzz Goose | Passed with Buzz Goose | Passed | Passed | Passed | Passed |

**Build 8** at `f042cc20` completed [all ten assignments on both signed apps](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8039992908) without a VERITAS server. Nine clients used the matching action. Buzz Agent CLI needed the [updated action](https://github.com/BradGroux/veritas-kanban/commit/913f718367e12faa9590186496a454cdb805e2dd) for checkout access. We tested it with OpenAI and a temporary launcher that supplied credentials to the client. Reinstall the action before trying [Buzz Agent CLI](#buzz-agent-cli).

**Build 7** at `d2fd32aa` used a freshly installed action on the [stapled Developer ID app](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8008349035) and [installed TestFlight app](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8009399422). Each run created a new task on the isolated rehearsal board. The app checked the patch name, the implementation and test paths in the diff, the saved output and both test results. The assignments ran directly through the installed Mac action without a VERITAS server. Custom ACP used the same Goose executable as Buzz Desktop. Hermes used Copilot ACP with permission to edit only `price.cjs`. Claude Code 2.1.357 had no signed-in account. Buzz Agent closed its connection before returning a patch. OpenClaw 2026.9.4 with its matching plugin passed on retry in the Developer ID app using the isolated Codex profile and an available model. Two model selections failed before OpenClaw returned a patch on Developer ID. TestFlight also passed.

**Build 6** used the [Developer ID app](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-7966689760) and [installed TestFlight app](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-7983848810) from `caf4bae1`.

We verified the installed TestFlight app’s signature and checked for its Store receipt. We assigned the same pricing fix through each of the [eight working paths on build 6](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-7983913205), without starting a VERITAS server. Each task saved a patch and a passing `node --test` log covering multiple units and an empty order. OpenClaw used an isolated local Codex profile. Custom ACP used a temporary `veritas-acp` wrapper around Buzz Desktop’s Goose with Codex. Other ACP clients need their own checks.

Grok Build stopped early on its first attempt. In a separate reproduction, the runner denied a shell request after Grok edited the file. An unchanged retry passed. We updated the separate user action to tell Grok to finish after editing and leave tests to VERITAS. [Two consecutive assignments passed](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-7983958613) with that change and the same permissions. To pick up the change, rerun `bash mac/runner/install.sh` from the updated checkout.

</details>

OpenClaw runs on the machine hosting the action. An installation on a different Mac does not automatically become available over Tailscale. For ACP, the action can grant a single file edit inside the checkout. Requests for extra permissions can stop a run.

### Pi coding assignments

Use `pi auth login openai-codex` to connect your ChatGPT account to Pi. Check it with `pi auth check --provider openai-codex`. Update the VERITAS coding action, then choose **Pi (ChatGPT)** in **Assign coding work**. Pi uses `openai-codex/gpt-5.6-luna` and edits a temporary checkout with file tools. VERITAS runs the selected test and saves the patch. The separate Pi review option in Chat stays read-only.

### ChatGPT via Codex

Install Codex, run `codex login` and choose ChatGPT. Check that `codex login status` reports ChatGPT. Install or update the VERITAS coding action. In **Ask AI** on a Personal Board, choose **ChatGPT via Codex**, check the outgoing message and choose **Send via Codex**. This uses your ChatGPT plan and its limits. Each request runs in an empty temporary folder with shell tools disabled. If sign-in expires, sign in again and retry. VERITAS never falls back to API billing. Select **OpenAI** separately to use an API key.

### Claude Code

Install the Claude Code CLI and sign in with `claude` on your Mac. Check `claude auth status`. Install or update the VERITAS coding action, open a task and select **Claude Code** under **Assign coding work**. Run the setup check before assigning it.

VERITAS passes the task to the installed client through standard input. Claude can read, search and edit files in a disposable checkout. Shell tools, hooks and MCP servers are disabled. VERITAS runs the selected verification command separately and records the patch and test output in Results. The client uses its own login and account limits.

### Google Antigravity

Install the [official Antigravity CLI](https://antigravity.google/docs/getting-started/) and sign into your Google account in `agy`. On the Mac, update the VERITAS coding action and choose **Google Antigravity** under **Assign coding work**. The action starts the CLI using its existing sign-in. It does not supply a Gemini API key. Use the setup check to confirm the CLI and verification command are installed. The sign-in is checked by the CLI when the assignment runs.

VERITAS hands the assignment to Antigravity over the [Agent Client Protocol](https://antigravity.google/docs/ide/extensions/acp/). It prepares a separate checkout and runs the selected verification command after the agent finishes. Use a trusted CLI installation and review the outgoing assignment before approving it. Results include the patch and test output.

In **Ask AI** on a Personal Board, choose **Google Antigravity**, review the message and select **Send via Antigravity**. Chat starts a new CLI turn in an empty temporary directory. It shares the reviewed context and conversation with the signed-in Google account.

For direct Gemini API chat in a shared workspace, see [Connect Google for Gemini](WORKSPACE-CHAT-AND-WORKFLOWS.md#connect-google-for-gemini).

### Updating and checking the installed action

If you use a Node version manager, select the version you want and check `node -v`, `npm -v` and `command -v node` before installing. Choose an absolute executable path without spaces or colons. The installation records the Node path. Changing versions in a new Terminal window won’t update that path. Reinstall the action before removing the old version. For a project with its own Node requirement, make sure the selected version also supports the project.

After a runner update, close any active assignments and rerun `bash mac/runner/install.sh` from the matching checkout. Existing actions keep their original code until you reinstall. The installer now keeps the Node path returned by `command -v node`, so a stable Homebrew symlink keeps working across upgrades. If you move Node, reinstall the action. A failed dependency install or invalid OpenClaw configuration leaves the previous action in place.

A normal reinstall keeps the dedicated OpenClaw state directory and model from a recognized launcher. Set both variables to replace them. To clear both settings, run `VERITAS_RESET_OPENCLAW=1 bash mac/runner/install.sh`. This leaves the state directory on disk. If the installer cannot recognize the old launcher, review it before choosing either option.

From the matching checkout, run `node mac/runner/installed.mjs`. This offline check validates the launcher and checks that its Node executable is available. It compares six installed files byte for byte with this checkout — `run.mjs`, `providers.mjs`, `checkout-tools.mjs`, `fixture.mjs`, `package.json` and `package-lock.json`. It starts no provider. It does not inspect installed dependencies, provider accounts or the Mac app signature. For release testing, also verify the app revision and run a real assignment.

The `--installed` test repeats this check before each assignment. If the check fails, confirm that you chose the checkout for the installed build before reinstalling the action. A TestFlight build can be older than the latest source.

To test the installed script with a real provider, run the following from the repository root. This uses the selected account and can incur charges.

```sh
(cd mac/runner && npm ci --ignore-scripts --omit=optional)
node mac/runner/live.mjs --installed copilot
```

Replace `copilot` with any ID in the table. Use `--installed --all` to run every coding profile in sequence. Each assignment gets a fresh disposable Git repository. The check verifies the original commit and working tree, applies the returned patch, checks that only `price.cjs` changed and runs both tests again. A missing client, an empty patch or a failed test makes the command fail. The native confirmation, task history and saved attachments still need checks in each signed app.

### Check the provider address

For Buzz Agent using Anthropic, the Mac action accepts the standard `ANTHROPIC_BASE_URL` of `https://api.anthropic.com`. For Buzz Agent using OpenAI or `openai-compat`, it accepts the standard `OPENAI_COMPAT_BASE_URL` of `https://api.openai.com/v1`. Both settings are optional. If the action sees a custom address for the selected provider, it stops before opening your repository. If your team requires a private gateway, keep that configuration and use a client approved for that gateway. Don’t switch a gateway credential to a public endpoint.

### Hermes with Copilot

Hermes needs a working model provider and permission to edit the checkout. A reply that describes the fix without changing a file fails the assignment. In our [installed action test](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8005446621), Hermes v2026.9.24 with Copilot ACP read the repository but declined the edit by default. We repeated the test twice with Copilot allowed to write only the absolute path of `price.cjs` inside each temporary checkout. Both patches passed. This was a test-specific wrapper. The signed Mac builds still need verification with a user-configured Hermes client.

### Buzz Agent CLI

Reinstall the [Mac action](../../mac/runner/install.sh) after updating the runner. Standalone Buzz needs file tools to work on assignments. VERITAS starts a local MCP server for this client alone. It can list a directory, read text and write a complete file in the isolated checkout. Use relative paths and UTF-8 text up to 512 KiB per file. Links, Git metadata and shell commands are unavailable through these tools. VERITAS runs the selected tests after Buzz finishes.

For a first run, choose a disposable Git project with a failing test. Open a task, choose **More → Run → Assign coding work**, select Buzz Agent CLI and approve the assignment. Check the patch and test log on the task. If Buzz can only describe the change, confirm that the installed action includes `checkout-tools.mjs`.

The standalone `buzz-agent` client needs a provider, a model and credentials in its launch environment. For OpenAI use `BUZZ_AGENT_PROVIDER=openai`, `OPENAI_COMPAT_MODEL` and `OPENAI_COMPAT_API_KEY`. For Anthropic use `BUZZ_AGENT_PROVIDER=anthropic`, `ANTHROPIC_MODEL` and `ANTHROPIC_API_KEY`. A configured `BUZZ_AGENT_MODEL` overrides either model. The action forwards only the selected provider’s key. The installer does not save those values. Terminal exports alone may be unavailable when Finder launches VERITAS. Keep keys out of scripts, task text and repositories.

If Buzz exits with status 2 before opening a session, the updated Mac action asks you to check the provider, model and key. Confirm those settings are available to the process that starts Buzz. Then reopen the task and retry. The action discards Buzz’s diagnostic output to keep credentials out of task history. Build 7 still reports a closed connection.

### Buzz Desktop

Install Buzz in /Applications and sign in to Codex on that Mac. Choose **Buzz Desktop · Goose with Codex (GPT-5.5)** to use its bundled goose-acp executable with the developer extension. This path uses the Codex account and can incur usage. It does not send a message to a Buzz channel. Choose **Buzz Agent CLI** only if you separately installed the buzz-agent executable. The Buzz relay CLI and buzz-agent-command serve other purposes.

### OpenClaw with Codex

By default the action runs OpenClaw locally with a temporary workspace and a restricted tool list. To opt into the signed-in native Codex account, install the official Codex plugin matching OpenClaw in a dedicated state directory. The example assumes OpenClaw 2026.12.10. Replace the version with the release that matches your installation. Run it from the checkout on the Mac that will execute the task.

```sh
export VERITAS_OPENCLAW_CODEX_STATE="$HOME/Library/Application Support/VERITAS/OpenClaw"
mkdir -p "$VERITAS_OPENCLAW_CODEX_STATE"
OPENCLAW_STATE_DIR="$VERITAS_OPENCLAW_CODEX_STATE" \
OPENCLAW_CONFIG_PATH="$VERITAS_OPENCLAW_CODEX_STATE/openclaw.json" \
openclaw plugins install npm:@openclaw/codex@2026.12.10
printf 'Model ID shown in Codex (without openai/): '
read -r model
export VERITAS_OPENCLAW_CODEX_MODEL="openai/$model"
bash mac/runner/install.sh
```

Check the model picker in Codex on the same Mac before running the installer. If OpenClaw reports an unknown model, check the linked account and reinstall the action with an available model ID. The installer records these two non-secret settings in the user action. The dedicated profile lets OpenClaw use your native Codex home. Keep the main gateway configuration separate. To clear both settings, run `VERITAS_RESET_OPENCLAW=1 bash mac/runner/install.sh`. The profile stays on disk. No API keys belong in the script.

### Try the example in a temporary repository

Run this from the repository root with Node.js 24 installed. It prints the path to a new project containing the example and two tests.

```sh
node --input-type=module -e 'import {fixture} from "./mac/runner/fixture.mjs"; console.log(fixture().repository)'
```

In the Mac folder picker, press Command-Shift-G and paste the printed path. The tests expect three units at 125 to total 375, and an empty order to total zero. Before applying the patch, both tests should fail in the original repository. After applying it, run `node --test` in that directory and check that both pass. Delete the temporary project when finished.

## What runs and what gets saved

```mermaid
sequenceDiagram
    participant User
    participant Board as Personal board
    participant Action as User action
    participant Agent as Coding client
    Board->>User: Review task, repository and test
    User->>Board: Assign and run
    Board->>Action: Start the approved run
    Action->>Agent: Task title and description in temporary Git clone
    Agent-->>Action: File edits
    Note over Action: Check changes<br/>and run tests
    Action-->>Board: Base revision, patch, exit code and test log
    Board->>User: Review the patch and test results
```

Only use repositories, scripts and clients you trust. The action and the coding client run outside the app sandbox with your account permissions. The temporary clone keeps edits separate from your original checkout. It doesn't stop a client from reading your other files. [What a coding assignment can reach](#what-a-coding-assignment-can-reach) lists the limits for each client and for the tests. The client may send source, Git history and task text to its provider. Tests execute code from the modified checkout inside a macOS sandbox. Check for secrets before sharing task attachments or backups. Provider history may remain after you erase the board.

Choose `node --test`, `npm test`, `swift test` or `python3 -m unittest discover`. The action does not install project dependencies. Tracked dependencies and files are available in the clone, ignored files such as node_modules are absent. If tests exit with a failure, VERITAS can still save the patch and log. If a test changes the proposed patch, the action stops without returning it. Exit zero alone cannot tell you whether the right tests ran. No assignment automatically approves, merges or pushes work.

If the task or original checkout changes, retry against the latest revision. Split patches over 200 KB. The action keeps the last 6,000 UTF-16 units of test output and times out after ten minutes. Each result file must fit within 256 KiB. Check the available space under **Run limits** before retrying a storage failure. To disable it, remove `veritas-run` from `~/Library/Application Scripts/io.digitalmeld.veritas.mac/`. Remove only the associated runner directories you installed.

### What a coding assignment can reach

VERITAS runs the tests itself, so it can limit them. It uses the macOS sandbox for the tests and for the Git commands that read the changed checkout.

| | Tests |
| --- | --- |
| Files | Can read and change the temporary clone. Can't read your home folder, other drives, other temporary files or your original checkout. Can read macOS, developer tools and the Node or Python installation they use |
| Network | None, including other programs on this Mac |
| Child processes | Allowed, with the same limits |
| Home folder | An empty temporary one |
| Keychain, AppleScript, opening apps | Blocked |

A test that starts a local server or needs the internet fails under these limits. You still get the patch and the log, so you can run that test yourself. macOS gives VERITAS no way to hide the command lines and environment variables of your other running programs from a test. Don't keep secrets there.

To get these limits, update the action with `bash mac/runner/install.sh`. An action installed earlier runs tests without them.

Each client needs your sign-in and its provider's network, so VERITAS can't put it in the same sandbox. A client's own limits apply:

| Client | Files | Network | Child processes |
| --- | --- | --- | --- |
| Codex CLI, SDK and app-server | VERITAS requests `workspace-write`. Commands can change the clone and temporary folders. They can still read your other files | The client reaches OpenAI. Commands it starts have no network | Allowed inside the Codex sandbox |
| Claude Code | File tools only, with reads and edits allowed in the clone. Claude Code enforces this | Its provider | No command tool. Hooks are off |
| Pi (ChatGPT) | File tools only. They aren't limited to the clone | Its provider | No command tool. Extensions are off |
| OpenClaw | File tools only, limited to the clone. OpenClaw enforces this | Its provider | No command tool |
| Antigravity | VERITAS gives it file tools for the clone and requests its sandbox. It refuses other permission requests | Its provider | Refused when the client asks |
| Copilot, Grok Build, Buzz Desktop, Buzz Agent and custom ACP | VERITAS approves single edits in the clone and refuses other requests. An action the client doesn't ask about has no limit | Its provider, and anything else the client allows | Refused when the client asks |
| Hermes | Your Hermes settings decide | Your Hermes settings decide | Your Hermes settings decide |

We checked the Codex row with Codex CLI 0.180.0 on January 2, 2027: a command in its sandbox read a file outside the workspace and couldn't connect to the internet. The other rows describe what VERITAS requests. They aren't a test of each client.

## Chat, built-in tools and server connections

To offer an opt-in model to team members, see [Workspace Chat and Library workflows](WORKSPACE-CHAT-AND-WORKFLOWS.md).

| Choice | Setup and scope |
| --- | --- |
| Board tools | Built-in summaries and procedure drafts. No model account. |
| On this Mac | Apple Intelligence on a compatible Mac with macOS 26 or later and the model downloaded. Processing stays on device. |
| ChatGPT via Codex | Sign in to Codex with ChatGPT and install the coding action. Review the message before sending. Your plan limits apply. |
| OpenAI | Personal Board uses GPT-4.1 mini. Add your API key under Settings → AI providers. Keychain storage is optional. Preview the request in chat and approve one send or follow-ups with unchanged context in the same open chat. A Codex subscription does not configure this connection. |
| Model and harness | For the [Rust preview](../../crates/veritas-api/src/task/providers/README.md#local-model-endpoint), enable `VERITAS_NATIVE_LOOPBACK_CHAT=1`. Set `VERITAS_MODEL_URL` and `VERITAS_MODEL_NAME` or `VERITAS_HARNESS_URL` and `VERITAS_HARNESS_NAME`. Use a loopback HTTP or HTTPS Chat Completions endpoint. Each route accepts its own optional host token. Use `VERITAS_MODEL_TOKEN` or `VERITAS_HARNESS_TOKEN` for personal calls and `VERITAS_TEAM_MODEL_TOKEN` for the workspace. See [Node reference setup](../../standalone/README.md#waiting-for-a-local-agent) for the earlier host. |

A v6.4 configuration for AMP, Gemini, Codex Cloud, Ollama (local or cloud) or LM Studio does not register a Mac coding client. Check a local service's Chat Completions compatibility separately. An exported SKILL.md supplies instructions and grants no tool access.

## What each provider can access

The controls below apply to their named routes. Use trusted clients, repositories and test commands. A temporary checkout protects the original working tree during ordinary edits. It cannot confine everything a local process can do.

| Route | Controls and limits |
| --- | --- |
| Pi local review | Disabled by default. Only the local owner can select it. Node limits reads to the installation, review checkout and private profile. The macOS sandbox blocks child processes and outbound connections except the selected local model port. Only the private profile is writable. The host checks Git metadata separately with a clean environment and no network or repository writes. |
| Codex CLI, SDK and app-server | The runner requests Codex workspace-write mode. Codex enforces its own policy. |
| Claude Code | The coding action requests file tools only, disables hooks and limits the client to 25 turns. |
| Pi (ChatGPT) | The coding action enables file reads, searches and edits. It disables extensions, MCP, skills and project context files. |
| OpenClaw | A temporary configuration requests workspace-only file tools. Enforcement depends on OpenClaw. |
| Hermes | The installed CLI uses the operator’s model and client configuration. Review its tool permissions before use. |
| Copilot, Grok Build, Buzz Desktop, Buzz Agent and custom ACP | VERITAS handles permission requests sent over ACP. It cannot enforce an OS boundary around an independently installed client. |
| Local harness and model endpoints | The server accepts loopback destinations. Check how the configured service handles requests and any forwarding. |
| On this Mac | Apple’s system model processes the request on your Mac. |
| OpenAI | VERITAS sends the approved context directly to OpenAI using your API key. API charges may apply. |
| ChatGPT via Codex | The installed user action starts Codex outside the app sandbox in an empty temporary directory. It sends the approved context to OpenAI using your ChatGPT login. No project checkout is supplied. |

Team sessions cannot use the local owner’s Pi process. Keep shared execution disabled. The checks here do not qualify a common sandbox for other providers.

## Pi installation check

The native preview can run a reviewed, pinned Pi executable on a local Mac for task review. Follow the [native setup and limits](../../crates/veritas-api/src/task/providers/README.md#local-pi-executable). This path needs the standalone Mac build from Pi’s releases. Keep `package.json` beside the executable, because Pi reads its version from that file. Homebrew and npm installations are scripts and do not qualify. Pi 1.12.0 passed the [7.0 live checks](#live-checks-for-70).

For a native review in a pinned worktree, open **Review Pi reply export** under the completed reply in the original owner session. Read the exact text and choose **Save reviewed reply** within one minute. Cancel leaves the checkout untouched. After a reload, open Chat from the task header to return to the existing conversation. **Ask AI** under More → Run starts a new one. The host saves `VERITAS-review.txt` once and never replaces an existing file. A changed checkout, lost access or a host restart can make the export unavailable. Scratch reviews have no export. Saving a reply does not change task status or give Pi write access.

The following browser instructions describe the standalone reference. Mac Personal Board uses a separately installed user action.

On a local server, the owner can open **Settings → AI providers** and choose **Check Pi**. If the host already enabled Pi reviews, this panel shows the configured model in place of **Check Pi**. Otherwise, choosing **Check Pi** starts Pi in a temporary profile and checks the RPC responses. It ignores your usual login. When the temporary profile selects an available model, the panel shows its provider and model ID. If you see **No model in the temporary profile**, open your regular Pi session and use `/model` to check its selection. Keep credentials out of the panel. This check leaves your chosen provider unchanged.

The probe accepts Pi 1.8.0, 1.10.0 and 1.12.0. If VERITAS cannot find Pi, check the host’s `VERITAS_PI_CLI` path. If the installation, selected model or provider changed, review the change before restarting the host. A second successful probe can still report a change when the model differs. Shared servers disable this check. For coding work, choose [Pi (ChatGPT)](#pi-coding-assignments) in the Mac assignment picker. On a Mac running the standalone web server, the host can enable task reviews separately.

### What the local Pi runner can do

The [local runner](../../standalone/pi-local.js) supports text reviews for a signed-in local owner on macOS. The runner accepts a detached Git worktree at a specific commit, one selected model and one local port. It rejects shared workspaces. It needs the macOS sandbox utility and a Node runtime with permission controls. A failed launch stops the request. There is no unrestricted fallback.

Pi can read the approved checkout. The runner disables project instructions, skills, automatic extensions, MCP and file tools. Pi can write only to its temporary profile. The host removes that profile when the process ends. The model receives the task message through a loopback endpoint. Choose a trusted endpoint because its own forwarding behavior is outside the runner’s control.

After a successful turn, the host can save the exact reviewed reply once as `VERITAS-review.txt` in that checkout. It checks the attempt, content and revision again, and refuses to replace an existing file. The test supplies this approval programmatically. Human approval in the task workspace and the signed Mac apps still need verification. No task status changes automatically.

These limits apply only to the Pi runner. Mac coding clients run through the separately installed action and retain their own account permissions. The action’s disposable checkout protects the original working tree during normal edits. It does not isolate an untrusted provider or test command from the rest of the Mac.

#### Enable local reviews

Start a trusted model service that streams OpenAI-compatible Chat Completions on loopback. In this example it serves model `review` on port 8080 and accepts the placeholder token `local-only`. Change the model and port to match your service. Never put credentials in this configuration.

From the repo root on macOS with Node 26 and either Pi 1.10.0 or 1.12.0 installed, create a dedicated checkout and set the review options.

```sh
git worktree add --detach ../pi-review HEAD
mkdir -p ../pi-review/.agents/skills
export VERITAS_PI_CLI=/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi
export VERITAS_PI_REVIEW="$(node -e 'console.log(JSON.stringify({
  shared:false, worktree:require("node:fs").realpathSync("../pi-review"),
  revision:process.argv[1], port:8080, model:"review"
}))' "$(git rev-parse HEAD)")"
```

For the standalone browser reference, use the same shell. This command starts the server in a new private workspace and prints its location. Stop it with Control-C when finished.

```sh
(
  cd standalone || exit 1
  data=$(mktemp -d "${TMPDIR:-/tmp}/vk.XXXXXXXXXX") || exit 1
  printf 'Test workspace %s\n' "$data"
  VERITAS_DATA="$data" node server.js
)
```

For a personal board in the Mac app, use the installation steps below.

The local `.agents/skills` directory stops Pi from searching parent directories. Leave it empty in a fresh review checkout. If it is absent or linked elsewhere, VERITAS disables the review route.

Open a task and choose **Chat → Ask AI**. Select **Pi · review** or the name of your configured Pi model. Enter a question. Check the preview for the task context and conversation that the model will receive, then send it. You can cancel while Pi works. Reloading the page reconnects to the same active request. Open **More → Run** to check usage when available or see why a tool request stopped the review. A reply leaves the task and its status unchanged.

If the picker is missing, check that you signed in as the local owner and that the checkout still points at the specified revision. If the request fails, verify the service and model ID. Restarting the server interrupts active reviews. Review the message again before starting a new request. To disable Pi, unset `VERITAS_PI_REVIEW` and restart the server.

#### Mac personal task reviews

After setting the variables above, run `bash mac/runner/install-pi.sh` from the repository root. This installs an optional user action and its dependencies in your Application Scripts folder. The action stores the checkout, revision, Pi path, model and port locally. Keep the model service running. You can quit the VERITAS server.

1. In **Settings → AI providers**, select **Check Pi** each time you launch the app. The check validates the local installation without sending a task. It leaves the default provider alone.
2. Open a personal task and choose **Chat**. Pick **Pi · review** (or your configured model). Review the message and task details before sending. The action accepts up to 16,000 UTF-16 units including context and stops after a minute.
3. Read the saved reply in the task conversation. Pi cannot edit files or change task status through this action. Use a coding provider for assignments.

If the check fails, verify the Pi version and checkout, then rerun the installer. If a message fails, check the model name and local service as well. Rerun the installer and check again after changing the model or revision. To disable the action, quit VERITAS and remove `~/Library/Application Scripts/io.digitalmeld.veritas.mac/veritas-pi`. Its adjacent private `pi.*` installation directories can be removed after confirming they belong to this installer.

#### Verify the installation

To exercise Pi 1.10.0 or 1.12.0 on a development Mac, run the following from the repository root.

```sh
cd standalone
TEST_PI=/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi node --test test/pi-offline.js
node --test test/pi-isolation.test.js test/pi-turn.test.js test/pi.test.js
```

The first test run includes a controlled policy fixture that runs through the production launcher. It checks denied checkout writes, access outside the checkout, child processes and a second loopback listener. The other checks use the installed CLI and a loopback service that supplies scripted responses. The launcher repeats its installation check and requires the same Pi version and bundle that passed the initial check. Pi 1.8.0 supports installation checks only. Before sending the task, the turn adapter queries the running child for its current state, session usage and available models. A busy session, prior messages, previous tool calls or a changed provider or model stop the request. The changed-model case expects zero provider calls. The second test run checks disposable worktrees, cancellation, session identity and cleanup. To run an additional model-backed check on a Mac with Apple Intelligence available, run this from `standalone`.

```sh
TEST_PI_APPLE=1 TEST_PI=/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi node --test --test-name-pattern='offline provider (local-|web-)?apple$' test/pi-offline.js
```

This selects three Apple scenarios for the Pi client, local runner and web app. Each sends one fictional release-note request. A temporary loopback service checks the prompt and calls Apple Foundation Models on the same Mac. It needs no Pi login or API key. The test requires a matching settled reply for review, clean Git checkouts and no project instructions in the request. It does not enable Pi in the task picker.

## Reproduce the checks

For development, install test dependencies with `(cd mac/runner && npm ci --ignore-scripts --omit=optional)`. Run `node --test mac/runner/*.test.mjs` for offline checks. Run `node mac/runner/live.mjs copilot` to exercise only the client and runner. For a complete Mac check launch the build's executable with `--rehearse-release --coding-check --provider=copilot`. Confirm the disposable assignment in the app. This resets the dedicated rehearsal board. Record the result separately for each signed build. Live checks use the selected provider account.

### Verify a signed build without replacing your coding action

Use a clean checkout of the signed app’s exact revision. Install the runner dependencies as described above. From the repository root, run `node mac/script/verify-coding.mjs direct "/path/to/VERITAS.app" copilot` for the Developer ID app. For an installed beta use `testflight` instead of `direct`. The beta check requires a Store receipt.

For the `codex-sdk` assignment, keep the `pairing` result from each signed channel. It records the installed SDK version, the external Codex CLI version from the action’s search path and SHA-256 hashes of `package.json` and `package-lock.json`. Compare the hashes with the matching checkout. A missing SDK entry point, a different SDK version or an unreadable CLI version stops this check before assignment. These checks identify the pairing. The assignment result shows whether it worked.

The check creates a temporary action named `veritas-run-rehearsal` and resets the separate rehearsal board. It leaves the regular `veritas-run` installation in place. Review the confirmation for the disposable order-total repository. Each assignment uses a real provider account and may incur charges. Use `--all` instead of the provider ID to run every coding profile. Each profile prints a result with the channel, build and source revision. If one provider times out or returns an invalid reply, the check records a failure and continues. If the shared action fails its installation check, the run stops. After correcting a failure, rerun only the affected or untested profiles on the same build.

A passing assignment leaves the task open without a decision and saves the matching patch and test log. The runner checks the original commit and clean working tree, applies the patch in the disposable repository, checks that only `price.cjs` changed and reruns the original tests. Use `--chatgpt` separately to check replies and cancellation through Codex. Record failures separately for each distribution.

## Schedule a task for a local agent

On a local server with a configured text agent, sign in as the owner. Go to **Settings → Recurring work**. Open **Add recurring work** and set **Trigger** to **Scheduled work**. Choose a project and a task agent. Enter a name, choose when to repeat and set the dates, time zone and maximum runs. To skip a due date if the previous task is still open, select **Skip this run**. Choose **Add schedule**.

The schedule creates a task in **To do**. Open the task to start the agent. The schedule never sends the prompt automatically.

When a task is due, the server checks your access, the configured agent and its project limits. A skipped assignment leaves the run count unchanged. Check **Earlier results** for the reason. If the owner loses access, the schedule pauses.

Open the new task to start the agent. Scheduling alone sends no request to a provider. The maximum counts assignments. It does not limit provider fees. Offline personal boards and shared servers can schedule unassigned tasks.
