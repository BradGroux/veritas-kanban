# Workspace Chat and Library workflows

## Offer a workspace model

A team server can offer a model to signed-in owners, admins and members. Configure an OpenAI-compatible Chat Completions endpoint reachable on the server's loopback interface. If the server runs in a container, loopback means that container.

- Set `VERITAS_TEAM_MODEL_URL` to the full endpoint URL.
- Set `VERITAS_TEAM_MODEL_NAME` to the model identifier.
- Set `VERITAS_TEAM_MODEL_TOKEN` through the server's secret configuration if the endpoint requires a token.
- Set `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` to the maximum number of started requests per UTC month. Failed attempts count toward the limit. The endpoint also receives an output limit of 1,024 tokens per request. Use a provider-side budget for spending limits.

Restart the server to load the configuration. In Chat, choose **Workspace model**, review the message and context, then send. Usage goes through the workspace connection. Each private chat and its pending replies belong to the signed-in account. The model returns a text reply. Choose **Agent skill** to add a saved Library skill’s instructions to the preview. Examples, test cases and linked references stay in Library.

With **Board tools**, enter **Create a task to check the launch checklist**. Choose **Review task**, check the project and title, then choose **Create task**.

On a linked task in Personal Board Chat on the Mac, choose **Assign coding work** to open the task’s run controls. Repository selection and dispatch approval happen there.

## Connect your own OpenAI account

On an HTTPS team server, the host can enable **My provider** with `VERITAS_TEAM_PERSONAL_OPENAI=1`. Team owners, admins and members can enter their own OpenAI API key. Choose **My OpenAI** and review the outgoing context before sending. This uses GPT-4.1 mini and your API account. The server keeps the key in memory for the signed-in session, up to eight hours. Disconnect, sign out or restart the server to clear it. Subscription sign-in uses the existing personal Mac paths.

Open a task in Chat and enter **Rename this task to Verify launch checklist**. Choose **Review title change** and confirm it. VERITAS checks the previous title and workspace revision before saving.

Enter **Start SOP** followed by the exact name of an active procedure. Review the proposed task and choose **Create task**. The task keeps the procedure steps from that edition.

## Save and reuse a workflow

Open **Library → Workflows → New workflow**. Name the workflow, add steps in Map or List view and preview the workflow with example inputs. Choose **Save workflow** to keep the definition in the workspace. To update it, open it from Library and choose **Save new edition**. The previous definition stays in the workspace.

Open **Workflows** from a task's More menu, a project's options menu or Chat. In Settings → Automation, choose **Library workflows**. These entries read the same workspace definitions. Archive a workflow to remove it from the pickers. Restore it from Library when needed again.

Choose **Copy workflow link** to share the saved workflow with someone who can sign in to the same workspace.

## Run or schedule a saved workflow

On a web workspace served by a VERITAS host, open a saved manual workflow from any picker. Preview the saved edition and finish the preview. Choose **Run now**, or enter a time and choose **Schedule run**. The host keeps the edition and inputs with the run. For task-linked runs, it captures the task inputs when you schedule the run and checks that the task is still available before starting.

Scheduled steps run while the host is available. The existing Open items action handles agent steps locally. Choose a workspace owner or admin for workflows that contain an approval. That person records any required decision. Open **Scheduled runs** in the workflow to refresh the result, inspect step output and see who made decisions. The Personal Board can still use the local rehearsal when the host is unavailable.

Operator workspace backups include scheduled run records. A restore keeps completed receipts and cancels pending runs. Review them before scheduling again.
