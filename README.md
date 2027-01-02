# VERITAS 7

[VERITAS from Digital Meld](https://digitalmeld.io) · Created by Brad Groux

**V**erifiable **E**xecution, **R**easoning, **I**ntelligence, **T**ask **A**utomation & **S**trategy

*Veritas in actis.* Truth in action.

**A personal Kanban board and a private workspace for small teams.** Plan work offline on your Mac or in a browser. On a shared project, put the brief, the finished work and the reviewer’s decision on the same task. When someone asks what changed, open the revision they reviewed.

[Install](#install-veritas) · [Homebrew](#homebrew) · [Migrate from 6.4](docs/MIGRATION.md) · [Web](#quick-start) · [Mac](#run-on-mac) · [Team setup](#invite-a-teammate) · [Demos](docs/v7/demos/README.md) · [Handbook](docs/README.md) · [Support Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a)

The demos below show an earlier version of VERITAS 7. For the new planning, guide and automation tools, follow the [written walkthroughs](docs/v7/JOURNEYS.md).

**What happens when two repositories both have issue #42?** Sam imports the API and web tickets, previews the same export to check for duplicates, and sends the results to Eli for review.

The repeat import flags both duplicates. Eli reviews the checks and approves the work.

[Watch the captioned demo](docs/v7/demos/github-review.mp4) · [Open the looping GitHub review GIF](docs/v7/demos/github-review.gif) · [Try it with the same GitHub export](docs/v7/demos/README.md#review-a-github-import)

**7.0 is on hold.** You can build the native preview from this checkout to try it with disposable data. Keep your existing installation and backups. See the [release plan](docs/v7/rust/README.md) for what still needs verification.

## Install VERITAS

You can [run the web app](#quick-start) or [build the Mac app](#run-on-mac) from source. Check [published releases](https://github.com/BradGroux/veritas-kanban/releases) for the version you want. Use the packaged 7.0 instructions below only when that channel offers 7.0.

### Homebrew

On macOS 14 or newer, install [Homebrew](https://brew.sh/) if needed. Add the tap and check which builds it offers.

```sh
brew tap bradgroux/tap
brew update
brew search --casks veritas
```

**For 7.0**, wait until the tap lists `bradgroux/tap/veritas`. Install the universal Mac app and open it.

```sh
brew install --cask bradgroux/tap/veritas
open -a "VERITAS"
```

If Homebrew reports an untrusted cask, inspect `Casks/veritas.rb` in the tap. Check its GitHub release URL and compare its SHA-256 with the official Mac ZIP. If you trust that cask, run `brew trust --cask bradgroux/tap/veritas` and repeat the install command. Stop if the file or checksum differs.

Choose **File → Personal Board** for offline work or **File → Connect to Team** for a private server. Check **About VERITAS** for version 7.0.0. For later updates, quit the app and run `brew update` followed by `brew upgrade --cask bradgroux/tap/veritas`.

Already using the `veritas-kanban` cask? Keep it installed until you’ve [migrated and verified your board](docs/MIGRATION.md).

### GitHub download or Mac App Store

These steps apply after 7.0 is published. For the current preview, use the [source build](#quick-start) with disposable data.

Choose one installation method for VERITAS 7 on each Mac. Both Intel and Apple silicon Macs require macOS 14 or newer.

- **GitHub** — Open [Releases](https://github.com/BradGroux/veritas-kanban/releases), select **v7.0.0** and download `VERITAS-7.0.0-mac.zip` from Assets. Expand the ZIP, drag `VERITAS.app` into Applications and open it from Finder.
- **Mac App Store** — Search for **VERITAS**, check that the publisher is Digital Meld and the version is 7.0.0, then install and open the app. Use the App Store for updates.

### Switch between Mac installations

Before switching between GitHub, Homebrew and the App Store, [save and check a personal backup](docs/mac/README.md#move-a-personal-board-to-another-device). Save any open edits first. If you use a team workspace, keep its server address and sign out in **Settings → Access**.

Quit VERITAS. If Homebrew manages your copy, use `brew uninstall --cask bradgroux/tap/veritas` without `--zap`. Otherwise move only `VERITAS.app` out of Applications. Leave the app’s data and the separate 6.4 installation in place.

Install one copy from the new source. Open **File → Personal Board** and check your projects, history and files before editing. If you see only the starter board, check the backup again and restore it on the fresh board. If you see some of your work but anything is missing, stop and keep both copies. [Ask for help](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) without posting your backup. Reconnect to your team with the saved address.

### Docker Compose

For a local server with persistent storage, follow the [container installation and recovery guide](docs/v7/CONTAINERS.md). Existing 6.4 installations need a separate volume and a reviewed export.

<a name="-quickstart"></a>

## Quick start

Install Git, the [pinned Rust toolchain](rust-toolchain.toml) with Cargo and a C compiler for bundled SQLite. Use a new directory for this checkout.

### Choose the source version

For a preview, use the branch named in its review instructions. Replace `PREVIEW_BRANCH` below with that name. A preview can change between checkouts. Save the printed commit ID when reporting a problem. Use the `v7.0.0` tag for the release once it appears in [Releases](https://github.com/BradGroux/veritas-kanban/releases).

```sh
git clone --branch PREVIEW_BRANCH https://github.com/BradGroux/veritas-kanban.git
cd veritas-kanban
git rev-parse HEAD
```

### Start the web app

From the repository root, build the server and CLI. Start with a fresh data directory and keep the terminal open.

```sh
cargo build --locked -p veritas-cli
target/debug/vk --version
umask 077
work=$(mktemp -d) &&
  target/debug/vk serve --data "$work" --port 7030
```

In a second terminal, run `curl --fail http://127.0.0.1:7030/health`. Expect `status` to be `ok` and `version` to be `7.0.0`. Open the app only on this computer. If 7030 is busy, choose an unused port and use it in every link below. See the [native CLI guide](docs/v7/rust/CLI.md) for local operators. The [optional browser module](docs/v7/rust/PERSONAL-CORE.md) has a separate build step.

1. Leave the server running and open [Personal board](http://127.0.0.1:7030/personal/). You can start without an account.
2. Press **N** or click **New task**. Type **Verify checkout on Safari** and choose **Create task**. A title is enough.
3. Set **Due date** to today. The task saves automatically. Open **My project → Calendar** and select the task under today’s date. Once you’ve tested checkout, choose **Complete**.
4. Refresh, open **Search** and enter the task title. Open the result and check that its status is **Done**.
5. Open **Settings → Access**. Wait for **Ready to reopen offline**. Bookmark the [personal board](http://127.0.0.1:7030/personal/) in this browser.

[Watch the first task video](docs/v7/demos/first-task.mp4) · [Open the looping first task GIF](docs/v7/demos/first-task.gif)

**Keep your board safe.** [Download and rehearse a personal backup](standalone/README.md#recover-a-personal-board) before changing devices. Browser data belongs to this profile and address. Changing the port or switching to localhost can make the board look empty. Clearing site data can erase it. [Troubleshoot a missing board](docs/TROUBLESHOOTING.md).

### Run on Mac

Open **File → Personal Board** (⌘1) to work offline. The Mac app keeps its own copy of the web client and starts without a local server. To build from source, [choose the source version](#choose-the-source-version) and start in the repository root on macOS 14 or later with Swift 6, the pinned Rust toolchain with the matching Mac target and Node.js 24 or newer for building the web assets.

```sh
(cd standalone && npm ci --ignore-scripts)
cd mac
npm ci --ignore-scripts
./script/build_and_run.sh
```

[Mac build and verification](mac/README.md) · [Mac help](docs/mac/README.md) · [Privacy](docs/mac/PRIVACY.md)

On Personal Board, choose **Workspace → Ask AI** (⇧⌘J). Choose [ChatGPT via Codex](docs/v7/PROVIDERS.md#chatgpt-via-codex) to use your ChatGPT subscription. Choose **On this Mac** when Apple Intelligence is available, or add your own API key in **Settings → Personal → OpenAI**. Expand the preview in chat to check what you’ll share before sending. All three work without a VERITAS server. [Using AI on Mac](mac/README.md#ask-ai-on-personal-board)

### Choose where your work lives

| I want to… | Open | Where tasks live |
| --- | --- | --- |
| Work offline in a browser | [Personal board](http://127.0.0.1:7030/personal/) | This browser’s IndexedDB |
| Work offline on Mac | **File → Personal Board** | The Mac app’s local storage |
| Require a password on one computer | [Local workspace](http://127.0.0.1:7030/) or **File → Connect to Local Server** | Local server database |
| Share work across devices | The team’s private HTTPS address | Team server database |

Personal boards stay separate. To see the same task on a phone and a Mac, sign in to the same team workspace on both.

<a name="-feature-highlights"></a>
<a name="-why-veritas-kanban"></a>
<a name="what-makes-vk-different"></a>

## Plan a project

Create **Atlas Pro launch**. Give engineering the checkout fix, marketing the product tour and operations the rollback rehearsal. Use **Depends on** to keep **Enable the Pro upgrade** waiting on **Fix duplicate charges**. Put ideas for the next release in **Backlog**.

Open the launch task and choose **Plan → Prepare a brief**. [Preview the work](docs/v7/planning/apply.md#practice-a-product-launch) to check that each promise has a task and someone to verify it. A personal board lets you check your own plan. On a shared board, someone else must accept your brief.

If the team disagrees about a launch date, the assigned reviewer can [ask three other people for independent opinions](docs/v7/planning/rounds.md#start-a-round). The reviewer records the decision. Publishing the change is a separate step.

To [invite an agent to review a result](docs/v7/PROVIDERS.md#invite-an-agent-to-review-a-result), ask your team server operator to connect a reviewer. Installing a coding client on your Mac only sets it up for local work.

Already tracking work elsewhere? Download a [Jira CSV](docs/v7/examples/jira.csv), [Linear CSV](docs/v7/examples/linear.csv) or [GitHub JSON](docs/v7/examples/github.json). In **Projects → Import issues**, choose the destination project and export format. Select the file and choose **Preview**. Check both titles, then choose **Import 2 tasks**. The tasks start in **To do**. Labels and assignments stay in the source system. Preview the same file again to see both duplicates skipped.

The GitHub download above uses issues #41 and #42 from one repository. To try the two-repository example at the top of this page, [paste the two #42 tickets](docs/v7/demos/README.md#review-a-github-import).

## Reuse a project checklist

1. Open **Library → Tasks → New template**. Name it **Rehearse rollback**.
2. In **Checklist**, paste these three lines.

   ```text
   Restore the previous build
   Check existing subscriptions
   Record recovery time
   ```

3. Choose **Save**, then **Use template**, select **Atlas Pro launch**, set **Due date** before the rollout and choose **Create task**.
4. Run the checks in staging. Record the build number, elapsed time and subscription test results on the task.

Use **Library → SOPs** when a procedure needs a version history. Each task keeps the instructions it started with.

## Invite a teammate

On a [dedicated team server](docs/TEAM-BROWSER.md), an owner or admin opens **Settings → People → New invitation**. Verify the recipient directly. Enter their name and username. Choose **Member**, **Reviewer** or **Read-only**. For an existing account, choose its current role. Select **I verified this recipient**, choose **Create invitation**. Then choose **Copy link** and send it privately. The link works once and expires in 24 hours.

Connect to the team’s Tailscale network and open the invitation link in a browser. The join page already has your code. On Mac, press **⇧⌘K** and enter just the hostname, then choose **Join workspace** and enter the username and code. For a new account, set a password and store the recovery key offline. For an existing account, enter your current password. Sign in and check the workspace name before adding work.

### Review the actual draft

```mermaid
flowchart LR
  A[Save draft and finish checks] --> B[Send to review]
  B --> C{Reviewer checks this revision}
  C -->|Request changes| D[Save corrected draft]
  D --> B
  C -->|Approve and complete| E[Save approval with an optional note]
```

Open **My work → Review requests** and choose the checkout fix. If a test is missing, select **Request changes**, say what you need and choose **Send back**. When the task comes back, compare the new **Work product** with the previous version. If it passes, choose **Approve and complete**, add a note if useful and select **Approve**. On the **History** tab, scroll to **Activity** and expand **Reviewed work** under each decision to see what the reviewer saw.

[Watch a change request](docs/v7/demos/request-changes.mp4) · [Resubmit](docs/v7/demos/resubmit.mp4) · [Approve the fix](docs/v7/demos/accept-revision.mp4) · [Compare revisions](docs/v7/demos/decisions.mp4)

**Editing together?** Independent changes can merge automatically. For competing edits, open **Review changes**, check each field marked **Changed by both** and apply only the edits you want. **Draft saved** means a local recovery copy exists. Wait for **Saved** before signing out. [Resolve a conflict](standalone/GUIDE.md#review-shared-changes).

<a name="-optional-agent-integration"></a>

## Assign a coding task on your Mac

1. [Install the Mac action](docs/v7/PROVIDERS.md#set-up-a-coding-agent) and sign in to your coding client.
2. On **Personal Board**, open a task and choose **More → Run**. Under **Assign coding work**, select a client such as Claude Code, GitHub Copilot, Codex CLI, Grok Build or Pi (ChatGPT).
3. Choose a test command under **Verification**. Use **Check setup** to check the tools and repository before assigning work.
4. Select **Choose repository…** and pick a clean Git checkout. Review the task, commit and test command, then choose **Assign and run**.
5. Open **Results** to check the patch and test log. The agent works on a temporary copy. You decide whether to apply the patch to your repository.

If Run is missing, open **Settings → Find settings → General** and choose **Agent ready** under Product mode.

You can run the assignment without a VERITAS server. [Check provider requirements and earlier results](docs/v7/PROVIDERS.md).

### What happens when you assign work?

```mermaid
flowchart TD
  A[Review task, repository and tests] --> B{Assign and run?}
  B -->|Cancel| C[Return to task]
  B -->|Confirm| D[User action creates a temporary checkout]
  D --> I[Send task to the coding client]
  I --> E[Coding client edits the copy]
  E --> F[Run the selected check]
  F --> G[Inspect patch and test log in Results]
  I -->|Provider rejects request| H[Read the failure in Run]
```

[Walk through chat and a coding assignment on Mac](docs/v7/JOURNEYS.md#ask-a-question-about-a-mac-task).

## Write a reusable agent skill

Open **Library → Skills → New skill → Start with an example**. Choose **Save skill**, then **Read skill** to see the example’s instructions and tests.

[Watch the skill walkthrough](docs/v7/demos/skills.mp4) · [Open the looping skill GIF](docs/v7/demos/skills.gif)

Expand **Preview SKILL.md** to inspect the Markdown, then choose **Download SKILL.md**. Share linked references separately. A skill supplies instructions. An action describes an operation and its limits. Adding either to the Library grants no service access.

To adapt the example, edit the skill and add a test case. If the checkout fix is still open, the agent should flag a release note that says it shipped and include the task ID.

[Skill authoring guide](standalone/docs/agent-skills.md) · [Example AGENTS.md](docs/v7/examples/AGENTS.md) · [Library examples](docs/v7/examples/README.md)

<a name="-api-versioning"></a>
<a name="-mcp-server"></a>

## Operate and extend VERITAS

For a development comparison with the earlier Node server, use Node.js 24 or newer and a new directory. Stop the preview first or use a different port. Keep the reference data separate.

```sh
(
set -e
VERITAS_DATA="$(mktemp -d)"
export VERITAS_DATA PORT=7031
cd standalone
npm ci
npm start
)
```

Open [the reference server](http://127.0.0.1:7031) in a separate browser profile. See the [reference instructions](standalone/README.md#run-locally). Use the [native instructions](#start-the-web-app) for the Rust server.

| Goal | Guide |
| --- | --- |
| Find a task, recover a draft or use the keyboard | [Everyday workflows](standalone/GUIDE.md) · [Shortcuts](standalone/README.md#keyboard-controls) |
| Investigate a shared change | [Audit log](standalone/README.md#workspace-audit-log) · [History](standalone/README.md#task-history) |
| Protect a server | [Backup and restore](standalone/README.md#back-up-and-recover-a-used-workspace) · [Capacity](standalone/CAPACITY.md) |
| Turn project work into a walkthrough | [Draft a guide](docs/v7/PROJECT-GUIDES.md) · [Rehearse and record a local demo](docs/v7/LOCAL-DEMO-STUDIO.md) |
| Try a workflow with fictional data | [Preview both branches](docs/v7/JOURNEYS.md#preview-a-workflow) · [Local callers](docs/v7/CONNECTION-CALLER.md) |
| Automate a shared workspace | [HTTP API](docs/API-REFERENCE.md) · [vk CLI](docs/CLI-GUIDE.md) · [Port 6.4 scripts](docs/API-WORKFLOWS.md) |
| Build and test a change | [Contributor instructions](AGENTS.md) · [Architecture and standards](docs/v7/STANDARDS.md) |

**Upgrading from 6.4?** [Follow the migration guide](docs/MIGRATION.md) to preview tasks, check what stays in the archive and rehearse rollback. Keep the earlier installation and a verified backup. Version 7 uses separate storage and cannot open a 6.4 database. Use the [6.4 documentation](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs) for existing installations, including [API versions](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/README.md#-api-versioning) and the [MCP server](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/README.md#-mcp-server).

## Get help

[Ask a support question in GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Include your version, platform, workspace type and steps to reproduce. Remove personal data, private hostnames and credentials. [Report security issues privately](SECURITY.md).

Built by [Digital Meld](https://digitalmeld.io) · [License](LICENSE)
