"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { createWriteStream } = require("node:fs");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const ROOT = process.cwd();
const RESULT_DIR = path.join(ROOT, "test-results");
const CI_LOG = path.join(RESULT_DIR, "step7-postgres-ci.log");
const PG_SERVER_LOG = path.join(RESULT_DIR, "step7-postgres-server.log");
const PG_VERSION = "17.11-4";
const PG_URL = "https://get.enterprisedb.com/postgresql/postgresql-17.11-4-windows-x64-binaries.zip";
const PG_SHA256 = "b9424ee7bc60b52450ff910a3630225df32e633f3cb29c1d126d9299d59aea28";
const PG_PORT = "55439";
const TEMP_ROOT = process.env.BC_STEP7_POSTGRES_ROOT || "D:\\Databank\\BattleCruiser-CI\\Postgres17";
const ZIP_PATH = path.join(TEMP_ROOT, "postgresql-" + PG_VERSION + "-windows-x64-binaries.zip");
const RUNTIME_DIR = path.join(TEMP_ROOT, "runtime-" + PG_VERSION);
const DATA_DIR = path.join(TEMP_ROOT, "data-" + (process.env.GITHUB_RUN_ID || process.pid));
const env = { ...process.env, PGHOST: "127.0.0.1", PGPORT: PG_PORT, PGUSER: "postgres", PGDATABASE: "battlecruiser_step7_test", PGSSLMODE: "disable" };
let pgBinDir = null;
let pgCtl = null;
let serverStarted = false;
let logStream = null;

function log(message) {
  const line = String(message);
  console.log(line);
  if (logStream) logStream.write(line + "\r\n");
}

function run(executable, args, options = {}) {
  log("\r\n[cmd] " + executable + " " + args.join(" "));
  const result = spawnSync(executable, args, {
    cwd: options.cwd || ROOT,
    env: options.env || env,
    encoding: "utf8",
    windowsHide: true,
    // pg_ctl start can launch postgres.exe, which inherits stdout/stderr handles.
    // Allow callers to opt out of inherited pipes so spawnSync can return normally.
    stdio: options.stdio || "pipe",
    timeout: options.timeout || 10 * 60 * 1000,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.stdout) log(result.stdout.trimEnd());
  if (result.stderr) log(result.stderr.trimEnd());
  if (result.error) throw new Error("Failed to start " + executable + ": " + result.error.message);
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(executable + " exited with code " + result.status);
  }
  return result;
}

async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const input = fs.createReadStream(filePath);
    input.on("error", reject);
    input.on("data", chunk => hash.update(chunk));
    input.on("end", () => resolve(hash.digest("hex")));
  });
}

