# Preview local documents

Use a private directory for the preview.

```sh
vk extract FILE > preview.json
```

Select the JSON in Library under **Add source excerpts**. Choose which excerpts to copy into the reference draft. Each citation gives the original filename, its SHA-256 digest and the page, range, slide, record or line number. Changing the source creates a new digest. Reopen the document to confirm a citation before relying on it.

Supported files are PDF, XLSX, PPTX, CSV, TXT and Markdown. The command reads a selected regular file of up to 8 MiB. It exits if processing takes more than eight seconds. The report flags blank or scanned PDF pages, protected worksheet sections, hidden content and sections that could not be read. PDF excerpts follow the document's text reading order. Check the original when page layout affects meaning. Formula cells are omitted and CSV expressions are returned as text.

The command emits JSON on standard output without contacting a service, running document content or writing to the source file.

The native reader uses `lopdf` (MIT) with default features disabled for PDF text. It uses `zip` (MIT) with its Deflate reader and `roxmltree` (MIT or Apache-2.0) for XLSX and PPTX. The original standalone extractor uses Poppler for layout. Neither that tool nor a Python or Node installation is needed by the native command.
