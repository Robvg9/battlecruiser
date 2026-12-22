"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const migration = fs.readFileSync(
  path.join(
    __dirname,
    "..",
    "supabase",
    "migrations",
    "20261222110013_jornada_inherited_correction_uses_physical_predecessor_cut.sql"
  ),
  "utf8"
);

test("paired inherited correction starts its movement guard at the confirmed physical FINAL cut", () => {
  assert.match(migration, /v_old text := 'v_start := coalesce\(v_source\.corte_operativo_at, v_source_cut\.confirmado_en\);'/);
  assert.match(migration, /v_new text := 'v_start := v_source_cut\.confirmado_en;'/);
  assert.match(migration, /pg_get_functiondef\(/);
  assert.match(migration, /Unexpected inherited-opening correction boundary; migration stopped safely/);
  assert.match(migration, /EXECUTE v_definition/);
});
