# Eligibility gates and question triage

Use this reference when a scored item reaches an unattended high-impact form workflow.

## Hard gates are predicates, not scores

Enforce the same hard constraints at three boundaries:

1. **Intake:** reject known incompatibilities before they enter the autonomous queue.
2. **Execution API:** filter old backlog rows again so historical bad classifications cannot leak into a worker.
3. **Final agent check:** re-read the current official page and form before any irreversible action.

A Strong/Medium score cannot override a hard veto. Do not create a hidden class such as “Medium offensive” that remains executable. If “offensive” means a central skill, seniority, language, or location gap is knowingly unmet, the item is not autonomous.

Check seniority in the displayed title, official URL slug, description, and responsibility text. Compare mandatory years against the verified experience for the relevant technology, not only total career length. A neutral title does not rescue an offer requiring more years than the profile demonstrates.

For commute, apply the user's commute rule from the rules file referenced by the mission prompt (estimation granularity, acceptable zones, remote handling); do not add a stricter local verification requirement.

Language policy applies to the whole required path: description/work language and every mandatory application question. A foreign-language title alone may be harmless when the description and required path comply, but a mandatory excluded-language answer blocks the item even when the main description is acceptable.

## Question decision table

### Answer autonomously

Generate wording when no new personal fact is needed:

- three words describing motivation or fit;
- a short “why this organization” response;
- a concise self-description grounded in the CV;
- formatting an already-known salary, notice period, contract preference, or availability into the requested shape.

The generated response may synthesize verified profile facts and official organization facts. It must not manufacture a project, metric, preference, value, credential, or commitment.

### Subjective and preference questions

Answer them neutrally from the user's facts file, the CV and the official item (work style, team preferences, values, "what motivates you"). Never ask the user for a preference and never invent a concrete fact.

### Record a question (closed list only)

Leave the item pending with the exact field only when the answer is a mandatory administrative personal fact on the facts file's closed INCONNU list (civic service, criminal record, identity documents, driving licence category, timed test). Nothing else triggers a question.

### Site-blocked

An account creation, identity verification, 2FA, uncleared CAPTCHA, payment, assessment/test, or a legal attestation/commitment not covered by the facts file: mark the item site-blocked in the tracker, stay silent, move to the next item.

Do not ask the user to answer a field that proves the whole item violates policy. Reject the item instead.

## Correcting an existing backlog

1. Pause the next trigger without killing a possibly submitted attempt blindly.
2. Inspect the active process, browser state, result/checkpoint file, and audit log.
3. If no final action ran, stop at the verified pre-submit checkpoint.
4. Mark incompatible tracker rows `abandoned` atomically and preserve the reason.
5. Append idempotent audit events; never rewrite submission history.
6. Reconcile manual cards only after the tracker write. For unmatched legacy cards, target exact message IDs and verify deletion by readback.
7. Resume only after the live execution API contains zero hard-blocked items.

Distinguish `added`, `queued`, `attempted`, `manual/question`, and receipt-backed `submitted`. A row known to the tracker is not submission proof.

## Regression probes

Use narrow RED→GREEN tests for each discovered leak:

- seniority in title and official URL;
- total-experience threshold above the profile;
- technology-specific years greater than demonstrated years;
- narrative explicitly saying a threshold is not demonstrated;
- “offensive” recommendation;
- commute rule from the rules file (boundary and boundary+1);
- mandatory excluded-language question;
- extraction/reconciliation of legacy manual controls.

Then run one isolated `hermes-verify-*` probe against the live authenticated execution API. Assert HTTP success, inspect every returned item with the production guard, require zero leaked blockers, verify selected abandoned rows and audit markers, and clean up the temporary script/build afterward. Keep fixture labels aligned with the production API rather than duplicating guessed field names.