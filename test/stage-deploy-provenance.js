"use strict";
const fs = require("node:fs");
const path = require("node:path");

// upload-artifact uses repository root because the ZIP contains both public/
// and test-results/. Extract into an isolated directory, then stage only the
// two run-bound release records. Do not overwrite checked-out public assets.
function stageDeployProvenance(root, expectedSha, expectedRunId) {
  if (!/^[a-f0-9]{40}$/.test(expectedSha) || !/^\d+$/.test(expectedRunId)) {
    throw new Error("Invalid expected deploy SHA/run ID");
  }
  const src = path.join(root, "test-results", "deploy-provenance", "test-results", "release");
  const dst = path.join(root, "test-results", "release");
  const names = ["deployment.json", "release-" + expectedSha + ".json"];
  const files = names.map(name => fs.readFileSync(path.join(src, name)));
  for (const bytes of files) {
    const doc = JSON.parse(bytes.toString("utf8"));
    if (doc.source_sha !== expectedSha || String(doc.workflow_run_id) !== expectedRunId) {
      throw new Error("Provenance artifact does not match expected deploy SHA/run ID");
    }
  }
  fs.mkdirSync(dst, { recursive: true });
  for (let i = 0; i < names.length; i++) fs.writeFileSync(path.join(dst, names[i]), files[i]);
}
if (require.main === module) {
  stageDeployProvenance(process.cwd(), process.env.EXPECTED_SOURCE_SHA || "", process.env.EXPECTED_DEPLOY_RUN_ID || "");
  console.log("PASS: exact deploy provenance artifact staged");
}
module.exports = { stageDeployProvenance };
