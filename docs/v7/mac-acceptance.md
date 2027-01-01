# Mac acceptance crosswalk

For the [Rust release plan](rust/README.md), repeat both channel checks with the embedded core, including offline startup without a Node server and matching external action versions.

The 7.0 runner uses the signed SwiftUI app and its bundled WebKit exercises. For the [6.4 Electron runner](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/scripts/native-ui/run.mjs), use a separate checkout of that tag. The older scripts depend on the removed Electron app and server. Scenario IDs preserve the old inventory. The table explains the behavior each ID checks in the redesign.

## Migration notice on a normal launch

With 6.4 installed and reminders enabled, launch the extracted Developer ID app and the installed TestFlight app separately from Finder. Use a test account. The isolated release rehearsal skips legacy installation detection, so it cannot verify this screen.

1. At the minimum window size and at normal size, inspect the **personal window** in light and dark appearance. Confirm the backup instructions, guide link and both buttons are readable in the same window as the board. Reject a blank surface even if accessibility reports all controls.
2. Open Projects while the notice is visible. Check that **Migrate from 6.4** is available. Close the menu without starting an import. Verify the guide opens the migration instructions.
3. Choose **Later**. The board must stay open and usable. Quit and reopen the app to see the notice again. On a disposable account, choose **Don’t remind me** and verify the preference survives a restart.
4. Check a local server and a team window. Neither should show this notice. A Mac without a registered earlier app should open the personal board directly.

## Personal Board chat

Run the [isolated key and Settings checks](../../mac/README.md) from the matching source revision for both Developer ID and installed TestFlight. The script drives the Mac inspector controls on a disposable board. It cancels the send and checks the backup, session key after reload and Keychain state after relaunch.

Create a fictional skill with different phrases in Instructions, Examples and Test cases. Select it in chat. Confirm that only the instruction phrase appears in the send preview and that the downloaded SKILL.md contains all three phrases.

Record live delivery separately for each signed build. Use a fictional task and an authorized test account. Compare the composer preview with the message review in the inspector. Cancel once, then send and confirm one reply. Opt in to follow-ups. Check that a follow-up in that chat uses the existing approval and that changing the task, skill or conversation asks again. Disconnect and reopen the app. A new draft should request setup and stay editable. Keep secrets and private prompts out of the evidence.

### ChatGPT via Codex

