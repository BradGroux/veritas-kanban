# Privacy policy

VERITAS for Mac 7.0 · Digital Meld, Inc. · December 21, 2026

Personal Board works offline without an account. Digital Meld does not receive your board when you use it locally. The Mac client includes no advertising, tracking or analytics SDKs.

## Personal work on this Mac

The app stores your profile, tasks, messages, drafts, settings and the material you save to the board in local WebKit storage. This lets you reopen your work offline. Anyone using your unlocked macOS account may be able to read it. Files you export go to the location you select.

Local data stays until cleared. To delete it, open Personal Board and choose **Workspace → Erase Personal Board**. This clears the personal board and its local recordings. If VERITAS cannot confirm removal, reopen the board to check. Erasing the board cannot be undone. It leaves original files, exports and backups wherever you saved them.

## Recordings and backups

When you attach a video to a personal task, VERITAS stores a copy on this Mac, separate from ordinary board saves. You can include a guide with written steps. Check the video, captions and guide for private details before sharing. Removing one link leaves the recording available on any other tasks that link to it.

**Download personal backup** creates an unencrypted file. It can contain conversations, files, task history and the title of a task you started but never created. If tasks have linked recordings, the backup also includes those videos and their guides. Keep the file private.

## Dictation and spoken updates

In a browser that supports local speech recognition, **Dictate title** uses the microphone and on-device US English recognition. VERITAS puts the words in the title field. Like a typed title, this text can be saved as a draft. You can type instead if you decline microphone access or local recognition is unavailable.

**Read status aloud** uses a local English voice when available. Anyone nearby may hear the task number and stage. Choose **Stop reading** to interrupt.

## Coding assignments

After confirmation, your installed action runs outside the sandbox with your account permissions. The coding client can read task text and repository contents and may send them to its provider. Tests run code from the modified checkout. Use trusted code and clients. The board stores patches and test output locally and includes them in backups. Erasing the board leaves separate client and provider records intact.

## AI on Personal Board

When you choose **On this Mac**, your Mac processes the request. VERITAS does not send a failed local request to another provider. The board saves messages and replies locally and includes them in personal backups.

For a **Pi** task review in Chat, expand the preview before sending. The optional Pi action passes your request to the local model service you configured. The action runs outside the app sandbox and can read its dedicated checkout. This is separate from assigning coding work to Pi.

For **OpenAI** and **ChatGPT via Codex**, expand the chat preview to check what you’ll share. It can include board or task details, up to 50 messages including the new message, and the selected skill’s instructions. If you switch providers, the preview can include earlier replies from another provider. VERITAS does not attach linked reference files. Check anything you paste into the chat.

Review the request before sending. If you allow follow-ups, later messages in that open conversation can go to the same provider without another confirmation. That permission ends when you close the chat, change the shared context or instructions, or reload the board. When you close the workspace, VERITAS asks pending requests to stop. After a crash, check the provider’s history before trying again. Canceling cannot recall a message already sent.

**OpenAI** sends the request to OpenAI using your API key. API charges may apply.

**ChatGPT via Codex** sends the message and approved context to OpenAI through your installed Codex client. It uses your ChatGPT login and plan limits. The coding action runs outside the app sandbox in an empty temporary folder with shell tools disabled. If your login expires, sign in again. VERITAS never switches to API billing automatically.

Enter your API key under **Settings → Personal → OpenAI**. The key stays out of your board and its backups. If you leave **Save in Keychain on this Mac** unchecked, saving removes any previous key from Keychain. The new key stays in memory until you close Personal Board, quit VERITAS, disconnect OpenAI or erase the board.

A key you save in Keychain survives restarts and board erasure. Choose **Workspace → Disconnect OpenAI** to cancel active OpenAI API requests and remove the key from memory and Keychain. This leaves your separate Codex login intact.

## Optional local server

Connect to Local Server opens an HTTP connection to 127.0.0.1 on the port you choose. Only connect to a service you trust. The server stores its work separately from Personal Board. Sign out under Settings → Access to end the session.

When you send an agent request, the server shares your message, recent conversation and board context with the configured provider. That provider may send data to another service. Review its settings before sharing sensitive information.

## When you connect to a team

The app connects over HTTPS to the server you choose. The operator receives network and session information, sign-in requests and content you submit. The server uses these to authenticate you, synchronize changes and record activity. The app can retain the server address and session on your Mac. Opening a team window leaves your personal board separate.

Team members can see shared work and shared chat according to their access. Server operators with database or backup access can read stored content, including private conversations. Check the operator’s policies before sharing sensitive information or using connected services.

When you choose **Save to team**, the server receives the video and any guide you include. People who can open the task can view them. Linking the recording to another task shares it with that task’s readers too. The server stores recordings separately from ordinary board saves. Copies can remain in server backups.

If the operator enables connections, authorized tools can receive task data or notifications about changes. Ask the operator which tools have access to your project.

Sign out under **Settings → Access** to end your team session. Contact the operator to request account removal, correction or deletion and to learn how long records are kept. Removing access can leave shared work, activity history and backups in place. Clearing Personal Board does not delete team data.

## External services and support

Your separately installed Tailscale client manages the private network connection. Web links open in your browser. Email links open in your email app. The services you choose have their own privacy practices.

In the direct download, **Check GitHub for Updates** contacts GitHub for the latest public release. GitHub receives the network request, including your IP address. VERITAS compares versions on your Mac without sending your board. In the Mac App Store version, **Open App Store for Updates** opens Apple’s app instead.

Other people can read questions and attachments you post in GitHub Q&A. Leave out private work, account details and backups.

If you email Digital Meld, we receive your email address and what you send so we can respond. Only share details needed to resolve the issue. For privacy questions or to request access, correction or deletion of your correspondence, email [contact@digitalmeld.io](mailto:contact@digitalmeld.io).

[Mac support](README.md)
