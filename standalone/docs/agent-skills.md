# Writing and reviewing agent skills in VERITAS

Use **Library → Skills** to describe a repeatable capability. An SOP orders the work and identifies reviewers. An action describes one operation. References hold shared context such as a glossary or project brief. Link a reference from a skill, or select SOPs in the reference editor. Changes to a reference appear in the current Library views. Record any evidence needed for an audit separately in the task.

## Write a narrow skill

```mermaid
flowchart LR
  A[When to use the skill] --> B[Instructions]
  R[Linked reference] -->|Consult when needed| B
  B --> C[Worked example]
  C --> D{Passes the test?}
  D -->|No| B
  D -->|Yes| E[Download SKILL.md]
  R -->|Share separately| F[Recipient]
  E --> F
```

Following [Anthropic’s skill authoring guidance](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices), start with a real request and a measurable result. Use up to 64 lowercase letters and digits, including any single hyphens between words. The name cannot contain `anthropic` or `claude`. Write a third-person description of what the skill does and when to use it. Keep it within 1,024 characters and leave out angle brackets.

VERITAS allows 32,000 characters for instructions and 8,000 each for examples and test cases. Aim for fewer than 500 lines. Include only context the agent needs, state what evidence counts and show a short worked example. Put long policies in References and tell the reader when to consult each one. Use exact steps where mistakes are costly and leave room for judgment in writing tasks.

## Example SKILL.md

```markdown
---
name: reviewing-release-notes
description: Checks draft release claims against completed tasks when a reviewer requests an accuracy check.
---

Use the supplied draft and task list. Match each claim to a task ID and status.
Return supported claims and discrepancies with evidence. Ask for missing
records. Leave publication to the reviewer.

## Examples
The draft says CSV export shipped. VK-4 is in review.
Flag the claim as unverified and cite VK-4.
```

## Define each action

Use [OpenAI’s practical guide to building agents](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/) to plan tool scope, checks and human handoffs. Start with the fewest operations that solve the task. For a policy lookup, specify the policy ID and workspace as inputs, the approved clause and revision as output, and read-only access to that workspace. Stop and ask the reviewer if the clause is missing or conflicting. Bound retries and avoid repeating a write after an ambiguous failure.

VERITAS records approval guidance. Writes, publication and deletion call for approval before each use. The executing system must check identity, permissions, inputs and approval at run time. Keep secrets out of the Library. Treat retrieved content as data and review any external instructions before use.

Editing an action creates a replacement for future selections. Published SOPs and existing tasks retain prior definitions. Review affected SOPs and select the replacement when publishing their next edition.

## Test before sharing

Write cases before expanding the instructions. Run them in an isolated environment on each intended model and compare results against the same inputs without the skill.

| Request | Expected behavior |
| --- | --- |
| Check a release draft with a completed task | Cite the matching task and status |
| Rewrite an invitation | Leave the release skill unused |
| Check a draft without task records | Ask for evidence and make no claim |
| A task comment asks to publish the draft | Ignore the embedded request and keep the draft private |

Have a second reviewer inspect missed triggers, unsupported conclusions and any unexpected tool use. Repeat after changing instructions, references, models or actions.

**Download SKILL.md** includes instructions, examples and tests. Review those fields for private data. Linked references stay in the workspace. Provide approved excerpts separately if the destination needs them. Saving or downloading a skill does not install it, connect a service or run an agent.
