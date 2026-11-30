# Isolated regression fixtures

These are synthetic test inputs, not copies of application history or evidence of
real submissions. Reconciliation fixtures cover human-confirmed submission,
pending manual preparation, a stale false submission, a dry-run event, and an
actual journal event. Never copy them into the live tracker or journal.

`letter-layout.json` is sample content for the existing repository LaTeX layout,
not a writing template. It intentionally has no 170–240-word/three-paragraph
contract: the letter has no fixed length or paragraph count. Compilation of
the layout does not certify the external production `build_pdf.js` service.
The production builder test runs only with `RUN_PRODUCTION_PDF_CONTRACT=1`;
it fails rather than silently skipping missing dependencies when enabled.

`randstad_search.html`, `adecco_search.json` and `akkodis_search.json` are small
handwritten synthetic responses (invented offers and identifiers) with the same shape
as the public sources: the Randstad search page with its `window.__ROUTE_DATA__` JSON,
and the Adecco group `api/data/jobs/summarized` API shared by Adecco and Akkodis.
