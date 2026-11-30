# Manual outcome reporting for high-impact workflows

Use this pattern when an interactive report records what the user already did rather than authorizing the system to act.

## Control semantics

- Make the mode explicit before implementation: approval-to-submit versus manual outcome tracking.
- In manual mode, ✅ writes the real submitted/applied status and submission date directly. It must not create a pending queue entry, start a worker, or invoke a submission service.
- 🗑 records dismissal only.
- Keep authorization fail-closed and acknowledge component interactions promptly.
- After a decision, keep the item visible in the current report and disable both of its actions with an unambiguous label. Exclude it from future reports through the durable tracker.

## Switching away from automatic submission

Removing the button callback is insufficient. Inventory and stop every trigger plane:

1. Button or message callback.
2. Recurring cron/scheduler job.
3. System service/timer or queue watcher.
4. A worker already active when the schedule is paused.

Pause future triggers, stop any active worker, then verify the worker is inactive. Leave discovery and report schedules running unless the user also asked to stop them.

## Chat report shape (Discord example)

When the notification channel supports interactive components (Job Cockpit: Discord with a bot token), a reliable compact format is the one below. Channels without components (Telegram URL buttons, Slack, ntfy, e-mail, generic webhook) carry the same text plus links to the dashboard, where the same ✅ / 🗑 actions live.

- One persistent paginated message, with at most five offers per page so each action row stays within Discord's five-button limit.
- One ✅ row, one 🗑 row, and a navigation row.
- Each visible offer keeps its URL on its own line.
- Attach a UTF-8 text file containing the complete ordered URL list, exactly one URL per line.
- Post the complete replacement first; delete prior report message IDs only after the replacement succeeds.
- Build file uploads as multipart form data using `payload_json` plus `files[0]`. Do not set the multipart `Content-Type` header manually; let the runtime add the boundary.
- If Discord returns HTTP 429, honor its `retry_after` value and rebuild multipart form data for the retry.

## Regression and live verification

Automated tests should prove:

- An authorized ✅ performs `record submitted → ACK`, with no enqueue or worker trigger.
- Unauthorized users cannot mutate state.
- Missing/stale numbers do not trigger work.
- Pagination shows the expected slice and navigation controls.
- The attachment contains every report URL in exact order, one per line.
- Button labels describe manual outcomes, not selection or retention.

Then verify the deployed artifact, not only local rendering:

- The live report has one message ID and the expected attachment filename.
- The rendered page has the expected count of ✅, 🗑, and pagination controls.
- Download the attachment and compare its lines to the authoritative report state.
- Confirm no submission callback references remain, recurring submitters are paused, and the submission worker is inactive.
