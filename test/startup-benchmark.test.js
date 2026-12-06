"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { median, summarizeGroup } = require("./startup-benchmark.js");

test("median sorts values and handles odd/even sample counts", () => {
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([10, 2, 8, 4]), 6);
  assert.equal(median([]), null);
  assert.equal(median([2, Number.NaN, 4]), 3);
});

test("summary requires three successful independent samples for PASS", () => {
  const samples = [
    { status: "PASS", timings: { coreReadyMs: 100, backgroundReadyMs: 800, domContentLoadedMs: 50, loadEventEndMs: 70 }, network: { requestCount: 20, duplicateScriptParsedPathnames: [], startupApiCalls: [] }, resources: { javascriptTransferBytes: 4000, javascriptEncodedBytes: 4200, longTaskCount: 2, longTaskSupported: true } },
    { status: "PASS", timings: { coreReadyMs: 120, backgroundReadyMs: 900, domContentLoadedMs: 55, loadEventEndMs: 75 }, network: { requestCount: 22, duplicateScriptParsedPathnames: [], startupApiCalls: [{ kind: "rpc" }, { kind: "from" }] }, resources: { javascriptTransferBytes: 4200, javascriptEncodedBytes: 4400, longTaskCount: 3, longTaskSupported: true } },
    { status: "PASS", timings: { coreReadyMs: 110, backgroundReadyMs: 850, domContentLoadedMs: 52, loadEventEndMs: 72 }, network: { requestCount: 21, duplicateScriptParsedPathnames: [], startupApiCalls: [{ kind: "rpc" }] }, resources: { javascriptTransferBytes: 4100, javascriptEncodedBytes: 4300, longTaskCount: 1, longTaskSupported: true } },
  ];
  const summary = summarizeGroup(samples);
  assert.equal(summary.status, "PASS");
  assert.equal(summary.completedSamples, 3);
  assert.deepEqual(summary.metrics.coreReadyMs, { median: 110, min: 100, max: 120, count: 3 });
  assert.deepEqual(summary.metrics.backgroundReadyMs, { median: 850, min: 800, max: 900, count: 3 });
  assert.deepEqual(summary.metrics.requestCount, { median: 21, min: 20, max: 22, count: 3 });
  assert.deepEqual(summary.metrics.javascriptEncodedBytes, { median: 4300, min: 4200, max: 4400, count: 3 });
  assert.deepEqual(summary.metrics.duplicateExternalScriptCount, { median: 0, min: 0, max: 0, count: 3 });
  assert.deepEqual(summary.metrics.startupApiCallCount, { median: 1, min: 0, max: 2, count: 3 });
  assert.deepEqual(summary.metrics.longTaskCount, { median: 2, min: 1, max: 3, count: 3 });
  assert.deepEqual(summary.metrics.longTaskSupport, { supportedSamples: 3, unsupportedSamples: 0 });
});

test("summary fails closed when any sample is absent or failed", () => {
  const samples = [
    { status: "PASS", timings: { coreReadyMs: 100, backgroundReadyMs: 800 }, network: { requestCount: 20 }, resources: { javascriptTransferBytes: 4000, longTaskCount: 2, longTaskSupported: true } },
    { status: "FAIL", error: "browser did not start" },
  ];
  const summary = summarizeGroup(samples);
  assert.equal(summary.status, "FAIL");
  assert.equal(summary.expectedSamples, 3);
  assert.equal(summary.completedSamples, 1);
  assert.equal(summary.metrics.coreReadyMs.count, 1);
});


test("unsupported long-task API is reported as unavailable, never as zero", () => {
  const samples = [
    { status: "PASS", resources: { longTaskCount: null, longTaskSupported: false } },
    { status: "PASS", resources: { longTaskCount: null, longTaskSupported: false } },
    { status: "PASS", resources: { longTaskCount: null, longTaskSupported: false } },
  ];
  const summary = summarizeGroup(samples);
  assert.equal(summary.status, "PASS");
  assert.deepEqual(summary.metrics.longTaskCount, { median: null, min: null, max: null, count: 0 });
  assert.deepEqual(summary.metrics.longTaskSupport, { supportedSamples: 0, unsupportedSamples: 3 });
});
