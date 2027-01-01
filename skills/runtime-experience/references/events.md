# Event Capture

`captureEvent` is a synchronous, opt-in capture boundary. It defaults to
disabled and only records an Event when the caller passes `enabled: true`.
`readEvents` remains available while capture is disabled.

## Event shape

Every Event has exactly these top-level fields in this order:

| Field | Meaning |
|---|---|
| `id` | UUID created for the first occurrence. |
| `ts` | First occurrence time as an ISO UTC timestamp. |
| `source` | Trimmed source identifier. |
| `kind` | Trimmed event kind. |
| `severity` | Trimmed severity label. |
| `payload` | JSON-compatible event details with recursively sorted object keys. |
| `fingerprint` | `rxe1-` plus SHA-256 of the normalized event identity. |
| `entry_id` | Trimmed Entry ID or `null`. |
| `provenance` | The seven RX-B provenance keys. |

The normalized fingerprint identity contains `source`, `kind`, `severity`,
`payload`, and `entry_id`. It excludes `id`, `ts`, and `provenance`. Source,
kind, severity, and Entry ID strings are trimmed. Payload arrays preserve their
order, while object keys are sorted recursively. Payloads must contain only
finite JSON numbers, strings, booleans, nulls, arrays, and plain objects.

Provenance always contains `collected_by`, `transport`, `hook_event`, `tool`,
`session_id`, `turn_id`, and `trace_id`. The first two must satisfy the RX-B
contract. Missing values for the other five keys are written as explicit
`null`. Extra provenance keys are rejected.

## Storage and merging

The project-local store is
`.runtime-experience/data/events/store.json`. It wraps `events` and an
`occurrences` map so occurrence counts do not add fields to an Event. Each
occurrence entry stores `count` and `last_ts`, keyed by fingerprint. A new
fingerprint appends one Event. A duplicate increments its occurrence count and
updates `last_ts`, while retaining the first Event, ID, timestamp, and
provenance.

Before every store read and write, capture uses the RX-C identity-checked
project data API. Reads from another project, missing identity, and unsafe
managed paths are rejected. Event writes use the existing project-data
replacement. The read-merge-write sequence is synchronous and serialized on
one JavaScript event loop. Separate processes and worker threads are not
coordinated yet.

## Disabled and failed capture

A disabled call returns `status: "disabled"` without validating input or
creating Event or diagnostic data. Existing Events remain readable through
`readEvents`.

An enabled call that fails returns `status: "error"` and `blocking: false`.
When RX-C identity and filesystem checks permit a write, the capture records a
separate diagnostic at
`.runtime-experience/data/capture-diagnostics/<uuid>.json`. Diagnostics omit
the event payload and raw error message. If the project identity is missing or
mismatched, RX-C rejects the diagnostic write as well.

Rollback removes the capture code and leaves Event and diagnostic data in
place.
