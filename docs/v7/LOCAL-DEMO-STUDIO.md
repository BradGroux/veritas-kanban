# Record a browser walkthrough locally

Use fictional data. Choose where to work before you start.

- **Web and Mac apps.** Use the planner to prepare and download steps or attach a finished video to a task. Neither the browser tab nor the Mac app records your desktop. For a native Mac step, make a separate screen recording and attach it to the task.
- **Local studio.** Run Studio on the computer where you want to record. It opens Chrome with a fresh test workspace or a trusted local copy of a static web app. It cannot reuse a signed-in session or record a live server.
- **Team connections.** An owner can approve [a sample recording on a configured team server](CONNECTION-CALLER.md#record-a-demo). Chrome runs on that server. The connection supports only the review and Skills examples. It cannot run a downloaded plan.

## Prepare and record a plan

For a first recording, save [the launch plan](examples/launch-demo.json) to your computer. Start Studio as described in step 1. Under **Test setup**, choose **Open a saved plan or recording receipt** and select the JSON file. The plan supplies the steps and captions. Continue at step 4 to enter the fictional title.

To prepare a plan in VERITAS, choose **Record demo** under **Project options**, **Task actions** or **Library → Skills**. The starting page follows where you opened the planner. On a task, you can also use **Results → Task recordings**. Choose **Download plan** and open it in Studio before editing any fields there. Plans and receipts must be 1 MiB or smaller. If you already started another plan, download it before reopening the planner.

**Create reusable skill** opens a general example of how to plan a demo. Customize its instructions, examples and tests before saving. To reuse the exact steps of a recording, keep the plan file.

Use Tab and Shift+Tab to move between controls. Press Enter on a button or to expand **Test setup**. After adding or moving a step, type in **Button or field name**. During a run, press Enter on **Stop** to interrupt it. After a successful rehearsal, focus moves to **Record**.

1. For the [Rust preview](rust/NATIVE.md), install Chrome, FFmpeg with libx264 and ffprobe. From the checkout root, run `cargo run --locked -p veritas-cli -- studio`. With a built binary, run `vk studio`. Keep the terminal open while recording. To compare with the earlier Node implementation, open `standalone` with Playwright and the project dependencies installed and run `npm run demo`.
2. In **Test setup**, select a downloaded plan or use the fields to plan a walkthrough. Use `local` for the environment and `example` for the data set. Choose `project`, `library` or `task` for the start. The task is “Check launch pricing”.
3. **Suggest steps** inspects a fresh copy of the selected starting page. Name visible controls in your goal. If you need to choose Next twice, include it twice and give each step its own expected result. Suggestions leave existing steps alone. Use **Add step** to extend a plan. If two labels overlap, name each action separately. If a control is unavailable, check the starting page before trying again. Review the captions and enter the result you expect after each action. To propose several steps, include the exact text you expect on screen. Try “Choose New task to see Create task, then fill in Task title to see Launch schedule, then choose Create task to see Add subtask”. The first control must be visible. Rehearsal checks controls that appear later. For a first run, use `project` and 1280 × 800. Enter a goal and audience. If you used **Suggest steps**, compare the steps with the three rows below and change the input name to `title`. If the plan is empty, choose **Add step** for each row. Use the exact labels shown in the app.

| Control | Fictional input name | Expected result |
| --- | --- | --- |
| New task | | Create task |
| Task title | title | Launch schedule |
| Create task | | Add subtask |

4. In **Example for title**, enter **Launch schedule**. Give each step a short caption. Set a pause of 1–20 seconds when viewers need more time to read. Studio can suggest up to 10 steps at once. A plan can hold 100 steps. Mark **Recovery step** to identify a correction in the sequence. Studio always runs that step in order. A failed check stops the run.
5. Choose **Rehearse**. Each run starts fresh. If it stops, check the step number, label, screen size and expected result. Pick a result that appears only after the action. A missing or duplicate control needs correction before recording.
6. Check that each drive Studio uses for temporary files, saved recordings and recovery copies has at least 256 MiB free. Choose **Record**. You can stop a take. Rehearse again after a stop or an edit. A changed app or data set also requires another rehearsal. If the same confirmation appears on a different page, recording stops. Check the destination, correct the test data or step and rehearse from the beginning.
7. Play the video and use the chapter buttons. Review every frame for private information before sharing. Edit the written guide. Clear a step’s checkbox to leave it out of the guide. Keep at least one step selected. Fill in the heading, action and result for each selected step. The video, captions and full walkthrough still contain all steps. To remove sensitive material, correct the plan and record again. Add an image description only for steps that need a still.
8. Choose **Save recording and files**. The studio shows the local folder in your home directory. Keep the files together. Each new take saves separately. Save before closing to keep guide edits.

### Recover an interrupted take

Reopen Studio with `vk studio` or the same source command you used earlier. Under **Unsaved recordings**, check the time and number of verified steps. If you see **No readable checkpoint**, you can only delete that copy and record a new take.

If Studio verified at least one step, choose **Recover draft**. Open the new `recovered-draft-…` folder in your home directory. It contains `draft.mp4`, `captions.vtt`, a timed list of verified steps in `steps.txt` and a note in `README.txt`. The note lists the step count and, when available, the fingerprint of the recorded app files, plan edition and screen settings. Older recovery notes call this app fingerprint “Browser build”. Studio removes the working copy after a successful recovery. If saving fails, you can retry. Rehearse and record again to create a guide and completion receipt.

Studio keeps the frames and captions on this computer in `~/.veritas-demo-recovery`. They can show anything visible during the demo. Use fictional data. If you run out of space, free space before retrying. A stop before the first verified step has no usable footage. If a frame has changed, record again. Choose **Delete draft** and **Delete permanently** to remove an unwanted copy. Board backups exclude these working files.

### Files from a completed recording

The exported guide labels the video as a browser recording and shows the screen size, theme and first 12 characters of the app fingerprint. To document the Chrome version, record it separately. To document a native Mac step, attach a separate screen recording to the task. Omitting a still or a written step leaves the video and its captions intact. To remove material from the video, change the test data or steps, rehearse again and record a new take.

The folder contains an MP4, timed WebVTT captions, a text walkthrough, an HTML guide, selected stills, the guide source, a receipt and two plans. Use `plan.json` to repeat the complete recording. Use `guide-plan.json` to review a plan based on the written guide. Reordering or removing steps may break the sequence. Both plans require rehearsal. Reenter the fictional values. The expected results, captions, notes and images can contain those values.

To revise a saved guide, reopen the local studio. Under **Open a saved plan or recording receipt**, choose the new recording’s `receipt.json`. Enter your fictional examples again and rehearse. Compare the build, screen and steps. Record a fresh take. Check your notes and reading order before saving. New or ambiguous steps stay out of the revised guide until you select them. Omitted steps can still appear in the full video. Keep the receipt private. For older recordings without guide selections, load `plan.json` and refer to the original guide.

## Attach and back up a personal recording

On a personal task, choose **Task actions → Record demo → Attach a local video** and select one MP4 or WebM. To include written steps and chapter buttons, select the matching file named `guide.json` (up to 1 MiB) in the same picker. VERITAS checks the video hash against the guide and attaches your selection without another prompt. For team uploads, it checks the guide before sending the video and checks again on the server. A match identifies the file. It cannot verify who created it. Native footage can be attached separately. A file does not prove that a rehearsal passed.

Use **Download personal backup** in Settings. A board with linked recordings downloads as one `.vkbackup` file. Boards without recordings still use JSON. **Check a backup** checks the board, video hashes and guides before you restore on a fresh board. Check the recording count. After restoring, open each linked task and try the chapter buttons. **Recording backup** on a task still creates a separate `.vkclips` file that works only on its original board.

### Resume a personal board restore

If a personal restore stops, reopen VERITAS in the same browser profile. VERITAS removes unfinished copies when no other tab is restoring them. Check the board before retrying. If the restore finished, open a linked task and play the video. If the board is still empty, check the original backup and retry. Restoring a backup with recordings requires a browser with Web Locks so two tabs cannot restore at once.

## Try a form from a different web app

From the checkout root, run `vk studio standalone/examples/request/app.json`. For the Node comparison, run `npm run demo -- examples/request/app.json` from `standalone`. The studio opens a disposable copy of a request form. It lists visible controls without submitting the form.

1. Open **Test setup** and load `standalone/examples/request/plan.json` from the checkout root.
2. Enter **Delivery** for method and **12 Example Lane** for address.
3. Choose **Rehearse**. The address appears only when you choose delivery. Choosing pickup instead stops the rehearsal because the expected field never appears.
4. Record the three steps, play the result and check that the last frame shows **Request saved**. Nothing goes to a supplier.

To try your own trusted test page, copy the example manifest. Set the starting HTML file in `entry`. List it and its assets once each in `files`. Use plain filenames in the same directory. The studio accepts up to 100 HTML, CSS, JS, PNG, SVG or WOFF2 files totaling 20 MiB. It rejects symbolic links and blocks live requests. Use fictional content throughout. The flag `fictional` records your declaration. It cannot verify what your files contain.

Use 1–61 characters per name for the environment, starting page and data set. Start each name with a letter. Use only letters, numbers, underscores and hyphens. Set the window size between 320 × 320 and 3840 × 2160 pixels. Restart the studio to inspect a revised page. Rehearse again whenever the files change.

## Attach a recording on a team server

Open the saved task and choose **Task actions → Record demo**. Under **Choose a video**, select one video. To include chapters, select the matching file named `guide.json` (up to 1 MiB) at the same time. Review the selection before you choose **Save to team**. Everyone who can read that task can see its recording. A viewer or reviewer cannot attach or remove a recording. Attaching a video does not approve any work.

The team server accepts MP4 or WebM files up to 4 MiB. It reserves 16 MiB of free disk space and allows up to 1 GiB of video per workspace. The browser loads a whole clip for playback. The server checks the session, workspace and task on each request. Revoking access cannot recall a file the viewer already downloaded.

A second task can use the same video. Choose **Attach to another issue**, then select the task. Choose a starting chapter if you attached a guide. Otherwise playback starts at the beginning. Choose **Attach recording**. The server stores the bytes once. **Remove link** deletes the video when you remove its last link. Keep an original before removing links.

### Back up team recordings

Choose the backup for the board where you attached the video. Keep your Studio folder separately so you can reuse the plan and receipt.

```mermaid
flowchart TD
  A["Save recording and files"] --> B["Local folder with video and guide"]
  B -->|Attach on a personal board| C["Linked recording on this device"]
  B -->|Save to team| D["Recording on the team server"]
  C --> E["Personal backup (.vkbackup)"]
  E --> F["Restore on a fresh personal board"]
  D --> G["Server backup with recordings"]
  G --> H["Restore into a new server directory"]
```

Manual and daily server backups include saved videos, task links, guides and recording history. The [Rust server](rust/NATIVE.md#rehearse-native-server-recovery) writes a `veritas-native-7.1` archive with one JSON record per line and a final digest. The Node reference writes a version 2 JSON document when it includes recordings. Use [archive comparison](rust/NATIVE.md#compare-an-existing-server-archive) to rehearse moving an earlier server backup to Rust.

Keep the original file intact and private. Base64 encoding adds about a third to the video size. Allow space for seven daily backups and an extra copy during verification.

Pause team edits while making a manual backup. Verify the file, then restore into a new directory. Check the recording count and hashes during verification. The Node reference also reopens its separate recording database. Reissue access and verify the task links and playback. If verification fails, keep the original workspace and try a known good backup in another new directory. Old backups that omitted video cannot recreate it. Keep the original server data directory until you verify a new backup.

## Watch a saved guide offline

Keep the exported folder together and open `guide.html` in Chrome. The player uses the MP4 in the same folder. Instructions and selected images remain readable without playback. Each **Watch at** link opens the video at that step. Captions appear in the recording. Choose **English** in the player’s captions menu for the separate timed track. The guide includes this track so it works from disk. Use `captions.vtt` with other players.

## Make a project gallery

1. On a task in **To do** or **In progress**, attach the recording and its matching guide. Choose **Use this guide on a task → Preview task update**. Check the steps and choose **Save to task**. This replaces the current work product. Keep the exact guide text and recording identifier so the gallery can match them to the video. The task accepts up to 4,000 characters.
2. Send the work to review. Check the video and the guide before approving. A written guide can also stand alone.
3. As project owner, open **Project gallery** from project options. If your project has no owner, the workspace owner can manage the collection. Choose Onboarding, Support or Release. Open **Manage entries**, choose approved work, enter an audience and add the entry. The audience helps people search. It does not restrict workspace access.
4. Choose **Preview as reader**. Search by title, task number or audience. Open the guide and play a chapter. Studio records captions in the video. To check the separate English track, turn on captions in the player. The gallery and offline export use the action text from the selected guide steps for that track. Wait for the recording checks to finish. Choose **Export visible entries** to save one offline HTML file with up to 32 MiB of video. Anyone with that file can see its contents. Share it separately only if authorized.

A changed work product needs another review. The owner can replace the entry after approval or withdraw it. The history lists earlier changes. If a recording fails its check, restore the matching recording and guide or withdraw the entry. To export other entries while you fix it, narrow the search to exclude that recording. Previously downloaded copies stay with their recipients.

### Replace a guide without a gap

Keep the current task approved. Prepare and review the new guide and recording on a separate task. Under **Manage entries**, choose the new approved work. Under **Replace an entry**, choose the task readers see now. Check the audience and choose **Replace VK-…**. The gallery checks the recording against the guide before saving both changes together.

To go back, choose the earlier approved task and replace the new entry the same way. Both changes stay in the collection history. Editing the original work directly hides it from readers until it passes review again.

### Recheck changed steps

Reopen an earlier receipt and rehearse the updated plan. An inserted step
should appear by itself. Check each changed action and result against the
new recording. Manually edited wording stays in the editor. Select **Include
in guide** again after verifying a changed step. Save to a new edition and
keep the earlier recording until you have checked playback.

### Local two-site development exercise

From standalone run `node --test test/browser-work.test.js`. Chrome uses
two in-memory pages with distinct loopback origins. The fixture records
one submission and withholds the reply. After restart, the runner checks
the receipt without submitting again. It uses no saved browser profile,
external service or recording. This exercise does not enable cross-site
automation for users.

### Keep edits when a step moves or disappears

Use **Source and edition** on each step that depends on a policy or specification. For example, enter “Refund policy, edition 3”. When the policy changes, open the earlier receipt, update the affected steps and rehearse the plan. VERITAS compares the editions you enter. It does not monitor the policy file.

Record the revised plan. Compare the old and new times. Check any step marked **Source changed** against the new policy. Your notes stay in place. If an action or result changed, review the wording before selecting **Include in guide**. Open **Earlier steps to review** for notes from removed or repeated steps. Copy the text you want before closing. VERITAS leaves those notes out of the new guide until you add them yourself.

### Start a new task from a guide or recording

For a written draft, open **Use this guide on a task**. Select **New task** in the project, enter a title and choose **Preview task update**. Check the proposed text before choosing **Create task with guide**.

For an attached recording, open **Attach to another issue**. Select **New task**, then enter a title. Choose a starting chapter if you attached a guide. Otherwise playback starts at the beginning. Choose **Create task and attach**. VERITAS saves the task first. If the link fails, leave that task selected and choose **Attach recording** again. After reopening, use the saved task number. The original video stays in place.

### Prepare a GitHub issue update

Open **Results → Task recordings** on a task imported from GitHub. You need permission to export the recording. A GitHub URL in the description alone won’t enable this option. Pause at the moment you want the reviewer to see. Choose **Prepare GitHub update**. Check the repository, issue number, timestamp and file names.

Download the video and the guide if available. The guide omits step notes. If a step looks like a local file path, VERITAS leaves out the guide. Check the video and text for private details yourself. If the destination changed, reopen the task and check the preview again.

VERITAS does not send the update. When you have permission to share it, attach the files to the issue and copy the previewed comment. Check the issue before trying again if the connection drops. A recording alone cannot approve the work.

### Refer to a moment in a review

In **Results → Task recordings**, play the video and choose **Reference this moment**. Playback pauses. Copy the selected task number, first eight characters of the video ID and time into your review. Nothing is posted automatically.

If you have edit access, attach the corrected recording to the same task. A video with different bytes gets a new ID. Include it in your reply. Attaching the same video again does not create another take. Removing a link on one task leaves links on other tasks intact.
