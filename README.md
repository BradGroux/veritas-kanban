# VERITAS from Digital Meld

Plan a project, hand work to a teammate and keep the evidence behind each decision. A title is enough to start. Add a checklist, a due date or a reviewer when the task needs one.

**7.0 release candidate** · [Start here](docs/GETTING-STARTED.md) · [Handbook](docs/README.md) · [Watch the journeys](docs/v7/demos/README.md) · [Mac support](docs/mac/README.md)

![A completed newsletter task with its checklist and saved draft](docs/v7/demos/offline-newsletter.png)

## Choose a workspace

| Where you work | Start here | Where your work stays |
| --- | --- | --- |
| On one Mac | Open Personal Board with ⌘1 | This app’s local storage |
| In one browser | [Open a personal board](docs/GETTING-STARTED.md#manual-setup) | This browser profile and address |
| On a password-protected local server | Create the first owner on loopback | The server’s SQLite database |
| With teammates | [Join a private server](docs/TEAM-BROWSER.md) from Mac or a browser | The team server |

## Run the web app

From the repository root with Node.js 24 or newer, run the following in the standalone package.

```sh
cd standalone
npm ci
npm start
```

Open [the local app](http://127.0.0.1:7030/?personal). Press **N**, enter **Confirm the library hours**, save and mark it complete. Refresh to check your work. To build the Mac app locally, follow the [Mac build guide](mac/README.md).

## Try a real workflow

- [Run a workshop](standalone/GUIDE.md#run-a-workshop) using a backlog, subtasks and deadlines.
- [Prepare a newsletter](docs/v7/JOURNEYS.md) from an SOP and verify the reviewer’s decision.
- [Copy sample inputs](docs/v7/examples/README.md) to try an import or write a reusable skill.
- [Protect shared work](standalone/README.md#back-up-and-recover-a-used-workspace) and rehearse recovery before switching hosts.

## Coming from 6.4

Keep the earlier app and a verified backup. Version 7 starts separately. It does not convert a 6.4 database or sync personal boards. The root pnpm workspace, Electron app, CLI and MCP instructions describe the earlier stack. Use the [6.4 documentation](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs) and [6.4 checklist](docs/V6-GA-CHECKLIST.md) for that release.

[Contributor instructions](AGENTS.md) · [Security reporting](SECURITY.md) · [Privacy](docs/mac/PRIVACY.md) · [License](LICENSE)
