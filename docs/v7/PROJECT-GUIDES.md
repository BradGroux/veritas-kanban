# Draft a guide from project records

The extraction commands use the current source CLI. Verify replacement commands and optional readers before changing automation. See the [7.0 Rust requirements](rust/README.md).

In the local 7.0 preview, open **Project options → Document this project**. You can also start from **Task actions** or **Library → Skills**. Select only the records and files you have permission to use.

## Check your sources

1. Enter the audience. For example, a finance teammate who checks renewal prices.
2. If you already have a pricing procedure and a reference for the annual rate, select them. To include local material, use **Choose files** or **Choose a folder**. The file limit is 2 MB each.
3. Choose **Review sources**. Expand a source, then expand a fact to see where it came from. Check the owner and edition before using it.
4. Read **Check documentation**. If a link address is unreadable, open the original file at the reported line, correct the address and select the file again. Other facts remain available. Check external links yourself.

The check follows local Markdown links and single-line reference definitions within the selected files. For example, `[Price][terms]` can point to `[terms]: rates.md#annual` later on the page. If the label is missing or has competing destinations, check the reported line. Review multiline links and embedded HTML separately. Outside links stay offline.

For a local example, save the following as `renewals.md` and select only that file after entering the audience. Copy only the lines inside the block. VERITAS skips fenced examples in Markdown so their sample decisions do not become project instructions.

```text
# Annual renewals
Owner: Finance
Approved term: Annual = 12 months
1. Compare the invoice with the approved rate sheet.
Handoff: Send any mismatch to the billing owner.
Check: The invoice covers the full year.
Proof: Record the invoice number and the rate sheet edition.
```

### Follow up on missing material

To check a project without starting a draft, choose **Project options → Check documentation**. Select the files or workspace records and choose **Review sources**. Expand a finding and choose **Show source** when available.

If you can edit the project, choose **Preview follow-up task** for a source that needs work. Check whether the filename is safe to share. The proposed task includes the name and fingerprints for the edition and findings. It leaves out the quoted material. Review the task before creating it. If **Open VK-…** appears, check that task before creating another. After the correction, select the updated sources and run the check again.

## Save and revise a private draft

Under **Write a guide**, choose **Procedure** and **Prepare draft**. Check that Finance appears once and points to line 2. Fill in any missing exceptions with the owner. Choose **Preview** and **Check language**. Review the suggestions before changing the text.

To include a picture, open **Guide images → Add image**. Choose a PNG, JPEG or WebP file up to 5 MB. Check for private details and describe what the reader should notice. You can add up to 12 images if the whole draft fits within 5 MB. Downloads include the images. Tasks receive only the text.

Choose **Download private draft** to save the editable JSON. Keep it private. For a readable copy, choose **Download Markdown** or **Download HTML**. If export stops, follow the message. You may need to describe an image, resolve a source change, restore the original dates, amounts, units, conditions or obligations, or explain how to recover from a failure.

If the workspace changes while you edit, download your private draft before closing. The editor removes sharing and export controls until you check the new sources. If the private download exceeds 5 MB, copy your edits elsewhere, shorten them and try the download again. If your access changes, the draft may close immediately. Save a private copy as you work.

When the rate changes, enter the same audience you used for the saved draft. Select the current sources and choose **Review sources**. Load the JSON under **Compare a saved draft**. Review each difference. Download a fresh draft and keep the previous copy until you have checked the result. A draft does not record approval or update the original files.

If you omit a section, the private draft remembers its source and original wording. It leaves out your edits to that section. If the same text appears again, choose **Restore section** to include it. Changed text needs a new review.

To show the steps on screen, see [Record a browser walkthrough locally](LOCAL-DEMO-STUDIO.md).

If a line moves within a file, the comparison follows its text when there is one clear match. Your edits stay in place and the citation follows the line. If several sections share the same source and the match is unclear, check each section by hand.

## Resolve a change before sharing

