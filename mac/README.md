# VERITAS for Mac

The [Rust release plan](../docs/v7/rust/README.md) keeps SwiftUI and WebKit. The build embeds the shared Rust Personal Board rules in the Mac executable.

This SwiftPM project builds a SwiftUI window and menu system around WebKit. The personal workspace is bundled from the redesigned web client and runs offline. Personal Board can use Apple’s on-device model or contact OpenAI directly. The app starts no Node server or Electron runtime. The app uses its own sandbox and identifier, io.digitalmeld.veritas.mac. It does not open a 6.4 workspace or import browser data.

## Build and check

Use macOS 14 or newer, Swift 6, the [pinned Rust compiler](../rust-toolchain.toml) with the matching macOS standard library target, Node 24 or newer and the npm lockfiles. Node assembles the web assets at build time. Both release architectures need their Rust standard library targets, `aarch64-apple-darwin` and `x86_64-apple-darwin`. Run these commands from `mac/` in the repository.

```sh
(cd ../standalone && npm ci --ignore-scripts)
npm ci --ignore-scripts
./script/build_and_run.sh --verify
./script/build_and_run.sh --verify-task-link
./script/build_and_run.sh --verify-projects
dist/VERITAS.app/Contents/MacOS/VeritasMac --verify --verify-navigation
./script/build_and_run.sh
```

`node --test standalone/test/mac-page.test.js` checks the assembled page in Chrome without building the app. Run it after any change to the shared web client.

For a signed build, run `node script/verify-projects.mjs direct /path/to/VERITAS.app "$(git rev-parse HEAD)" --all-project-links` from the matching checkout. Use `testflight` for the receipt-backed app. This resets only the isolated rehearsal profile. The fourth launch checks all 855 combinations of preset, mode and optional tab through the app’s URL resolver. Run the separate macOS delivery check above as well.

Run `node script/verify-team.mjs direct /path/to/VERITAS.app "$(git rev-parse HEAD)"` for the signed team rehearsal. The script starts a temporary loopback server and two nonpersistent Mac sessions. It checks loading, 500 cards, keyboard feedback, a read-only account, empty projects and task chat. It interrupts the server, confirms a single delivery after retry, archives the task and revokes membership. It removes the test workspace on exit.

Repeat with `--interrupt-signout` appended to the command. The disposable server drops requests for the sign-in page for 800 ms after it revokes access. Once the previous workspace has cleared, the Mac app retries the workspace address once after one second. It never resends task changes or chat. If the server stays offline, choose Try again when it returns.

Verification runs a disposable WebKit session on a personal board, then starts a separate disposable server on loopback. It signs in with a test account, waits for the live connection and saves and reloads a task. The test signs in through WebKit and verifies that one task message produces exactly one request to a disposable provider and displays the reply. The default build is ad hoc signed for development. Never distribute this debug build.

The navigation check exercises the native URL handler with five workspace modes, each alone and with all 18 historical tabs, under nine saved presets. It uses a disposable personal board. The separate task-link check verifies delivery through macOS.

The project check launches a temporary debug app four times. It clears the dedicated rehearsal store, saves different project views and checks both Last project and Home on restart. On the fourth launch it follows a fixed 6.4 task link from Home to Results through the native resolver. The separate macOS delivery check still applies. Run it separately from other rehearsals. It leaves the regular app and personal data alone. For signed builds, run these commands from `mac` with the application paths and full candidate commit. Each run checks the signature, sandbox, channel and exact source before opening the isolated board. TestFlight also requires a receipt. Run these checks separately from the distribution continuity test because each starts with a fresh rehearsal board.

```sh
node script/verify-projects.mjs direct "$DIRECT_APP" "$REVISION"
node script/verify-projects.mjs testflight "$STORE_APP" "$REVISION"
```

## Embedded Personal Board rules

The bundled Personal Board uses the same version 1 rule messages as the offline browser. The Mac build links Rust into `VeritasMac` for both architectures. Swift registers the bridge only for the top frame of the bundled Personal Board. Swift rejects requests larger than 8 MiB and cancels pending replies on navigation or erase. Rust borrows the input during the call and owns its response until Swift copies and releases it.

