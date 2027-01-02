import { createHash, randomUUID } from "node:crypto";
import {
  PROVENANCE_REQUIRED_KEYS,
  validateEventProvenance,
} from "./validate-contract.mjs";
import { readProjectData, readProjectInstance, writeProjectData } from "./identity-store.mjs";

const EVENT_STORE_PATH = "events/store.json";
const EVENT_FIELDS = Object.freeze([
  "id",
  "ts",
  "source",
  "kind",
  "severity",
  "payload",
  "fingerprint",
  "entry_id",
  "provenance",
]);
const STORE_FIELDS = Object.freeze(["formatVersion", "events", "occurrences"]);
const OCCURRENCE_FIELDS = Object.freeze(["count", "last_ts"]);

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, expected) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function normalizeText(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function normalizeTimestamp(value) {
  if (typeof value !== "string" || !value) throw new Error("timestamp must be an ISO date string");
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error("timestamp must be an ISO date string");
  return new Date(time).toISOString();
}

function normalizeJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object") throw new Error("payload must contain only JSON values");
  if (ancestors.has(value)) throw new Error("payload must not contain cycles");

  ancestors.add(value);
  let normalized;
  if (Array.isArray(value)) {
    normalized = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new Error("payload arrays must not contain holes");
      normalized.push(normalizeJson(value[index], ancestors));
    }
  } else {
    if (!isRecord(value) || Object.getOwnPropertySymbols(value).length) {
      throw new Error("payload must contain only plain JSON objects");
    }
    normalized = Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, normalizeJson(value[key], ancestors)]),
    );
  }
  ancestors.delete(value);
  return normalized;
}

function normalizeEventIdentity({ source, kind, severity, payload, entry_id }) {
  if (entry_id !== null && entry_id !== undefined && typeof entry_id !== "string") {
    throw new Error("entry_id must be a string or null");
  }
  return {
    source: normalizeText(source, "source"),
    kind: normalizeText(kind, "kind"),
    severity: normalizeText(severity, "severity"),
    payload: normalizeJson(payload),
    entry_id: entry_id == null ? null : normalizeText(entry_id, "entry_id"),
  };
}

function fingerprintFor(identity) {
  const preimage = JSON.stringify([
    "holy-agents-kits/runtime-experience/event-identity",
    1,
    identity,
  ]);
  return `rxe1-${createHash("sha256").update(preimage, "utf8").digest("hex")}`;
}

function normalizeProvenance(provenance) {
  if (provenance === null) return null;
  if (!isRecord(provenance)) throw new Error("provenance must be an object");
  const unknown = Object.keys(provenance).filter((key) => !PROVENANCE_REQUIRED_KEYS.includes(key));
  if (unknown.length) throw new Error("provenance contains unapproved keys");

  const normalized = Object.fromEntries(
    PROVENANCE_REQUIRED_KEYS.map((key) => [key, provenance[key] ?? null]),
  );
  const issues = validateEventProvenance(normalized);
  if (issues.length) throw new Error(issues[0]);
  return normalized;
}

function createEvent(input) {
  const identity = normalizeEventIdentity(input);
  return {
    id: randomUUID(),
    ts: normalizeTimestamp(input.ts ?? new Date().toISOString()),
    source: identity.source,
    kind: identity.kind,
    severity: identity.severity,
    payload: identity.payload,
    fingerprint: fingerprintFor(identity),
    entry_id: identity.entry_id,
    provenance: normalizeProvenance(input.provenance),
  };
}

function validateStoredEvent(event) {
  if (!isRecord(event) || !hasExactKeys(event, EVENT_FIELDS)) {
    throw new Error("event store contains an invalid Event shape");
  }
  const identity = normalizeEventIdentity(event);
  if (event.source !== identity.source || event.kind !== identity.kind || event.severity !== identity.severity
    || event.entry_id !== identity.entry_id || JSON.stringify(normalizeJson(event.payload)) !== JSON.stringify(event.payload)) {
    throw new Error("event store contains an unnormalized Event");
  }
  if (typeof event.id !== "string" || !event.id || normalizeTimestamp(event.ts) !== event.ts
    || event.fingerprint !== fingerprintFor(identity)) {
    throw new Error("event store contains an inconsistent Event");
  }
  if (event.provenance !== null && (!isRecord(event.provenance)
    || !hasExactKeys(event.provenance, PROVENANCE_REQUIRED_KEYS)
    || validateEventProvenance(event.provenance).length)) {
    throw new Error("event store contains invalid provenance");
  }
}

