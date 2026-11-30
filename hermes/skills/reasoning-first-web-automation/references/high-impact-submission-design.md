# High-impact submission design notes

## State model

Use explicit states rather than one overloaded `status` string:

| State | Meaning | External side effect? |
|---|---|---:|
| `discovered` | Candidate found by monitor | No |
| `verified` | Official target exists and identity matches | No |
| `rejected` | Hard mismatch, duplicate, stale, or closed | No |
| `prepared` | Required artifacts rendered and inspected | No |
| `submitting` | Form interaction in progress; lock held | Maybe |
| `submitted` | Receipt or server confirmation captured | Yes |
| `blocked` | Needs user fact/action or protected challenge | No/unknown |
| `ambiguous` | Final action may have happened but no proof | Unknown; do not retry |

Store timestamps and a semantic identity key. An `ambiguous` state must be resolved before another attempt.

## Minimum audit record

```json
{
  "at": "ISO-8601 timestamp",
  "identity": "normalized organization + item",
  "sourceUrl": "discovery URL",
  "officialUrl": "verified target URL",
  "title": "target title",
  "organization": "target organization",
  "status": "submitted|blocked|rejected|ambiguous",
  "artifacts": ["verified file paths or immutable IDs"],
  "proof": "receipt text, response ID, or exact blocker",
  "agentRunId": "stable run identifier"
}
```

Never put credentials, cookies, form tokens, or raw browser storage in the audit record.

## Consent matrix

| Form element | Default |
|---|---|
| Mandatory privacy processing scoped to this submission | Allow only with prior user authorization |
| Optional newsletter / future opportunities | Leave off |
| Third-party sharing / long retention / broad platform terms | Block for user review |
| Demographic or equal-opportunity questions | Leave blank or choose “prefer not to say” only if user policy allows |
| CAPTCHA / 2FA / identity proof | Block; never bypass |
| Technical or personality test | Block unless separately authorized |

## Identity migration order

When moving a notification or automation integration:

1. Enumerate all service consumers.
2. Resolve each credential to its actual principal ID.
3. Detect shared identities even when applications have different names.
4. Create the replacement channel/integration.
5. Grant and probe read/write access using a reversible test message.
6. Update consumers one by one.
7. Verify both new delivery and control-plane access.
8. Revoke the legacy identity or webhook last.
9. Confirm the current agent can still enumerate and write its home channel.

A successful channel creation does not prove the principal can later read or write the channel; inherited category permissions can differ. Probe the exact delivery path.

## Generator versus submitter

A generator is a reusable capability, not an autonomous submission workflow. Keep it independently invocable. The submitter decides whether generation is needed after reading the target. This avoids generating unnecessary artifacts and avoids disabling a useful generator when retiring an old submitter.

## Scheduler pattern

The scheduler should only wake a worker. The worker owns selection, reasoning, navigation, status updates, and notifications. Use a non-blocking scheduler plus a worker-level lock; a second tick while the worker is active becomes a silent no-op.

Do not call the system “finished” merely because the schedule and service exist. Completion requires a first real run ending in either verified submission or a precise fail-closed blocker, with the result visible to the user.
