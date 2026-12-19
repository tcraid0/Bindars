import { convertFileSrc } from "@tauri-apps/api/core";
import { isOpenableDocumentPath } from "./openable-files";

export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export function parentPath(path: string): string {
  const parent = getDirectoryPath(toPosixPath(path));
  return /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
}

let homeDirectory: string | null = null;

/** Only the person's own home folder is omitted from location labels. */
export function setHomeDirectory(path: string | null): void {
  homeDirectory = path ? toPosixPath(path).replace(/\/+$/, "") : null;
}

/** Compact context for document lists; disclosures expose the complete path. */
export function locationLabel(path: string, ancestors = 2): string {
  const parent = parentPath(path);
  const home = homeDirectory;
  const parentKey = toPathIdentityKey(parent);
  const homeKey = home ? toPathIdentityKey(home) : null;
  if (homeKey && parentKey === homeKey) return "Home folder";
  const place = home && homeKey && parentKey.startsWith(`${homeKey}/`) ? parent.slice(home.length + 1) : parent;
  const parts = place.split("/").filter(Boolean);
  // Expanded Recent context can need the root as well as every parent.
  if (ancestors > 2 && ancestors > parts.length) return place !== parent ? parts.join(" › ") : parent;
  return parts.slice(-ancestors).join(" › ") || parent;
}

/** Only colliding Recent filenames need visible ancestry, across the whole list. */
export function recentLocationLabels(paths: readonly string[]): ReadonlyMap<string, string> {
  const groups = new Map<string, Map<string, string>>();
  for (const path of paths) {
    const identity = toPathIdentityKey(path);
    const name = fileName(identity);
    if (!groups.has(name)) groups.set(name, new Map());
    groups.get(name)!.set(identity, path);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const entries = [...group];
    let depth = 2;
    while (new Set(entries.map(([identity]) => locationLabel(identity, depth))).size < group.size) depth++;
    for (const [identity, path] of entries) {
      labels.set(identity, locationLabel(path, depth));
    }
  }
  return labels;
}

export function isRelativeDocumentPath(path: string): boolean {
  const posix = toPosixPath(path);
  return !!posix && !posix.startsWith("/") && !/^[A-Za-z]:/.test(posix)
    && posix.split("/").every(part => !!part && part !== "." && part !== "..");
}

/** Lexical containment only. Use the native discovery root for canonical paths. */
export function relativeDocumentPath(root: string, path: string): string | null {
  const prefix = `${toPathIdentityKey(root).replace(/\/$/, "")}/`;
  const identity = toPathIdentityKey(path);
  if (!identity.startsWith(prefix) || identity === prefix) return null;
  const depth = identity.slice(prefix.length).split("/").length;
  // Compare normalized identities, but keep the filename's original case.
  return normalizePath(path).split("/").slice(-depth).join("/");
}

/**
 * The custom protocol reads image bytes through a native directory capability.
 * Passing both paths lets that reader enforce the document folder before every
 * read. convertFileSrc performs the single transport-encoding step and handles
 * the Windows localhost alias; never serve the result via the broad asset API.
 */
export function resolveImageSrc(src: string, filePath: string): string {
  const resolved = resolveImagePath(src, filePath);
  if (!resolved) return "";
  return convertFileSrc(JSON.stringify([filePath, resolved]), "document-image");
}

/**
 * Resolve a relative image path against the directory of the currently open file.
 * Returns a normalized absolute path, or an empty string if blocked/invalid.
 * This is a lexical filter only: the native image reader must enforce real
 * filesystem containment before returning bytes.
 */
