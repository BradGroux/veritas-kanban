# Keyboard and announcement checks for Personal and shared boards

The focused [RS17 browser check](https://github.com/BradGroux/veritas-kanban/issues/2624) compares the same keyboard task journey on the frozen reference and the native preview. It covers eight combinations per host. Each combines a shared or Personal board, a 390 or 1280 pixel viewport, and light or dark appearance.

From `standalone`, run the [Chrome fixture](../../../scripts/rust-reference/accessibility.test.mjs) with a current local Chrome and the pinned Playwright dependencies. Use a WebAssembly-enabled build for the native run. Disable any inherited `VERITAS_TEST_NATIVE` setting for the frozen reference run.

```sh
env -u VERITAS_TEST_NATIVE node --test ../scripts/rust-reference/accessibility.test.mjs
VERITAS_TEST_NATIVE=/absolute/path/to/vk node --test ../scripts/rust-reference/accessibility.test.mjs
```

For the [Mac offline bundle check](../../../scripts/rust-reference/accessibility-mac.test.mjs), run this from the repository root with the Mac assembly dependencies and Playwright WebKit installed.

```sh
node --test scripts/rust-reference/accessibility-mac.test.mjs
```

## What the checks verify

- Open New task with Enter and use Escape to return to its button. Use the N shortcut to start again. Chromium exposes the title as a named, required textbox. A rejected blank title returns focus to that field.
- Add, move and remove checklist items by keyboard. Chromium's accessibility tree includes the live status text, with polite delivery and atomic updates. Focus follows the affected item. The form stays within the viewport and exposes visible keyboard focus.
- Save the task, rename it with F2, cancel one rename, then save another. Focus returns to the title control and Back returns to the task on the board. Reopen and reload to check the saved title and checklist order.
- Load Personal once, stop its local server and reload offline. The native case calls the cached Rust module. No Personal case sends an HTTP write. Shared saves go to the local test host and the shared cases do not request Personal rules.

## Finding and fix

The frozen reference and the original native build moved focus to the document body after saving a title edit. The task editor had queued focus restoration as a microtask. Chrome could run it before the submit event reached the board handler that redraws the task. The native and Mac offline builds now use the same asset change to restore focus after submission. The callback checks that the editor closed, the same task is still open and the user has not moved focus elsewhere. This keeps the existing drawer and form controls. Moving focus to the page heading would add an extra Tab to return to the title control. The frozen reference files are preserved.

On local Chrome 159.0.8154.113, the frozen reference reproduced that focus loss in all eight combinations. The corrected native preview passed all eight with the focus check enabled. The assembled Mac offline page also passed the title rename and focus check in Playwright WebKit. These results apply to the development preview and assembled page tested here.

## Evidence limits

These are browser automation checks of real keyboard actions, visible focus and the Chrome accessibility tree. They establish which status text and semantics Chromium provides. They do not establish what assistive technology speaks, the spoken order, or the ease of navigating with a screen reader. The Playwright WebKit check runs the assembled offline Mac page. It does not run an installed or signed Mac app.

Manual screen-reader verification remains open. On each signed Mac distribution and a supported browser, use VoiceOver to open New task, leave the required title blank once, add and move a checklist item, and save and reopen the task. Record whether the title field, validation message, each checklist status and the return to the title are announced once and in order. Repeat shared and offline Personal, and record the exact device, build, reader and browser versions. The overall release check also covers other screens and zoom conditions. [Mac acceptance](../mac-acceptance.md) · [Full verification](../../../standalone/README.md#verification)
