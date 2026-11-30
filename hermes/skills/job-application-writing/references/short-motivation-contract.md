# Application writing format contracts

Use this reference when generating either a full cover-letter PDF or a short answer to “Pourquoi souhaitez-vous nous rejoindre ?”. The formats are separate contracts.

## Full PDF cover letter

- Produced only from the ATS template supplied by the mission prompt; the mission defines language, length and paragraph structure.
- The template supplies the heading, subject, salutation, closing, and signature outside the body.
- Fill the template's slots with the employer, the role, and verified CV evidence; no free-form drafting and no rewriting pass.
- Do not list every technology in the CV.

## Short motivation field

- Answer the question directly in two or three concise sentences, subject to any form character limit.
- Start with a company- or mission-specific reason, then connect one or two verified candidate facts.
- Do not add a subject, salutation, closing, signature, or full career narrative.
- A request to shorten this field is local to this artifact. It must not redefine the full PDF-letter default.

## Pipeline invariant

The prompt, parser, and downstream renderer/build validator must enforce the same active contract. A format change is incomplete if any one of those layers still expects the old shape.

## TDD pattern

1. Add a failing prompt test for the requested artifact type and exact size/structure.
2. Update the prompt minimally and run that test green.
3. Add a failing parser test that accepts the new shape and rejects the previous incompatible shape.
4. Update the parser and run it green.
5. Add a downstream builder contract test with realistic body length and paragraph boundaries. This catches hidden cleanup or renderer validators that still enforce the old format.
6. Compile a real PDF and use `pdfinfo` to confirm one A4 page.
7. Use `pdftotext` to verify wording, word count, paragraph intent, and absence of placeholders.
8. Rasterize and inspect the page for clipping, overlap, malformed characters, and awkward wrapping.
9. Publish the verified replacement first, confirm the attachment, then delete the stale message and old local file.
10. Run the focused tests, full suite, and build before deployment.

Do not silently truncate a model response. Reject and regenerate when it violates the active contract.
