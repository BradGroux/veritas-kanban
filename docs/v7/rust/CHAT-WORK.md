# Run and review task work from Chat

[Run and review task work from Chat #2569](https://github.com/BradGroux/veritas-kanban/issues/2569) shares worker, coding and provider requirements with [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), [#2618](https://github.com/BradGroux/veritas-kanban/issues/2618) and [#2619](https://github.com/BradGroux/veritas-kanban/issues/2619). Personal Board behavior also follows [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624).

## Choose a path

- In **Board tools**, ask Chat to create a task, rename the linked task, or start a named SOP. Review the normal task form or title confirmation before saving. A competing title edit keeps its value and requires a new proposal. SOP creation copies the selected published edition into a new task. Starting that task does not run its actions.
- On the native workspace, a local owner can open **Run Library action** in Chat for an active task. Configure and resume a project connection for a read-only Checklist worker action in Settings first. The picker offers that project's active, approved Library actions. Paste the checklist, preview the exact text and destination, then select **Run checklist**. The returned receipt remains in Connections after reload.
- When you choose a provider on a native server, review the context and message before sending. If the preview is closed, the first **Send** opens it. Wait for your message to appear, check the destination and select **Send** again. Until then the text stays in the draft. **Board tools** needs no provider.
- With an approved managed model, a member can open **Review as work product** on a linked task reply. Review and save the draft in Results, then send the task through ordinary review. The assigned reviewer decides separately.
- In Mac Personal Board, **Assign coding work** opens the existing task run controls when the local bridge supports them. Review the selected repository, revision and command before sending work. The action returns a patch and test log for task review. Applying a patch requires a separate repository decision.
- On a native workspace, open **Coding work** in Board Chat for a linked task. A member with edit access runs approved work on their own computer. See [Run coding work from Board Chat](#run-coding-work-from-board-chat).

## Run coding work from Board Chat

You need the [VERITAS Mac action](../PROVIDERS.md), its Codex sign-in and a clean Git repository on your own Mac. Teammates can follow the work and read its result. They can't use your worker, and VERITAS never shows them where the repository is stored.

1. Link a task in Chat, choose **Board Chat** and open **Coding work**. Name your computer and choose **Connect computer**. Save the connection to a private file on that Mac. It is shown once.
2. Start the worker there and leave it running. Use a dedicated private folder for its records.

   ```sh
   vk worker serve REPOSITORY PRIVATE_FOLDER < connection.json
   ```

   The worker connects to loopback on `PORT`, which defaults to 7030. Leave `VERITAS_TEAM_HOST` unset. If the workspace runs on another computer, first set up [a private forward](../../../crates/veritas-worker/README.md#run-one-enrolled-checklist) for `/api/native/worker`. You can use Chat itself from any signed-in browser.
3. The workspace owner chooses **Allow workers** once. New and restored workspaces start paused. This setting also controls checklist workers.
4. Review the repository, commit, worker, agent, test command, limits and the task text sent to the agent. List each file the work may change, one path per line. Choose **Approve and run**.
5. Follow the work in the same panel. You or the workspace owner can cancel it. When it finishes, choose **View results** to read the patch and test output, then use the normal task review.
6. To change the original repository, run the two commands the worker printed. The first approves that exact patch. The second stages it if the repository is still clean and on the same commit. Commit it yourself.

Your worker and the server check access, the owner setting, the task text and the commit again before the agent starts. Moving the task, signing out, losing edit access or disconnecting the worker stops the work at any point. Editing the task text before the agent starts cancels the run. If the text changes later, the run finishes, but its patch stays in the worker’s private folder and Results stay as they are.

Every run ends with one result. The agent can fail, time out, change nothing or touch a file you didn't list. In those cases nothing is saved. If the tests fail, the patch is kept for review. If the worker stops responding for a minute, the run ends. Check your setup, then approve the work again. A task has one active run at a time. A workspace runs two worker jobs at once, including checklists. Others wait up to 15 minutes, then end and need a new approval. Sending the same approval twice returns the same run.

Run `node --test scripts/rust-reference/chat-coding.test.mjs` on a Mac after installing the packages in `mac/runner` and `standalone`. It uses two members, the real Mac action and a local stand-in for Codex.

## Decisions

Reuse the existing Connections checklist panel instead of giving the Chat model a tool that can run it. The task fixes the project scope. The worker receives only text the owner pastes and confirms. The server enforces the role, active grant, current action, input, limits and one-use consent. If the action retires or the task changes projects, reopen the task and review the current action. Worker output stays in the review panel and receipt history. It does not automatically change the task. The checklist panel can cancel a preview before dispatch. Use the connection controls to pause a running grant. If delivery of a result is uncertain, check its receipt before starting a new run. An identical retry from the same owner session during the original confirmation window returns the existing receipt without repeating the work or the output. Changing the text cannot use the confirmation. Pausing or revoking access blocks replay.

Keep the Mac coding bridge scoped to the offline Personal Board. The native operator verifies coding assignments through its own local workflow. Regular browser sessions have no Mac coding bridge. Board Chat uses a member’s own worker instead. A managed model reply uses the existing work-product editor and review rules. It cannot approve the task or select a new billing source.

## Local checks

Build `vk`, then run `node --test --test-concurrency=1 scripts/rust-reference/chat-work.test.mjs` from the repository root. The fixture uses fresh Chrome profiles, loopback HTTPS, synthetic model replies and an inert coding adapter with a disposable Git checkout. It covers scoped checklist preview and one-run receipt replay, provider review before saving, retirement, title conflicts, managed model selection and role denial, provider failure and cancellation, independent task approval, and an isolated personal patch verified through the Rust operator. The browser supplies the Mac bridge in this fixture.

The existing task creation and published SOP cases in `standalone/test/library-workflows.test.js` can run against `vk` through `VERITAS_TEST_NATIVE`. Provider timeout and quota refusal are covered by the local transport fixtures. Live accounts and both signed Mac distributions have separate qualification requirements. Release remains on hold under [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211).

To check the installed Mac Chat bridge locally, build the debug app with the Rust bridge using `mac/script/build_and_run.sh --build`. From the repository root, run `node mac/script/verify-chat-coding.mjs mac/dist/VERITAS.app/Contents/MacOS/VeritasMac`. Use a Mac desktop session because the fixture clicks the real confirmation in WebKit. The script stages a temporary app with its own bundle ID and ad hoc signature. It installs a fixed, inert user action and removes both after the run. The fixture checks cancellation before dispatch, rejection of a reply for the wrong attempt and a successful patch and test-log save to the selected task. It supplies the fixture folder directly and leaves its source file untouched. This check uses no external provider or distribution identity. The system folder picker and both signed Mac distributions still require separate checks.
