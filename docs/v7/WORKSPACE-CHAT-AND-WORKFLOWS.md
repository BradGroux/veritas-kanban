# Workspace Chat and Library workflows

## Offer a workspace model

A team server can offer a model to signed-in owners, admins and members. Configure an OpenAI-compatible Chat Completions endpoint reachable on the server's loopback interface. If the server runs in a container, loopback means that container.

- Set `VERITAS_TEAM_MODEL_URL` to the full endpoint URL.
- Set `VERITAS_TEAM_MODEL_NAME` to the model identifier.
- Set `VERITAS_TEAM_MODEL_TOKEN` through the server's secret configuration if the endpoint requires a token.
- Set `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` to the maximum number of started requests per UTC month. Failed attempts count toward the limit. The endpoint also receives an output limit of 1,024 tokens per request. Use a provider-side budget for spending limits.

Restart the server to load the configuration. In Chat, choose **Workspace model**, review the message and context, then send. Usage goes through the workspace connection. Each private chat and its pending replies belong to the signed-in account. The model returns a text reply.

With **Board tools**, enter **Create a task to check the launch checklist**. Choose **Review task**, check the project and title, then choose **Create task**.

On a linked task in Personal Board Chat on the Mac, choose **Assign coding work** to open the task’s run controls. Repository selection and dispatch approval happen there.

## Save and reuse a workflow

Open **Library → Workflows → New workflow**. Name the workflow, add steps in Map or List view and preview the workflow with example inputs. Choose **Save workflow** to keep the definition in the workspace. To update it, open it from Library and choose **Save new edition**. The previous definition stays in the workspace.

Open **Workflows** from a task's More menu, a project's options menu or Chat. In Settings → Automation, choose **Library workflows**. These entries read the same workspace definitions. Archive a workflow to remove it from the pickers. Restore it from Library when needed again.

The workflow screen shows previews and supported local rehearsals. Saving a workflow does not schedule events or dispatch general-purpose agents.
