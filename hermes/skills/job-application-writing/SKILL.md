---
name: job-application-writing
description: "Use when drafting cover letters or motivation answers."
version: 0.1.0
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [jobs, cover-letters, motivation, writing, validation]
    related_skills: [autonomous-job-applications]
---

# Job application writing

Draft factual, tailored application text without turning every prompt into a full cover letter. Treat artifact type, length, and structure as hard requirements.

## When to use

- Writing a cover letter, short motivation answer, application email, or ATS free-text response.
- Generating a PDF from a job offer and a factual candidate profile.
- Correcting application text that is too long, generic, or biography-heavy.

## Procedure

1. Read the live offer and the authoritative factual profile. Extract the exact employer, role, concrete missions, and only demonstrated candidate facts.
2. Classify the requested artifact before drafting:
   - **Short motivation answer**: answer the field directly; do not write a full career narrative.
   - **Cover letter**: use a complete letter only when requested or genuinely useful.
   - **Application email**: keep it shorter than the attached letter and avoid duplicating it.
3. Keep the two artifact contracts distinct unless the user or form specifies another limit:
   - **Full PDF cover letter**: produced only from the ATS template supplied by the mission prompt, filled with verified facts. No free-form drafting, no rewriting pass (humanizer or other) on top of the template.
   - **Short motivation answer** (for example "Pourquoi souhaitez-vous nous rejoindre ?"): a compact direct answer for the form field, normally two or three sentences, not a miniature PDF layout.
   Never apply a one-off request for a short form answer globally to the cover-letter template.
4. For short answers, keep the prose professional, direct, natural, and restrained. Prefer specific nouns and verbs over claims such as "opportunité unique", "équipe dynamique", "vrai challenge", "passion pour", or "contribution significative". Never invent anecdotes or feelings to make prose warmer. Address a recruiter by the exact verified name when supplied.
5. Never invent motivation, skills, education, results, dates, availability, or company facts. If a required claim is not supported, stop or omit it rather than filling the gap.
6. Do not put a greeting, subject, closing formula, or signature inside a body field when the surrounding template already adds them.
7. Load this skill in the actual generator or autonomous-worker invocation; installing or consulting it elsewhere does not make a subprocess follow it. Keep the structural and factual validators authoritative.
8. Validate the result structurally. Enforce the artifact's line, character, word, and paragraph contract in code or an explicit verification step; prompt instructions alone are not sufficient.
9. Keep the generation prompt, parser, and downstream renderer/build validator on the same format contract. When the format changes, update and test all three; otherwise generation can pass the first validator and fail later in the PDF builder.
10. If producing a PDF, compile it and verify page count, A4 dimensions, extracted text, absence of placeholders, and a rasterized visual rendering.
11. Publish or replace an existing artifact only after the new one is verified. Confirm the delivered attachment, then remove the stale message/file to avoid two competing versions.

## Failure handling

- If the model returns an overlong or structurally invalid format, reject and regenerate; do not silently truncate mid-sentence and do not substitute a generic fallback letter. A fallback can silently invent facts, revive stale profile claims, or violate the requested format.
- If a generated artifact has the wrong size, fix the contract for that artifact only. Do not turn a short-answer preference into the default for full cover letters, or vice versa.
- If the job page is unreadable or the employer/role cannot be identified, fail closed.
- If the requested answer is a preference or subjective question, answer neutrally from the facts file and the CV; never ask the candidate. Only a missing administrative fact on the facts file's closed INCONNU list is recorded as a question.

## Pitfalls

- Expanding “Pourquoi souhaitez-vous nous rejoindre ?” into a full-page biography.
- Shrinking every future PDF cover letter because one form-field answer needed to be short.
- Listing every technology in the CV instead of selecting the one or two relevant facts.
- Relying only on a generation prompt to control length.
- Duplicating greetings and closing formulas already supplied by the document template.
- Treating a generated file as correct without inspecting its text and visual render.
- Leaving the rejected version visible after publishing its replacement.

## Verification checklist

- Correct employer and role.
- Correct artifact type.
- Required line, character, word, or paragraph limit enforced.
- Full PDF letters come from the mission's ATS template, unmodified in structure, with every placeholder resolved.
- Short form answers stay compact and do not inherit the PDF structure.
- Company-specific reason appears before CV evidence.
- Every candidate claim is sourced.
- No generic AI-style filler or placeholders.
- PDF, when used, is readable, one-page A4, and visually clean.
- Delivery is confirmed and stale duplicates are removed.

For a tested implementation pattern, see `references/short-motivation-contract.md`.
