import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  computeProjectIdentity,
  normalizeProjectRoot,
  validateStoredIdentity,
} from "./identity.mjs";

export const MANAGED_DIRECTORY = ".runtime-experience";
export const PROJECT_INSTANCE_FILE = "project-instance.json";

const templateUrl = new URL("../templates/project-instance.json", import.meta.url);

function projectPaths(projectRoot) {
  const normalizedRoot = normalizeProjectRoot(projectRoot);
  const nativeIsWindows = process.platform === "win32";
  if (nativeIsWindows !== normalizedRoot.startsWith("windows:")) {
    throw new Error("project root must use the current platform's absolute path syntax");
  }

  const rootPath = resolve(projectRoot);
  const rootStat = fs.lstatSync(rootPath);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("project root must be an existing, non-symlink directory");
  }

  const managedPath = join(rootPath, MANAGED_DIRECTORY);
  const instancePath = join(managedPath, PROJECT_INSTANCE_FILE);
  return { normalizedRoot, rootPath, managedPath, instancePath };
}

function assertManagedDirectory(managedPath) {
  let stat;
  try {
    stat = fs.lstatSync(managedPath);
  } catch {
    throw new Error("managed project directory is missing or unsafe");
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("managed project directory is missing or unsafe");
  }
}

function readInstance(instancePath, managedPath) {
  assertManagedDirectory(managedPath);
  let stat;
  try {
    stat = fs.lstatSync(instancePath);
  } catch {
    throw new Error("project identity is missing or unsafe");
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("project identity is missing or unsafe");
  }

  let instance;
  try {
    instance = JSON.parse(fs.readFileSync(instancePath, "utf8"));
  } catch {
    throw new Error("project instance is unreadable or malformed");
  }
  if (!instance || typeof instance !== "object" || instance.formatVersion !== 1) {
    throw new Error("project instance is unreadable or malformed");
  }
  instance.identity = validateStoredIdentity(instance.identity);
  return instance;
}

function assertCurrentInstance(projectRoot, gitRemote, expectedProjectId) {
  const paths = projectPaths(projectRoot);
  const instance = readInstance(paths.instancePath, paths.managedPath);
  const current = computeProjectIdentity({ projectRoot, gitRemote });
  if (instance.identity.projectId !== current.projectId
    || instance.identity.normalizedRoot !== current.normalizedRoot
    || instance.identity.normalizedGitRemote !== current.normalizedGitRemote) {
    throw new Error("stored project identity does not match the current project root and Git remote");
  }
  if (expectedProjectId !== undefined && expectedProjectId !== current.projectId) {
    throw new Error("requested project identity does not match the current project");
  }
  return { ...paths, instance, current };
}

function atomicFilesystemPath(normalizedRoot) {
  if (normalizedRoot.startsWith("windows://")) {
    throw new Error("identity migration is unsupported on UNC/network paths");
  }
}

function assertSafeRelativeDataPath(relativePath) {
  if (typeof relativePath !== "string" || !relativePath || relativePath.includes("\0")
    || relativePath.includes("\\") || isAbsolute(relativePath)) {
    throw new Error("data path must be a safe project-relative path using forward slashes");
  }
  const parts = relativePath.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes(":"))) {
    throw new Error("data path must be a safe project-relative path using forward slashes");
  }
  return parts;
}

function dataFilePath(managedPath, relativePath) {
  const parts = assertSafeRelativeDataPath(relativePath);
  const dataPath = join(managedPath, "data");
  const targetPath = join(dataPath, ...parts);
  const rel = targetPath.slice(dataPath.length + 1);
  if (!rel || rel.startsWith(`..${sep}`) || rel === "..") {
    throw new Error("data path must stay inside the managed project directory");
  }
  return { dataPath, targetPath, parts };
}

function ensureDataParents(dataPath, parts) {
  let current = dataPath;
  for (const part of parts.slice(0, -1)) {
    if (!fs.existsSync(current)) fs.mkdirSync(current);
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("project data path is unsafe");
    current = join(current, part);
  }
  if (!fs.existsSync(current)) fs.mkdirSync(current);
  const stat = fs.lstatSync(current);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("project data path is unsafe");
}