export function resolveImagePath(src: string, filePath: string): string {
  const trimmedSrc = src.trim();
  if (!trimmedSrc) {
    return "";
  }

  const rawPath = trimmedSrc.split(/[?#]/, 1)[0];
  const decodedPath = decodeUriComponentSafe(rawPath);
  if (!decodedPath || decodedPath.includes("\0")) {
    return "";
  }

  // Block all URI schemes (http, https, data, javascript, asset, file, etc).
  // Revalidate after decoding so encoded schemes cannot bypass the check.
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(decodedPath)) {
    return "";
  }

  const relativeSrc = toPosixPath(decodedPath);
  if (relativeSrc.startsWith("/") || relativeSrc === ".") {
    return "";
  }

  const normalizedFilePath = toPosixPath(filePath);
  const fileDir = getDirectoryPath(normalizedFilePath);
  if (!fileDir) {
    return "";
  }

  const baseDir = normalizePath(fileDir);
  const resolved = normalizePath(`${baseDir}/${relativeSrc}`);

  if (!isPathInsideBase(resolved, baseDir)) {
    return "";
  }

  return resolved;
}

/**
 * Resolve a relative markdown link (e.g. `./other.md#section`) against the current file.
 * Returns `{ path, anchor }` if valid, or `null` if the link is not navigable.
 *
 * Unlike resolveImagePath, this does NOT restrict traversal with `..` — navigating to
 * `../README.md` is legitimate. The Rust backend validates the resolved path on open.
 */
export function resolveMarkdownLink(
  href: string,
  currentFilePath: string,
): { path: string; anchor: string | null } | null {
  const trimmed = href.trim();
  if (!trimmed) return null;

  // Block URI schemes
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
    return null;
  }

  const normalizedHrefForAbsoluteCheck = toPosixPath(trimmed);
  if (normalizedHrefForAbsoluteCheck.startsWith("/")) {
    return null;
  }

  // Block fragment-only links (handled by in-page scroll)
  if (trimmed.startsWith("#")) return null;

  // Split into path and anchor
  const hashIndex = trimmed.indexOf("#");
  const rawPath = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const rawAnchor = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : "";
  // Keep the spelling until DOM lookup: encoded footnote IDs are literal IDs.
  const anchor = rawAnchor || null;

  // Strip query string from path portion
  const pathOnly = rawPath.split("?", 1)[0];
  if (!pathOnly) return null;
  const decodedPath = decodeUriComponentSafe(pathOnly);

  // Only match supported reader file extensions.
  if (!isOpenableDocumentPath(decodedPath)) return null;

  const normalizedFilePath = toPosixPath(currentFilePath);
  const fileDir = getDirectoryPath(normalizedFilePath);
  if (!fileDir) return null;

  const baseDir = normalizePath(fileDir);
  const resolved = normalizePath(`${baseDir}/${toPosixPath(decodedPath)}`);

  return { path: resolved, anchor };
}

export const MARKDOWN_LINK_PROTOCOLS = ["http", "https", "mailto"];