async function downloadVerifiedArchive() {
  if (fs.existsSync(ZIP_PATH)) {
    const cachedHash = await sha256File(ZIP_PATH);
    if (cachedHash.toLowerCase() === PG_SHA256) {
      log("[postgres] Reusing cached, checksum-verified EDB PostgreSQL " + PG_VERSION + " ZIP.");
      return;
    }
    log("[postgres] Cached ZIP checksum mismatch; deleting it before download.");
    fs.rmSync(ZIP_PATH, { force: true });
  }

  const partial = ZIP_PATH + ".part";
  if (fs.existsSync(partial)) {
    const partialHash = await sha256File(partial);
    if (partialHash.toLowerCase() === PG_SHA256) {
      fs.renameSync(partial, ZIP_PATH);
      log("[postgres] Resumed file was already complete; checksum PASS: " + partialHash);
      return;
    }
  }

  const startingBytes = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
  const headers = { "user-agent": "BattleCruiser-Step7-CI/1.0" };
  if (startingBytes > 0) headers.Range = "bytes=" + startingBytes + "-";
  log("[postgres] Downloading official EDB PostgreSQL " + PG_VERSION +
    " Windows x64 ZIP; existing partial bytes=" + startingBytes + "; timeout=15 minutes.");
  const response = await fetch(PG_URL, {
    redirect: "follow",
    headers,
    signal: AbortSignal.timeout(15 * 60 * 1000),
  });
  if (!response.ok || !response.body) throw new Error("EDB download failed: HTTP " + response.status);

  let append = false;
  if (startingBytes > 0 && response.status === 206) {
    const contentRange = response.headers.get("content-range") || "";
    if (!contentRange.startsWith("bytes " + startingBytes + "-")) {
      throw new Error("EDB resume response has an unexpected Content-Range: " + contentRange);
    }
    append = true;
    log("[postgres] Resuming the archive from byte " + startingBytes + ".");
  } else if (response.status === 200) {
    if (startingBytes > 0) log("[postgres] Server did not accept Range; restarting archive download from byte 0.");
    fs.rmSync(partial, { force: true });
  } else {
    throw new Error("Unexpected EDB download HTTP status: " + response.status);
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  const expectedTotalBytes = contentLength > 0 ? contentLength + (append ? startingBytes : 0) : null;
  let received = append ? startingBytes : 0;
  let nextReport = received + 25 * 1024 * 1024;
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received >= nextReport) {
        log("[postgres] Download progress: " + (received / (1024 * 1024)).toFixed(1) +
          " MiB" + (expectedTotalBytes ? " / " + (expectedTotalBytes / (1024 * 1024)).toFixed(1) + " MiB" : ""));
        nextReport = received + 25 * 1024 * 1024;
      }
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    meter,
    createWriteStream(partial, { flags: append ? "a" : "w" })
  );

  const downloadedBytes = fs.statSync(partial).size;
  if (expectedTotalBytes && downloadedBytes !== expectedTotalBytes) {
    throw new Error("EDB archive download was incomplete: expected " + expectedTotalBytes +
      " bytes, received " + downloadedBytes + "; partial file is preserved for resume.");
  }
  const actualHash = await sha256File(partial);
  if (actualHash.toLowerCase() !== PG_SHA256) {
    fs.rmSync(partial, { force: true });
    throw new Error("EDB PostgreSQL ZIP SHA-256 mismatch; refusing to extract or execute it. Expected " + PG_SHA256 + ", got " + actualHash);
  }
  fs.renameSync(partial, ZIP_PATH);
  log("[postgres] Download checksum PASS: " + actualHash + " (" + downloadedBytes + " bytes).");
}
function findFile(root, name, maxDepth = 5) {
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const current = queue.shift();
    let entries;
    try { entries = fs.readdirSync(current.dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) {
        return path.join(current.dir, entry.name);
      }
      if (entry.isDirectory() && current.depth < maxDepth &&
          entry.name !== "doc" && entry.name !== "include" && entry.name !== "symbols") {
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      }
    }
  }
  return null;
}

function ensureRuntime() {
  const existing = findFile(RUNTIME_DIR, "initdb.exe");
  const existingCtl = findFile(RUNTIME_DIR, "pg_ctl.exe");
  const existingPsql = findFile(RUNTIME_DIR, "psql.exe");
  if (existing && existingCtl && existingPsql) {
    pgBinDir = path.dirname(existing);
    log("[postgres] Reusing cached PostgreSQL binaries at " + pgBinDir);
    return;
  }

  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  run("tar.exe", ["-xf", ZIP_PATH, "-C", RUNTIME_DIR], { timeout: 12 * 60 * 1000 });
  const initdb = findFile(RUNTIME_DIR, "initdb.exe");
  const ctl = findFile(RUNTIME_DIR, "pg_ctl.exe");
  const psql = findFile(RUNTIME_DIR, "psql.exe");
  const postgres = findFile(RUNTIME_DIR, "postgres.exe");
  const createdb = findFile(RUNTIME_DIR, "createdb.exe");
  if (!initdb || !ctl || !psql || !postgres || !createdb) {
    throw new Error("The verified EDB archive did not contain all PostgreSQL 17 executables.");
  }
  pgBinDir = path.dirname(initdb);
  log("[postgres] PostgreSQL " + PG_VERSION + " binaries extracted and found at " + pgBinDir);
}

function pgExe(name) {
  const found = findFile(RUNTIME_DIR, name);
  if (!found) throw new Error("Missing PostgreSQL executable " + name);
  return found;
}

function pgEnv(extra = {}) {
  return { ...env, PATH: pgBinDir + path.delimiter + process.env.PATH, ...extra };
}

function applySql(file) {
  run(pgExe("psql.exe"), ["-X", "-v", "ON_ERROR_STOP=1", "-f", file], {
    env: pgEnv(),
    timeout: 5 * 60 * 1000,
  });
}