The bridge checks task links and transfers settings before the existing IndexedDB transaction. The transaction owns revision checks, write receipts and board persistence. This keeps saved Personal Boards, drafts and preferences available across an upgrade and preserves the older board's rollback path. Team windows use their existing server path. The separate Swift consent handlers still control Keychain, model requests and user-installed coding actions.

We chose a static library for the Mac after considering the browser WebAssembly binding and a local server process. Linking Rust into the app keeps the existing offline WebKit content policy. The versioned JSON boundary lets both clients use the same rules. Keeping IndexedDB as the data owner avoids moving the Personal Board across an upgrade.

The debug `--verify` walkthrough checks that a Personal Board task save reaches Rust, checks the version and error replies, and reloads the saved task. The isolated team check verifies that the team WebView has no Personal Board bridge. Signed Developer ID and TestFlight launches, update continuity between installed channels, and live provider qualification require separate evidence.

Run `./script/build_and_run.sh --build` and then `node script/verify-rust-personal.mjs` for the local channel fixture. It copies the development app, verifies the linked executable in both copies, and opens an isolated Personal Board under each channel flag.

Run `node --test script/test-library-bundle.mjs` from `mac` with Playwright WebKit installed for the standalone tests. It opens all six Library editors in the assembled offline page, checks keyboard focus and reuses a saved template after reload. Check the same paths in both installed distributions during release review.

## Open a task link from 6.4

Open the board that contains the imported task. Choose **File → Open Task Link** and paste the original link, such as `veritas://task/task_issue_1?tab=work-products`. Confirm the workspace and click **Open**. Use the menu if macOS sends clicked links to your earlier installation.

