import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ENTRY_REQUIRED_KEYS = Object.freeze([
  "type",
  "status",
  "scope",
  "claim",
  "guard_ref",
  "recurrence",
  "last_verified_at",
]);

export const ENTRY_TYPES = Object.freeze(["LRN", "ERR", "FEAT"]);
export const ENTRY_STATUS_VALUES = Object.freeze([
  "pending",
  "active",
  "resolved",
  "open",
  "investigating",
  "proposed",
  "approved",
  "shipped",
]);

export const PROVENANCE_REQUIRED_KEYS = Object.freeze([
  "collected_by",
  "transport",
  "hook_event",
  "tool",
  "session_id",
  "turn_id",
  "trace_id",
]);

const GUARD_KEY_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PROVENANCE_TRANSPORTS = Object.freeze(["text", "payload", "payload-file"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function validateEntry(entry, scopeValues) {
  if (!isRecord(entry)) return ["entry must be an object"];

  const issues = [];
  if (!Array.isArray(scopeValues) || scopeValues.some((value) => typeof value !== "string")) {
    issues.push("scope values must be an array of strings");
  }

  for (const key of ENTRY_REQUIRED_KEYS) {
    if (!hasOwn(entry, key)) issues.push("entry." + key + " is required");
  }

  if (hasOwn(entry, "type") && !ENTRY_TYPES.includes(entry.type)) {
    issues.push("entry.type must be LRN, ERR, or FEAT");
  }
  if (hasOwn(entry, "status") && !ENTRY_STATUS_VALUES.includes(entry.status)) {
    issues.push("entry.status is not an allowed status");
  }
  if (hasOwn(entry, "scope")) {
    if (typeof entry.scope !== "string") {
      issues.push("entry.scope must be a string");
    } else if (Array.isArray(scopeValues) && !scopeValues.includes(entry.scope)) {
      issues.push("entry.scope is not in the supplied scope values");
    }
  }
  if (hasOwn(entry, "claim") && (typeof entry.claim !== "string" || entry.claim.trim() === "")) {
    issues.push("entry.claim must be a non-empty string");
  }
  if (hasOwn(entry, "guard_ref")
    && entry.guard_ref !== null
    && (typeof entry.guard_ref !== "string" || !GUARD_KEY_PATTERN.test(entry.guard_ref))) {
    issues.push("entry.guard_ref must be null or a registry key");
  }
  if (hasOwn(entry, "recurrence")
    && (!Number.isInteger(entry.recurrence) || entry.recurrence < 0)) {
    issues.push("entry.recurrence must be a non-negative integer");
  }
  if (hasOwn(entry, "last_verified_at")
    && entry.last_verified_at !== null
    && (typeof entry.last_verified_at !== "string" || !DATE_PATTERN.test(entry.last_verified_at))) {
    issues.push("entry.last_verified_at must be null or YYYY-MM-DD");
  }

  return issues;
}

export function validateEventProvenance(provenance) {
  if (provenance === null) return [];
  if (!isRecord(provenance)) return ["event provenance must be an object or null"];

  const issues = [];
  for (const key of PROVENANCE_REQUIRED_KEYS) {
    if (!hasOwn(provenance, key)) issues.push("event.provenance." + key + " is required");
  }

  if (hasOwn(provenance, "collected_by")
    && (typeof provenance.collected_by !== "string"
      || (provenance.collected_by !== "cli"
        && !/^hook:.+$/.test(provenance.collected_by)))) {
    issues.push("event.provenance.collected_by must be cli or hook:<event-name>");
  }
  if (hasOwn(provenance, "transport") && !PROVENANCE_TRANSPORTS.includes(provenance.transport)) {
    issues.push("event.provenance.transport must be text, payload, or payload-file");
  }
  for (const key of ["hook_event", "tool", "session_id", "turn_id", "trace_id"]) {
    if (hasOwn(provenance, key)
      && provenance[key] !== null
      && typeof provenance[key] !== "string") {
      issues.push("event.provenance." + key + " must be a string or null");
    }
  }

  return issues;
}

function runCli(args) {
  const [kind, filePath] = args;
  if (args.length !== 2 || !["entry", "provenance"].includes(kind)) {
    console.error("Usage: node validate-contract.mjs <entry|provenance> <json-file>");
    return 2;
  }

  let document;
  try {
    document = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    console.error("FAIL unable to read JSON input: " + error.message);
    return 1;
  }

  const issues = kind === "entry"
    ? validateEntry(document?.entry, document?.scope_values)
    : validateEventProvenance(document);
  if (issues.length) {
    console.error("FAIL " + kind);
    for (const issue of issues) console.error("- " + issue);
    return 1;
  }

  console.log("PASS " + kind);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
