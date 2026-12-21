# Watch VERITAS 7 in a browser

These silent recordings use fictional work on a disposable server. Each row describes the action and visible outcome. Open an MP4 for playback or use the text as a walkthrough. The phone uses a 390 × 844 browser viewport. Desktop clips use a 1280 × 900 Chrome viewport. The GitHub demo adds captions and close-ups. The two-profile review uses local accounts and requires no live team network.

| Recording | Text walkthrough |
| --- | --- |
| [Review a GitHub import](github-review.mp4) · [GIF](github-review.gif) | [Follow the steps](#review-a-github-import) to import two tickets with the same number, verify the result after reload and record a review decision. |
| [First task](first-task.mp4) · [GIF](first-task.gif) | Press N, type “Confirm the library hours”, save and complete the task. The title is the only required input. |
| [Phone](phone.mp4) · [GIF](phone.gif) | Open New task, type “Reserve the workshop room” and save. The task opens on the narrow screen. |
| [Offline newsletter](offline-newsletter.mp4) · [GIF](offline-newsletter.gif) | Choose the newsletter SOP, replace its checks, save the Saturday hours, check three steps and complete. Refresh offline to see the saved draft. |
| [Submit for review](submit-review.mp4) | Sam starts the newsletter with Eli as reviewer. Sam saves the draft and completes the checks. The task goes to review. |
| [Approval](approval.mp4) | Eli opens the review and verifies both times. The saved decision records the reason. |
| [Original instructions](version-history.mp4) | Sam publishes updated instructions and reopens the earlier task. The task still shows version 1. |
| [Request changes](request-changes.mp4) | Eli returns a patch because the task title failed to receive keyboard focus. The reason identifies the field and retest. |
| [Resubmit](resubmit.mp4) | Sam saves the corrected result and checks each step before requesting another review. |
| [Approve the fix](accept-revision.mp4) | Eli confirms both starters pass the keyboard test and approves the new revision. |
| [Compare revisions](decisions.mp4) | Sam expands both review records after restart. Each shows the corresponding attempt. |
| [Write a skill](skills.mp4) · [GIF](skills.gif) | Choose Library → Skills → New skill → Start with an example. Save and read the new entry. |

![A title-only task being created and completed](first-task.gif)

[Detailed steps and recovery](../JOURNEYS.md) · [Approved newsletter](newsletter-approved.png) · [Recovered procedure](restored-procedure.png) · [Skill detail](skill-detail.png) · [Phone task](phone-task.png)

## Review a GitHub import

Use a disposable shared project with two accounts. Sam owns the workspace and Eli reviews the release. The issues below are fictional. You can paste the export without connecting a GitHub account.

1. Open the project picker with **Option + P** on Mac or **Alt + P** on Windows and Linux. Choose **Import issues**, select the destination project and choose **GitHub JSON**. Paste this export.

   ```json
   [
     {"number":42,"repository":"shop/api","title":"Add pagination to the orders API"},
     {"number":42,"repository":"shop/web","title":"Load more orders on scroll"}
   ]
   ```

2. Choose **Preview**. Both rows should be new because the repositories differ. Import both tasks and reload. Preview the same export in the same project. Expect two duplicates and zero new tasks. Cancel and check that both titles appear on the board.
3. Open **Library → SOPs → Release a patch → Start SOP**. Name the task **Keep GitHub issues distinct across repositories**. Choose Eli as reviewer and add three checks covering the initial import, both titles after reload and the duplicate count.
4. Record the results in **Work product**. The [importer](../../../standalone/public/imports.js) compares project, source, repository and external ID. If any check fails, record what happened and leave it open. Otherwise complete the checklist and request review.
5. In a separate browser profile, Eli opens **My work → Review requests**, checks the results against the brief and selects **Approve and complete**. Record why the check passed. If the evidence is incomplete, request changes instead. Approval completes the verification task. It leaves the two imported tickets in To do.

Run the [browser test](../../../standalone/test/github-journey.test.js) from `standalone/` with `node --test test/github-journey.test.js` after installing dependencies and Chrome. Set `GITHUB_DEMO_DIR` to an empty private directory to capture both sessions as WebM files. Recording starts after sign-in. Inspect the footage before sharing.