function emptyStore() {
  return { formatVersion: 1, events: [], occurrences: {} };
}

function parseStore(text) {
  const store = JSON.parse(text);
  if (!isRecord(store) || !hasExactKeys(store, STORE_FIELDS) || store.formatVersion !== 1
    || !Array.isArray(store.events) || !isRecord(store.occurrences)) {
    throw new Error("event store is malformed");
  }

  const fingerprints = new Set();
  for (const event of store.events) {
    validateStoredEvent(event);
    if (fingerprints.has(event.fingerprint)) throw new Error("event store contains duplicate fingerprints");
    fingerprints.add(event.fingerprint);
    const occurrence = store.occurrences[event.fingerprint];
    if (!isRecord(occurrence) || !hasExactKeys(occurrence, OCCURRENCE_FIELDS)
      || !Number.isSafeInteger(occurrence.count) || occurrence.count < 1
      || normalizeTimestamp(occurrence.last_ts) !== occurrence.last_ts) {
      throw new Error("event store contains invalid occurrence data");
    }
  }
  if (Object.keys(store.occurrences).length !== fingerprints.size) {
    throw new Error("event store occurrence index does not match its Events");
  }
  return store;
}

function readStore(project) {
  let text;
  try {
    text = readProjectData({ ...project, relativePath: EVENT_STORE_PATH });
  } catch (error) {
    if (error?.code === "ENOENT") {
      readProjectInstance(project);
      return emptyStore();
    }
    throw error;
  }
  return parseStore(text);
}

function writeStore(project, store) {
  writeProjectData({
    ...project,
    relativePath: EVENT_STORE_PATH,
    content: `${JSON.stringify(store, null, 2)}\n`,
  });
}

function captureFailure(project) {
  const diagnostic = {
    id: randomUUID(),
    ts: new Date().toISOString(),
    code: "capture.internal_error",
    message: "Event capture failed; no Event was written.",
  };
  let diagnosticId = null;
  try {
    writeProjectData({
      ...project,
      relativePath: `capture-diagnostics/${diagnostic.id}.json`,
      content: `${JSON.stringify(diagnostic, null, 2)}\n`,
    });
    diagnosticId = diagnostic.id;
  } catch {
    // Identity or filesystem failures can also prevent the independent diagnostic write.
  }
  return {
    status: "error",
    blocking: false,
    event: null,
    error: { code: diagnostic.code },
    diagnostic_id: diagnosticId,
  };
}

export function readEvents(project = {}) {
  return readStore(project);
}

export function captureEvent(input = {}) {
  if (input.enabled !== true) {
    return { status: "disabled", blocking: false, event: null, diagnostic_id: null };
  }

  const project = {
    projectRoot: input.projectRoot,
    gitRemote: input.gitRemote,
    expectedProjectId: input.expectedProjectId,
  };
  try {
    const event = createEvent(input);
    // ponytail: one event loop serializes sync merges; add a per-project lock for worker or process concurrency.
    const store = readStore(project);
    const occurrence = store.occurrences[event.fingerprint];
    if (occurrence) {
      occurrence.count += 1;
      occurrence.last_ts = event.ts;
      writeStore(project, store);
      return {
        status: "merged",
        blocking: false,
        event: store.events.find((stored) => stored.fingerprint === event.fingerprint),
        count: occurrence.count,
        last_ts: occurrence.last_ts,
      };
    }

    store.events.push(event);
    store.occurrences[event.fingerprint] = { count: 1, last_ts: event.ts };
    writeStore(project, store);
    return { status: "captured", blocking: false, event, count: 1, last_ts: event.ts };
  } catch {
    return captureFailure(project);
  }
}
