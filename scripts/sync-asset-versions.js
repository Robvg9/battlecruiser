"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ASSETS = [
  {
    file: "bc7-jornada-ui.js",
    source: "public/js/bc7-jornada-ui.js",
    versionPattern: /^\/\/\s*v(\d+(?:\.\d+)+)\s+[—-]/m,
    appPattern: /(\["bc7-jornada-ui\.js",")([^"]+)("])/,
    swPattern: /(\.\/js\/bc7-jornada-ui\.js\?v=)([^'"\s]+)/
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

function walk(directory) {
  const absolute = path.join(ROOT, directory);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const relative = directory + "/" + entry.name;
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
  // Supports normal versions and escaped dots inside regex literals: 7\.79.
  return /(\bv?)(\d+(?:\\?\.\d+)+)/g;
}

function normalizeVersion(value) {
  return value.replace(/\\/g, "");
}

function versionForReplacement(version, escapedDot) {
  return version.split(".").map((part, index) => {
    if (index === 0) return part;
    return (escapedDot ? "\\." : ".") + part;
  }).join("");
}

function isNegativeVersionAssertion(line) {
  return line.includes("asset-version-sync:ignore")
    || /assert\.(?:doesNotMatch|notEqual)\\s*\\(/.test(line)
    || /,\\s*false\\s*\\)/.test(line);
}

function escapedAssetNames(file) {
  const dotted = file.replace(".", "\\\\.");
  return [...new Set([file, dotted])];
}

function findAssetAliases(fileText, asset) {
  const aliases = new Set();
  const names = escapedAssetNames(asset.file).map(name => name.replace(/[.*+?^\${}()|[\]\\]/g, "\\\\$&"));
  const filePattern = names.join("|");
  const assignment = new RegExp(
    "\\\\b(?:const|let|var)\\\\s+([A-Za-z_$][\\\\w$]*)\\\\s*=\\\\s*[^;\\\\n]*?(?:readFileSync|read)\\\\s*\\\\([^;\\\\n]*?(?:" + filePattern + ")",
    "g"
  );
  let match;
  while ((match = assignment.exec(fileText))) aliases.add(match[1]);
  return aliases;
}

function assetReferenceStart(line, asset) {
  for (const name of escapedAssetNames(asset.file)) {
    const index = line.indexOf(name);
    if (index >= 0) return index + name.length;
  }
  return -1;
}

function firstOutdatedVersion(line, currentVersion, startAt) {
  const pattern = versionTokenPattern();
  pattern.lastIndex = Math.max(0, startAt || 0);
  let match;
  while ((match = pattern.exec(line))) {
    const normalized = normalizeVersion(match[2]);
    if (normalized === currentVersion) continue;
    if (normalized.split(".")[0] !== currentVersion.split(".")[0]) continue;
    return {
      index: match.index,
      length: match[0].length,
      replacement: match[1] + versionForReplacement(currentVersion, match[2].includes("\\\\.")),
      found: normalized
    };
  }
  return null;
}

function updateOneVersion(line, currentVersion, startAt) {
  const found = firstOutdatedVersion(line, currentVersion, startAt);
  if (!found) return { line, mismatch: null };
  return {
    line: line.slice(0, found.index) + found.replacement + line.slice(found.index + found.length),
    mismatch: found.found
  };
}

function alignTestSource(relativePath, original, asset, currentVersion, apply) {
  const aliases = findAssetAliases(original, asset);
  const moduleVersionAssertion = /\\bassert\\.[A-Za-z]+\\s*\\([^\\n]*\\bmoduleVersion\\b/;
  const aliasAssertion = new RegExp(
    "\\\\bassert\\\\.[A-Za-z]+\\\\s*\\\\([^\\\\n]*\\\\b(?:" +
      [...aliases].map(name => name.replace(/[.*+?^\${}()|[\]\\]/g, "\\\\$&")).join("|") +
      ")\\\\b"
  );
  const newline = original.includes("\\r\\n") ? "\\r\\n" : "\\n";
  const lines = original.split(/\\r?\\n/);
  const problems = [];
  let changed = false;

  const nextLines = lines.map((line, index) => {
    if (isNegativeVersionAssertion(line)) return line;
    const directStart = assetReferenceStart(line, asset);
    const isDirect = directStart >= 0;
    const isAlias = aliasAssertion.test(line);
    const isModuleVersion = moduleVersionAssertion.test(line);
    if (!isDirect && !isAlias && !isModuleVersion) return line;

    const updated = updateOneVersion(line, currentVersion, isDirect ? directStart : 0);
    if (!updated.mismatch) return line;
    if (!apply) {
      problems.push(relativePath + ":" + (index + 1) + " pins " + updated.mismatch);
      return line;
    }
    changed = true;
    return updated.line;
  });

  return {
    content: changed ? nextLines.join(newline) : original,
    changed,
    problems
  };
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
    const appPath = "public/app.js";
    const swPath = "public/service-worker.js";
    let app = read(appPath);
    let sw = read(swPath);

    if (mode === "fix") {
      const appResult = updateCapture(app, asset.appPattern, version, appPath + " loader entry");
      const swResult = updateCapture(sw, asset.swPattern, version, swPath + " precache entry");
      if (appResult.changed) { app = appResult.content; write(appPath, app); changes.push(appPath); }
      if (swResult.changed) { sw = swResult.content; write(swPath, sw); changes.push(swPath); }
    } else {
      const appMatch = app.match(asset.appPattern);
      const swMatch = sw.match(asset.swPattern);
      if (!appMatch) failures.push("Missing app loader entry for " + asset.file);
      else if (appMatch[2] !== version) failures.push(appPath + " has " + appMatch[2] + "; source has " + version);
      if (!swMatch) failures.push("Missing Service Worker precache entry for " + asset.file);
      else if (swMatch[2] !== version) failures.push(swPath + " has " + swMatch[2] + "; source has " + version);
    }

    for (const testFile of walk("test")) {
      const original = read(testFile);
      if (!original.includes(asset.file) && !original.includes(asset.file.replace(".js", "\\\\.js"))) continue;
      const result = alignTestSource(testFile, original, asset, version, mode === "fix");
      if (result.changed) {
        write(testFile, result.content);
        changes.push(testFile);
      }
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

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error("[ASSET] " + (error && error.message ? error.message : error));
    process.exitCode = 1;
  }
}

module.exports = {
  alignTestSource,
  findAssetAliases,
  ASSETS
};
