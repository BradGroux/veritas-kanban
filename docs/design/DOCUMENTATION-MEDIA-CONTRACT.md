# Documentation media capture contract

## VERITAS 7

Follow the [signed Mac capture procedure](../v7/mac-acceptance.md) and [browser walkthroughs](../v7/demos/README.md). Record the source revision and package digests with the evidence. Run the release validator against both packages and the original native and media manifests. Recapture after a build or revision change.

Check all four Mac appearance and size combinations. Review each screenshot for clipping, unexpected data and incorrect state. Play both timed snapshot sequences through the final frame and compare each transition to the task history. Keep them labeled as snapshot sequences. For each browser recording, repeat the steps in a fresh workspace and compare the visible controls, example text and final state. Replace stale recordings before approval. Hash and decoding checks alone cannot establish that a journey still works.

For 7.0, use `scripts/native-ui/webkit-run.mjs` for Mac captures. The older `scripts/native-ui/run.mjs`, `scripts/native-ui/board-performance.mjs` and `scripts/docs-media/run.mjs` expect Electron and its server. Use a separate 6.4 checkout to reproduce those captures.

[Earlier Electron capture instructions](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/design/DOCUMENTATION-MEDIA-CONTRACT.md) apply only to that release line.
