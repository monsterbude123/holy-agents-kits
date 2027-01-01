import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";

export const IDENTITY_VERSION = 1;
export const IDENTITY_ALGORITHM = "runtime-experience-project-sha256-v1";

function isWindowsAbsolute(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(value);
}

export function normalizeProjectRoot(projectRoot) {
  if (typeof projectRoot !== "string" || projectRoot.length === 0 || projectRoot.includes("\0")) {
    throw new Error("project root must be an absolute path");
  }

  if (isWindowsAbsolute(projectRoot)) {
    let normalized = win32.normalize(projectRoot).replaceAll("\\", "/").toLowerCase();
    if (!/^[a-z]:\/$/.test(normalized)) normalized = normalized.replace(/\/+$/, "");
    return `windows:${normalized}`;
  }

  if (posix.isAbsolute(projectRoot)) {
    const normalized = posix.normalize(projectRoot);
    return `posix:${normalized === "/" ? normalized : normalized.replace(/\/+$/, "")}`;
  }

  throw new Error("project root must be an absolute path");
}

function canonicalRemoteUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Git remote must use SSH, HTTP, HTTPS, or Git URL syntax");
  }

  if (!["ssh:", "http:", "https:", "git:"].includes(url.protocol)) {
    throw new Error("Git remote must use SSH, HTTP, HTTPS, or Git URL syntax");
  }

  const pathname = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  const port = url.protocol === "ssh:" && url.port === "22" ? "" : url.port;
  const authority = `${url.hostname.toLowerCase()}${port ? `:${port}` : ""}`;
  return `${url.protocol}//${authority}${pathname}`;
}

export function normalizeGitRemote(gitRemote) {
  if (gitRemote === undefined || gitRemote === null) return null;
  if (typeof gitRemote !== "string" || gitRemote.includes("\0")) {
    throw new Error("Git remote must be a string");
  }

  const value = gitRemote.trim();
  if (!value) return null;

  if (!/^[a-zA-Z]:[\\/]/.test(value) && !value.includes("://")) {
    const match = value.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/);
    if (match) return canonicalRemoteUrl(`ssh://${match[1]}/${match[2].replaceAll("\\", "/").replace(/^\/+/, "")}`);
  }

  return canonicalRemoteUrl(value);
}

function projectId(normalizedRoot, normalizedGitRemote) {
  const preimage = JSON.stringify([
    "holy-agents/runtime-experience/project",
    IDENTITY_VERSION,
    normalizedRoot,
    normalizedGitRemote,
  ]);
  return `rxp1-${createHash("sha256").update(preimage, "utf8").digest("hex")}`;
}

export function computeProjectIdentity({ projectRoot, gitRemote } = {}) {
  const normalizedRoot = normalizeProjectRoot(projectRoot);
  const normalizedGitRemote = normalizeGitRemote(gitRemote);
  return {
    version: IDENTITY_VERSION,
    algorithm: IDENTITY_ALGORITHM,
    projectId: projectId(normalizedRoot, normalizedGitRemote),
    normalizedRoot,
    normalizedGitRemote,
  };
}

export function validateStoredIdentity(identity) {
  if (!identity || typeof identity !== "object" || Array.isArray(identity)
    || identity.version !== IDENTITY_VERSION || identity.algorithm !== IDENTITY_ALGORITHM
    || typeof identity.projectId !== "string" || typeof identity.normalizedRoot !== "string"
    || !(identity.normalizedGitRemote === null || typeof identity.normalizedGitRemote === "string")) {
    throw new Error("stored project identity is missing or malformed");
  }

  let normalizedRoot;
  let normalizedGitRemote;
  try {
    normalizedRoot = normalizeProjectRoot(identity.normalizedRoot.replace(/^(windows|posix):/, ""));
    normalizedGitRemote = normalizeGitRemote(identity.normalizedGitRemote);
  } catch {
    throw new Error("stored project identity is missing or malformed");
  }

  if (normalizedRoot !== identity.normalizedRoot || normalizedGitRemote !== identity.normalizedGitRemote
    || projectId(normalizedRoot, normalizedGitRemote) !== identity.projectId) {
    throw new Error("stored project identity is forged or inconsistent");
  }

  return { ...identity };
}
