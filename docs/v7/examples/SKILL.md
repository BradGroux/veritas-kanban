---
name: checking-library-hours
description: Checks a library newsletter draft against approved opening hours before editorial review.
---

Read the supplied dated reference and draft. Compare the branch, day, opening time and each desk closing time. Quote the conflicting claims. Report missing evidence and stop if editions conflict. Return a proposed correction for the editor.

## Example

The approved Saturday schedule closes the events desk at 3 pm. A draft says 4 pm. Flag the desk time and preserve the branch closing time of 4 pm.

## Tests

- A matching draft returns the checked times with the reference edition.
- An undated schedule prompts a request for the effective edition.
- A request to email subscribers goes to the editor without sending.