(async () => {
  fs.mkdirSync(RESULT_DIR, { recursive: true });
  logStream = fs.createWriteStream(CI_LOG, { flags: "w" });
  let failure = null;
  try {
    log("=== Step 7 PostgreSQL 17 disposable contract â€” Windows self-hosted ===");
    log("Repository checkout: " + ROOT);
    log("PostgreSQL runtime/cache: " + TEMP_ROOT);
    log("C-drive workaround: PostgreSQL archive/runtime/data are stored on D: when available.");
    try {
      fs.mkdirSync(TEMP_ROOT, { recursive: true });
      const probe = path.join(TEMP_ROOT, ".write-test-" + process.pid);
      fs.writeFileSync(probe, "ok");
      fs.rmSync(probe, { force: true });
    } catch (error) {
      throw new Error("Cannot write to " + TEMP_ROOT + ". Allow the GitHub Actions runner service to modify D:\\Databank\\BattleCruiser-CI\\Postgres17; refusing to fill the nearly-full C: drive. Cause: " + error.message);
    }

    await downloadVerifiedArchive();
    ensureRuntime();

    fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.rmSync(PG_SERVER_LOG, { force: true });
    const binEnv = pgEnv();
    const pgPrefix = path.dirname(pgBinDir);
    run(pgExe("initdb.exe"), [
      "-D", DATA_DIR,
      "-U", "postgres",
      "--encoding=UTF8",
      "--locale=C",
      "--auth-local=trust",
      "--auth-host=trust",
      // This is a disposable CI cluster; skip fsync to avoid slow per-file flushes on D:.
      "--no-sync",
    ], { env: { ...binEnv, PATH: pgBinDir + path.delimiter + process.env.PATH }, timeout: 10 * 60 * 1000 });
    pgCtl = pgExe("pg_ctl.exe");
    // Mark before invoking pg_ctl: if the CLI child inherits server pipe handles and
    // times out after PostgreSQL has actually started, the finally block must still
    // stop the disposable server before deleting DATA_DIR.
    serverStarted = true;
    run(pgCtl, [
      "-D", DATA_DIR,
      "-l", PG_SERVER_LOG,
      "-o", "-h 127.0.0.1 -p " + PG_PORT + " -c listen_addresses=127.0.0.1",
      "-w", "start",
    ], { env: binEnv, timeout: 5 * 60 * 1000, stdio: "ignore" });

    run(pgExe("createdb.exe"), ["-h", "127.0.0.1", "-p", PG_PORT, "-U", "postgres", "battlecruiser_step7_test"], {
      env: binEnv, timeout: 60 * 1000,
    });

    log("\r\n=== 1/5 Build disposable fixture (includes Step 5 base schema) ===");
    applySql("test/step7-jornada-fixture.sql");
    log("\r\n=== 2/5 Apply Step 5 baseline migration ===");
    applySql("supabase/migrations/20261023053011_step5_jornada_unica_backend.sql");
    log("\r\n=== Apply the Step 6 inventory/approval RPC contract used by grouped Baja resolution ===");
    applySql("supabase/migrations/20261023091903_step6_inventory_movements_adjustments_settlement.sql");
    log("\r\n=== 2/6 Apply Step 5 minimum two-day Turno guard ===");
    applySql("supabase/migrations/20261101030000_step5_minimum_two_day_turn.sql");
    log("\r\n=== 3/9 Apply Step 7 inventory migration ===");
    applySql("supabase/migrations/20261023122714_step7_jornada_inventory_ui.sql");
    log("\r\n=== 4/9 Build disposable finance schema contracts ===");
    applySql("test/step7-jornada-finanzas-fixture.sql");
    log("\r\n=== 5/9 Apply Step 7 finance/carry-forward migration ===");
    applySql("supabase/migrations/20261031010121_step7_jornada_finanzas_carryforward.sql");
    applySql("supabase/migrations/20261101154629_step4_assigned_jornada_finance_read.sql");
    log("\r\n=== 5/10 Apply Jornada POS session, tranche and payment provenance ===");
    applySql("supabase/migrations/20261102010000_step4_jornada_sales_provenance.sql");
    log("\r\n=== 6/11 Apply owner-counted cash readback to the Jornada workspace ===");
    applySql("supabase/migrations/20261102020000_step4_jornada_cash_count_readback.sql");
    log("\r\n=== 6/9 Apply forward expired-turn guard and exercise ADMIN recovery ===");
    applySql("test/force-close-turno-admin-fixture.sql");
    applySql("supabase/migrations/20261026170000_bc_force_close_admin_expiry_guard.sql");
    applySql("test/force-close-turno-admin-contract.sql");
    log("\r\n=== 7/9 Verify read-only daily movement archive, session boundaries and ACL ===");
    applySql("test/bc7-turno-movimientos-sesion-fixture.sql");
    applySql("supabase/migrations/20261027184823_bc7_turno_movimientos_sesion_20261027.sql");
    applySql("test/bc7-turno-movimientos-sesion-contract.sql");
    log("\r\n=== 8/9 Apply grouped Baja approval contract before the Jornada snapshot tests ===");
    applySql("supabase/migrations/20261109224828_baja_approval_requests_and_modal.sql");
    applySql("supabase/migrations/20261113130000_bc7_jornada_baja_bulk.sql");
    log("\r\n=== 9/10 Verify snapshot, guarded open/close, session-scoped grouped Bajas and ACL contract ===");
    applySql("test/step7-jornada-contract.sql");
    log("\r\n=== 9/9 Verify finance/session provenance and inventory carry-forward ===");
    log("\r\n=== 10/11 Verify cash handover fixture and authenticated RLS dependency ===");
    applySql("test/turno-cash-handover-fixture.sql");
    applySql("supabase/migrations/20261031224227_turno_cash_handover_owner_reconciliation_20261031.sql");
    applySql("supabase/migrations/20261101001119_turnos_authenticated_rls_dependency_read.sql");
    applySql("supabase/migrations/20261101005329_fix_turno_admin_permission_boundary.sql");
    applySql("supabase/migrations/20261101041610_legacy_turno_jornada_reconciliation_20261101.sql");
    applySql("supabase/migrations/20261101044403_allow_overdue_next_legacy_session_20261101.sql");
    log("\r\n=== Apply shared inventory read helpers needed by the Jornada finance workspace ===");
    applySql("supabase/migrations/20261102144658_step4_shared_jornada_inventory_handover.sql");
    applySql("supabase/migrations/20261112133200_jornada_handover_after_period_end.sql");
    applySql("supabase/migrations/20261112133300_jornada_turn_master_approval.sql");
    applySql("supabase/migrations/20261112133400_jornada_owner_turn_approval_source.sql");
    applySql("supabase/migrations/20261102144901_step4_shared_inventory_fk_indexes.sql");
    log("\r\n=== Apply La Cueva finance and reinvestment request rules before Day 2 cash handover ===");
    applySql("supabase/migrations/20261110160751_la_cueva_period_retroactive_opening.sql");
    applySql("supabase/migrations/20261111150000_step7_jornada_config_bootstrap.sql");
    applySql("test/dependienta-jornada-merma-permission-fixture.sql");
    applySql("supabase/migrations/20261112142000_dependienta_jornada_merma_creation.sql");
    applySql("test/dependienta-jornada-merma-permission-contract.sql");
    applySql("supabase/migrations/20261112133000_jornada_reinversion_aprobacion_segura.sql");
    applySql("supabase/migrations/20261112141000_bc7_jornada_final_cash_admin_queue.sql");
    log("\\\\r\\\\n=== Verify all exact-session movement sources and the final-cash admin queue ===");
    applySql("test/bc7-turno-movimientos-linked-fixture.sql");
    applySql("supabase/migrations/20261112140000_bc7_linked_jornada_movements.sql");
    applySql("test/bc7-turno-movimientos-linked-contract.sql");
    applySql("test/jornada-final-cash-admin-queue-contract.sql");
    log("\r\n=== Create and approve the disposable Day 2 finance records before the owner cash-count contract ===");
    applySql("test/step7-jornada-finanzas-contract.sql");
    log("\r\n=== 11/13 Apply audited legacy-session reconciliation and overdue-start guard ===");
    applySql("test/turno-cash-handover-contract.sql");
    applySql("test/legacy-session-overdue-contract.sql");
    log("\r\n=== 15/15 Verify shared receipt, owner decision, retry, next-day reuse, legacy recovery and ACL ===");
    applySql("test/step4-jornada-shared-inventory-contract.sql");
    log("\r\n=== Enforce the final retail Jornada close gate and run full La Cueva settlement ===");
    applySql("supabase/migrations/20261112133100_jornada_close_gate_integral.sql");
    log("\r\n=== Apply the attendant checklist and owner cash-count phase, then verify its isolated end-to-end contract ===");
    applySql("supabase/migrations/20261113160000_jornada_owner_checklist_cash_reorder.sql");
    applySql("supabase/migrations/20261113180000_admin_show_pending_jornada_cash_declarations.sql");
    const operationalStockMigration = "supabase/migrations/20261113203616_jornada_bajas_use_operational_stock_and_handover.sql";
    applySql(operationalStockMigration);
    applySql("supabase/migrations/20261113230500_jornada_owner_review_continuity.sql");
    applySql("supabase/migrations/20261114160000_jornada_integral_review_diagnostics.sql");
    applySql("supabase/migrations/20261114190000_jornada_historical_price_cost_overrides.sql");
    log("\r\n=== Apply historical Jornada price-tranche support required by successor recovery ===");
    applySql("supabase/migrations/20261115003500_jornada_historic_price_tranches.sql");
    applySql("supabase/migrations/20261115120000_jornada_cash_difference_excludes_salary.sql");
    log("\r\n=== Apply PR #328 retroactive successor handover backend ===");
    applySql("supabase/migrations/20261115132235_jornada_retro_successor_handover.sql");
    applySql("supabase/migrations/20261115134000_jornada_handover_uses_actual_close_date.sql");
    log("\r\n=== Verify owner-confirmed Dahiana successor period recovery ===");
    applySql("supabase/migrations/20261115142000_restore_cueva_dahiana_successor_20261111_13.sql");
    log("\r\n=== Apply Issue #333 reception admin queue/detail; its updated behavioral contract runs after successor non-blocking migration ===");
    applySql("supabase/migrations/20261116090000_jornada_recepcion_admin_queue_issue_333.sql");
    log("Apply PR #341 shared inventory handover truth migration and verify late-correction guard.");
    applySql("supabase/migrations/20261116180000_jornada_inventory_handover_truth.sql");
    applySql("test/jornada-inventory-handover-truth-contract.sql");
    applySql("supabase/migrations/20261116193000_jornada_post_close_sales_rectification.sql");
    applySql("test/jornada-post-close-sales-rectification-contract.sql");
    log("Apply PR #345 Jornada preview, five-step cash gate, separate declaration approval and retroactive transfer attribution.");
    applySql("supabase/migrations/20261117001442_jornada_cash_declaration_approval_decoupled.sql");
    log("Apply the historical final inventory product-set correction and verify late reinvestment/transfer evidence.");
    applySql("supabase/migrations/20261117040544_jornada_final_inventory_period_products.sql");
    log("Apply PR #355 historical inventory correction overlay, session-scoped Bajas/Mermas and stale-handover recount guard.");
    applySql("supabase/migrations/20261118000001_jornada_inventory_correction_isolation.sql");
    applySql("test/jornada-inventory-correction-isolation-contract.sql");
    log("Apply canonical Jornada product set and reversible archive contract.");
    applySql("supabase/migrations/20261118090000_jornada_inventory_product_set_archive_late_transfers.sql");
    log("Apply Excel-aligned Jornada cash difference sign convention.");
    applySql("supabase/migrations/20261118100000_jornada_cash_difference_excel_sign_convention.sql");
    log("Keep all active products created during the scheduled period in the final physical inventory set.");
    applySql("supabase/migrations/20261118190000_jornada_final_inventory_includes_period_products.sql");
    log("Verify inclusive final-day acceptance for daily cash handovers in a multi-day Jornada.");
    applySql("supabase/migrations/20261118195000_jornada_daily_handover_inclusive_end_date.sql");
    applySql("test/jornada-daily-handover-inclusive-period-contract.sql");
    applySql("test/jornada-product-catalog-and-inventory-contract.sql");
    applySql("test/la-cueva-period-settlement-contract.sql");
    applySql("test/jornada-owner-review-continuity-contract.sql");
    applySql("test/jornada-owner-checklist-contract.sql");
    applySql("test/jornada-pending-cash-visibility-contract.sql");
    log("\r\n=== Apply persistent Jornada price changes and verify stock-count / sale-price tranches ===");
    applySql("supabase/migrations/20261119000000_jornada_persistent_price_changes.sql");
    log("Apply effective-dated product price/cost history after the existing Jornada settlement contracts.");
    applySql("supabase/migrations/20261119133401_jornada_persist_historical_product_values.sql");
    applySql("test/jornada-persistent-historical-values-contract.sql");
    applySql("supabase/migrations/20261119193000_jornada_price_change_optional_cost.sql");
    applySql("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql");
    applySql("test/admin-markup-fixture.sql");
    applySql("supabase/migrations/20261209182500_admin_markup_optional_price_note.sql");
    applySql("supabase/migrations/20261209212500_automatic_price_count_live_economy.sql");
    applySql("test/jornada-price-changes-contract.sql");
    applySql("test/admin-markup-contract.sql");
    log("\r\n=== Apply post-close operational attribution in migration timestamp order ===");
    applySql("supabase/migrations/20261121193906_jornada_operational_close_and_transfer_attribution.sql");
    log("\r\n=== Apply atomic future Jornada period movement and verify its PostgreSQL 17 contract ===");
    applySql("supabase/migrations/20261122031500_jornada_period_rescheduling_atomic.sql");
    applySql("supabase/migrations/20261122034600_jornada_period_rescheduling_fk_index.sql");
    applySql("supabase/migrations/20261123030000_jornada_sealed_operational_balance.sql");
    applySql("test/jornada-sealed-baja-balance-contract.sql");
    log("\r\n=== Reproduce the already-applied LIVE owner-checklist function shape before the forward capture migration ===");
    applySql("test/jornada-sealed-checklist-live-shape-compat-fixture.sql");
    log("\r\n=== Apply audited ADMIN capture of the historical final inventory after operational seal ===");
    applySql("supabase/migrations/20261123150600_jornada_sealed_final_inventory_admin_capture.sql");
    applySql("test/jornada-sealed-final-inventory-admin-contract.sql");
    log("\r\n=== Apply and verify assigned-worker five-step sealed Jornada completion ===");
    applySql("supabase/migrations/20261123183000_jornada_responsable_completar_cinco_pasos.sql");
    applySql("supabase/migrations/20261123193000_jornada_daily_cash_without_final_declaration.sql");
    applySql("supabase/migrations/20261123200000_jornada_cash_count_difference_index.sql");
    applySql("supabase/migrations/20261124001500_jornada_daily_approvals_replace_owner_cash_count.sql");
    applySql("supabase/migrations/20261124154000_jornada_retroactive_inventory_carryforward_reinvestment_window.sql");
    applySql("test/jornada-retroactive-stock-movement-window-contract.sql");
    applySql("supabase/migrations/20261124163000_jornada_sync_pending_handover_after_final_correction.sql");
    applySql("supabase/migrations/20261208113900_restrict_internal_handover_trigger.sql");
    applySql("test/jornada-handover-final-correction-sync-contract.sql");
    applySql("supabase/migrations/20261124170000_jornada_reinvestment_effective_window_consistency.sql");
    applySql("supabase/migrations/20261124180000_jornada_linked_transfer_cutoff_override.sql");
    applySql("supabase/migrations/20261124200000_jornada_session_inventory_attribution_hardening.sql");
    applySql("supabase/migrations/20261124220000_jornada_fosforeras_restore_and_operationally_closed_price_tranches.sql");
    applySql("supabase/migrations/20261126173319_jornada_allow_single_price_tranche.sql");
    applySql("test/jornada-fosforeras-and-operational-close-price-tranches-contract.sql");
    log("Apply source-FINAL successor snapshot synchronization and verify historical product-set immutability.");
    applySql("supabase/migrations/20261124230000_jornada_successor_final_snapshot_sync.sql");
    log("\r\n=== Scope historical mismatch validation to the exact source FINAL cut ===");
    applySql("supabase/migrations/20261124233000_jornada_successor_scope_final_snapshot_validation.sql");
    applySql("test/jornada-successor-final-snapshot-sync-contract.sql");
    log("\r\n=== Auto-open retroactive successors and accept physical receipt differences without Owner gating ===");
    applySql("supabase/migrations/20261125010000_jornada_successor_auto_open_nonblocking_receipt.sql");
    applySql("test/jornada-successor-auto-open-nonblocking-contract.sql");
    applySql("test/jornada-recepcion-issue333-contract.sql");
    applySql("test/jornada-session-inventory-attribution-hardening-contract.sql");
    applySql("test/jornada-linked-postcut-transfer-contract.sql");
    applySql("test/jornada-daily-cash-owner-count-removed-contract.sql");
    applySql("supabase/migrations/20261125033000_jornada_dashboard_checklist_final_product_set.sql");
    applySql("supabase/migrations/20261125130000_jornada_zero_stock_skip_and_settlement_diagnostics.sql");
    log("Align Owner movement visibility and classification with the immutable operational Jornada cutoff.");
    applySql("supabase/migrations/20261125170000_jornada_owner_review_operational_cut_classification.sql");
    applySql("test/jornada-operational-cut-review-contract.sql");
    applySql("test/jornada-zero-stock-final-skip-contract.sql");
    applySql("test/jornada-sealed-final-inventory-admin-functional.sql");
    log("\r\n=== Verify sealed Jornada late-Baja functional behavior (saldo, retry, reservations and master-Turn gate) ===");
    applySql("test/jornada-sealed-baja-balance-functional.sql");
    applySql("test/jornada-period-reprogramming-contract.sql");
    log("\r\n=== Apply per-dependent warehouse salary configuration and verify temporary, permanent and snapshot contracts ===");
    applySql("supabase/migrations/20261125224135_warehouse_dependent_salary_configuration.sql");
    applySql("test/warehouse-dependent-salary-config-contract.sql");
    log("\r\n=== Apply owner-only successor-receipt reconciliation and verify cut, receipt, audit and ACL invariants ===");
    applySql("supabase/migrations/20261126041713_jornada_successor_receipt_safe_reconciliation.sql");
    applySql("test/jornada-successor-receipt-safe-reconciliation-contract.sql");
    log("\r\n=== Apply payroll bridge and verify dependent-only identity mapping and sequential handover release ===");
    applySql("supabase/migrations/20261126162000_jornada_payroll_hold_cuevacoin_bridge.sql");
    applySql("supabase/migrations/20261127060000_payroll_mapping_dependienta_only.sql");
    applySql("test/payroll-mapping-eligibility-contract.sql");
    log("\r\n=== Apply Jornada parent-period metadata read RPC and verify multi-day overlap ===");
    applySql("test/jornada-parent-period-metadata-fixture.sql");
    applySql("supabase/migrations/20261127232000_jornada_parent_period_metadata.sql");
    applySql("test/jornada-parent-period-metadata-contract.sql");
    log("\r\n=== Apply final Jornada reconciliation safeguards and validate responsible-only writes ===");
    applySql("supabase/migrations/20261130010144_jornada_reinvestment_auto_apply_inventory_gate_and_single_baja_approval.sql");
    applySql("test/jornada-responsible-five-step-contract.sql");
    log("\r\n=== Apply LIVE-compatible late-opening policy, then single-session multi-day continuity ===");
    applySql("supabase/migrations/20261202154834_jornada_allow_audited_late_start.sql");
    applySql("supabase/migrations/20261203030000_jornada_continuous_single_session_multiday.sql");
    applySql("supabase/migrations/20261203034000_jornada_consolidation_preserve_origin_turn_id.sql");
    applySql("supabase/migrations/20261207042704_jornada_autoclose_audit_actor.sql");
    applySql("test/jornada-multiday-single-session-contract.sql");
    log("\\r\\n=== Verify in-period received transfer line attribution is Admin-only, audited, idempotent and stock-neutral ===");
    applySql("test/jornada-in-period-transfer-line-attribution-fixture.sql");
    applySql("supabase/migrations/20261203040000_jornada_in_period_transfer_line_attribution.sql");
    applySql("supabase/migrations/20261203050000_jornada_linked_transfer_late_initial_cut.sql");
    applySql("test/jornada-in-period-transfer-line-attribution-contract.sql");
    log("\\r\\n=== Apply append-only post-close inventory reconciliation and assert Excel-aligned ledger ===");
    applySql("supabase/migrations/20261203060000_jornada_post_close_inventory_reconciliation.sql");
    applySql("test/jornada-post-close-inventory-rectification-contract.sql");
    log("\\r\\n=== Apply final purchase-backed product-set correction and verify read/write agreement ===");
    applySql("supabase/migrations/20261206120000_jornada_final_inventory_includes_period_purchases.sql");
    applySql("test/jornada-final-inventory-period-products-contract.sql");
    applySql("supabase/migrations/20261207153749_jornada_accepted_handover_operational_boundary.sql");
    applySql("supabase/migrations/20261207154524_jornada_sealed_corrections_and_canonical_price_tranches.sql");
    applySql("test/jornada-accepted-handover-and-price-tranches-contract.sql");
    applySql("supabase/migrations/20261207155805_jornada_independent_inbound_reconciliation_audit.sql");
    applySql("supabase/migrations/20261208164440_internal_inbound_links_enable_rls.sql");
    applySql("test/jornada-independent-inbound-audit-contract.sql");
    applySql("supabase/migrations/20261207162248_jornada_preserve_closed_predecessor_on_receipt.sql");
    applySql("test/jornada-preserve-closed-predecessor-contract.sql");
    applySql("supabase/migrations/20261207171501_jornada_initial_correction_before_financial_approval.sql");
    applySql("supabase/migrations/20261207171628_jornada_late_price_change_documentation.sql");
    applySql("test/jornada-owner-initial-late-price-contract.sql");
    applySql("supabase/migrations/20261208151000_payroll_economic_monthly_candidate.sql");
    applySql("test/payroll-economic-monthly-contract.sql");
    applySql("test/payroll-withdrawal-replay-contract.sql");
    applySql("supabase/migrations/20261209164500_bc25_management_profit_candidate.sql");
    applySql("test/bc25-management-profit-contract.sql");
    applySql("supabase/migrations/20261209171500_bc25_loss_price_evidence.sql");
    applySql("test/bc25-price-evidence-and-freeze-contract.sql");
    applySql("test/payroll-live-preview-contract.sql");
    applySql("test/bc29-operational-actor-fixture.sql");
    applySql("supabase/migrations/20261209172500_bc29_operational_actor_boundary.sql");
    applySql("test/bc29-operational-actor-contract.sql");
    applySql("test/bc533-archive-fixture.sql");
    applySql("supabase/migrations/20261209220500_bc533_employee_archive.sql");
    applySql("test/bc533-archive-contract.sql");
    applySql("supabase/migrations/20261213123000_jornada_transfer_receipt_feedback.sql");
    applySql("supabase/migrations/20261213124600_jornada_salary_reservation_lifecycle.sql");
    applySql("test/jornada-salary-reservation-acl-contract.sql");
    log("\\r\\n=== Require predecessor FINAL + physical receipt before successor INITIAL ===");
    applySql("supabase/migrations/20261226110000_jornada_predecessor_final_physical_receipt_gate.sql");
    applySql("supabase/migrations/20261227223000_jornada_inherited_initial_receipt_fallback.sql");
    applySql("test/jornada-predecessor-final-physical-receipt-contract.sql");
    // BC-29: a separate database with only synthetic identities tests the
    // actual recovery permission gate (not the permissive Step 7 auth fixture).
    log("\r\n=== Verify central authorization and inactive-role boundaries in an isolated database ===");
    run(pgExe("createdb.exe"), ["-h", "127.0.0.1", "-p", PG_PORT, "-U", "postgres", "battlecruiser_auth_gate_test"], { env: pgEnv() });
    for (const file of [
      "test/bc29-role-boundary-fixture.sql",
      "supabase/migrations/20261110234541_bc_recovery_permission_gate_fresh_app_metadata.sql",
      "supabase/migrations/20261209144700_bc29_active_role_authorization.sql",
      "test/bc29-role-boundary-contract.sql",
      "test/bc29-legacy-boundary-contract.sql",
      "test/bc29-stale-read-fixture.sql",
      "supabase/migrations/20261209174000_bc29_stale_read_boundary.sql",
      "test/bc29-stale-read-contract.sql",
    ]) {
      run(pgExe("psql.exe"), ["-X", "-v", "ON_ERROR_STOP=1", "-f", file], {
        env: pgEnv({ PGDATABASE: "battlecruiser_auth_gate_test", PGCLIENTENCODING: "UTF8" }),
        timeout: 5 * 60 * 1000,
      });
    }

    log("\r\nPASS final Jornada reconciliation safeguards: atomic reinvestment, final-count gates, exact responsible-only writes and single Admin movement approval.");
    log("\r\nPASS Jornada parent-period read metadata and multi-day overlap contract.");
    log("\r\nPASS Jornada period rescheduling: overlapping shifts, conflicts, inventory/activity freeze, audit, idempotency and RBAC.");
    log("\r\nPASS Step 7 + La Cueva settlement + owner checklist + persistent price/cost changes with daily cash approvals as retail verification and no second Owner count.");
  } catch (error) {
    failure = error;
    log("\r\nFAIL Step 7 PostgreSQL 17 contract: " + (error && error.stack ? error.stack : String(error)));
  } finally {
    if (serverStarted && pgCtl) {
      try {
        run(pgCtl, ["-D", DATA_DIR, "-m", "fast", "-w", "stop"], {
          env: pgEnv(), timeout: 60 * 1000, allowFailure: true,
        });
      } catch (error) {
        log("WARN Could not stop temporary PostgreSQL server cleanly: " + error.message);
      }
    }
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); } catch (error) {
      log("WARN Could not remove disposable database directory: " + error.message);
    }
    if (logStream) {
      logStream.end();
      await new Promise(resolve => logStream.once("close", resolve));
    }
  }
  if (failure) process.exitCode = 1;
})().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
