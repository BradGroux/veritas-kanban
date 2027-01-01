# VERITAS 7 browser demos

Open [the gallery](index.html) in a browser from the checkout or use the [recordings and walkthroughs](../v7/demos/README.md) on GitHub. Start with the [GitHub issue import and review](../v7/demos/README.md#review-a-github-import). The example includes two repositories, a repeat import and a separate reviewer.

These videos show an earlier version of VERITAS 7. For planning, project guides, demo recording and automation, see the [current walkthroughs](../v7/JOURNEYS.md).

Use the walkthroughs to check outcomes and recovery. The phone recording uses a narrow browser viewport. For a question, share the clip name and the step you reached in [Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Remove private details first.

## Maintaining the gallery

Use fictional accounts, a disposable workspace and a fresh browser profile. Reproduce the steps from the transcript. Check the exported recording for legibility, captions, unintended typing and private content before committing it. Include a text walkthrough in the index and handbook. Run the gallery test from standalone with Chrome and the npm dependencies installed.

```sh
node --test test/gallery.test.js
```

The test checks that every MP4 appears in the gallery and handbook. Chrome plays each video to the end at 4× speed and decodes each GIF. Native Mac captures need separate release evidence. The [6.4 gallery instructions](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs/demo) remain available at the tag.
