# VERITAS demonstrations

[Watch the 7.0 journeys and read the transcripts](../v7/demos/README.md).

## Earlier recordings

Use the [tagged 6.4.0 video](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/assets/demo-overview.mp4) for this historical walkthrough. The [Pages player](https://bradgroux.github.io/veritas-kanban/demo/) may lag the repository while hosted Actions are disabled. Check its bytes before sharing it as release evidence. The two repository copies in `docs/assets` and `assets` match the 6.4.0 tag.

## Recording transcript

The silent recording opens on four board columns. At two seconds, “Prepare the release candidate” opens in Plan with its description, status, type, priority, project, sprint and agent. At four seconds, Overview shows the preparation checklist. At six seconds the panel closes and the board returns.

## Maintenance

To update the public demo video and maintained screenshot/GIF set:

1. Build the macOS candidate with `VERITAS_BUILD_SHA` equal to the checkout's HEAD. Install the pinned Playwright Chromium test browser with `pnpm exec playwright install chromium` and have `ffmpeg` on `PATH`.
2. Run `pnpm docs:capture-media /absolute/path/veritas-kanban.app /absolute/path/new-capture-directory`. The directory must not exist and must be outside the checkout. The command launches an isolated authenticated packaged server, captures desktop and 390×844 mobile views, and writes the media, raw interaction frames, and original capture evidence there. It never replaces the installed app or copies media into the repository automatically.
3. Inspect every still and play both GIFs and `demo-overview.mp4`. Reject clipped controls, incomplete interactions, private content, or stale UI. A completed capture is not release acceptance.
4. Install accepted stills/GIFs under `docs/assets/v<version>/`; copy the accepted MP4 to both `assets/demo-overview.mp4` and `docs/assets/demo-overview.mp4`. Verify those copies are identical, update maintained guide references and player metadata, and verify `docs/demo/index.html` plays the video locally before committing.
5. From the clean documentation-only commit, run `pnpm docs:verify-media /absolute/path/new-capture-directory/evidence.json /absolute/path/veritas-kanban.app /absolute/path/new-capture-directory/publication.json`. It verifies the original capture, package identity, documentation-only Git delta, and exact committed bytes without rebuilding or recapturing. Follow the [media contract](../design/DOCUMENTATION-MEDIA-CONTRACT.md); app changes require a fresh build and capture. Never relabel historical preparation evidence.
6. Merge only after the release gates and visual acceptance pass. Check the Pages build commit and hosted MP4 digest separately. A merge alone does not verify the hosted player.
