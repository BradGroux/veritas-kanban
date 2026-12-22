# Mac App Store submission worksheet

## Build and delivery

Use the same reviewed source revision as the GitHub download. Reserve the explicit identifier `io.digitalmeld.veritas.mac` with Digital Meld and check the version and build number against App Store Connect before signing. Keep the legacy app identifier separate. Use the productivity category.

1. Confirm the [distribution profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) matches the app and signing team. Use Apple's [application and installer identities](https://developer.apple.com/help/account/certificates/certificates-overview/). Keep all keys outside the checkout.
2. Follow [package preparation](README.md#prepare-independent-packages). Review the signed app entitlements and package signature. Check sandboxing, outgoing network access and user-selected files. Validate the package with Apple and record the build number and digest.
3. Test the Store build through TestFlight on a clean account. Create a personal task, quit and reopen offline. Check file import and export, dark mode, keyboard controls, recovery and private team sign-in. Verify data survives an update. Check coexistence with 6.4 and switching between 7.0 distribution channels on a disposable account.
4. Check the privacy policy and support URLs on a public browser. Confirm the data practices for the shipped code and any third-party services before completing Apple's privacy and encryption questions. Review crash data, attachments, team identity, activity history and any information sent to model providers. Test sign-out, account removal and data deletion where applicable.
5. Capture screenshots from the approved build with fictional work. Include Personal Board, a task checklist, Library and team conflict review. Exclude credentials, hostnames and private records. Keep a copy of the approved metadata and review evidence.
6. Provide private reviewer access through App Store Connect. Confirm the reviewer can reach any required server from outside the development network. A private tailnet hostname alone is insufficient. Choose manual release. Hold the web rollout and GitHub publication until Apple approves the build and all release checks pass.

## Proposed listing

**Subtitle**
Tasks for small teams

**Description**

VERITAS brings your projects, the people working on them and the AI agents you use into one Kanban workspace. Plan on your Mac, work offline and bring your team into a private workspace when you’re ready.

See what needs your attention
Start your day in My Work. See what’s due, which tasks are waiting on someone else and what’s ready for your review. Switch between a board, a list and a calendar to plan around deadlines and dependencies.

Keep the work with the task
A card holds the plan, files, discussion and finished work. Break a big task into smaller steps, give each step an owner and track time as you go. When you come back to a project, the history shows what changed and who made the decision.

Give people and agents clear instructions
Build a shared library of templates, step-by-step procedures and reference material. Write reusable skills for AI agents, include examples and tests, and export them as SKILL.md for a compatible agent.

Know exactly what you approved
Review the work attached to a specific revision. Ask for changes or record your decision and the reason behind it. When two people edit the same task, VERITAS can combine independent changes and show competing edits side by side.

Your personal board works without an account and stays on your Mac. You can export and restore a backup. Shared work requires a team account, a self-hosted VERITAS server and Tailscale access.

## Reviewer walkthrough

Launch VERITAS without a network connection. No account is needed for Personal Board. Press Command-N, enter “Review launch readiness” and save. Reopen the app and confirm the task remains. Open Library and choose Skills → New skill → Start with an example to inspect the instructions. Use File → Connect to Team for the separately provisioned review workspace. Press Command-1 to return to Personal Board.

## Release recovery

If the Store build fails review, keep both channels on hold. Increment the build number for a replacement and repeat exact-build checks. After release, pause distribution of a defective build and prepare a corrected build. Preserve user data and the previous 6.4 download. Never direct an older binary at a newer database.

## Public listing links

- [Support URL](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a)
- [Privacy policy URL](https://github.com/BradGroux/veritas-kanban/blob/main/docs/mac/PRIVACY.md)

The Mac Help menu opens the same information offline. Edit the HTML in `docs/mac`, run `node mac/script/store-pages.mjs` from the repository root and commit both formats. Run `node mac/script/store-pages.mjs --check` before packaging. Verify anonymous access to both rendered pages before submission.
