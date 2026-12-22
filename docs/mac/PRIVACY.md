# Privacy policy

VERITAS for Mac 7.0 · Digital Meld, Inc. · December 21, 2026

Personal Board works offline without an account. Digital Meld does not receive your board when you use it locally. The Mac client includes no advertising, tracking or analytics SDKs.

## Personal work on this Mac

The app stores your profile, tasks, messages, drafts, settings and any material you import in local WebKit storage. This lets you reopen your work offline. Anyone using your unlocked macOS account may be able to read it. Files you export go to the location you select.

Local data stays until cleared. To delete it, open Personal Board and choose **Workspace → Erase Personal Board**. This cannot be undone. Separately remove exported files and any backup copies you control.

## Coding assignments

After confirmation, your installed action runs outside the sandbox with your account permissions. The coding client can read task text and repository contents and may send them to its provider. Tests run code from the modified checkout. Use trusted code and clients. The board stores patches and test output locally and includes them in backups. Erasing the board leaves separate client and provider records intact.

## AI on Personal Board

On this Mac processes requests on the device. VERITAS does not send a failed local request to another provider. The board saves messages and replies locally and includes them in personal backups.

If you select OpenAI, review the request before every send. It can include board or task details, up to 50 recent messages and the selected skill. Linked reference files stay on your Mac. Sending shares the displayed content with OpenAI under your API account. Canceling after dispatch cannot recall submitted data.

VERITAS keeps your API key in memory outside the board. Choose **Workspace → Disconnect OpenAI** or quit to clear it. Only enter the key in the native OpenAI prompt.

## Optional local server

Connect to Local Server opens an HTTP connection to 127.0.0.1 on the port you choose. Only connect to a service you trust. The server stores its work separately from Personal Board. Sign out under Settings → Access to end the session.

When you send an agent request, the server shares your message, recent conversation and board context with the configured provider. That provider may send data to another service. Review its settings before sharing sensitive information.

## When you connect to a team

The app connects over HTTPS to the server you choose. The operator receives network and session information, sign-in requests and content you submit. The server uses these to authenticate you, synchronize changes and record activity. The app can retain the server address and session on your Mac. Opening a team window leaves your personal board separate.

Team members can see shared work and shared chat according to their access. Server operators with database or backup access can read stored content, including private conversations. Check the operator’s policies before sharing sensitive information or using connected services.

Sign out under **Settings → Access** to end your team session. Contact the operator to request account removal, correction or deletion and to learn how long records are kept. Removing access can leave shared work, activity history and backups in place. Clearing Personal Board does not delete team data.

## External services and support

Your separately installed Tailscale client manages the private network connection. External links open in your browser. The services you choose have their own privacy practices.

If you contact Digital Meld, we receive your email address and what you send so we can respond. Only share details needed to resolve the issue. For privacy questions or to request access, correction or deletion of your correspondence, email [contact@digitalmeld.io](mailto:contact@digitalmeld.io).

[Mac support](README.md)