Run the [signed app check](PROVIDERS.md#verify-a-signed-build-without-replacing-your-coding-action) with `--chatgpt` in place of the client ID on each distribution. Verify the first reply includes the task title and the second includes its eight-character code. After the script closes and reopens the chat, cancel the next request and check for a cancellation notice. The user’s request stays in the chat. Verify there is no third assistant reply and the task is unchanged. Record API key tests separately.

### Live OpenAI check

Use a matching build that includes `Contents/Resources/LiveCloud.js`. Run this separately for each distribution on an authorized test Mac. It resets the disposable rehearsal profile. Two requests use API credit.

```sh
"$app/Contents/MacOS/VeritasMac" --rehearse-release --live-cloud
```

1. Enter the test key in the key setup inspector. Keychain saving is disabled for this session.
2. Verify that the preview contains a fictional launch rehearsal task. Allow follow-ups and approve the title request. Expect a second reply containing the complete eight-character identifier from the title.
3. The script closes and reopens that conversation. Cancel the request that says “Cancel this verification request.” If the app prompts earlier or shows unexpected data, cancel and investigate.
4. Require the terminal to confirm two saved replies, an unchanged task, cancellation and disconnect. Record the build and distribution with the result. The script does not test changes to skills or tasks during a conversation. Check those separately.

## Coding assignments

Use the [live provider matrix and test commands](PROVIDERS.md) for both distributions. Read the saved task after each run and check the base revision, patch and test output. Cancel a second run, then edit a task while another run is active and verify that the newer task survives. Keep client-only tests and signing checks separate from completed assignments.

## Reproduce the evidence

On a Mac with Node 24+, Chrome, ffmpeg, both app dependency sets installed and room for a 1700 × 760 content area, start from the clean release commit. Keep the desktop available for menus and workspace controls. Use a fresh output path outside this repository.

```sh
node scripts/native-ui/webkit-run.mjs "$app" "$out"
node scripts/validate-release.mjs --version 7.0.0 --native-app "$app" \
  --direct-zip "$zip" --store-pkg "$pkg" \
  --native-evidence "$out/native.json" --media-evidence "$out/media.json"
```

This command reports pending checks until the owner signs off. For final verification, add `--acceptance-comment` followed by the numeric ID of the owner’s comment on #1950 for this revision and both packages.

Use the verified direct app for `$app`. The validator compares the ZIP with that app and checks the Store package separately. Repeat capture after any commit or build change and within 24 hours of validation. The runner clears only its dedicated rehearsal profile and uses temporary loopback workspaces for team checks. Each mode starts a separate process to reopen the test board.

Review the PNG files and the pagination MP4 and GIF. The two demos are timed sequences of native snapshots. Existing documentation movies show web journeys. The manifest binds their checked-in bytes to the run and ffmpeg checks decoding. It cannot prove the content of an earlier web recording matches every current screen.

## Reading the captures

Each PNG shows the end of a scenario. Check the steps in [the rehearsal](../../mac/script/rehearsal.js) alongside the images. For example, `command-palette` ends in Reports, `search` ends on the matching task and `confirmation` shows the board after cancellation. Backlog and Archive both end on the board with the task restored. A screenshot alone cannot establish the preceding actions.

The Decisions report uses recorded test events. Compare the totals and labels here. Use a separate reviewer session to verify that a real approval is attached to the correct revision. Both `route-evidence` and `route-scoring` show Results. The second check verifies that a different task’s review note stays out of the selected task.

## Scenario inventory

| Existing scenario | Verified behavior required for each interaction |
| --- | --- |
| board | Project board · Change the status in task properties, then reopen the task and verify its status |
| left-rail | Sidebar · Collapse and check the width |
| right-rail | Task properties · Expand the sidebar, open a project, change a task’s priority and confirm persistence |
| board-chat | Board Chat · Send from a team member. Verify receipt through the viewer API in route-policies |
| squad-chat | Squad Chat · Open the personal activity feed and check that the unsent private draft stays out |
| task-chat | Task chat · Open two tasks and verify unsent drafts stay scoped |
| route-activity | Task History · Edit a field and inspect the new entry |
| route-backlog | Project Backlog · Move an item to the board |
| route-archive | Project Archive · Restore a task and confirm it returns once |
| route-templates | Library Tasks · Use a template without changing its source |
| route-workflows | Library SOPs · Start a pricing review. Compare check order with the procedure manually |
| route-operations | Reports Overview · Validate blocker counts for one project |
| route-evidence | Task Results · Save and inspect a result on the selected task |
| route-time | Reports Time · Record a stopped interval and verify the total |
| route-drift | Reports Trends · Change the reporting period and inspect dated completions manually. No behavioral analysis claim |
| route-decisions | Reports Decisions · Expect two events, one approval and one request for changes. Check real decisions separately |
| route-scoring | Task Results · Check that the other task’s review note stays out. Compare outcomes and evidence manually. No automated score claim |
| route-policies | Settings Automation · Check viewer denial for reading and pausing agent controls |
| settings-general | Settings Personal · Change appearance and restore it |
| settings-tasks | Settings Task types · Create and edit a task type |
| settings-notifications | Inbox · Mark a test alert read and verify the count. Check unread preferences separately |
| settings-scheduler | Scheduling · Create a recurring task and check that its next occurrence is in the future |
| settings-security | Settings Access · Inspect a session. Verify sign-out separately after capture |
| settings-maintenance | Find settings → Backups & maintenance · Check backup status as a team operator |
| create-task | New task · Save a title only and verify the board |
| create-template | Library · Create a checklist template and find it by name |
| edit-template | Library · Edit the saved template and verify the revision |
| search | Search · Find and open a matching task |
| command-palette | Command-K · Navigate to a named destination without a mouse |
| task-drawer | Task drawer · Open from a board. Check focus after returning manually |
| task-expanded | Task detail · Inspect sections and check expansion where supported |
| preview | Library · Review the generated SKILL.md before download |
| confirmation | Erase Personal Board · Cancel and verify that the disposable task remains |
| header-controls | Native menus · Open New Task with Command-N and cancel |
| responsive-collapse | Responsive sidebar · Check keyboard navigation manually at minimum width |
| relaunch | Quit and reopen · Recover a saved personal task without a server |

## Required display modes

- light-normal · 1700 × 760
- light-minimum · 1180 × 760
- dark-normal · 1700 × 760
- dark-minimum · 1180 × 760

## Renderer checks that must detect injected failures

- shell-blank · shell does not fill viewport
- clipped-modal · clipped review page or unexpected modal
- heading-offset · inconsistent primary heading/Back geometry
- context-invalid-header · context-invalid board rail control
- overlay-padding · uneven review page padding
- dead-header · dead header control

## Separate release checks outside the matrix

- Inspect both offline Help windows and their links.
- Validate a private team hostname, reject an invalid address and verify team identity at sign-in.
- Inspect a skill example, reference links and edits to an action used by an SOP.
- Cancel navigation from a dirty form. Verify recovery and save feedback.
- Resolve concurrent edits from two sessions with stale decisions and confirm history.
- Check the personal reset on a disposable board while the team session remains usable.
- Verify an installed 6.4 board remains separate from both delivery channels.

## Freeze the candidate

Keep the source commit unchanged after signing. Record the full output of `git rev-parse HEAD` and `shasum -a 256 "$zip" "$pkg"`. Check the Dock and app switcher during a normal launch and a direct executable launch. Confirm the installed TestFlight build and receipt before testing the Store channel.

Capture the ten Store screens in a disposable workspace on a Retina display. Keep the window visible. Review all ten PNGs at 2880 × 1800 for readable content, correct icons and the intended view. Keep the generated `gallery.json` alongside the images. It records the board theme and the native window appearance separately. A light board can have a dark title bar.

Check the title bar controls on a Mac using Light appearance and again using Dark appearance. Confirm the visible title bar matches the recorded native appearance and that the icons reach at least 3:1 contrast against it. If either appearance is missing, leave that check open. A WebKit snapshot covers only the page.

```sh
node mac/script/capture-gallery.mjs direct "$app" "$out/gallery"
node mac/script/capture-gallery.mjs testflight /Applications/VERITAS.app "$out/beta-gallery"
```

For each of lines 13–15 in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950), record the results, commit and both hashes in a repository owner comment on that issue. Check each box only after reviewing its evidence. Keep credentials and personal data out of the record. A single report can cover several lines.

Once all three pass, the owner adds a separate seven-line comment using this format. Replace the placeholders with lowercase hashes and the full GitHub comment links.

```text
VERITAS 7.0 final verification
Commit <40-digit commit>
ZIP <64-digit SHA-256>
PKG <64-digit SHA-256>
13 Verified <milestone report URL>
14 Verified <test report URL>
15 Verified <distribution report URL>
```

Append `--acceptance-comment "$id"` to the full validator command above, using the numeric ID of the seven-line comment. The validator reads the live checklist and linked reports through the authenticated GitHub CLI. A new commit or either package changing requires fresh evidence. The post-publication check stays open until distribution is complete.
