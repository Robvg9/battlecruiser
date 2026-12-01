"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ASSETS = [
  {
    file: "bc7-jornada-ui.js",
    source: "public/js/bc7-jornada-ui.js",
    versionPattern: /^\\/\\/\\s*v(\\d+(?:\\.\\d+)+)\\s+[—-]/m
  }
];

const mode = process.argv.includes("--fix") ? "fix" : "check";
if (process.argv.includes("--help")) {
  console.log("Usage: node scripts/sync-asset-versions.js [--check|--fix]");
  process.exit(0);
}

function read(relativePath) {
  const absolute = path.join(ROOT, relativePath);
  if (!fs.existsSync(absolute)) throw new Error("Missing file: " + relativePath);
  return fs.readFileSync(absolute, "utf8");
}

function write(relativePath, value) {
  fs.writeFileSync(path.join(ROOT, relativePath), value, "utf8");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\\\$&");
}

function walk(directory) {
  const absolute = path.join(ROOT, directory);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const relative = path.join(directory, entry.name).replace(/\\\\/g, "/");
    if (entry.isDirectory()) return walk(relative);
    return entry.isFile() && entry.name.endsWith(".test.js") ? [relative] : [];
  });
}

function extractVersion(content, pattern, label) {
  const match = content.match(pattern);
  if (!match) throw new Error("Cannot read version for " + label);
  return match[1];
}

function versionTokenPattern() {
  // Also matches escaped dots inside regex literals: 7\\.79.
  return /(\\bv?)(\\d+(?:\\\\?\\.\\d+)+)/g;
}

function normalizeVersion(value) {
  return value.replace(/\\\\/g, "");
}

function versionForReplacement(version, escapedDot) {
  return version.split(".").map((part, index) => {
    if (index === 0) return part;
    return (escapedDot ? "\\\\." : ".") + part;
  }).join("");
}

function isNegativeVersionAssertion(line) {
  return /assert\\.(?:doesNotMatch|notEqual)\\s*\\(/.test(line)
    || /,\\s*false\\s*\\)/.test(line);
}

function isVersionAssertionLine(line, fileText, asset) {
  if (line.includes(asset.file) || line.includes(asset.source)) return true;
  if (/\\b(?:ui|moduleVersion|jornadaUi)\\b/.test(line)) return true;
  return /^\\s*test\\s*\\(/.test(line)
    && /\\bv?\\d+(?:\\\\?\\.\\d+)/.test(line)
    && fileText.includes(asset.file);
}

function alignTestFile(relativePath, asset, currentVersion, apply) {
  const original = read(relativePath);
  if (!original.includes(asset.file) && !original.includes(asset.source)) return null;

  const lines = original.split(/\\r?\\n/);
  const problems = [];
  let changed = false;
  const nextLines = lines.map((line, index) => {
    if (!isVersionAssertionLine(line, original, asset) || isNegativeVersionAssertion(line)) return line;

    let mismatch = null;
    const next = line.replace(versionTokenPattern(), (whole, prefix, token) => {
      const normalized = normalizeVersion(token);
      const major = normalized.split(".")[0];
      if (major !== currentVersion.split(".")[0] || normalized === currentVersion) return whole;
      mismatch = normalized;
      if (!apply) return whole;
      return prefix + versionForReplacement(currentVersion, token.includes("\\\\."));
    });

    if (mismatch && !apply) problems.push(relativePath + ":" + (index + 1) + " pins " + mismatch);
    if (next !== line) changed = true;
    return next;
  });

  if (changed && apply) write(relativePath, nextLines.join("\\n"));
  return { changed, problems };
}

function updateCapture(content, pattern, version, label) {
  const match = content.match(pattern);
  if (!match) throw new Error("Cannot locate " + label);
  if (match[2] === version) return { content, changed: false };
  return {
    content: content.replace(match[0], match[1] + version + match[3]),
    changed: true
  };
}

function main() {
  const failures = [];
  const changes = [];

  for (const asset of ASSETS) {
    const source = read(asset.source);
    const version = extractVersion(source, asset.versionPattern, asset.source);
    const filePattern = escapeRegExp(asset.file);

    const appPath = "public/app.js";
    const swPath = "public/service-worker.js";
    let app = read(appPath);
    let sw = read(swPath);

    const appPattern = new RegExp('(\\\\["' + filePattern + '","?)([^"]+)("\\\\])');
    const swPattern = new RegExp('(\\\\.\\\\/js\\\\/' + filePattern + '\\\\?v=)([^'"\\\\s]+)');

    if (mode === "fix") {
      const appResult = updateCapture(app, appPattern, version, appPath + " loader entry");
      const swResult = updateCapture(sw, swPattern, version, swPath + " precache entry");
      if (appResult.changed) { app = appResult.content; write(appPath, app); changes.push(appPath); }
      if (swResult.changed) { sw = swResult.content; write(swPath, sw); changes.push(swPath); }
    } else {
      const appMatch = app.match(appPattern);
      const swMatch = sw.match(swPattern);
      if (!appMatch) failures.push("Missing app loader entry for " + asset.file);
      else if (appMatch[2] !== version) failures.push(appPath + " has " + appMatch[2] + "; source has " + version);
      if (!swMatch) failures.push("Missing Service Worker precache entry for " + asset.file);
      else if (swMatch[2] !== version) failures.push(swPath + " has " + swMatch[2] + "; source has " + version);
    }

    for (const testFile of walk("test")) {
      const result = alignTestFile(testFile, asset, version, mode === "fix");
      if (!result) continue;
      if (result.changed) changes.push(testFile);
      failures.push(...result.problems);
    }

    console.log("[ASSET] " + asset.file + " = " + version);
  }

  if (mode === "fix") {
    console.log("[ASSET] Updated " + changes.length + " file(s):");
    for (const file of changes) console.log("  " + file);
  } else if (failures.length) {
    console.error("[ASSET] Version mismatches detected:");
    for (const failure of failures) console.error("  " + failure);
    console.error("[ASSET] Run: npm run assets:sync");
    process.exitCode = 1;
  } else {
    console.log("[ASSET] Loader, Service Worker and positive test assertions are aligned.");
  }
}

try {
  main();
} catch (error) {
  console.error("[ASSET] " + (error && error.message ? error.message : error));
  process.exitCode = 1;
}
