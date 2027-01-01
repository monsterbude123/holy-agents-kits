import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ENTRY_REQUIRED_KEYS,
  ENTRY_STATUS_VALUES,
  ENTRY_TYPES,
  PROVENANCE_REQUIRED_KEYS,
  validateEntry,
  validateEventProvenance,
} from "../validate-contract.mjs";

const schemaPath = new URL("../../references/schema.md", import.meta.url);
const entryFixturePath = new URL("../../tests/fixtures/entry-valid.json", import.meta.url);
const provenanceFixturePath = new URL("../../tests/fixtures/event-provenance-valid.json", import.meta.url);
const nullFieldsFixturePath = new URL("../../tests/fixtures/event-provenance-null-fields.json", import.meta.url);
const validatorPath = new URL("../validate-contract.mjs", import.meta.url);
const expectedEntryKeys = [
  "type",
  "status",
  "scope",
  "claim",
  "guard_ref",
  "recurrence",
  "last_verified_at",
];
const expectedEntryTypes = ["LRN", "ERR", "FEAT"];
const expectedStatuses = [
  "pending",
  "active",
  "resolved",
  "open",
  "investigating",
  "proposed",
  "approved",
  "shipped",
];
const expectedProvenanceKeys = [
  "collected_by",
  "transport",
  "hook_event",
  "tool",
  "session_id",
  "turn_id",
  "trace_id",
];

const schema = readFileSync(schemaPath, "utf8");
const entryFixture = JSON.parse(readFileSync(entryFixturePath, "utf8"));
const provenanceFixture = JSON.parse(readFileSync(provenanceFixturePath, "utf8"));
const nullFieldsFixture = JSON.parse(readFileSync(nullFieldsFixturePath, "utf8"));
const backtick = String.fromCharCode(96);

function sectionBetween(source, startHeading, endHeading) {
  const start = source.indexOf(startHeading);
  const end = source.indexOf(endHeading, start + startHeading.length);
  assert.ok(start >= 0 && end > start, "contract section is missing: " + startHeading);
  return source.slice(start, end);
}

function tableKeys(section) {
  return [...section.matchAll(/^\| ([^|]+) \|/gm)]
    .map((match) => match[1].replaceAll(backtick, "").trim())
    .filter((key) => key !== "Key");
}

function rowValues(section, key) {
  const row = section.split(/\r?\n/).find((line) => line.startsWith("| " + backtick + key + backtick + " |"));
  assert.ok(row, "contract row is missing: " + key);
  return row.split("|")[2].split(backtick).filter((_, index) => index % 2 === 1);
}

test("required contract subjects exist and missing CLI input fails red", () => {
  for (const target of [schemaPath, entryFixturePath, provenanceFixturePath, nullFieldsFixturePath, validatorPath]) {
    assert.ok(existsSync(target), "required contract test subject is missing: " + target.pathname);
  }

  const missingInput = new URL("../../tests/fixtures/missing-target.json", import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(validatorPath), "provenance", fileURLToPath(missingInput)], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAIL unable to read JSON input/);
});

test("documented required keys and enum values match the validator", () => {
  const entryKeys = tableKeys(sectionBetween(schema, "### Required keys", "### Status values"));
  const entryEnums = sectionBetween(schema, "### Required keys", "## Event Provenance");
  const typeValues = rowValues(entryEnums, "type");
  const statusValues = sectionBetween(schema, "### Status values", "### Status rule")
    .split(backtick)
    .filter((_, index) => index % 2 === 1);
  const provenanceKeys = tableKeys(sectionBetween(schema, "### Required provenance keys", "### Semantics"));

  assert.deepEqual(entryKeys, expectedEntryKeys);
  assert.deepEqual(typeValues, expectedEntryTypes);
  assert.deepEqual(statusValues, expectedStatuses);
  assert.deepEqual(provenanceKeys, expectedProvenanceKeys);
  assert.deepEqual(ENTRY_REQUIRED_KEYS, expectedEntryKeys);
  assert.deepEqual(ENTRY_TYPES, expectedEntryTypes);
  assert.deepEqual(ENTRY_STATUS_VALUES, expectedStatuses);
  assert.deepEqual(PROVENANCE_REQUIRED_KEYS, expectedProvenanceKeys);
});