The link identifies a task within a board. It cannot switch servers, sign you in or restore archived work. Finish pending edits first. A missing task or evidence record stays unavailable. For the section mapping and the limits on historical run data, see [task navigation](../docs/v7/JOURNEYS.md#open-a-task-from-an-earlier-link).

## Assign coding work

Follow the [provider guide](../docs/v7/PROVIDERS.md) for user action installation, credentials, task assignment, supported commands and the live verification matrix.

## Ask AI on Personal Board

Open a task and choose **More → Run → Ask AI in Chat**, or use **Workspace → Ask AI** (Shift-Command-J). Edit the draft, select a provider and optionally choose a Library skill. Send the message. Find the saved reply in the task’s chat history. Replies are text and cannot execute shell commands, change tasks or grant approval.

- **On this Mac** appears when Apple Intelligence makes its on-device model available. This requires a compatible Mac running macOS 26 or later with the model downloaded. No API key or server is needed. If a long conversation exceeds the model’s context, try a fresh task chat.
- **[ChatGPT via Codex](../docs/v7/PROVIDERS.md#chatgpt-via-codex)** uses the installed coding action and your Codex login. Check the message before sending. It does not use the API key.
- **OpenAI** connects directly to the Chat Completions API using GPT-4.1 mini. Add your API key under **Settings → Personal → OpenAI**. Leave **Save in Keychain on this Mac** off for a session key. Reloading the board keeps this key and clears follow-up approval. Erasing the board, disconnecting OpenAI or quitting clears the session key. Saving with it off also removes a previously stored key. A key saved in Keychain survives board erasure. API charges may apply.
- Choose **Board tools** for built-in summaries and SOP drafts.

If an on-device request fails, VERITAS never switches to a cloud provider on its own.

For OpenAI or ChatGPT via Codex, expand the preview above the message to check the task or project, selected skill and recent messages. The first send asks for approval. To skip repeated prompts, check **Allow follow-ups in this chat**. Closing or switching chats, switching providers or changing the shared context requires approval again. **Workspace → Disconnect OpenAI** cancels active OpenAI API requests and forgets the key, including any saved copy in Keychain. It cannot recall data already sent. Switching providers on a conversation can share earlier replies with the newly selected provider.

The optional server workspace below adds shared server state, agent profiles, queue management and budgets. Its credentials and providers stay separate from Personal Board.

### Verify on-device execution

On a compatible Mac with Apple Intelligence available, run the following from `mac/` with no server running. The debug check uses disposable WebKit storage and cancels the OpenAI confirmation before dispatch.

```sh
./script/build_and_run.sh --build
dist/VERITAS.app/Contents/MacOS/VeritasMac --verify --verify-ai
```

Check that the model returns the saved task title, the reply persists, cancellation succeeds and the personal erase check passes. Compile with the macOS 26 SDK or later to include Foundation Models.

Run `bash script/verify-keychain.sh` from `mac/` to check a remembered value across four separate debug launches. An initial reset check exercises session key and approval state. Each rehearsal uses one isolated Keychain service and a fictional marker across these launches. The app remembers it, reads and replaces it, disconnects through PersonalAgent and confirms it is gone after another launch. The script also attempts cleanup on exit. The absence check requires Keychain to report that the item is missing. A locked or inaccessible Keychain fails the check.

The script then opens Settings → Personal on a disposable board. It checks that saving in Keychain starts unchecked, opts in, cancels a replacement and verifies the original value on relaunch. It switches to a session key, compares the composer preview with the native approval text and cancels the send. It saves a key again, disconnects through Settings and checks for removal in a fresh process. After the cancelled replacement and the session-only save, the test erases the disposable board and checks that only the remembered key survives. Each Settings launch checks the personal backup, browser storage and visible page text for the fictional marker. The rehearsal exits before any provider request can start.

Run the same test on each signed app from `mac/` in its matching source checkout. Set `build` to the expected build number. The script checks the signature, revision and build before the first launch and after cleanup. TestFlight also requires a receipt.

```sh
node script/verify-keychain.mjs direct "$DIRECT_APP" "$(git rev-parse HEAD)" "$build"
node script/verify-keychain.mjs testflight "$STORE_APP" "$(git rev-parse HEAD)" "$build"
```

The walkthrough cancels before sending. Verify a live request on both signed channels separately.

### Check the setup protocol

From the repository root, run `bash mac/script/test-setup.sh`. The check builds the Rust bridge and uses temporary local actions. It rejects results from a different attempt, test command or commit and keeps failed test output available for review. It verifies the four request fields, rejects an outdated action and a mismatched provider, cancels a check and waits for the 20-second timeout. It never calls an agent.

### Check the local action pipes

From `mac/`, exercise a slow reader and a client that quits before reading a large request. This check uses temporary scripts and requires no provider account.

```sh
check=$(mktemp -d) &&
  swiftc -swift-version 6 Sources/VeritasMac/ActionPipes.swift script/verify-action-pipes.swift -o "$check/verify" &&
  "$check/verify"
```

## Connect to a local server

1. Follow the [Rust quick start](../README.md#start-the-web-app) on this Mac. Keep the temporary workspace path for restarts. For an optional [local model](../crates/veritas-api/src/task/providers/README.md#local-model-endpoint), set these variables in the server terminal **before** the quick start. Use the actual address and model ID of your trusted provider.

   ```sh
   export VERITAS_NATIVE_LOOPBACK_CHAT=1
   export VERITAS_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions
   export VERITAS_MODEL_NAME=local
   ```

   To compare the [Node reference server](../standalone/README.md#waiting-for-a-local-agent), use its own data directory and a different port. Sign out before switching servers.

2. Choose **File → Connect to Local Server** (⌘2). Use the VERITAS port, normally 7030. Verify the address and sign in as owner. The server window and a browser at the same address share saved server tasks. Sign in separately in each client.
3. Open a task, choose **Chat → Private**, select the configured provider and send a message. Check the response in Chat. Use **Settings → Automation** to manage instructions, approvals and the queue. A reply does not execute shell commands or approve work.
4. If the server stops, restart it with the same data directory and port, then choose **Try again**. Sign out under **Settings → Access** before changing which service uses a port.

| Workspace | Mac and web behavior |
| --- | --- |
| Personal | Offline client, Library and skill exports. Mac also supports direct AI chat. Each app or browser has independent storage. |
| Local server | Same served client and owner permissions, including server backups and configured agent sessions. Browser cookies and drafts remain separate from the Mac app. |
| Team | Same server roles and collaboration features. Both clients use Tailscale. Local owner agent controls are unavailable to remote sessions. |

In a server window, choose **Switch workspace → Open Mac Personal Board** to return to your offline work. You can also press ⌘1. A local server window may have its own browser board from an earlier session. Choose **Open this port’s separate browser board** to recover work saved there. Switching windows leaves the two boards separate. From the Mac Personal Board, choose **Connect to a local server** for a port on this Mac, or enter a team hostname for a private server.

The Mac app opens separate windows instead of browser tabs. It does not start the server or install a provider.

## Connect to a team

1. Connect the Mac to the team’s Tailscale network. Use the team operator’s private HTTPS hostname. See [native team setup](../docs/TEAM-BROWSER.md#set-up-one-team-server) or the [Node reference installation](../standalone/README.md#separate-team-installation).
2. Choose **File → Connect to Team** or press Shift-Command-K. Enter a hostname like `board.example.ts.net`. Check it against the address from the team owner before signing in.
3. Sign in to VERITAS in the team window. Tailscale provides the network path. Workspace membership determines access. Use **File → Personal Board** to return to your offline work.

The Mac does not configure Tailscale, publish a port, copy a personal board into the team or bypass TLS validation. Closing a window does not sign out of the server. Use the workspace sign-out control before sharing a Mac.

## Distribution

Direct distribution requires a clean release build, Developer ID signature, notarization, Gatekeeper verification and launch checks. The Mac App Store needs its own distribution profile and submission. Do not point 6.4 automatic updates at this separate app.

### Prepare independent packages

From a clean checkout in `mac/`, run `./script/build_and_run.sh --release-pair`. This builds once for Intel and Apple silicon, verifies two identical bundles and prints separate Direct and Store paths. Set `app` to the corresponding path before signing each channel. Keep the two directories separate. If either executable changes, rebuild the pair and repeat verification. Compiling the same revision in different directories can produce different Mach-O UUIDs, which fails the distribution check.

- For GitHub, export `DEVELOPER_ID` to the Developer ID Application identity. Run `./script/package.sh direct "$app"`. Send the adjacent `submission.zip` to Apple using `xcrun notarytool submit "$out/submission.zip" --keychain-profile "$APPLE_KEYCHAIN_PROFILE" --wait` with `out=$(dirname "$app")`. Require Accepted. Run `xcrun stapler staple "$app"`, `xcrun stapler validate "$app"` and `spctl -a -vv -t execute "$app"`. Create a fresh ZIP with `ditto -c -k --keepParent "$app" "$out/VERITAS-7.0.0-mac.zip"`, then extract, verify and launch that archive before recording its checksum. Never distribute submission.zip.
- For the Store, export `STORE_PROFILE` to the local Mac App Store distribution profile path and `STORE_APPLICATION` and `STORE_INSTALLER` to the matching signing identities. Run `./script/package.sh store "$app"` using full identity names. The distribution check requires the `3rd Party Mac Developer Application` identity for the app. Verify the signed VERITAS.pkg using Apple's upload validation before submission. Use manual release in App Store Connect. Supply review instructions for offline Personal Board and an accessible review workspace for any sign-in features. Never expose an existing production workspace or include customer data in review materials. Keep its profile and signing material out of the repository.

For a private rehearsal with Apple timestamps, use a fresh pair. The direct command already requests a timestamp. For the Store copy use `./script/package.sh store "$app" --timestamp`. This contacts the timestamp service and checks both architectures and the installer. Keep the ZIP and PKG local. A timestamp does not establish notarization, TestFlight installation or Store approval.

Hold both channels until the joint release gates pass and the Store build is approved for manual release.

## Privacy and support

Open Help → Privacy Policy or Help → VERITAS Support to read the bundled pages offline. The source is in [docs/mac](../docs/mac). The Workspace → Erase Personal Board command asks about your backup, requires a separate final confirmation and clears the personal WebKit origin only. Team sign-out remains a separate action in Settings → Access.

The debug verification uses a nonpersistent WebKit store, creates a temporary personal task and checks removal while a different origin retains its cookie and local storage. Never test deletion on a real workspace.

## Verify both deliveries

Build from a clean Git checkout. Release assembly uses Python 3.11 or newer and the Rust toolchain documentation to collect the project license, standard library notices and the dependency notices for both target architectures. Both channels carry the same inventory in `Contents/Resources/Notices`. The signed Info.plist records the source commit. Keep the notarized app used for the native walkthrough and the final ZIP and Store package together. For a rehearsal on the build commit run the following from the repository root.

```sh
bash mac/script/verify-distribution.sh "$app" "$zip" "$pkg" "$(git rev-parse HEAD)" 7.0.0
```

For 7.0 publication add `--direct-zip "$zip" --store-pkg "$pkg"` to the repository release validation command alongside the required native app, native evidence and media evidence. For final verification, also pass `--acceptance-comment "$id"` with the numeric ID of the [owner’s sign-off on #1950](../docs/v7/mac-acceptance.md) for the frozen commit and both package hashes. The 7.0 validator compares both packages and the native and media manifests with the current Git commit. Even a documentation-only commit changes that identity. Commit the reviewed acceptance records before building the final packages. If the commit changes, rebuild both packages, capture fresh evidence and repeat the installed-channel checks. Keep the final verification logs and checksums on the release issue so recording those results leaves the signed revision unchanged. Preserve both printed checksums. Apple upload validation, review and public download checks are separate.

### Check demo files on Mac

From the Mac source directory, run the WebKit test with scripted file selections.

```sh
cat Sources/VeritasMac/WorkspaceFiles.swift Tests/WorkspaceFilesTests.swift | swift -swift-version 6 -
```

To test a second volume, set `VERITAS_TEST_VOLUME` to its writable mount path and repeat the command. The test creates and removes its own folder.

On each signed build, use a disposable board and folder. Save a video and its companion text in quick succession. Finish or cancel each file choice before the next appears. Replace an existing copy and check the new contents. If another app changes the file during the download, check the original before trying again with a different name.

Select the video and Studio’s `guide.json` together when attaching a recording. Check playback and chapter times. The text prepared for a GitHub update cannot replace the guide. Export and restore a `.vkclips` backup, then repeat the checks on another volume.

### Check the staged Homebrew cask

Use the verified GitHub ZIP from the frozen checkout. Set `tap` to the local tap directory and `zip` to the final ZIP path. Run this in Bash from the frozen checkout on Mac. It checks the expected 7.0 cask format without installing or running the cask.

```bash
(
  set -euo pipefail
  cask="$tap/Casks/veritas.rb"
  test "$(basename "$zip")" = VERITAS-7.0.0-mac.zip
  revision=$(unzip -p "$zip" VERITAS.app/Contents/Info.plist | plutil -extract VeritasSourceRevision raw -)
  test "$revision" = "$(git rev-parse HEAD)"
  digest=$(shasum -a 256 "$zip" | cut -d ' ' -f 1)
  test "${#digest}" = 64
  grep -Fx 'cask "veritas" do' "$cask"
  grep -Fx '  version "7.0.0"' "$cask"
  grep -Fx '  url "https://github.com/BradGroux/veritas-kanban/releases/download/v#{version}/VERITAS-#{version}-mac.zip"' "$cask"
  grep -Fx '  depends_on macos: :sonoma' "$cask"
  grep -Fx '  app "VERITAS.app"' "$cask"
  grep -Fx '  version "6.4.0"' "$tap/Casks/veritas-kanban.rb"
  git -C "$tap" diff --exit-code HEAD -- Casks/veritas-kanban.rb
  test "$(grep -E '^[[:space:]]*sha256[[:space:]]' "$cask")" = "  sha256 \"$digest\""
  printf 'Matched GitHub ZIP %s\n' "$digest"
)
```

Compare the printed hash with the ZIP hash recorded for [the frozen candidate](../docs/v7/mac-acceptance.md#freeze-the-candidate). Stop on any mismatch. Review the full cask before updating its pin. The Store package and receipt have separate checks. After publication, repeat the comparison with the public download and published tap. Record the installation results on [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950).

Run these checks in an isolated Homebrew installation on macOS Sonoma or later. Keep the existing 6.4 cask and its data intact. Before publication, use the staged tap and a disposable cache seeded with the verified ZIP. Run `brew audit --cask --strict bradgroux/tap/veritas` and install the cask in a separate app directory. Compare the installed bundle with a fresh extraction of the verified ZIP. Check the signature, Gatekeeper result and source revision. Stop if Homebrew tries to replace the earlier app.

After publication, use the published tap and an empty cache. Run `brew fetch --cask --force bradgroux/tap/veritas`. Check the downloaded archive against the recorded ZIP hash before repeating the install and bundle comparison. Keep the two sets of results separate.

### Store package errors

Transporter error 90255 indicates a package that standard users cannot read. The Store build installs only the embedded copy of the distribution profile with mode 0644. Keep the original private. The distribution check expands the payload and verifies read access to files and traversal of directories for other users. If it fails, rebuild and sign a fresh package. Never change a signed bundle in place.

App Store Connect can reject an upload during processing even after Transporter verification succeeds. For error 91109, inspect the expanded installer for download metadata. Recreate the embedded profile from its validated bytes in a fresh build directory. Keep the source file intact. Increment CFBundleVersion for a replacement and confirm processing completes in TestFlight.

### Rehearse a change of distribution channel

Run `./script/verify-upgrade.sh /absolute/path/to/VERITAS.app` from mac with a trusted earlier Developer ID or installed TestFlight 7.x app. The script checks the channel signature, signing team, sandbox and bundle ID. TestFlight also requires the beta entitlement and a nonempty receipt. A temporary debug app loads the previous personal client in an isolated WebKit session, saves a fictional task, switches from Operations to Board only and loads the new client at the same origin. It compares the coding menu with the native provider list and checks the order, default selection and chat choices. The current picker includes Claude Code even when upgrading from a build that omitted it. It checks history, backup integrity and all 13 visible settings, restores Operations with all seven optional sections and tests erasure. This covers client data compatibility only. The production app never loads the fixture.

For the installed test, use a disposable macOS account per starting channel. Keep the 6.4 installation and its independent export. Follow the [migration runbook](../docs/MIGRATION.md) for 6.4. Record starting and ending build numbers, signatures, artifact digests and outcomes for each direction.

| Starting installation | Switch to | Verify |
| --- | --- | --- |
| GitHub download | Homebrew, then back | Check the cask hash against the signed ZIP. Avoid simultaneous apps at the same path. |
| GitHub download | Store, then back | Confirm the Store receipt, sandbox access and personal data after each restart. |
| Homebrew | Store, then back | Preserve the profile. Avoid zap or deleting container data. Verify which channel owns the installed app. |

Before testing an installed profile, run the signed continuity check from the repository root on a Mac with a foreground desktop. Set `build` to the approved build number. Set `previous` to the older Developer ID app, `direct` to the extracted signed app and `brew_app` to the separate Homebrew installation. Use the installed TestFlight path below or substitute its actual path. Run it separately from other rehearsals. It resets the dedicated rehearsal store.

```sh
node mac/script/verify-continuity.mjs "$build" "$previous" "$direct" /Applications/VERITAS.app "$brew_app"
```

The check verifies signing identities, sandbox entitlements, TestFlight receipt presence and the expected build number and checkout revision for all three current installations. It compares the Homebrew app with the extracted app before launch. It creates a fictional task in each channel and reopens it in the other two. It also checks upgrades from the previous direct app to direct and TestFlight, then a return from TestFlight to the previous app. Opposite appearance settings distinguish the source workspace from an older copy with the same task title. The check covers task priority, backup preview counts, keyboard controls and canceling an erase. Use a disposable macOS account for the remaining checks below.

1. Save a fictional task with an attached file and a review decision. Export and check a personal backup. Sign in to a test team and verify a separate shared task from another profile.
2. Quit fully. Replace the app through the destination channel. Open offline, check personal IDs, attachments and history, then reconnect. Confirm the server identity and account before writing. Reauthenticate if prompted.
3. If the board is empty or unexpected, stop. Preserve both profiles. Test restoration into a fresh profile and compare the source before continuing. Never overwrite new edits with the previous backup.
4. Repeat in reverse, verify 6.4 still opens independently, and record any missing state. Store or TestFlight installation, notarization and signed package verification are separate release checks.

### Pi on a personal board

For edits, choose [Pi (ChatGPT)](../docs/v7/PROVIDERS.md#pi-coding-assignments) in Run. The instructions below apply to read-only reviews in chat.

[Install the optional Pi action](../docs/v7/PROVIDERS.md#mac-personal-task-reviews) to ask about a task using a local model. The action runs independently of the VERITAS server.

From this directory on a development Mac with Node 26, Apple Intelligence and either Pi 1.10.0 or 1.12.0, run `bash script/build_and_run.sh --build` followed by `node script/verify-pi.mjs`. The installer uses npm to fetch dependencies. The rehearsal checks missing setup, provider selection, preview and persistence using the isolated rehearsal board, a temporary checkout and an on-device model. The script reserves `veritas-pi-rehearsal` in Application Scripts for the test, refuses to replace an existing action there and cleans up its temporary install. Run one rehearsal at a time.

For a signed app run `node script/verify-pi.mjs direct "/path/to/VERITAS.app" "$(git rev-parse HEAD)"` from the matching checkout. Substitute `testflight` for `direct` to check the installed beta and its receipt. The script checks the app signature, entitlements and embedded revision before launch. It leaves the app bundle and the personal board alone.

### Checking for updates

In a direct download, choose **Help → Check GitHub for Updates** to request the latest public release from GitHub. No board data goes into the request. GitHub receives a network request from your Mac. Choose Later to review it again or **Skip this release** to silence that revision. VERITAS rechecks the release before opening its page. If the check fails, keep working and try again later.

For a Store installation, choose **Help → Open App Store for Updates**, then Updates. Apple manages those downloads. Development builds have neither command. Neither route changes your provider tools, account settings or pending work. Check your backup before upgrading. Run `bash mac/script/test-updates.sh` from the repository root to test release selection with the command line tools.

### Check the Mac menus locally

Use the Developer ID app and the matching installation from TestFlight. macOS can reject a production provisioning profile before the app starts. Keep the Store submission package for static verification with `script/verify-distribution.sh`. [Apple explains how it signs Store apps](https://developer.apple.com/documentation/technotes/tn3161-inside-code-signing-certificates).

From `mac/`, set `REVISION` to the full source commit recorded for the candidate. Set `DIRECT_APP` to the absolute path of its Developer ID app. Run each command separately.

```sh
node script/verify-commands.mjs direct "$DIRECT_APP" "$REVISION"
node script/verify-commands.mjs testflight /Applications/VERITAS.app "$REVISION"
```

The verifier checks the channel, signature and revision before launch. For TestFlight, it also checks for a receipt. A matching build number alone does not identify the source. Each run checks the commands in light and dark mode. Keep the test window in front. The rehearsal uses a disposable board and a separate Keychain item. It opens the native menus, checks the resulting workspace or pane, cancels the erase request and checks that the task remains. The last check in each result must be “Board retained”. It checks which update command is available without contacting GitHub or the App Store.

### Check the nine interaction fixes in a signed app

Launch the exact app with `open -n -W -a "$app" --stdout "$log" --args --rehearse-release --verify-interactions --minimum`. Choose a new log path for each run. Repeat with `--dark`. Verify the signature, build number, source revision and, for TestFlight, the installed receipt before each pair. Check the JSON for the requested appearance and nine unique passing IDs. Launch Services can return successfully when a check failed.

The fixed rehearsal uses a separate personal board. It simulates permission changes during recording storage (1), checks hidden controls (2) and comparison text (3), interrupts receipt checks (4), simulates drag endings (5), fails draft deletion (6), changes the board before import (7), checks Escape during a failed draft write (8) and reports failed cleanup after cancel and save (9). Run 7 prepares the record for 4. Synthetic pointer events test the handlers. They do not exercise a physical trackpad. The recording check exercises local storage only.

### Verify personal planning and demo plans on both signed apps

Use the exact Developer ID app and the matching installed TestFlight app. From the repository root, supply the full source revision, numeric build and app paths. Run this check on its own. It clears the dedicated rehearsal store before each new session.

```sh
node mac/script/verify-personal.mjs "$revision" "$build" "$direct" "$testflight"
```

Keep the JSON with the private evidence for [planning](https://github.com/BradGroux/veritas-kanban/issues/2444) and [demo recording](https://github.com/BradGroux/veritas-kanban/issues/2463). The command checks both signatures, the TestFlight receipt and the app identities. Each app opens a fictional personal board in light and dark mode, then reopens it in the same appearance. The eight results must include the same history and demo plan on each relaunch.

The rehearsal creates a brief, records a personal self-check and applies the selected work. It checks that the planner directs readers to local Studio, then exports and reopens the plan in memory. No files leave the rehearsal board. Test native file panels, keyboard operation, media playback and captions separately in normal windows with disposable data. The shared server, upgrade and rollback checks also remain separate.
