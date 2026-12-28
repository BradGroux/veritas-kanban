# Record a browser walkthrough locally

Use a test workspace and fictional text. This development version runs Chrome on the same computer as VERITAS. It supports VERITAS and local copies of trusted static web apps. It cannot use an existing account or a live server.

1. From the source checkout, open `standalone` with the project dependencies installed. You need Chrome, Playwright, FFmpeg and ffprobe. Run `npm run demo`.
2. In **Test setup**, select a downloaded plan or use the fields to plan a walkthrough. Use `local` for the environment and `example` for the data set. Choose `project`, `library` or `task` for the start. The task is “Check launch pricing”.
3. For a first run, use `project` and 1280 × 800. Enter a goal and audience. Choose **Add step** for each row below. Use the exact labels shown in the app.

| Control | Fictional input name | Expected result |
| --- | --- | --- |
| New task | | Description |
| Task title | title | Launch schedule |
| Create task | | Add subtask |

4. In **Example for title**, enter **Launch schedule**. Give each step a short caption. Set a pause when viewers need more time to read.
5. Choose **Rehearse**. Each run starts fresh. If it stops, check the step number, label, screen size and expected result. Pick a result that appears only after the action. A missing or duplicate control needs correction before recording.
6. Choose **Record**. You can stop a take. Rehearse again after a stop or an edit. A changed app or data set also requires another rehearsal.
7. Play the video and use the chapter buttons. Review every frame for private information before sharing. Edit the written guide. Clear a step’s checkbox to leave it out of the guide. The video and full walkthrough still contain all steps. To remove sensitive material, correct the plan and record again. Add an image description only for steps that need a still.
8. Choose **Save recording and files**. The studio shows the local folder in your home directory. Keep the files together. Each new take saves separately. Closing the studio discards unsaved work.

The folder contains an MP4, timed WebVTT captions, a text walkthrough, an HTML guide, selected stills, the guide source, a receipt and two plans. Use `plan.json` to repeat the complete recording. Use `guide-plan.json` to review a plan based on the written guide. Reordering or removing steps may break the sequence. Both plans require rehearsal. Reenter the fictional values. The expected results, captions, notes and images can contain those values.

On a personal task, choose **Task actions → Record demo → Attach a local video** to link an MP4 or WebM. Select the matching `guide.json` and MP4 in the same file picker to include written steps and chapter buttons. VERITAS checks the video hash before linking them. A match identifies the file, not the author. Native footage can be attached separately. A file does not prove that a rehearsal passed. Use **Recording backup** separately from your board backup. Restore recording links only on the original board. Opening a restored board with a new workspace ID requires relinking the files.

## Try a form from a different web app

From `standalone`, run `npm run demo -- examples/request/app.json`. The studio opens a disposable copy of a request form. It lists visible controls without submitting the form.

1. Open **Test setup** and load `examples/request/plan.json`.
2. Enter **Delivery** for method and **12 Example Lane** for address.
3. Choose **Rehearse**. The address appears only when you choose delivery. Choosing pickup instead stops the rehearsal because the expected field never appears.
4. Record the three steps, play the result and check that the last frame shows **Request saved**. Nothing goes to a supplier.

To try your own trusted test page, copy the example manifest. Set the starting HTML file in `entry`. List it and its assets once each in `files`. Use plain filenames in the same directory. The studio accepts up to 100 HTML, CSS, JS, PNG, SVG or WOFF2 files totaling 20 MiB. It rejects symbolic links and blocks live requests. Use fictional content throughout. The flag `fictional` records your declaration. It cannot verify what your files contain.

Choose short names for the environment, starting page and data set. Start each name with a letter. Use only letters, numbers, underscores and hyphens. Set the window width and height in pixels. Restart the studio to inspect a revised page. Rehearse again whenever the files change.

## Attach a recording on a team server

Open the saved task and choose **Task actions → Record demo**. Choose a short video and optionally its matching `guide.json`. Review the selection before you choose **Save to team**. Everyone who can read that task can see its recording. A viewer or reviewer cannot attach or remove a recording. Attaching a video does not approve any work.

The local preview accepts MP4 or WebM files up to 4 MiB. It reserves 16 MiB of free disk space and allows up to 1 GiB of video per workspace. The browser loads a whole clip for playback. The server checks the session, workspace and task on each request. Revoking access cannot recall a file the viewer already downloaded.

A second task can use the same video. Choose the file again on the other task. The server stores the bytes once. **Remove link** deletes the video when you remove its last link. Keep an original before removing links.

### Back up team recordings separately

The normal workspace export **omits recordings**. Stop writes and stop the server cleanly before copying its data directory. Keep the recording database named `recordings-<workspace ID>.sqlite` with the matching workspace from that same point in time. Protect the backup like the original. Never copy a recording database into another board or relabel it to fit a different workspace. For recovery, use an isolated copy of the same stopped workspace. Check the task links, chapter times and playback before resuming work. Automatic recording backup and recovery across workspace IDs remain unverified.

## Watch a saved guide offline

Keep the exported folder together and open `guide.html` in Chrome. The player uses the MP4 in the same folder. Instructions and selected images remain readable without playback. Each **Watch at** link opens the video at that step. Captions appear in the recording. Choose **English** in the player’s captions menu for the separate timed track. The guide includes this track so it works from disk. Use `captions.vtt` with other players.
