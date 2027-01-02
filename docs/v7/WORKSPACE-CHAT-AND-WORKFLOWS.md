# Workspace Chat and Library workflows

The Rust preview supports [workspace models on loopback](../../crates/veritas-api/src/task/providers/README.md#local-model-endpoint) and [personal API keys](../../crates/veritas-api/src/task/providers/README.md#personal-api-keys-on-a-team). Enable `VERITAS_NATIVE_LOOPBACK_CHAT=1` for managed endpoints. The Rust preview also supports [Google sign-in on a private team](../../crates/veritas-api/src/task/providers/README.md#google-sign-in-on-a-team). Rust stores model approvals in the workspace database. The reference server uses a separate `team-chat.sqlite` file. Live provider and signed Mac checks remain open.

## Offer a workspace model

A team server can offer a model to signed-in owners, admins and members. Configure an OpenAI-compatible Chat Completions endpoint reachable on the server's loopback interface. If the server runs in a container, loopback means that container.

- Set `VERITAS_TEAM_MODEL_URL` to the full endpoint URL.
- Set `VERITAS_TEAM_MODEL_NAME` to the primary model identifier. To offer more models through the same provider, list their IDs in `VERITAS_TEAM_MODEL_EXTRA_MODELS`, separated by commas.
- Set `VERITAS_TEAM_MODEL_TOKEN` through the server's secret configuration if the endpoint requires a token.
- Set `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` to the maximum number of started requests per UTC month. Failed attempts count toward the limit. The endpoint also receives an output limit of 1,024 tokens per request. Use a provider-side budget for spending limits.

Restart the server to load the provider and available model IDs. The primary model is approved initially. As an owner or admin, open **Settings → Access → Workspace models**, choose the models members can use and select **Save model access**. Clear all selections to suspend managed Chat. The host keeps the endpoint and token private. Keep the endpoint configuration and any token in the host's secret store.

On Rust, a [native workspace backup](rust/NATIVE.md#rehearse-native-server-recovery) includes the approved model IDs and monthly usage. It excludes queued prompts and provider credentials. After restoring, configure the endpoint again and check the approvals and request limit before anyone sends a message. On the Node reference server, preserve the separate `team-chat.sqlite` policy file with the operator's configuration.

In Chat, choose a **Workspace model** by name, review the message, workspace request limit and context, then send. Usage goes through the workspace connection. After a host restart, review any pending managed request before sending again. VERITAS keeps the request limit and requires a fresh preview. Each private chat and its pending replies belong to the signed-in account. The model returns a text reply. Choose **Agent skill** to add a saved Library skill’s instructions to the preview. Examples, test cases and linked references stay in Library.

With **Board tools**, enter **Create a task to check the launch checklist**. Choose **Review task**, check the project and title, then choose **Create task**.

Board tools summarize open work, find blockers, draft one task and start an SOP. They can't change existing tasks or add several at once. If you ask for that, nothing changes and the reply offers **New task**. Other questions need a connected AI agent. If you can connect one, the reply links to its setup.

For a text task, open Chat from the task and ask the selected provider for the work. **Review as work product** opens the existing Results editor with the reply and its attempt reference. Edit it before saving and use the task's normal review controls. Software evidence still uses the separate build and test fields. Cancel a pending request from Chat. If the connection drops, check the original request before sending again.

On a linked task in Personal Board Chat on the Mac, choose **Assign coding work** to open the task’s run controls. Repository selection and dispatch approval happen there.

## Connect your own OpenAI account

On an HTTPS team server, the host can enable **My provider** with `VERITAS_TEAM_PERSONAL_OPENAI=1`. Team owners, admins and members can enter their own OpenAI API key. Choose **My OpenAI** and review the outgoing context before sending. This uses GPT-4.1 mini and your API account. The server keeps the key in memory for the signed-in session, up to eight hours. Disconnect, sign out or restart the server to clear it. Subscription sign-in uses the existing personal Mac paths.

### Connect Google for Gemini

Register the web callback `https://<team-host>/chat/oauth/google` in a Google OAuth web client. On the team server set `VERITAS_TEAM_GOOGLE_CLIENT_ID`, `VERITAS_TEAM_GOOGLE_CLIENT_SECRET`, `VERITAS_TEAM_GOOGLE_PROJECT` and `VERITAS_TEAM_GOOGLE_MODEL`. Enable the Gemini API for the configured quota project. Each Google user must have permission to use that project for requests. Usage is charged to that project.

In a regular browser, sign in to VERITAS and choose **My provider → Connect Google**. Review Google's Cloud Platform and Gemini permissions. Return to Chat and select **My Gemini** for replies. The access token stays in memory for its issued lifetime, capped at one hour. Disconnect, sign-out, role changes and host restart clear it. For a test deployment, use a separate project and OAuth client, keep the consent screen in testing and add only the accounts taking part. Follow [Google's Gemini OAuth setup](https://ai.google.dev/gemini-api/docs/oauth).

When you select a Library Skill in Chat, VERITAS sends its instructions with the message. The preview shows those instructions and the workspace context separately. Examples and test cases stay in the Library.

### Use a Gemini API key

On an HTTPS team server, set `VERITAS_TEAM_PERSONAL_GEMINI=1`. In Chat, open **My provider**, enter your key under **Gemini**, then choose **My Gemini API**. Review what VERITAS will send before you send it. The key stays in server memory for your signed-in session for up to eight hours. Disconnect, sign out or restart the server to clear it.

The default model is Gemini 3.8 Flash. Set `VERITAS_TEAM_GOOGLE_MODEL` to choose another supported Gemini model. Leave `VERITAS_TEAM_GEMINI_CLOUD_PROJECT` unset for the Gemini Developer API. Set it to your own project ID to use Google Cloud Agent Platform instead. That mode requires a key allowed to use the Agent Platform API and a service account with permission to run the model in that project. Each endpoint uses the billing rules of the project and service it calls.

### Use Antigravity on a Mac

Sign in through the installed Antigravity CLI with your Google account. In the Mac personal workspace, choose **Google Antigravity** in Chat, or assign a coding task to it from **Run**. VERITAS uses the CLI's signed-in session. The team web callback and a Gemini API key are separate connections.

Open a task in Chat and enter **Rename this task to Verify launch checklist**. Choose **Review title change** and confirm it. VERITAS checks the previous title and workspace revision before saving.

Enter **Start SOP** followed by the exact name of an active procedure. Review the proposed task and choose **Create task**. The task keeps the procedure steps from that edition.

## Save and reuse a workflow

Open **Library → Workflows → New workflow**. Name the workflow, add steps in Map or List view and preview the workflow with example inputs. Choose **Save workflow** to keep the definition in the workspace. To update it, open it from Library and choose **Save new edition**. The previous definition stays in the workspace.

Open **Workflows** from a task's **Task actions** menu, a project's options menu or Chat. In Settings → Automation, choose **Library workflows**. These entries read the same workspace definitions. Archive a workflow to remove it from the pickers. Restore it from Library when needed again.

Use **Open workflow** to import a workflow JSON file up to 64 KiB. Review the name before replacing the current draft. **Download workflow** exports the definition, including its steps and trigger. Example values, run records and credentials stay in VERITAS.

Choose **Copy workflow link** to share the saved workflow with someone who can sign in to the same workspace.

## Run or schedule a saved workflow

On a web workspace served by a VERITAS host, open a saved manual workflow from any picker. Preview the saved edition and finish the preview. Choose **Run now**, or enter a time and choose **Schedule run**. The host keeps the edition and inputs with the run. For task-linked runs, it captures the task inputs when you schedule the run and checks that the task is still available before starting.

Scheduled steps run while the host is available. The existing Open items action handles agent steps locally. Choose a workspace owner or admin for workflows that contain an approval. That person records any required decision. Open **Scheduled runs** in the workflow to refresh the result, inspect step output and see who made decisions. The Personal Board can still use the local rehearsal when the host is unavailable.

Operator backups include scheduled runs. The Rust server holds restored runs and preserves their original status and history. The Node server marks pending runs cancelled on restore. Neither server resumes restored work automatically. Review the receipts before scheduling again.

If a model request has an uncertain outcome, check the provider’s records before sending more work. Leave the run unresolved if those records are inconclusive. On the Rust server an owner or administrator can [record the provider’s outcome](../API-REFERENCE.md#record-an-uncertain-workflow-outcome). This records the decision in the run history. It cannot recover a missing reply or resume later steps.


### Watch a task or use the workspace model

Open a saved **Task changed** or **Agent finished** workflow from a task. Finish a preview and choose **Watch this task**. The host checks about every 15 seconds. It runs once when the projected task changes or a new shared agent result appears, within 30 days. Changes that happen and are reverted between checks may be missed. The watch keeps the edition you armed. Archive the workflow or cancel the watch to stop it. For a **Webhook received** workflow, open an approved and completed receipt in Settings → Access on the host. Choose **Choose saved workflow**, preview its approved task inputs and choose **Run from approved receipt**. A workflow can use the same receipt only once. The raw webhook payload does not become model input.

To run a saved **Webhook received** workflow automatically, open **View requests** for an active webhook connection on the host. Choose **Watch for approved webhook**, select the workflow and finish its preview. Then choose **Watch for approved webhook** in **Scheduled runs**. The host uses the next eligible task receipt you approve after arming the watch. The watch runs once with the saved edition and expires after 30 days at most. Pausing the connection pauses the watch. Revoking or rotating the connection, archiving the workflow or losing owner access cancels it. Use **Cancel run** in **Scheduled runs** to stop it yourself.

The host can enable live model steps by setting `VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS` to a positive daily request limit and configuring its workspace model. An owner or admin must opt in when scheduling or arming a run. Only the reached step's configured instruction and selected input go to the model. The run records the reply or an uncertain outcome. An uncertain call never retries automatically. Cancelling stops later steps. A request already sent to the provider may still finish or incur charges. Without the live option, workflow steps keep using the local Open items action.
