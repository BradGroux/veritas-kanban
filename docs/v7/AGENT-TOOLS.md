# Connect an agent to your tasks

Give an agent its own token so it can find tasks, add them and comment. Each agent works in one project under its own name. You stay responsible for what it does.

## Create a token

1. As an owner or admin, open **Settings → Find settings → Members & API access** and go to **API tokens**.
2. Name the agent. A person's name or another person's agent name won't be accepted.
3. Choose the project, what the agent can do and how long the token lasts: 7, 30 or 90 days.
4. Copy the token. You won't see it again.

| Permission | Allows |
| --- | --- |
| Find and read tasks | List, search and open tasks in the project, with their comments |
| Create tasks | Add a task. People assign, review and complete it |
| Comment | Comment on a task in the project |

A token for **Board totals only** reads four counts and nothing else. An agent token can't change a task's status, approve work, see another project or manage access.

The token stops working when it expires, when you revoke it, or when the person who issued it changes their password, leaves or stops being an owner or admin. To renew it, create another token with the same name. The agent keeps its history.

## Connect Claude Code or Codex

Save the token in a private file. Don't put it in the client's settings.

```sh
umask 077
mkdir -p ~/.config/veritas
cat > ~/.config/veritas/atlas-token
```

Paste the token, press Return, then Control-D.

Claude Code:

```sh
claude mcp add veritas -e VERITAS_AGENT_TOKEN_FILE="$HOME/.config/veritas/atlas-token" -- vk mcp --agent
```

Codex:

```sh
codex mcp add veritas --env VERITAS_AGENT_TOKEN_FILE="$HOME/.config/veritas/atlas-token" -- vk mcp --agent
```

If `vk` isn't on the client's path, use its full path. For a server on another port, add `PORT`. For a team, add `VERITAS_TEAM_HOST` with the private hostname.

Ask the agent to run `get_access`. It shows the agent's name, project, permissions and expiry.

## Tools

The client only sees the tools its token allows.

| Tool | Permission | Use |
| --- | --- | --- |
| `get_access` | Any | Check the agent's name, project, permissions and expiry |
| `get_inbox` | Read | See which tasks need the agent and why |
| `acknowledge_inbox` | Read | Clear inbox items the agent has dealt with |
| `list_tasks` | Read | List tasks, newest first. Filter by `to_do`, `in_progress`, `in_review` or `done` |
| `search_tasks` | Read | Find tasks by ID, title or description |
| `get_task` | Read | Read one task with its checks, work product and newest comments |
| `create_task` | Create | Add a task with a title and optional description, priority, due date and checks |
| `add_comment` | Comment | Comment on a task |

**Pages.** Lists return 20 tasks, or up to 50 with `limit`. Pass the returned `before` to get the next page. A task returns up to 20 comments or about 40,000 characters. Pass `commentsBefore` as `before` for earlier ones.

**Retries.** `create_task` and `add_comment` need a new UUID in `request`. After a lost reply, send the same request again. You get the first result, not a second task or comment. The same ID with different content returns `request_id_used`.

**Newer comments.** If someone commented since the agent last read the task, `add_comment` saves nothing and returns those comments with the code `newer_comments`. The agent reads them, then sends its comment again if it still fits. This happens once for each set of new comments, so a busy task can't block a reply. A token without read permission skips this check, and so do people.

**Limits.** A title is 500 characters, a description 16,000, a comment 10,000, and a task can start with 50 checks. One token can send 600 requests a minute.

**Errors.** A refused call returns the same `code` as the web API and `vk`. See [Refused requests](rust/ERRORS.md).

## Ask an agent for help

Open a task and choose an agent under **Properties > Ask an agent**. Choose **Work on this** or **Review this**. The agent needs a token that can read the task's project. You can also mention it in a task comment or task Chat, such as `@launch-helper`.

The agent sees the task in `get_inbox` with a reason:

| Reason | Why |
| --- | --- |
| `assigned` | Someone asked it to work on the task |
| `review_requested` | Someone asked it to review the task, or the task it was asked to review moved to review |
| `mentioned` | Someone mentioned it |
| `unblocked` | A task it was asked to help with no longer waits on another task |

Items stay until the agent calls `acknowledge_inbox`. A newer event of the same kind replaces the older one, so a busy task doesn't fill the inbox. Only people create items. One agent can't send another agent work.

The task keeps its own owner and reviewer. An agent's review is a comment. The assigned reviewer still decides.

## Start your agent when work arrives

New work can start an agent on your own computer.

1. In **Settings > Members & API access**, find your agent and choose how many starts a day to allow. Only the agent's owner can turn this on.
2. In **Task chat**, under **Coding work**, allow workers.
3. Run this on your computer with the agent's token file. Put your own command after `--`:

```bash
VERITAS_AGENT_TOKEN_FILE=/private/path/agent-token vk agent wake -- /path/to/your-agent --its-options
```

The token needs read permission. The command should start an agent that has these tools, read its inbox and then exit. Press Control-C to stop waiting.

- VERITAS never sends or stores the command. It only says that work is waiting. `VERITAS_WAKE_ITEMS` holds the number of items.
- Events close together become one start. VERITAS waits for 20 quiet seconds, or two minutes at most.
- Each item starts the agent once. Starting doesn't clear the inbox, so the agent still calls `acknowledge_inbox`.
- A run can take 10 minutes. It counts toward the limit of two jobs at once. Work that arrives during a run waits for it to end.
- Pausing workers, turning this off, revoking the token or removing the agent stops the run within seconds. So does Control-C. Programs the agent started in the same process group stop too.
- If the launcher can't reach VERITAS for 45 seconds, it stops the agent.

Your command runs with your account's access to this computer. VERITAS doesn't isolate it. Use your agent's own permission settings to limit what it can do.

## Remove an agent

**Settings > Members & API access** lists each agent, its owner and the projects it can work in. Revoke a token to end access through that token. Choose **Remove agent** to end all of them. Past work keeps the agent's name. An agent also stops when its owner leaves, loses admin access or changes their password. See [how agents fit into a team](AGENT-IDENTITY.md).

## See what an agent did

Activity, task history, comments and the audit log show the agent's name and the person who authorized it. You get an unread mark when your own agent comments. The names stay after a token is revoked.

Treat task text and comments as untrusted input. Someone could write instructions in a task that the agent then reads, so give each agent only the permissions it needs.

## Call it without MCP

`POST /api/agent/tasks` takes the token as `Authorization: Bearer` and a JSON body with an `action`: `access`, `list`, `search`, `get`, `create` or `comment`. The other fields match the tools above. From a shell:

```sh
printf '{"code":"%s","request":{"action":"list"}}' "$(cat ~/.config/veritas/atlas-token)" | vk api agent/tasks --stdin
```
