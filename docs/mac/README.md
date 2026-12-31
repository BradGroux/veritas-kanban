# VERITAS for Mac support

For help with version 7, ask a question in [GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Include your macOS version, the app version and what happened. Leave out passwords, recovery keys, team addresses and private work.

## Where did my tasks go?

Press Command-1 to open Personal Board. The Mac app, each browser profile and each team server store work separately. If you used Veritas Kanban 6.4, reopen that app to find your earlier board. Installing version 7 leaves the earlier data in place.

## How do I use AI agents on my Mac?

Press Command-1 for Personal Board. Open a task and choose **More → Run → Ask AI in Chat**, or press Shift-Command-J. Choose a provider and an optional Library skill. Edit the message and press Send.

If Run is missing, open **Settings → Find settings → General**. Under Product mode, choose **Agent ready**.

Choose **On this Mac** on a supported Mac running macOS 26 or later with Apple Intelligence enabled and its model downloaded. To use your ChatGPT plan, sign in with ChatGPT through Codex, install the coding action described below and select **ChatGPT via Codex**. To use **OpenAI**, add your API key in **Settings → Personal → OpenAI**. Expand the preview in chat to see which messages and board details will be sent. You can approve one message or allow follow-ups until you close the chat or change context. None of these options needs a VERITAS server.

For a read-only task review with **Pi**, follow the [local setup instructions](https://github.com/BradGroux/veritas-kanban/blob/main/docs/v7/PROVIDERS.md#enable-local-reviews) and install the separate Pi review action for Mac. Choose **Settings → Personal → Check Pi** each time you launch VERITAS. Then choose Pi in task chat. To have Pi edit code, choose **Pi (ChatGPT)** under Assign coding work instead.

## Coding agents

For the Node-based coding action, install the Xcode Command Line Tools for Git, Node.js 24 or newer with npm, and your coding client. Sign in to the client. Review the optional user action and run **bash mac/runner/install.sh** from the matching source checkout. The app does not install this action for you.

On Personal Board, open a task and choose **More → Run → Assign coding work**. Choose an agent and a test command. To check the folder and tools without starting a run, choose **Check setup** in Run. To assign the task, choose **Choose repository…** instead. In either case, select a clean Git folder and click **Check setup** in the folder picker. The setup check does not verify your login or remaining usage.

Review the repository, commit, test command and task instructions in Run. Choose **Assign and run** to start. If you cancel or leave Run before approval, the agent never receives the task. If you stop a run after approval, check Results and the agent’s history before trying again. Once the agent starts, you can switch tasks. Open **Results → Source files** for the patch and test log.

The picker includes Claude Code, Pi (ChatGPT), Codex CLI, SDK and app-server, GitHub Copilot, Grok Build, Hermes, OpenClaw, Buzz Desktop (Goose with Codex), Buzz Agent CLI and custom ACP. Check [provider setup and verification by build](https://github.com/BradGroux/veritas-kanban/blob/main/docs/v7/PROVIDERS.md) before choosing a client.

## How do I use an existing local server?

Press Command-2 and enter the VERITAS port, usually 7030. Sign in as owner for configured providers and queue controls under Settings → Automation. Personal Board stays separate.

## How do I join a team?

1. Ask your team operator for your account and the private server hostname. Connect this Mac to the team’s Tailscale network.
2. Choose **File → Connect to Team** or press Shift-Command-K. Enter only the hostname your operator supplied, such as machine.example.ts.net. Leave out the protocol, port and path.
3. Check the address in the new window before signing in. If the connection fails, check that Tailscale is connected and ask the operator to verify HTTPS and the team server.

## How do I sign out?

In the team window, go to **Settings → Access** and sign out. Closing the window can leave your session active. For a lost account or a server restore, contact your workspace operator.

## How do I upgrade from 6.4?

Leave the earlier app and database intact. Read the [migration runbook](https://github.com/BradGroux/veritas-kanban/blob/main/docs/MIGRATION.md). Export from the earlier installation, verify the copy, preview the conversion in a separate board and review exceptions before importing. Compare records before switching.

## Move a personal board to another device

On your personal board, open **Settings → Personal → Backups**. You can also open **Settings → System**. Choose **Download personal backup**. Keep the file private. It’s unencrypted and can include a task draft even if you never chose Create task. Finish saving other edits before you download.

If your tasks have linked recordings, the backup includes the videos and their guides in one .vkbackup file. Otherwise you get a JSON file. A separate **Recording backup** covers visible task recordings on the same board. Use the personal backup to move to another Mac.

Under **Check a backup**, select the file. Compare the counts with the original board. On the new device, check the same file in a fresh Personal Board before making any changes. Choose **Restore on this fresh board** to replace the starter board. Reopen it offline and compare history and files. Check that linked videos play and their guides open before retiring the original.

## How do I clear a personal board?

Open Personal Board and back up your work first. If you saved an OpenAI key in Keychain, erasing the board leaves it there. To remove it, choose **Workspace → Disconnect OpenAI**. Then choose **Workspace → Erase Personal Board** and review the confirmation. This permanently clears the personal board and its local recordings. If the app cannot confirm removal, reopen the board to check. Team workspaces, browser boards, exported files and backups stay intact.

[Privacy policy](PRIVACY.md)

The [release plan](../v7/rust/README.md) preserves offline Mac work. The coding action is version-specific. Check the requirements for your installed action before removing any tools.

[Personal backup and restore](../../standalone/README.md#recover-a-personal-board)

```mermaid
flowchart LR
  A[Saved personal board] --> B[Private backup file]
  B --> C{File checks pass?}
  C -->|No| D[Keep original and retry]
  C -->|Yes| E[Preview in fresh profile]
  E --> F[Confirm restore]
  F --> G[Reload and compare history and files]
```