/** Validate command input against the reader's schemes and local-file resolver. */
export function markdownLinkDestination(input: string, currentFilePath: string | null): string | null {
  if (/[\u0000-\u001f\u007f]/.test(input)) return null;
  const href = input.trim().replace(/^(?:https?|mailto):/i, (scheme) => scheme.toLowerCase());
  const decoded = decodeUriComponentSafe(href);
  if (!href || /[\u0000-\u001f\u007f]/.test(decoded)) return null;
  if (href.startsWith("#")) return href.slice(1).trim() ? href : null;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(href)?.[1];
  if (scheme) {
    if (!MARKDOWN_LINK_PROTOCOLS.includes(scheme)) return null;
    if (scheme !== "mailto" && !/^https?:\/\//.test(href)) return null;
    try {
      const url = new URL(href);
      if (scheme === "mailto" ? !url.pathname.trim() : !url.hostname) return null;
    } catch { return null; }
    return href;
  }
  // Validate decoded absolute paths as well as the literal form. The existing
  // resolver remains responsible for extensions, relative paths and fragments.
  if (/^[\\/]|^[a-z][a-z\d+.-]*:/i.test(decoded)) return null;
  if (currentFilePath && resolveMarkdownLink(href, currentFilePath)) return href;
  // A document's name always means a document, also where it cannot be resolved.
  if (isOpenableDocumentPath(decodeUriComponentSafe(href.split(/[?#]/, 1)[0]))) return null;
  const web = bareWebAddress(href);
  return web && markdownLinkDestination(web, currentFilePath);
}

const BARE_WEB_HOST = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,24}$/i;
const WEB_ONLY_ENDINGS = new Set(["com", "org", "net", "edu", "gov", "io", "co", "dev"]);

/**
 * `example.com/page` typed without a scheme, as an https address. A dotted name
 * can be a file (`notes.pdf`, `main.rs`) as easily as a site, so only shapes a
 * file name does not take count: a leading `www.`, a path after the host, or
 * one of a few endings used for sites and not for files. Ports, user names
 * and numeric hosts stay with the explicit `https://` form.
 */
function bareWebAddress(href: string): string | null {
  const host = /^[^/?#]*/.exec(href)![0];
  if (!BARE_WEB_HOST.test(host)) return null;
  const ending = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
  const web = /^www\.[^.]+\./i.test(host) || href.charAt(host.length) === "/" || WEB_ONLY_ENDINGS.has(ending);
  return web ? `https://${href}` : null;
}

export function decodeUriComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Convert any filesystem path string into a stable identity key so workspace
 * links and currently opened files can be compared across path formats.
 */
export function toPathIdentityKey(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";

  const windowsLike = looksWindowsPath(trimmed);
  let normalized = toPosixPath(trimmed);
  let uncLike = false;

  // Strip Windows verbatim path prefix (e.g. \\?\C:\...).
  if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }

  // Normalize UNC to an absolute pseudo-root for stable comparisons.
  if (/^UNC\//i.test(normalized)) {
    normalized = `//${normalized.slice(4)}`;
    uncLike = true;
  } else if (normalized.startsWith("//")) {
    uncLike = true;
  }

  // Accept legacy keys produced before drive-letter normalization was fixed.
  if (/^\/[A-Za-z]:\//.test(normalized)) {
    normalized = normalized.slice(1);
  }

  let identity = normalizePath(normalized);
  if (uncLike && identity.startsWith("//")) {
    identity = `/unc/${identity.slice(2)}`;
  }

  // Windows paths are case-insensitive.
  if (windowsLike || identity.startsWith("/unc/") || /^[A-Za-z]:\//.test(identity)) {
    return identity.toLowerCase();
  }

  return identity;
}

export function toPosixPath(path: string): string {
  return path.replace(/\\/g, "/");
}

export function getDirectoryPath(path: string): string {
  const withoutTrailingSlash = path.endsWith("/") ? path.slice(0, -1) : path;
  const lastSlash = withoutTrailingSlash.lastIndexOf("/");

  if (lastSlash === 0) {
    return "/";
  }
  if (lastSlash < 0) {
    return "";
  }

  return withoutTrailingSlash.slice(0, lastSlash);
}

export function normalizePath(path: string): string {
  const posixPath = toPosixPath(path);
  const isDriveAbsolute = /^[A-Za-z]:\//.test(posixPath);
  const isUncAbsolute = posixPath.startsWith("//");
  const isPosixAbsolute = posixPath.startsWith("/") && !isUncAbsolute;
  let root = "/";
  let pathWithoutRoot = posixPath;

  if (isDriveAbsolute) {
    root = posixPath.slice(0, 2);
    pathWithoutRoot = posixPath.slice(2);
  } else if (isUncAbsolute) {
    const { uncRoot, rest } = splitUncRoot(posixPath);
    root = uncRoot;
    pathWithoutRoot = rest;
  } else if (isPosixAbsolute) {
    pathWithoutRoot = posixPath.slice(1);
  }

  const parts = pathWithoutRoot.split("/");
  const normalized: string[] = [];

  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (normalized.length > 0) {
        normalized.pop();
      }
    } else {
      normalized.push(part);
    }
  }

  const body = normalized.join("/");
  if (!body) {
    if (isDriveAbsolute) {
      return `${root}/`;
    }
    return root === "//" ? "//" : root;
  }
  if (root === "/") {
    return `/${body}`;
  }
  if (root === "//") {
    return `//${body}`;
  }
  return `${root}/${body}`;
}

function splitUncRoot(path: string): { uncRoot: string; rest: string } {
  const parts = path.slice(2).split("/");
  const server = parts[0] ?? "";
  const share = parts[1] ?? "";
  if (!server || !share) {
    return { uncRoot: "//", rest: parts.join("/") };
  }

  return {
    uncRoot: `//${server}/${share}`,
    rest: parts.slice(2).join("/"),
  };
}

function isPathInsideBase(path: string, basePath: string): boolean {
  if (basePath === "/") {
    return path.startsWith("/");
  }

  const baseWithSlash = basePath.endsWith("/") ? basePath : `${basePath}/`;
  return path === basePath || path.startsWith(baseWithSlash);
}

function looksWindowsPath(path: string): boolean {
  return (
    /\\/.test(path) ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\") ||
    path.startsWith("//?/") ||
    /^UNC[\\/]/i.test(path)
  );
}
