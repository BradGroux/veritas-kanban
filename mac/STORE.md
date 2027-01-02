# Mac App Store submission worksheet

Use the universal build with the Rust core linked into `VeritasMac`. The Store and Direct copies start from the same executable. Verify offline startup, sandbox access and the external action on the installed Store build separately. See the [7.0 Rust requirements](../docs/v7/rust/README.md).

## Build and delivery

Use the same reviewed source revision as the GitHub download. Reserve the explicit identifier `io.digitalmeld.veritas.mac` with Digital Meld and check the version and build number against App Store Connect before signing. Keep the legacy app identifier separate. Use the productivity category.

1. Confirm the [distribution profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) matches the app and signing team. Use Apple's [application and installer identities](https://developer.apple.com/help/account/certificates/certificates-overview/). Keep all keys outside the checkout.
2. Follow [package preparation](README.md#prepare-independent-packages). Review the signed app entitlements and package signature. Check sandboxing, outgoing network access and user-selected files. Validate the package with Apple and record the build number and digest.
3. Test the Store build through TestFlight on a clean account. Create a personal task, quit and reopen offline. Check file import and export, dark mode, keyboard controls, recovery and private team sign-in. Verify data survives an update. Check coexistence with 6.4 and switching between 7.0 distribution channels on a disposable account.
4. Check the privacy policy and support URLs on a public browser. Confirm the data practices for the shipped code and any third-party services before completing Apple's privacy and encryption questions. Review crash data, attachments, team identity, activity history and any information sent to model providers. Test sign-out, account removal and data deletion where applicable.
5. Capture screenshots from the approved build with fictional work. Include Personal Board, a task checklist, Library and team conflict review. Capture Personal Board and a team conflict separately. The ten local server screenshots alone do not cover these views. Exclude credentials, hostnames and private records. Keep a copy of the approved metadata and review evidence.
6. Provide private reviewer access through App Store Connect. Confirm the reviewer can reach any required server from outside the development network. A private tailnet hostname alone is insufficient. Choose manual release. Hold the web rollout and GitHub publication until Apple approves the build and all release checks pass.

Run `node scripts/validate-release.mjs --version 7.0.0 --source-only --skip-build-output` from the repository root before copying the listing. It checks the [30-character subtitle](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/) and [4,000-character description](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/), including paragraph breaks. Compare both saved fields with the reviewed text in App Store Connect before submitting.

## Proposed listing

**Subtitle**
Kanban for teams and AI agents

**Description**

VERITAS is a Kanban app for managing projects on your own, with your team, and with AI agents. You can write skills for your agents, keep the work they deliver with the original request, and see who approved each version. Your personal board works offline without an account.

Working with AI agents

Coding work is an optional setup for developers. Boards, checklists, the Library, team servers and Ask AI work without it.

On your personal board, open a task and choose More → Run → Assign coding work. If Run is hidden, choose Agent ready in Settings → Find settings → General. Choose a client and test command, then select a clean Git repository. Claude Code, Pi, Codex and GitHub Copilot work on a copy. Review the patch and test results on the task, then decide what to apply.

For coding work, install Git, Node.js 24 or later, the VERITAS user script and your coding client separately. The script runs with your Mac account permissions. Your client may send code to its provider and incur charges.

If you keep giving an agent the same instructions, save them as a skill in your Library. Describe when to use it, include an example of what you want back, and add a test case. Preview the skill on your Mac and download it as SKILL.md for your agent. Linked references stay in VERITAS unless you share them separately.

For work that needs someone’s approval, set up a procedure. Spell out what the agent should do, what it needs to show you when it’s done, and who gets the final say. Use that procedure to prepare a task. You’ll still see who owns the task and who’s reviewing it.

Open a task and choose More → Run → Ask AI. Pick a skill from your Library, edit the message, and send it. You can come back to the reply in the task’s chat history.

Choose On this Mac to work offline with Apple Intelligence on a supported Mac running macOS 26 or later. Use ChatGPT through the Codex action or enter an OpenAI API key. Preview the messages and project details before you send them. Approve one message or allow follow-ups until you close the chat or change context. API charges may apply. Chat and coding assignments both work without a VERITAS server.

Planning your day

Press Command-N, give your task a name, and save it. You can fill in the details later.

Keep ideas in the backlog until you’re ready to work on them. On the board, you can see what’s in progress, what’s waiting on someone else, and what’s ready for review. A card can show the next check or what’s blocking the task.

My work lists your assignments and review requests across projects. You can also switch to a calendar, see who’s working on what, and track how much time you’re spending on each project.

Working with a team

Assign a task to a teammate and choose who’ll review it. Teammates can see the request, shared comments, files and work submitted for review.

If you ask for changes, your reason stays with the version you reviewed. When the work comes back, you can pull up the previous version and compare the two.

You can edit a task while a teammate has it open. If you change the due date and they update the description, VERITAS keeps both changes. If you both change the due date, you get to pick which one to keep.

Reusable checklists and procedures

If you’re copying the same checklist from one task to the next, save it as a template. If the order matters, or someone needs instructions to do the job, write a procedure and link the reference material. You can update the procedure without changing the instructions on tasks you’ve already started.

Where your data lives

Your personal board lives on your Mac. You can back it up to a file and check what’s in it before restoring it on a new Mac.

Your team’s workspace lives on your own VERITAS server. Connect to your team’s Tailscale network, choose Connect to Team from the File menu, and sign in with your team account. It opens in a separate window. Connecting to a team doesn’t share your personal board.

Import issues from a GitHub, Jira or Linear export. Check the preview for duplicates before saving.

## Reviewer walkthrough

Launch VERITAS without a network connection. No account is needed for Personal Board. Press Command-N, enter “Review launch readiness” and save. Reopen the app and confirm the task remains. Open Library and choose Skills → New skill → Start with an example to inspect the instructions. Reconnect to the network and follow the private access instructions in App Store Connect. Choose File → Connect to Team and enter the isolated review server’s hostname. Press Command-1 to return to Personal Board.

For coding assignments, install the separate user action from `mac/runner/` and follow the provider walkthrough in `docs/v7/PROVIDERS.md` in a disposable repository. Check the confirmation before allowing the action to run outside the sandbox. The signed app includes no coding client. Use a test account for a live run and keep credentials out of review notes and task text.

## Release recovery

If the Store build fails review, hold the web rollout, GitHub download and Store release. Increment the build number for a replacement and repeat exact-build checks. After release, pause distribution of a defective build and prepare a corrected build. Preserve user data and the previous 6.4 download. Never direct an older binary at a newer database.

## Public listing links

- [Support URL](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a)
- [Privacy policy URL](https://github.com/BradGroux/veritas-kanban/blob/main/docs/mac/PRIVACY.md)

The Mac Help menu opens bundled copies of the support and privacy pages offline. Q&A needs an internet connection. Edit the HTML in `docs/mac`, run `node mac/script/store-pages.mjs` from the repository root and commit both formats. Run `node mac/script/store-pages.mjs --check` before packaging. Before submission, open the support and privacy links above in a signed-out browser. Confirm that support opens Q&A and that the public policy matches the packaged policy, including the sections on coding assignments, on-device processing, ChatGPT via Codex, OpenAI consent and key storage. A working link can still lead to an older policy.