test("valid Entry fixture passes and every required Entry key is enforced", () => {
  assert.deepEqual(validateEntry(entryFixture.entry, entryFixture.scope_values), []);

  for (const key of expectedEntryKeys) {
    const mutated = { ...entryFixture.entry };
    delete mutated[key];
    assert.ok(
      validateEntry(mutated, entryFixture.scope_values).includes("entry." + key + " is required"),
      "deleting required Entry key should fail: " + key,
    );
  }
});

test("renamed Entry fields and invalid values fail", () => {
  const renamed = { ...entryFixture.entry, assertion: entryFixture.entry.claim };
  delete renamed.claim;
  assert.ok(validateEntry(renamed, entryFixture.scope_values).includes("entry.claim is required"));

  for (const type of expectedEntryTypes) {
    assert.deepEqual(validateEntry({ ...entryFixture.entry, type }, entryFixture.scope_values), []);
  }
  for (const status of expectedStatuses) {
    assert.deepEqual(validateEntry({ ...entryFixture.entry, status }, entryFixture.scope_values), []);
  }
  assert.ok(validateEntry({ ...entryFixture.entry, status: "unknown" }, entryFixture.scope_values)
    .includes("entry.status is not an allowed status"));
  assert.ok(validateEntry({ ...entryFixture.entry, scope: "unconfigured" }, entryFixture.scope_values)
    .includes("entry.scope is not in the supplied scope values"));
});

test("Entry field constraints are enforced", () => {
  const invalidCases = [
    [{ type: "OTHER" }, "entry.type must be LRN, ERR, or FEAT"],
    [{ scope: null }, "entry.scope must be a string"],
    [{ claim: "  " }, "entry.claim must be a non-empty string"],
    [{ guard_ref: "Bad-Key" }, "entry.guard_ref must be null or a registry key"],
    [{ recurrence: -1 }, "entry.recurrence must be a non-negative integer"],
    [{ last_verified_at: "2026-1-2" }, "entry.last_verified_at must be null or YYYY-MM-DD"],
  ];
  for (const [change, issue] of invalidCases) {
    assert.ok(validateEntry({ ...entryFixture.entry, ...change }, entryFixture.scope_values).includes(issue), issue);
  }
});

test("valid and explicit-null provenance fixtures pass", () => {
  assert.deepEqual(validateEventProvenance(provenanceFixture), []);
  assert.deepEqual(validateEventProvenance(nullFieldsFixture), []);
  assert.deepEqual(validateEventProvenance(null), []);
});

test("every provenance key is required and nullable values remain explicit", () => {
  for (const key of expectedProvenanceKeys) {
    const mutated = { ...provenanceFixture };
    delete mutated[key];
    assert.ok(
      validateEventProvenance(mutated).includes("event.provenance." + key + " is required"),
      "deleting required provenance key should fail: " + key,
    );
  }

  assert.ok(validateEventProvenance(undefined).length > 0);
  assert.ok(validateEventProvenance({ ...provenanceFixture, hook_event: 1 }).length > 0);
  assert.ok(validateEventProvenance({ ...provenanceFixture, transport: "unknown" }).length > 0);
  assert.ok(validateEventProvenance({ ...provenanceFixture, collected_by: "hook:" }).length > 0);
});

test("validator CLI accepts valid fixtures", () => {
  const entryResult = spawnSync(process.execPath, [fileURLToPath(validatorPath), "entry", fileURLToPath(entryFixturePath)], {
    encoding: "utf8",
  });
  const provenanceResult = spawnSync(process.execPath, [fileURLToPath(validatorPath), "provenance", fileURLToPath(provenanceFixturePath)], {
    encoding: "utf8",
  });

  assert.equal(entryResult.status, 0, entryResult.stderr);
  assert.match(entryResult.stdout, /PASS entry/);
  assert.equal(provenanceResult.status, 0, provenanceResult.stderr);
  assert.match(provenanceResult.stdout, /PASS provenance/);
});
