# Approval queue reset and interactive report restoration

Use this when the user wants a clean slate but explicitly wants still-live candidates to be rediscoverable later.

## Reset semantics

“Clear pending” is not the same as “reject everything” and not the same as “erase all history.” Preserve these independently:

- **submitted ledger / receipts** — immutable proof and duplicate prevention;
- **profile and artifacts** — CV, facts, templates, generators;
- **pending approval/work queue** — safe to clear when requested;
- **discovery and fit caches** — remove only identities represented by the cleared pending queue;
- **seen/report state** — remove matching source IDs so a future scan can rediscover them;
- **dismissed/rejected decisions** — preserve unless the user explicitly resets those too.

Marking cleared items “abandoned” is usually wrong when rediscovery is desired: many engines treat any terminal tracker row as permanent deduplication.

## Race-free reset procedure

1. Pause the scheduler.
2. Engage the independent stop/circuit breaker and stop any active worker. Do this before reading or mutating queue state.
3. Identify the canonical queue and every derived store: tracker, discovery/radar cache, fit cache, seen IDs, report state, active worker journal, and successful-submission ledger.
4. Create a private rollback snapshot of all files that will change.
5. Remove only rows whose canonical state is pending/approved-for-work.
6. Build semantic identity keys from those rows (organization + normalized title) plus source IDs/URLs.
7. Remove matching candidates from discovery/fit caches and matching IDs from the seen/reported state. This makes rediscovery possible without clearing unrelated history.
8. Clear the old interactive report item list and live-message pointer. Remove stale static queue dumps best-effort.
9. Preserve submitted rows and proof records exactly. Verify their count and hashes/IDs when available.
10. Restart the control bot, publish a fresh selective report, and verify:
    - pending queue count is zero;
    - submitted count is unchanged;
    - the new report is small and contains only currently eligible discoveries;
    - interactive controls are present;
    - one approval action enqueues exactly one item;
    - one dismissal action does not create a submission record.
11. Reset failed service state if the deliberate stop was recorded as a failure, then resume the scheduler.

## Interactive approval contract

A useful live report has three distinct states:

- **shown**: discovered and recommended, but not approved;
- **approved/queued**: user selected it; the reasoning worker may act;
- **dismissed**: hidden from future reports without claiming submission.

The report may display candidates while the work queue is still zero. Make this distinction explicit in status reports.

For button-driven reports:

- use stable item numbers or IDs;
- authorize the interaction actor before any read/write side effect; an empty principal configuration denies everyone;
- ACK each interaction promptly and re-render after mutation;
- treat approval as `authorize → idempotent enqueue → ACK/update → immediate worker trigger → visible confirmation`;
- keep the scheduled worker as a fallback for recovery, not the primary response to a click;
- if a click updates state but appears to “do nothing,” inspect the tracker mutation and message edit timestamp before changing code—the likely defect is missing confirmation/immediate dispatch rather than missing interaction delivery;
- enforce semantic deduplication in the server-side queue operation, not only in the UI;
- keep a text-command fallback if message components are unavailable, with the same authorization and immediate-trigger rules;
- post a fresh message when genuinely new items arrive, but edit in place when only state changes, to avoid notification spam;
- regression-test unauthorized, authorized, stale-item, and duplicate-click paths. Assert ordering so the platform ACK happens before starting slow work.

A useful diagnostic seam is the transaction helper itself: inject `markApplied`, `acknowledge`, `triggerAgent`, `confirm`, and `deny`, then assert exact event order without requiring a live chat interaction. Follow with one live click to verify gateway delivery and production principal configuration.

## Common failure modes

- **Only deleting tracker rows:** stale radar/report caches immediately recreate the same large list.
- **Clearing every cache globally:** unrelated dismissals and useful fit history disappear.
- **Leaving seen IDs behind:** current offers never return even though pending rows were cleared.
- **Clearing submitted history:** duplicates become possible.
- **Resetting while a worker runs:** the worker may reinsert or submit an item during the reset.
- **Calling a blank-content chat message empty (e.g. Discord embeds):** embed-only interactive messages legitimately have empty text content; verify embeds/components or the bot delivery path instead.