Check each section against its source before you decide which wording to keep.

```mermaid
flowchart TD
  A{"Source wording?"}
  A -->|Same wording| B["Keep edits"]
  A -->|Missing or unclear| C["Check files or omit"]
  A -->|New wording| D{"Use update?"}
  D -->|No| E["Compare, then keep my text"]
  D -->|Yes| F{"One exact match?"}
  F -->|Yes| H["Replace matching text"]
  F -->|No| I["Edit by hand"]
  I --> E
```

Choose **Use source update** to replace the original wording inside your edited section. If the editor cannot find that wording exactly once, edit the section yourself. To keep your own wording, compare it with the new source first. Correct any differences in dates, rates, units or obligations. Then choose **Keep my text** to record your decision.

If a source disappears or the match is uncertain, check that you selected the right files. **Omit section** removes the section from readable exports and the task. The private JSON keeps the source and original wording. **Undo omission** brings it back while the draft is open. Keep the original private draft if you may need it later.

Choose **Use this guide on a task**, select a task in **To do** or **In progress** and choose **Preview task update**. The guide must fit within 4,000 characters. Check the existing and proposed text before choosing **Save to task**. If the task changed, preview again. Open the saved task and choose **Send to review** when you are ready.

## Add excerpts to a Library reference

Open **Library → References → New reference → Add source excerpts**. Choose a text or Markdown file, or select a JSON preview from the local CLI. For example, run this command with a spreadsheet you can read.

```sh
vk extract rates.xlsx > rates-preview.json
```

This command needs Python 3. If your shell cannot find `vk`, run `node vk.js extract rates.xlsx > rates-preview.json` from `standalone/` with the spreadsheet in that directory.

The CLI accepts PDF, XLSX, PPTX, CSV, TXT and Markdown files up to 8 MiB. PDF extraction needs `pdftotext`. Check each warning against the original. A scanned page can be unreadable even when other pages work. Hidden rows and formulas may be missing.

The reference editor accepts previews up to 2 MiB with at most 1,000 excerpts. Choose **Cancel reading** to stop. If the read takes longer than ten seconds, select the file again or try a smaller one. Your existing text stays in the draft.

Check the location and edition before choosing **Add selected excerpts**. Selecting the same excerpt twice adds it once. Review who can read the reference before saving.

### Replace or remove a saved excerpt

1. Edit the reference. Under **Add source excerpts**, select the original file or preview again. Under **Revise an excerpt**, choose the original excerpt.
2. To remove it, choose **Remove from draft**. To update it, choose **Choose replacement**, load the new file under **Replacement preview**, select **New excerpt** and compare the text and edition. Click **Replace in draft**.
3. Review the surrounding text before saving. If you edited the draft after selecting the file, select it again. If the original excerpt no longer appears exactly once as a separate block, compare and edit it by hand.

## Compare claims from different sources

In **Project options → Check documentation**, select the permitted files, choose **Review sources** and expand **Compare options**. For each source, use a short record like this one.

```text
Origin: Approved price sheet
Evidence date: 2026-01-01
Claim: Monthly | Cost = $30 per workspace each month
Claim: Annual | Cost = $300 per workspace each year
```

Enter your question, scope and review date. Enter Monthly and Annual on separate lines under options. Enter Cost under criteria. You can compare 2–10 options against 1–20 criteria. Choose **Compare selected records**. The comparison uses only the selected records. It makes no paid calls and does not visit outside links.

To correct a value, expand **Correct a claim** under that result. Choose the source if there is more than one. Check the quoted value and explain your correction. **Download comparison** puts the correction directly below the original evidence. The source stays unchanged. Save the report before leaving. For a later review, expand **Review changes later** and choose **Save comparison record**. This file stores fingerprints and counts. It omits source text and corrections. Choose **Download reminder** if you want a calendar entry. On the review date, select the current sources, repeat the same question, scope, options and criteria, then load the saved JSON under **Compare with earlier record**.
