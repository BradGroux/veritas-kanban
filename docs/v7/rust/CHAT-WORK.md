# Run and review task work from Chat

[Run and review task work from Chat #2569](https://github.com/BradGroux/veritas-kanban/issues/2569) shares worker, coding and provider requirements with [#2617](https://github.com/BradGroux/veritas-kanban/issues/2617), [#2618](https://github.com/BradGroux/veritas-kanban/issues/2618) and [#2619](https://github.com/BradGroux/veritas-kanban/issues/2619). Personal Board behavior also follows [#2624](https://github.com/BradGroux/veritas-kanban/issues/2624).

## Choose a path

- In **Board tools**, ask Chat to create a task, rename the linked task, or start a named SOP. Review the normal task form or title confirmation before saving. A competing title edit keeps its value and requires a new proposal. SOP creation copies the selected published edition into a new task. Starting that task does not run its actions.
- On the native workspace, a local owner can open **Run Library action** in Chat for an active task. Configure and resume a project connection for a read-only Checklist worker action in Settings first. The picker offers that project's active, approved Library actions. Paste the checklist, preview the exact text and destination, then select **Run checklist**. The returned receipt remains in Connections after reload.
- With an approved managed model, a member can open **Review as work product** on a linked task reply. Review and save the draft in Results, then send the task through ordinary review. The assigned reviewer decides separately.
- In Mac Personal Board, **Assign coding work** opens the existing task run controls when the local bridge supports them. Review the selected repository, revision and command before sending work. The action returns a patch and test log for task review. Applying a patch requires a separate repository decision. Shared Chat has no coding bridge.

## Decisions

Reuse the existing Connections checklist panel instead of giving the Chat model a tool that can run it. The task fixes the project scope. The worker receives only text the owner pastes and confirms. The server enforces the role, active grant, current action, input, limits and one-use consent. If the action retires or the task changes projects, reopen the task and review the current action. Worker output stays in the review panel and receipt history. It does not automatically change the task. The checklist panel can cancel a preview before dispatch. Use the connection controls to pause a running grant. If delivery of a result is uncertain, check its receipt before starting a new run.

Keep the Mac coding bridge scoped to the offline Personal Board. The native operator verifies coding assignments through its own local workflow. Regular browser sessions have no Mac coding bridge. A managed model reply uses the existing work-product editor and review rules. It cannot approve the task or select a new billing source.

## Local checks

Build `vk`, then run `node --test --test-concurrency=1 scripts/rust-reference/chat-work.test.mjs` from the repository root. The fixture uses fresh Chrome profiles, loopback HTTPS, synthetic model replies and an inert coding adapter with a disposable Git checkout. It covers scoped checklist preview and replay refusal, retirement, title conflicts, managed model selection and role denial, provider failure and cancellation, independent task approval, and an isolated personal patch verified through the Rust operator. The browser supplies the Mac bridge in this fixture.

The existing task creation and published SOP cases in `standalone/test/library-workflows.test.js` can run against `vk` through `VERITAS_TEST_NATIVE`. Provider timeout and quota refusal are covered by the local transport fixtures. Live accounts, direct shared coding and both signed Mac distributions have separate qualification requirements. Release remains on hold under [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211).

To check the installed Mac Chat bridge locally, build the debug app with the Rust bridge using `mac/script/build_and_run.sh --build`. From the repository root, run `node mac/script/verify-chat-coding.mjs mac/dist/VERITAS.app/Contents/MacOS/VeritasMac`. Use a Mac desktop session because the fixture clicks the real confirmation in WebKit. The script stages a temporary app with its own bundle ID and ad hoc signature. It installs a fixed, inert user action and removes both after the run. The fixture checks cancellation before dispatch, rejection of a reply for the wrong attempt and a successful patch and test-log save to the selected task. It supplies the fixture folder directly and leaves its source file untouched. This check uses no external provider or distribution identity. The system folder picker and both signed Mac distributions still require separate checks.
