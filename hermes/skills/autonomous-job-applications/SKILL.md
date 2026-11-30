---
name: autonomous-job-applications
description: "Use for autonomous, guarded job applications."
version: 0.2.0
author: Hermes Agent
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [jobs, applications, browser, audit]
    related_skills: [reasoning-first-web-automation, computer-use]
---

# Autonomous Job Applications

Apply to one verified, high-fit job per run. This skill governs submission and learning; discovery/ranking, document generation, tracking, notification, and scheduling remain separate systems.

Seniority, contract, commute, language and question gates: apply the user's targeting criteria referenced by the mission prompt (Job Cockpit: `config/criteria.md`, plus the facts file `config/profile_facts.md`), never a stricter local rule. Host-specific browser details live in the mission prompt.

## When to Use

- A user has explicitly authorized real autonomous applications.
- A live queue contains an offer that meets the user's configured autonomous threshold.
- A user has explicitly authorized a spontaneous application to a demonstrably aligned company through its official channel.
- Do not use for mass submissions, invented fits, or offers below the autonomous threshold.

## Procedure

1. Read the authoritative live queue, profile facts, tracker, and audit log. Examine up to the per-run limit of items, then end; an item that is ineligible or already settled is skipped, not a reason to stop the run.
2. Check semantic duplicates by employer and normalized role, not URL alone. Skip any item with a prior submission or active attempt and move to the next one.
3. Verify that the employer is real before anything else: run the `verif-employeur` skill (registry, domain owner, cloned postings, training-bait text). SUSPECT means no submission and a report to the user; A_VERIFIER means proceed and cite the weak signals. Then verify the current official offer, contract, location, closing state, and core requirements. If the exact offer cannot be used but the company is demonstrably aligned and exposes an official spontaneous-application channel, a tailored spontaneous application is allowed; record it explicitly as spontaneous and never disguise it as an application to the closed/missing role.
4. Prepare only necessary artifacts from verified templates and facts. Inspect every generated binary before use. If an item remained pending with a structured `QUESTION`, resume that same item first when the answer is added to the factual profile, from the last verified checkpoint and without replaying prior writes or submissions.
5. Navigate adaptively with semantic browser controls and fresh state after every mutation. Prefer a persistent real-browser profile and the site's normal user path. Do not spoof fingerprints or defeat anti-bot controls.
6. Fill from the factual profile, the real CV and the repo profile. Trivial yes/no or census questions ("do you already have an account / have you applied or interviewed with us before / do you follow us") get the default answer "No"; years or level on a technology absent from the CV get "0 / none"; subjective or preference questions are answered neutrally by the agent from the facts file, the CV and the offer. Never ask the user for any of these. The only question allowed is for a mandatory administrative personal fact on the profile's closed INCONNU list (civic service, criminal record, identity documents, driving licence category, timed test): then record the exact question and leave the item pending.
7. Candidate account creation is allowed only when the mission prompt authorizes it (recognized ATS or verified official employer site, employer verification not SUSPECT, unique per-site password from the user's vault, never logged); an email-confirmation step becomes a MANUAL item for the user, never inbox reading. 2FA, payment, identity check, technical test, or a CAPTCHA that the site's normal path does not clear: mark the item as site-blocked in the tracker, stay silent, move to the next item (up to the per-run limit). Never bypass anti-bot controls, spoof fingerprints, outsource challenges, or claim a challenge was solved when it was not.
8. Re-read the final review screen, then submit only the exact verified application. Require a visible or server-confirmed receipt.
9. Record a structured outcome, update tracking idempotently, and report the official URL, artifacts, proof, or exact blocker through the channel defined by the mission prompt.

## Operational Pitfalls Proven in Production

- A loaded browser skill does not prove browser capability. Run the official computer-use doctor, verify the display, capture the persistent browser through a minimal session, and keep that browser profile isolated from personal browsing. In attached-CDP scripts, close only pages created by that script and exit after verified output; never close the shared persistent browser. After every mutation, read fresh page state. If native input stalls, stop only the blocked driver/attempt after proving the browser stayed unchanged and the audit log has no submission, then retry from the pending queue.
- Do not assume an imported long-running module has loaded its persisted state. Standalone queue builders must explicitly await idempotent state initialization before reading in-memory radar/report data; test this with a real temporary persisted store.
- Test every source adapter from the service's real environment. A service manager (systemd, PM2…) may omit user toolchain directories from `PATH`; a child process should reuse `process.execPath` instead of assuming the runtime name resolves.
- A zero-result source can be a swallowed launcher/parser error, not an empty market. Compare with a direct non-destructive source query and expose source-health history. Distinguish HTTP access blocks, invalid schemas and genuine empty results; do not bypass challenges.
- Persist an evaluation candidate before launching the evaluator, not just by leaving its discovery ID unseen: rotated searches may never return it again. Retry with bounded backoff, recheck submission history before replay, and cap retry frequency rather than permanently discarding candidates after an outage.
- Kill an evaluator subprocess at its own deadline before the caller's polling timeout; otherwise queued retries can overlap orphaned children. Preserve sanitized failure categories even when the CLI exits zero with an authentication-error message.
- A manual already-applied action must persist durable submission evidence, not just a display status. Test refresh plus journal reconciliation so an older manual-preparation event cannot undo the confirmation.
- Do not bind ranking to a stale standalone OAuth CLI. Probe the configured backend end to end; when the agent has the working provider, use a bounded job and require a non-empty, parseable verdict.
- On Teamtailor forms, question option IDs may change on every render. Locate answers from the current question group and semantic option rather than caching numeric IDs. Resume uploads are asynchronous: after `setInputFiles`, verify the generated remote-resume reference or the rendered filename instead of requiring the original file input to retain its `FileList`; stop before submission if neither proof appears.
- On WeLoveDevs express applications, the CV upload button opens a Filestack dialog rather than a native file chooser. Inspect the live dialog, attach through its PDF input, activate its Upload button, and verify that the filename returns on the actual application form before submitting. A logged-in session may omit email and consent controls shown to guests; inspect the current form rather than assuming either shape. The success dialog plus the exact vacancy's « Déja candidaté » state is submission proof; optional post-submission skill tests are not part of the application. Stop on upload failure or absent receipt, and never replay an ambiguous final click.
- Spontaneous applications must come from a recently re-verified official HTTPS channel and an explicitly Strong company/profile fit. Keep a persistent target record with company, URL, verification date, reason, intended role, and location; expire it after 30 days unless re-verified. Active Strong offers take priority over spontaneous targets.
- Re-read tracker status immediately before submitting or recording outcomes: the user can settle an item manually during a batch. Preserve submitted states monotonically and never replay a confirmed or ambiguous submission.
- Inspect seniority in the full description, not only the listing title. A generic heading can describe a Senior vacancy. Likewise, an indexed email address does not override a live "No longer accepting applications" marker.

## Read-Only Recall Audit

When the user suspects suitable jobs are missing, audit recall separately from submission safety. Freeze read-only snapshots of source state, radar, fit results, tracker and journal; keep audit artifacts separate and never reset seen IDs or reopen applications during diagnosis. Compare an independently collected public control sample with each stage (found, read, evaluated, shown, queued, attempted), preserving unknowns and failed fetches rather than labelling them incompatible. A passing test suite does not establish market coverage.

- Verify that the fit evaluator actually received the authoritative candidate facts. A parseable verdict that admits the profile was inaccessible is not evidence of a complete fit assessment.
- Probe negative and unrelated mentions in prose-based rules: "non offensive" must not be mistaken for an offensive recommendation, and a seniority word in an employer slug must not automatically classify the role.
- Keep discovery memory, reconsiderable rejection decisions and irreversible submission evidence conceptually separate. Test what happens after new facts, a corrected parser or a resolved login blocker; do not authorize replay of a confirmed or ambiguous submission.
- Distinguish age-based exclusion from verified closure, and semantic similarity from proven vacancy identity. Report synthetic mechanism reproductions separately from currently verified missed offers.
- Count each exclusion against its precise stage and snapshot denominator. Repeated harvest results, archived radar rows and tests passed are not counts of new suitable vacancies; do not claim a global miss rate from a small convenience sample.

## Reality-Driven Learning

After every run, classify the observed outcome: discovered, filtered, graded, submitted, blocked, site-blocked, spontaneous, or stale. On a recurring improvement pass:

1. Measure live source health, rejection reasons, duplicate rates, Strong/Medium yield, application success, and site-blocked rates.
2. Broaden discovery when compatible CV axes are being discarded before grading; keep hard rejection limited to proven incompatibilities.
3. Prefer official APIs, public feeds, employer career pages, search-engine discovery, or a user-authorized authenticated session over brittle scraping.
4. After the same ATS or obstacle is handled correctly at least twice, patch this skill with the generalized decision pattern, success proof, and fail-closed condition.
5. Never store personal facts, user names, credentials, cookies, tokens, account identifiers, host-specific setup, fragile selectors, fingerprint-spoofing methods, or CAPTCHA-solving tactics in the skill.
6. Re-run relevant tests and one live non-destructive source check before relying on the new procedure.

## Pitfalls

- Distinguish a request to stop repeated error messages from a request to stop applications. Keep discovery and guarded submissions enabled unless the user explicitly asks to pause those activities; do not silence failure spam by disabling the entire workflow.
- When throughput stalls, inspect current per-offer blockers before changing browser providers: transport, account login, unanswered factual questions, ambiguous server errors, and CAPTCHA challenges require different remedies. Repeatedly reviewing an unchanged blocked queue is not progress.
- Check the freshness of alternate recruiter contact pages, even on an official domain. Legacy framework versions, obsolete company names, or conflicting office addresses mean the contact is only a lead, not a verified channel for the current vacancy.
- Prioritize official employer forms and broader discovery over email-transport repair when email-only applications are residual. Prepare resolved email packets, but do not let repeated transport probes consume the application loop.
- Gate both enqueue and the worker's actual autonomous API list against the complete historical journal; filtering only one path leaves old manual/abandoned records cycling. Count actionable pending separately from preserved site-blocked pending, and fail closed when history cannot be read or parsed.
- Replay submission evidence monotonically across employer+role identities and persisted source aliases: a later pending, site-blocked, or no-op event cannot erase an earlier real submission. Ambiguous submission failures require confirmation, not timed retries. Exclude global empty-queue summaries from individual decisions.
- Scope job identifiers to their board/ATS tenant, preserve alphanumeric IDs and vacancy query parameters, and exclude shared signup/careers pages from alias bridges. Anonymous employer placeholders cannot establish semantic equivalence; different roles at one recruiter must remain distinct.
- Carry verified application URLs and route aliases into both API projection and history matching, including aliases held only in persisted radar metadata; a resolver working in isolation does not prevent cross-board resubmission.
- Prefer an explicitly known actual employer over recruiting-agency labels or agency job keys for semantic matching. Test distinct clients with the same recruiter and role, plus shared career paths, so deduplication does not discard unrelated vacancies.
- Treat official ATS metadata as proof of a declared application URL, not of form accessibility or eligibility. Recheck the exact employer, opening, controls, and requirements in the browser before uploading or submitting.
- Before declaring a Teamtailor form stuck on its loading placeholder, activate the vacancy's normal apply CTA and inspect the freshly rendered form; some forms load only after that action.
- For a question that semantically asks only a year, inspect the actual input precision before treating a missing day as unknown. Try the known year without submission; if a native date control rejects it and requires a full date, do not invent a month/day or change the control type. Record the distinction between sufficient factual precision and incompatible widget precision.
- In Ashby forms, custom radio groups can be mandatory even when individual inputs have no HTML `required` attribute. Inspect their enclosing fieldset and required question-label marker, and review every required question's language rather than relying on the description's language.
- Distinguish recruiter information contacts from authorized submission channels. If the official employer page says applications must use its application portal, do not treat listed contact emails as an alternate application route.
- An absent confirmation email or a subsequently removed vacancy does not prove that an ambiguous server-error submission was not recorded. Preserve the ambiguity and require evidence of non-registration before any replay, including a spontaneous application to the same employer and role.
- Extract the exact job-description section or JobPosting structured data before applying text-length limits. A long navigation header can fill the entire limit and make a title-only model verdict look successful; verify the live extracted missions and requirements, not merely the character count. Leave unreadable descriptions undecided.
- After a single submit click, keep the page open through a bounded wait for a visible receipt or the relevant server response; closing an onglet while a sending spinner is active can cancel a request or leave its outcome ambiguous. Record an attempted-but-unconfirmed submission and never retry without evidence that it was not registered.
- A clicked submit button is not proof of submission.
- A scheduler wakes the worker; it never decides fit.
- A temporary blocker must remain pending, not be rewritten as rejected.
- Consent checkboxes: follow the user's facts file (which consents to accept, which to leave off); never accept a consent it does not list.
- Process at most one application per run unless the mission prompt sets another bound.

## Verification

A run is complete only when the queue and history were checked, each examined target was verified, every outcome was persisted once, and the report contains either submission proof or a precise blocker per item.
