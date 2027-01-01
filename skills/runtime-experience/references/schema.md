# Runtime Experience Contract

The Kits-owned contract evidence below comes from the adopted source commit
e106b5744d06ef441ad02190b87c0d0af6ab3ca0. Source ownership and MIT license
context remain recorded in [provenance.md](provenance.md).

The field-level source authority is references/schema.md §1.1-1.3 and §2-2.1.
The reviewed source docs/entities.md §Entry and §Event adds human-readable
meaning for the required fields and provenance. docs/lifecycle.md §Entry
confirms that status validation uses the union without enforcing type coupling.
The reviewed source docs are README.md, how-it-works.md, using.md,
data-and-flow.md, lifecycle.md, entities.md, auditing.md, and
governance-2026-12-01.md. They add no Entry or provenance field beyond the
schema contract. In particular, the provenance key set has no target or
subject field.

## Entry

The input is a decoded frontmatter mapping. All seven keys below must exist.
The validator checks these keys and their listed constraints. The scope values
must be supplied by the caller from the owning instance configuration.
Optional Entry keys and full Markdown/YAML parsing are outside this contract.

### Required keys

| Key | Constraint |
|---|---|
| `type` | One of `LRN`, `ERR`, or `FEAT`. |
| `status` | One of `pending`, `active`, `resolved`, `open`, `investigating`, `proposed`, `approved`, or `shipped`. |
| `scope` | A string that is a member of the supplied instance scope values. |
| `claim` | A non-empty string expressing a falsifiable claim. The validator can check non-emptiness, not falsifiability. |
| `guard_ref` | `null`, or a registry key matching `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Registry existence and coverage belong to a separate binding check. |
| `recurrence` | An integer greater than or equal to zero. |
| `last_verified_at` | `null`, or a string matching `YYYY-MM-DD`. This checks shape only. |

### Status values

`pending`, `active`, `resolved`, `open`, `investigating`, `proposed`,
`approved`, and `shipped`.

### Status rule

The status set is the union of the LRN, ERR, and FEAT state machines. Entry type
and status are not coupled in this contract.

## Event Provenance

The Event provenance value is either `null` or an object with all seven keys
below. Every nullable key must still be present and use explicit `null` when
its value was not captured.

### Required provenance keys

| Key | Constraint |
|---|---|
| `collected_by` | `cli`, or `hook:` followed by a non-empty host event name. |
| `transport` | One of `text`, `payload`, or `payload-file`. |
| `hook_event` | A string or `null`. Both camelCase and snake_case names are accepted. |
| `tool` | A string or `null`. |
| `session_id` | A string or `null`. |
| `turn_id` | A string or `null`. |
| `trace_id` | A string or `null`. |

### Semantics

The source describes provenance as collection channel and identity. It does
not define a target or subject field. When events are merged, later missing or
null observations must not erase previously captured provenance. That
retention behavior belongs to the future capture implementation and is not
performed by this RX-B validator.

## Project Identity

Runtime Experience keeps `project-instance.json` and its `data/` directory in
the project's `.runtime-experience/` directory. The template starts with a
null identity. Initialization replaces it with a generated identity and does
not overwrite an existing managed directory.

Identity version 1 uses the algorithm name
`runtime-experience-project-sha256-v1`. Normalize an absolute project root
lexically by collapsing `.` and `..` and removing a trailing separator. Windows
drive and UNC paths use forward slashes and lowercase all path characters, with
the `windows:` prefix. POSIX paths preserve case and use the `posix:` prefix.
The normalized root is not resolved through symlinks. Relative roots are
invalid.

The optional Git remote accepts SSH, HTTP, HTTPS, and Git URL syntax. SCP-style
SSH remotes become `ssh://host/path`. Normalize the hostname to lowercase,
remove a trailing slash and `.git`, and remove URL username, password, query,
fragment, and the default SSH port. Credentials and query values never enter
the stored identity or hash input. Empty or absent remotes normalize to null.

The SHA-256 input is the UTF-8 encoding of the JSON array
`["holy-agents/runtime-experience/project", 1, normalizedRoot, normalizedGitRemote]`.
The project ID is `rxp1-` followed by the lowercase hexadecimal digest. The
same normalized root and remote recompute the same identity. A moved root or a
clone at another root gets a different identity even when its remote matches.

Before reading or writing project data, validate the stored identity's
version, algorithm, normalized root, normalized remote, and recomputed ID
against the current project root and the caller-supplied current remote. A
missing, malformed, forged, mismatched, or cross-project identity rejects the
operation. Data paths are relative to the managed `data/` directory and may
not escape it. Existing legacy payloads remain readable when the enclosing
project instance has a valid matching identity.

Identity migration has two operations. `planIdentityMigration` only reads the
current managed instance and returns its stored identity and the identity for
the current root. `confirmIdentityMigration` requires explicit confirmation
and the caller's `atomicRenameVerified: true` assertion. It rechecks the plan
and stored identity, writes a staged instance file beside the old one, checks
the staging file is on the same volume, and atomically renames it over the old
instance file. The data directory is not moved or rewritten. A failed rename
leaves the old instance and data in place. UNC paths are rejected. The caller
must verify the filesystem provides atomic same-directory rename semantics
because Node cannot identify every mapped or mounted network filesystem on all
platforms.

Missing identity never grants write access. A copied or moved project must
initialize a new instance or use the explicit migration plan and confirmation
flow before identity-dependent data access resumes.

## Source Evidence

- Entry required keys, field constraints, and status union: adopted source references/schema.md §1.1-1.3.
- Event provenance fields, nullable values, and retention rule: adopted source references/schema.md §2-2.1.
- Human-readable field meaning and provenance purpose: adopted source docs/entities.md §Entry and §Event.
- No type/status coupling and Event lifecycle context: adopted source docs/lifecycle.md §Entry and §Event.
- Data storage and operational behavior are described in docs/data-and-flow.md, docs/auditing.md, and docs/using.md. They do not add fields to these contracts.
