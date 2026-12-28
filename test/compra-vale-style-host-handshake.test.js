"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const HELPER = fs.readFileSync(path.join(ROOT, "public/js/compra-vale-style.js"), "utf8");
const PURCHASE = fs.readFileSync(path.join(ROOT, "public/js/compra-multiple.js"), "utf8");
const CORE = fs.readFileSync(path.join(ROOT, "public/js/core.js"), "utf8");
const INDEX = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const SERVICE_WORKER = fs.readFileSync(path.join(ROOT, "public/service-worker.js"), "utf8");

const HOST_READY_EVENT = "bc:compra-multiple-host-ready";
const STYLE_ID = "bc-compra-vale-style-v61";

function fixture(t) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body><main class='main-content'></main></body></html>",
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    value: "complete"
  });

  let observerConstructions = 0;
  Object.defineProperty(window, "MutationObserver", {
    configurable: true,
    writable: true,
    value: class NoObserverExpected {
      constructor() {
        observerConstructions += 1;
        throw new Error("The vale-style helper must not create an observer.");
      }
    }
  });

  window._cache = { productos: [], almacenes: [] };
  window.numberFmt = (value) => String(value);
  window.money = (value) => Number(value || 0).toFixed(2);
  window.confirm = () => false;

  let readyEvents = 0;
  window.addEventListener(HOST_READY_EVENT, () => { readyEvents += 1; });

  t.after(() => window.close());
  return {
    window,
    get observerConstructions() { return observerConstructions; },
    get readyEvents() { return readyEvents; }
  };
}

function assertValeStyleApplied(window) {
  const document = window.document;
  const host = document.getElementById("compra-multiple-lineas");
  const header = document.querySelector(".compra-multiple-panel .vale-lista-head");
  const style = document.getElementById(STYLE_ID);

  assert.ok(host, "the real purchase module mounted its dynamic detail host");
  assert.equal(host.dataset.valeStyled, "1");
  assert.ok(header, "the purchase detail header exists");
  assert.equal(header.nextElementSibling, host,
    "the header belongs immediately before the dynamic detail host");
  assert.ok(style, "the helper inserted its versioned style sheet");
  assert.equal(document.querySelectorAll("#" + STYLE_ID).length, 1);
  assert.equal(document.querySelectorAll(".compra-multiple-panel .vale-lista-head").length, 1);
  return { host, header, style };
}

test("handshake: helper loaded before the real purchase module applies styling when the host-ready event fires", (t) => {
  const ctx = fixture(t);
  const { window } = ctx;

  window.eval(HELPER);
  assert.equal(window.document.getElementById(STYLE_ID), null,
    "helper starts safely while the purchase host does not exist");
  assert.equal(window.document.querySelector(".vale-lista-head"), null);

  window.eval(PURCHASE);

  assert.equal(ctx.readyEvents, 1,
    "the real purchase module announces the host immediately after mounting it");
  assertValeStyleApplied(window);
  assert.equal(ctx.observerConstructions, 0,
    "the helper waits for the explicit host event instead of creating an unbound observer");
});

test("handshake: the real purchase module may mount first and the helper applies immediately on load", (t) => {
  const ctx = fixture(t);
  const { window } = ctx;

  window.eval(PURCHASE);
  assert.ok(window.document.getElementById("compra-multiple-lineas"));
  assert.equal(window.document.getElementById(STYLE_ID), null,
    "the purchase module does not own or duplicate the vale style");

  window.eval(HELPER);

  assert.equal(ctx.readyEvents, 1);
  assertValeStyleApplied(window);
  assert.equal(ctx.observerConstructions, 0);
});

test("handshake: repeated notification and host recreation keep one style and one adjacent heading", (t) => {
  const ctx = fixture(t);
  const { window } = ctx;
  window.eval(HELPER);
  window.eval(PURCHASE);

  const first = assertValeStyleApplied(window);
  const details = window.document.getElementById("compra-step-details");
  first.host.remove();

  const replacement = window.document.createElement("div");
  replacement.id = "compra-multiple-lineas";
  replacement.className = "compra-detail-list";
  details.appendChild(replacement);
  window.dispatchEvent(new window.Event(HOST_READY_EVENT));
  window.dispatchEvent(new window.Event(HOST_READY_EVENT));

  const second = assertValeStyleApplied(window);
  assert.equal(second.host, replacement);
  assert.equal(second.header, first.header,
    "the existing heading is reused when the host is recreated in the same panel");
  assert.equal(second.style, first.style);
  assert.equal(window.document.querySelectorAll(".compra-multiple-panel .vale-lista-head").length, 1);
  assert.equal(window.document.querySelectorAll("#" + STYLE_ID).length, 1);

  const laterLine = window.document.createElement("article");
  laterLine.className = "lista-item";
  replacement.appendChild(laterLine);
  assert.match(second.style.textContent, /#compra-multiple-lineas \.lista-item/,
    "the stylesheet continues to style children added after initialization");
  assert.equal(ctx.observerConstructions, 0);
});

test("host-ready and cache-busted core URLs stay aligned across the HTML, owner and Service Worker", () => {
  assert.match(PURCHASE, /window\.dispatchEvent\(new window\.Event\(['"]bc:compra-multiple-host-ready['"]\)\)/);
  assert.match(CORE, /compra-vale-style\.js\?v=61/);
  assert.doesNotMatch(CORE, /compra-vale-style\.js\?v=60/);
  assert.match(INDEX, /<script src=["']js\/core\.js\?v=9\.5\.265-auth-session-sync["']><\/script>/);
  assert.match(SERVICE_WORKER, /\.\/js\/core\.js\?v=9\.5\.265-auth-session-sync/);
  assert.match(SERVICE_WORKER, /compra-vale-style\.js\?v=61/);
  assert.doesNotMatch(SERVICE_WORKER, /\.\/js\/core\.js\?v=9\.5\.118/);
  assert.match(SERVICE_WORKER, /BC_SW_VERSION = ["']9\.5\.266["']/,
    "the candidate release stays 9.5.266");
});
