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

Organize your own projects offline or work with a small team on a private server. Start with a task title, add a checklist and due date, and see what needs attention in My Work.

Save a recurring procedure in the Library. Reuse it for your next newsletter or release review. When teammates edit the same task, review competing changes before choosing what to keep.

Personal boards stay on this Mac. Shared work requires a separately configured VERITAS team server, Tailscale access and a team account.

## Reviewer walkthrough

Launch VERITAS without a network connection. No account is needed for Personal Board. Press Command-N, enter “Draft the June newsletter” and save. Reopen the app and confirm the task remains. Open Library and choose SOPs to inspect the newsletter procedure. Use File → Connect to Team for the separately provisioned review workspace. Press Command-1 to return to Personal Board.

## Release recovery

If the Store build fails review, keep both channels on hold. Increment the build number for a replacement and repeat exact-build checks. After release, pause distribution of a defective build and prepare a corrected build. Preserve user data and the previous 6.4 download. Never direct an older binary at a newer database.

## Public listing links

- [Support URL](https://github.com/BradGroux/veritas-kanban/blob/main/docs/mac/README.md)
- [Privacy policy URL](https://github.com/BradGroux/veritas-kanban/blob/main/docs/mac/PRIVACY.md)

The Mac Help menu opens the same information offline. Edit the HTML in `docs/mac`, run `node mac/script/store-pages.mjs` from the repository root and commit both formats. Run `node mac/script/store-pages.mjs --check` before packaging. Verify anonymous access to both rendered pages before submission.
