# Watch VERITAS 7 in a browser

These recordings show earlier builds. The [release plan](../rust/README.md) requires renewed walkthroughs and media evidence against the Rust candidate.

The videos and GIFs predate the planning, documentation and automation previews. You can open **Work product** from **Plan** or **Results**. See the [current walkthroughs](../JOURNEYS.md) for those changes.

To make your own recording, open the [launch task example](../examples/README.md#record-a-launch-task) in local Studio. It includes a saved plan, captions and a way to practice correcting a failed step.

These silent recordings use fictional work on a disposable server. Each row describes the action and visible outcome. Open an MP4 for playback or use the text as a walkthrough. The phone uses a 390 × 844 browser viewport. The skill video is 1280 × 960. New recordings use a taller 1280 × 1024 window to keep **Save skill** visible. On shorter screens, scroll down to that button. The GitHub video shows 18 steps with captions above the 1280 × 900 browser view. The remaining desktop videos use 1280 × 900. The two-profile review uses local accounts and requires no live team network.

| Recording | Text walkthrough |
| --- | --- |
| [Review a GitHub import](github-review.mp4) · [GIF](github-review.gif) | [Follow the steps](#review-a-github-import) to import two tickets with the same number, verify the result after reload and record a review decision. |
| [First task](first-task.mp4) · [GIF](first-task.gif) | On the personal board, press **N**, enter “Verify checkout on Safari” and choose **Create task** with the default settings. Choose **Complete** and check that the status changes to **Done**. |
| [Phone](phone.mp4) · [GIF](phone.gif) | Open New task and type “Check mobile pricing”. The clip cuts to the saved task. To get there, scroll down and choose **Create task**. |
| [Offline pricing review](offline-pricing.mp4) · [GIF](offline-pricing.gif) | While offline, choose **Start SOP** under **Review launch pricing**. Name the task “Update the pricing page”. Replace the four checks with monthly rate, annual total and savings. Choose **Create task**, then **Add** next to **Work product**. Enter $24 a month, $240 a year and $48 in savings. Save, check all three items and choose **Complete**. Refresh offline. The task stays Done with the same rates. |
| [Submit for review](submit-review.mp4) | Sam opens Library → SOPs → Review launch pricing, chooses Start SOP and names the task Update the pricing page. Sam edits the description and replaces the four steps with checks for the monthly rate, annual total and savings. Sam selects Eli Park as reviewer and chooses **Create task**. Under **Work product → Add**, Sam saves the $24 monthly rate, $240 annual total and $48 savings. After all three checks, **Send to review** changes the status to **In review**. |
| [Approval](approval.mp4) | In **My work → Review requests**, Eli opens the pricing task and chooses **Approve and complete**. He explains why the annual plan saves $48 and selects **Approve**. The task moves to **Done**. |
| [Original instructions](version-history.mp4) | In **Library → SOPs**, edit **Review launch pricing**. Replace the steps with “Check regional taxes before launch” and choose **Review details → Publish SOP**. The Library shows v2. Open **Update the pricing page** and select **Review launch pricing · v1** to see the four original steps. |
| [Request changes](request-changes.mp4) | Eli opens the keyboard bug and chooses **Request changes**. He asks Sam to focus the first visible field and rerun the test. **Send back** moves the task to **In progress**. |
| [Resubmit](resubmit.mp4) | Sam edits **Work product**, saves the new keyboard test result, checks all three items and chooses **Send to review**. The task shows “Waiting for Eli Park to review”. |
| [Approve the fix](accept-revision.mp4) | In **My work → Review requests**, Eli opens the task, compares the two results and chooses **Approve and complete**. Eli adds an optional decision note and selects **Approve**. The task moves to **Done**. |
| [Compare revisions](decisions.mp4) | The test restarts the server before the clip begins. Sam expands **Reviewed work** under each decision in **Activity**. The first attempt shows three pending checks. The approved revision shows all three done. In the current preview, open **Results** and choose **View evidence** for each decision. |
| [Write a skill](skills.mp4) · [GIF](skills.gif) | Choose Library → Skills → New skill → Start with an example. Save and read the new entry. |

![A title-only task being created and completed](first-task.gif)

[Detailed steps and recovery](../JOURNEYS.md) · [Approved pricing](pricing-approved.png) · [Restored Release a patch procedure](restored-procedure.png) · [Skill detail](skill-detail.png) · [Phone task](phone-task.png)

## Capture private review copies on Rust

Use an absolute path to a WebAssembly-enabled [native preview](../rust/NATIVE.md). Install the standalone test dependencies, Chrome, Playwright FFmpeg, system FFmpeg with libx264, and ffprobe. From the repository root run the following in a private shell. Choose a temporary directory outside the checkout.

```sh
(
  set -eu
  umask 077
  export VERITAS_TEST_NATIVE="$PWD/target/debug/vk"
  out=$(mktemp -d)
  echo "$out"
  mkdir "$out/clips" "$out/github"
  (
    cd standalone
    unset TEST_WEBKIT
    WALKTHROUGH_DIR="$out/screens" WALKTHROUGH_CLIPS="$out/clips" node --test test/walkthrough.test.js
    GITHUB_DEMO_DIR="$out/github" node --test test/github-journey.test.js
  )
  node scripts/rust-reference/walkthrough-media.mjs "$VERITAS_TEST_NATIVE" "$out"
)
```

The walkthrough verifies an operator backup and restores it to a separate directory. After owner recovery, the restored task opens **Release a patch**, Version 1, owned by Sam Lee. All four steps remain in order. Run the regression test, record the previous version and rollback command, deploy the patch and check the affected workflow, then record the version and verification result. This example checks that the procedure survived the restore. It does not deploy a patch. The GitHub example uses fictional JSON. The capture checks compare the executable, test inputs and browser, and keep each original session video private. The encoder uses the numbered screenshots only. It preserves the order of the 18 import and review steps at three seconds per image and uses eight frames per second for the other clips.

The new `review` directory contains local MP4 and GIF review copies and a manifest with frame and output hashes. The encoder refuses an existing review directory. Keep the source frames, stills and reports together. Check every frame, the written steps, captions and playback before approving any replacement. Encoding does not publish a file or authorize a release. The installed Mac captures and the separate ten captioned walkthroughs have their own checks.

## Repeat the recordings

Unset `VERITAS_TEST_NATIVE`. From `standalone`, use fresh directories outside the checkout. The walkthrough records only the named interactions, excluding registration and recovery. The GitHub test saves numbered screenshots in order across both accounts. It also records each browser context separately.

```sh
out=$(mktemp -d) &&
mkdir "$out/clips" "$out/github" &&
npx playwright install ffmpeg &&
WALKTHROUGH_DIR="$out/screens" WALKTHROUGH_CLIPS="$out/clips" node --test test/walkthrough.test.js &&
GITHUB_DEMO_DIR="$out/github" node --test test/github-journey.test.js
```

Use the WebKit binary installed for this checkout. From `standalone`, run `npx playwright install webkit`, then run the following to check both Chrome and WebKit, including offline reload with the test server stopped.

```sh
TEST_WEBKIT="$(node -p 'require("playwright").webkit.executablePath()')" node --test test/walkthrough.test.js
```

These commands capture source footage. You still need to encode the MP4s and GIFs and prepare captions. Use the numbered frames in each clip directory for the MP4 and GIF. Review all frames before sharing. Keep account setup, recovery information and local evidence outside the repository. The [Mac project](mac-project.png) and [private chat](mac-task-chat.png) images come from the signed app’s rehearsal board.

## Review a GitHub import

The video shows the older batch label **github**. The current preview calls it **GitHub JSON**. The example decision below spells out the duplicate count that Eli summarized in the recording.

Use a disposable shared project with two accounts. Sam owns the workspace and Eli checks the import. The issues below are fictional. You can paste the export without connecting a GitHub account.

1. Open the project picker with **Option + P** on Mac or **Alt + P** on Windows and Linux. Choose **Import issues**, select the destination project and choose **GitHub JSON**. Paste this export.

   ```json
   [
     {"number":42,"repository":"shop/api","title":"Add pagination to the orders API"},
     {"number":42,"repository":"shop/web","title":"Load more orders on scroll"}
   ]
   ```

2. Choose **Preview**. Both rows should be new because the repositories differ. Choose **Import 2 tasks**. Under **Previous imports**, check that the batch says **GitHub JSON**. Choose **Done** and reload. Preview the same export in the same project. Expect two duplicates and zero new tasks. Cancel and check that both titles appear on the board.
3. Open **Library → SOPs → Release a patch → Start SOP**. Name the task **Keep GitHub issues distinct across repositories**. Choose Eli as reviewer. Replace the four release steps with three checks covering the initial import, both titles after reload and the duplicate count. Choose **Create task**.
4. Record the results in **Work product**. The [importer](../../../standalone/public/imports.js) compares project, source, repository and external ID. If any check fails, record what happened and leave it open. Otherwise complete the checklist and request review.
5. In a separate browser profile, Eli opens **My work → Review requests**, compares the work product with all three checks and selects **Approve and complete**. Enter “Each repository kept its own issue #42. The second preview found two duplicates and no new tasks.” Choose **Approve**. If the evidence is incomplete, request changes instead. Approval completes the verification task. It leaves the two imported tickets in To do.

Run the [browser test](../../../standalone/test/github-journey.test.js) from `standalone/` with `node --test test/github-journey.test.js` after installing dependencies and Chrome. For recordings, run `npx playwright install ffmpeg` and set `GITHUB_DEMO_DIR` to the absolute path of an empty private directory. The test saves both sessions as WebM files and captures 18 PNGs. Recording starts after sign-in. Inspect the footage before sharing.