function assertDataFile(managedPath, targetPath) {
  let current = dirname(targetPath);
  while (current === managedPath || current.startsWith(`${managedPath}${sep}`)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("project data path is unsafe");
    if (current === managedPath) break;
    current = dirname(current);
  }
  const stat = fs.lstatSync(targetPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("project data file is missing or unsafe");
}

export function initializeProjectInstance({ projectRoot, gitRemote } = {}) {
  const paths = projectPaths(projectRoot);
  const identity = computeProjectIdentity({ projectRoot, gitRemote });
  const template = JSON.parse(fs.readFileSync(templateUrl, "utf8"));
  template.identity = identity;

  fs.mkdirSync(paths.managedPath);
  const tempPath = join(paths.managedPath, `.${PROJECT_INSTANCE_FILE}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(template, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    fs.renameSync(tempPath, paths.instancePath);
  } catch (error) {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    try {
      fs.rmdirSync(paths.managedPath);
    } catch {
      // Keep any file another process may have created in the managed directory.
    }
    throw error;
  }
  return identity;
}

export function readProjectInstance({ projectRoot, gitRemote, expectedProjectId } = {}) {
  return assertCurrentInstance(projectRoot, gitRemote, expectedProjectId).instance;
}

export function readProjectData({ projectRoot, gitRemote, expectedProjectId, relativePath } = {}) {
  const { managedPath } = assertCurrentInstance(projectRoot, gitRemote, expectedProjectId);
  const { dataPath, targetPath, parts } = dataFilePath(managedPath, relativePath);
  let current = dataPath;
  for (const part of parts.slice(0, -1)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("project data path is unsafe");
    current = join(current, part);
  }
  assertDataFile(managedPath, targetPath);
  return fs.readFileSync(targetPath, "utf8");
}

export function writeProjectData({ projectRoot, gitRemote, expectedProjectId, relativePath, content } = {}) {
  const { managedPath } = assertCurrentInstance(projectRoot, gitRemote, expectedProjectId);
  if (typeof content !== "string" && !(content instanceof Uint8Array)) {
    throw new Error("project data content must be text or bytes");
  }
  const { dataPath, targetPath, parts } = dataFilePath(managedPath, relativePath);
  ensureDataParents(dataPath, parts);
  if (fs.existsSync(targetPath)) {
    const stat = fs.lstatSync(targetPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("project data file is unsafe");
  }

  const tempPath = join(dirname(targetPath), `.${parts.at(-1)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(tempPath, targetPath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
}

export function planIdentityMigration({ projectRoot, gitRemote } = {}) {
  const paths = projectPaths(projectRoot);
  const instance = readInstance(paths.instancePath, paths.managedPath);
  const targetIdentity = computeProjectIdentity({ projectRoot, gitRemote });
  if (instance.identity.projectId === targetIdentity.projectId) {
    throw new Error("project identity already matches the current root and Git remote");
  }

  return {
    version: 1,
    normalizedRoot: paths.normalizedRoot,
    fromProjectId: instance.identity.projectId,
    toProjectId: targetIdentity.projectId,
    targetIdentity,
  };
}

export function confirmIdentityMigration(plan, { projectRoot, gitRemote, confirmed, atomicRenameVerified } = {}) {
  if (confirmed !== true) throw new Error("identity migration requires explicit confirmation");
  if (atomicRenameVerified !== true) {
    throw new Error("identity migration requires a verified local atomic-rename filesystem");
  }
  if (!plan || plan.version !== 1 || typeof plan.fromProjectId !== "string") {
    throw new Error("identity migration plan is missing or malformed");
  }

  const paths = projectPaths(projectRoot);
  if (plan.normalizedRoot !== paths.normalizedRoot) {
    throw new Error("identity migration plan belongs to a different project root");
  }
  atomicFilesystemPath(paths.normalizedRoot);
  const instance = readInstance(paths.instancePath, paths.managedPath);
  const targetIdentity = computeProjectIdentity({ projectRoot, gitRemote });
  if (instance.identity.projectId !== plan.fromProjectId || targetIdentity.projectId !== plan.toProjectId
    || JSON.stringify(targetIdentity) !== JSON.stringify(plan.targetIdentity)) {
    throw new Error("identity migration plan is stale or inconsistent");
  }

  const nextInstance = { ...instance, identity: targetIdentity };
  const tempPath = join(paths.managedPath, `.${PROJECT_INSTANCE_FILE}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(nextInstance, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    const tempStat = fs.statSync(tempPath);
    const managedStat = fs.statSync(paths.managedPath);
    if (tempStat.dev !== managedStat.dev) throw new Error("identity migration staging file is on a different volume");
    fs.renameSync(tempPath, paths.instancePath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
  return targetIdentity;
}
