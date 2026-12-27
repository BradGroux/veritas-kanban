# Veritas Kanban v6 Visual Tour

This archive shows Veritas Kanban 6.4.0. For VERITAS 7, see the [current demos](v7/demos/README.md).

The [capture record](assets/v6.4.0/README.md) identifies the Apple silicon build at `ed0ee6f2` and reports the results of 144 native UI checks, six fault probes and three large-board checks. See the [6.4 release notes](releases/v6.4.0.md) and [6.2 comparison](releases/v6.2.0-comparison.md).

## Board and task workspace

The board has five tasks across four columns. The recording opens “Prepare the release candidate” in Plan, switches to Overview and returns to the board. Three of eight readiness checks pass, which the card rounds to 38%.

![6.4.0 board overview with release-safe tasks](assets/v6.4.0/board-overview.png)

![6.4.0 progressive task workspace](assets/v6.4.0/task-workspace.png)

![6.4.0 board-to-task interaction](assets/v6.4.0/board-to-workspace.gif)

## Grouped Settings And Command Palette

General shows the Board Only preset. Export Settings, Import Settings and Reset All sit below the scrolling navigation. The command palette opens with New Task selected and lists 19 ready commands and 11 unavailable ones.

![6.4.0 grouped Settings navigation](assets/v6.4.0/settings-navigation.png)

![6.4.0 Command+K palette](assets/v6.4.0/command-palette.png)

## Provider status

Settings → Agents lists 14 entries. In this test workspace, VERITAS could not find the Claude Code executable. GitHub Copilot was installed and disabled. These labels describe the capture environment. See [provider support in VERITAS 7](v7/PROVIDERS.md) for current setup instructions.

![6.4.0 Agents showing Claude Code as Degraded and GitHub Copilot as Detected](assets/v6.4.0/agent-providers.png)

## Notifications and Buzz

Local Squad Chat is working. The webhook, broad notifications, failure alerts and inbound replies are disabled. The Buzz Connection section starts at the bottom of the screenshot. The image gives no delivery result for Buzz.

![6.4.0 communication health and the start of Buzz Connection](assets/v6.4.0/notification-adapters.png)

## Approval and run evidence

The [Run view](assets/v6.4.0/task-expanded-run.png) asks for a worktree. [Results](assets/v6.4.0/task-expanded-results.png) has no work products. [History](assets/v6.4.0/task-expanded-history.png) shows two derived events and no recorded final result. This example ends before execution or approval.

The [original tour at the 6.4.0 tag](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/V6-VISUAL-TOUR.md) lists the provider, relay and approval requirements separately.

## Chat, maintenance and mobile

| Surface            | Archived 6.4.0 capture                                             |
| ------------------ | ----------------------------------------------------------------- |
| Board Chat         | ![Board Chat in Ask mode](assets/v6.4.0/workbench-panel.png)                   |
| Squad Chat         | ![Empty Squad Chat](assets/v6.4.0/squad-chat.png)                       |
| Maintenance        | ![Maintenance](assets/v6.4.0/maintenance-center.png)              |
| Mobile board       | ![Mobile board](assets/v6.4.0/mobile-board.png)                   |
| Mobile task        | ![Mobile task workspace](assets/v6.4.0/mobile-task-workspace.png) |
| Mobile Settings    | ![Mobile Settings](assets/v6.4.0/mobile-settings.png)             |
| Mobile guided tour | ![Mobile flow](assets/v6.4.0/mobile-flow.gif)                     |

## Capture rules for 6.4 only

These commands require the [6.4 source tree](https://github.com/BradGroux/veritas-kanban/tree/ed0ee6f293d4de5641cdc4d3b8dae7e04e0881c5/scripts/docs-media).

Follow the [documentation media contract](design/DOCUMENTATION-MEDIA-CONTRACT.md).
Run `pnpm docs:capture-media <candidate.app> <new-external-directory>` from a
clean candidate checkout on macOS. The output directory must not already exist.
The runner launches the actual packaged application in an isolated profile,
captures the mobile browser separately, and records real interactions at 8 fps.
It requires `ffmpeg` and the pinned Playwright Chromium installation.

The original capture files and manifest remain outside the repository. After
visual inspection and complete GIF/MP4 playback, copy the exact bytes to the
versioned media paths and commit only documentation/media changes. Run
`pnpm docs:verify-media <capture/evidence.json> <candidate.app> <capture/publication.json>`
from that clean documentation commit. This verifies original, committed and
working-copy hashes without recapturing or relabeling an older build.

Before publication, retain only verified screenshots captured from an isolated
runtime without private data. If a state cannot be safely produced, retain the
text contract and record the missing visual evidence in the release packet
rather than fabricating a screenshot.

Capture desktop dark/light and compact widths where the state materially
changes. Verify keyboard focus, labels, contrast, and recoverable error copy.
Never capture credentials, private provider conversations, relay events,
tokens, local user paths, or unrestricted diagnostics.
