# VERITAS 7

**V**erifiable **E**xecution, **R**easoning, **I**ntelligence, **T**ask **A**utomation & **S**trategy

*Veritas in actis.* Truth in action.

**A personal Kanban board and a private workspace for small teams.** Plan work offline on your Mac or in a browser. On a shared project, put the brief, the finished work and the reviewer’s decision on the same task. When someone asks what changed, open the revision they reviewed.

[Migrate from 6.4](docs/MIGRATION.md) · [Install](#install-veritas) · [Homebrew](#homebrew) · [Web](#quick-start) · [Mac](#run-on-mac) · [Team setup](#invite-a-teammate) · [Demos](docs/v7/demos/README.md) · [Handbook](docs/README.md) · [Support Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a)

**What happens when two repositories both have issue #42?** Sam imports the API and web tickets, checks that a second import creates no duplicates, and sends the results to Eli for review.

![Two GitHub issues become separate tasks. A repeat import detects both duplicates. Eli reviews the checks and approves the work.](docs/v7/demos/github-review.gif)

[Watch the captioned demo](docs/v7/demos/github-review.mp4) · [Try it with the same GitHub export](docs/v7/demos/README.md#review-a-github-import)

## Install VERITAS

**Today you can [run the web app](#quick-start) or [build the Mac app](#run-on-mac) from source.** The [latest published release](https://github.com/BradGroux/veritas-kanban/releases/latest) is 6.4.0. The packaged 7.0 options below apply once the corresponding downloads are live.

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

Choose **File → Personal Board** for offline work or **File → Connect to Team** for a private server. Check **About VERITAS** for version 7.0.0. For later updates, quit the app and run `brew update` followed by `brew upgrade --cask bradgroux/tap/veritas`.

**For 6.4** on Apple silicon, the existing [Veritas Kanban cask](https://github.com/BradGroux/homebrew-tap/blob/main/Casks/veritas-kanban.rb) uses a different name. Keep it if you need your previous workspace.

```sh
brew install --cask bradgroux/tap/veritas-kanban
open -a "Veritas Kanban"
```

### GitHub download or Mac App Store

Choose one installation method for VERITAS 7 on each Mac. Both Intel and Apple silicon Macs require macOS 14 or newer.

- **GitHub** — Open [Releases](https://github.com/BradGroux/veritas-kanban/releases), select **v7.0.0** and download `VERITAS-7.0.0-mac.zip` from Assets. Expand the ZIP, drag `VERITAS.app` into Applications and open it from Finder.
- **Mac App Store** — Search for **VERITAS by Digital Meld**, confirm the publisher and version, then install and open the app. Use the App Store for updates.

### Docker Compose

For a local server with persistent storage, follow the [container installation and recovery guide](docs/v7/CONTAINERS.md). Existing 6.4 installations need a separate volume and a reviewed export.

## Quick start

With Git, Node.js 24 or newer and npm installed, run these commands in a terminal.

```sh
git clone https://github.com/BradGroux/veritas-kanban.git
cd veritas-kanban
cd standalone
npm ci
npm start
```

1. Leave the server running and open [Personal board](http://127.0.0.1:7030/?personal). You can start without an account.
2. Press **N** or click **New task**. Type **Confirm the library hours** and save. A title is enough.
3. Open the task, add a due date and save. Find it in **Calendar**. Once you’ve checked the hours, mark it complete.
4. Refresh and search for the title to check the result. Bookmark this exact address. **Settings → Access** shows when you can reopen it offline.

![Creating and completing a task from the keyboard](docs/v7/demos/first-task.gif)

**Keep your board safe.** [Download and rehearse a personal backup](standalone/README.md#recover-a-personal-board) before changing devices. Browser data belongs to this profile and address. Changing the port or switching to localhost can make the board look empty. Clearing site data can erase it. [Troubleshoot a missing board](docs/TROUBLESHOOTING.md).

### Run on Mac

Open **File → Personal Board** (⌘1) to work offline. The Mac app keeps its own copy of the web client and starts without a local server. To build from source, start in the repository root on macOS 14 or later with Swift 6 and Node.js 24 or newer.

```sh
(cd standalone && npm ci --ignore-scripts)
cd mac
npm ci --ignore-scripts
./script/build_and_run.sh
```

[Mac build and verification](mac/README.md) · [Mac help](docs/mac/README.md) · [Privacy](docs/mac/PRIVACY.md)

### Choose where your work lives

| I want to… | Open | Where tasks live |
| --- | --- | --- |
| Work offline in a browser | [Personal board](http://127.0.0.1:7030/?personal) | This browser’s IndexedDB |
| Work offline on Mac | **File → Personal Board** | The Mac app’s local storage |
| Require a password on one computer | [Local workspace](http://127.0.0.1:7030/) and create the owner | Local server database |
| Share work across devices | The team’s private HTTPS address | Team server database |

Personal boards stay separate. To see the same task on a phone and a Mac, sign in to the same team workspace on both.

## Plan a project

Start a **Community library** project. Put tentative ideas in **Backlog** and move **Publish Saturday hours** to **Board** when the date is confirmed. Add **Check the events desk closing time** as a subtask if someone else owns that check. Use **Depends on** when a separate task must finish first.

Already tracking work elsewhere? Download a [Jira CSV](docs/v7/examples/jira.csv), [Linear CSV](docs/v7/examples/linear.csv) or [GitHub JSON](docs/v7/examples/github.json). In **Projects → Import issues**, select the project and source, preview the two rows and apply. Preview the same file again to see duplicates skipped. This is a one-time import.

<details>
<summary>Watch a task being added on a phone</summary>

<img src="docs/v7/demos/phone.gif" width="280" alt="Opening New task on a narrow screen and saving Reserve the workshop room">

</details>

## Turn a checklist into a repeatable procedure

1. Open **Library → SOPs → Send the newsletter → Start SOP**. Give the task a date and a title.
2. Replace the checklist with three checks. Confirm branch hours, verify the events desk hours and save the draft.
3. In **Results**, write “Central is open Saturday from 10 am to 4 pm. The events desk closes at 3 pm.” Compare both times with the [sample schedule](docs/v7/examples/README.md).
4. Tick each check, complete the task and refresh. The draft stays with the task. Sending the newsletter is a separate step.

![Starting the newsletter procedure, saving the draft and reopening it offline](docs/v7/demos/offline-newsletter.gif)

For a shorter starting point, choose **Library → Tasks → Use template**. For instructions that need a version history, publish an SOP. [Watch an earlier task keep its original instructions](docs/v7/demos/version-history.mp4).

## Invite a teammate

On a [dedicated team server](docs/TEAM-BROWSER.md), an owner or admin opens **Settings → People → New invitation**. Reserve a username, choose the role and share the address and single-use code privately. The code expires in 24 hours.

Connect to the team’s Tailscale network. In a browser, open the private HTTPS address. On Mac, press **⇧⌘K** and enter just the hostname. Choose **Join workspace**, set a password and store the recovery key offline. Sign in and check the workspace name before adding work.

### Review the actual draft

```mermaid
flowchart LR
  A[Save draft and finish checks] --> B[Request review]
  B --> C{Reviewer checks this revision}
  C -->|Request changes| D[Save corrected draft]
  D --> B
  C -->|Approve| E[Record decision and reason]
```

Assign Eli as reviewer before saving a new newsletter task. Submit the draft. Eli opens **My work**, compares the two closing times and records a reason. If the hours are wrong, save a correction and request review again. Expand both decisions in **History** to see which draft Eli checked each time.

[Watch the change request](docs/v7/demos/request-changes.mp4) · [Resubmit](docs/v7/demos/resubmit.mp4) · [Approve the fix](docs/v7/demos/accept-revision.mp4) · [Compare revisions](docs/v7/demos/decisions.mp4)

![The original review and the decision on the revised work in task history](docs/v7/demos/review-history.png)

**Editing together?** Independent changes can merge automatically. For competing edits, open **Review changes**, check each field marked **Changed by both** and apply only the edits you want. **Draft saved** means a local recovery copy exists. Wait for **Saved** before signing out. [Resolve a conflict](standalone/GUIDE.md#review-shared-changes).

## Write a reusable agent skill

Open **Library → Skills → New skill → Start with an example**. Describe when the skill applies, give it a procedure and add a test. Try the [library hours skill](docs/v7/examples/SKILL.md) with a wrong closing time and then a missing schedule. In the second case, the agent should ask for the source.

![Opening the New skill menu, saving the example and inspecting the skill](docs/v7/demos/skills.gif)

Select **Read skill → Download SKILL.md**. Share linked references separately. A skill supplies instructions. An action describes an operation and its limits. Adding either to the Library grants no service access.

[Skill authoring guide](standalone/docs/agent-skills.md) · [Example AGENTS.md](docs/v7/examples/AGENTS.md) · [Library examples](docs/v7/examples/README.md)

## Operate and extend VERITAS

| Goal | Guide |
| --- | --- |
| Find a task, recover a draft or use the keyboard | [Everyday workflows](standalone/GUIDE.md) · [Shortcuts](standalone/README.md#keyboard-controls) |
| Investigate a shared change | [Audit log](standalone/README.md#workspace-audit-log) · [History](standalone/README.md#task-history) |
| Protect a server | [Backup and restore](standalone/README.md#back-up-and-recover-a-used-workspace) · [Capacity](standalone/CAPACITY.md) |
| Automate a shared workspace | [HTTP API](docs/API-REFERENCE.md) · [vk CLI](docs/CLI-GUIDE.md) · [Port 6.4 scripts](docs/API-WORKFLOWS.md) |
| Build and test a change | [Contributor instructions](AGENTS.md) · [Architecture and standards](docs/v7/STANDARDS.md) |

**Upgrading from 6.4?** [Follow the migration guide](docs/MIGRATION.md) to preview tasks, check what stays in the archive and rehearse rollback. Keep the earlier installation and a verified backup. Version 7 uses separate storage and cannot open a 6.4 database. Use the [6.4 documentation](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs) for existing installations.

## Get help

[Ask a support question in GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Include your version, platform, workspace type and steps to reproduce. Remove personal data, private hostnames and credentials. [Report security issues privately](SECURITY.md).

Built by [Digital Meld](https://digitalmeld.io) · [License](LICENSE)
