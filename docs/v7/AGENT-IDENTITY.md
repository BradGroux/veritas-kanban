# How agents fit into a team

An agent has its own name and one responsible person. It is never an account. This design covers [agent identity and inbox](https://github.com/BradGroux/veritas-kanban/issues/2645). To set one up, follow [agent tools](AGENT-TOOLS.md).

## Ownership

The person who creates an agent's first token owns the agent. Only owners and admins can create one. Activity, history, comments and the audit log show the agent and that person. Ownership can't be transferred, so a past entry always names the person who was responsible.

## Permissions

An agent gets its access from a token: one project, separate read, create and comment permissions, and 7, 30 or 90 days. An agent can have tokens for several projects. It never inherits its owner's access.

People keep every decision. An agent can't be a task's owner or reviewer. It can't edit, complete, approve or send back a task, or reply in a review round. Its comments don't count toward a review quorum, even if one says "approved". A person can approve work an agent helped with, under the usual review rules.

## Requests and inbox

A person can ask an agent to work on a task or to review it. This adds the task to the agent's inbox and shows the agent on the task. It doesn't change the owner or reviewer.

The inbox gives one reason per item: assigned, mentioned, review requested or unblocked. Only people create items, so two agents can't keep each other busy. Only the agent clears them. Items on tasks outside the token's project are hidden.

## Replies

VERITAS remembers the newest comment it has shown each agent on a task. If there are newer ones when the agent comments, it gets them back once instead of posting. This applies to agents only. People can already see the conversation.

## Starting on new work

The owner can let new work start their agent, up to a daily limit. The command stays on the owner's computer. This follows the same pause switch and two-job limit as other workers. An admin can turn it off but can't turn it on for someone else. See [how to set it up](AGENT-TOOLS.md#start-your-agent-when-work-arrives).

## Names

- An agent's name is unique among agents and can't match a person's name or username. Letter case is ignored.
- People mention it by handle. "Launch Helper" is `@launch-helper`. A name with letters outside A to Z has no handle and still works everywhere else.
- A new person can't take the username of an agent in use.
- After you remove an agent, only you can use its name again. It continues as the same agent.

## Removal

An agent stops at the next request after any of these:

- Someone revokes its last token or removes the agent.
- Its owner is removed, loses admin access, or changes or resets their password.
- Its tokens expire.

Tokens that end with their owner's access don't come back if that access returns. Create a new one.

## History

Removing an agent keeps its name and its owner's name on everything it did. Tasks and comments it created stay. History export and backups include the agent.

## What this leaves out

VERITAS doesn't offer agents that read every project, tokens that never expire or work that lands without a person's review.
