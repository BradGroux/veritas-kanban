# Community library practice kit

Use an isolated project. The CSV and JSON files are issue imports. The Markdown files are examples to inspect and adapt.

## Import two tasks

In **Projects → Import issues**, choose [Jira CSV](jira.csv), [Linear CSV](linear.csv) or [GitHub JSON](github.json) and the corresponding source format. Each file should yield two new rows in an empty project. Confirm the ID and title columns. Apply once, then preview again to check duplicate handling. Use Review batch before undoing an import.

## Fill the Library

```mermaid
flowchart LR
  S[Saturday schedule] -->|Reference| P[Newsletter SOP]
  S -->|Reference| K[Hours checking skill]
  L[Look up hours action] -->|Allowed operation| A[Agentic SOP]
  P -->|Start| T[Newsletter task]
  A -->|Prepare| U[Copy review task]
  T --> D[Draft]
  D --> U
  U --> H[Human review]
```

| Item | Sample fields | Check |
| --- | --- | --- |
| Reference | Saturday schedule, effective 1 May 2027. Central branch opens at 10 am and closes at 4 pm. Events desk closes at 3 pm. | Link to the newsletter SOP. Open it from the procedure. |
| Action | Look up approved hours when preparing copy. Input is the branch and date. Return the matched schedule and edition. Read only the supplied schedule. Ask an editor on missing or conflicting dates. | Try an unknown branch. Stop without inventing a time. |
| Task template | Prepare Saturday notice. Confirm Saturday hours, include the events desk closing time, save the local draft. | Change a check on the new task. Verify the shared template stays intact. |
| Business SOP | Prepare the newsletter when hours change. Check the schedule, write the notice, ask Eli for approval. Require the dated source and saved draft. | Start a task, then revise the SOP and compare the pinned edition. |
| Agentic SOP | Have a copy reviewer compare the draft with the reference using the lookup action. Return discrepancies to Eli for approval. | Prepare the task and verify the allowed action and human reviewer. |
| Skill | Copy [checking-library-hours](SKILL.md) into the corresponding name, description, instructions, examples and test fields. | Test a matching draft, a wrong time and a missing date. |
| Project instructions | Adapt [AGENTS.md](AGENTS.md) for a tool that reads project instructions. Review before copying into any provider profile. | Confirm the agent has only the intended inputs. |

## Review a revision

**Draft** — “Central is open Saturday from 10 am to 4 pm. The events desk closes at 4 pm.”

**Change request** — “The 1 May schedule closes the events desk at 3 pm. Correct only the second sentence.”

**Revised result** — “Central is open Saturday from 10 am to 4 pm. The events desk closes at 3 pm.”

**Decision** — “Approved. I checked both closing times against the 1 May schedule.”

**Handoff** — “Sam owns the draft. Eli approved revision two. The notice still needs a publication date. No email has been sent.”

[Practice the whole journey](../JOURNEYS.md)
