# Auditoría del registro de migraciones · 2026-12-08

Base auditada: main `ead2eb363ad7e5de1f7dacafbd0b4097d525f40a`. Consulta de metadatos de `supabase_migrations.schema_migrations`, sin exportar SQL de producción ni datos de negocio. Huellas MD5 de SQL con CRLF normalizado y espacios finales eliminados. El informe local completo se conserva en `D:\Databank\BattleCruiser-economic-20261208\qa-migration-ledger-reconciliation.json`.

| Clasificación | Migraciones LIVE |
| --- | ---: |
| Mismo identificador y huella | 43 |
| Huella idéntica con alias de archivo | 90 |
| Mismo identificador, huella diferente | 13 |
| Solo nombre coincidente | 22 |
| Sin correspondencia por estos criterios | 224 |
| Total | 392 |

Se compararon 184 archivos SQL, 159 con identificador de 14 dígitos. 103 identificadores de archivos no aparecen literalmente en LIVE. Esto no demuestra que el SQL falte en producción; hay archivos consolidados, alias y cambios posteriores. No aplicar automáticamente las diferencias. Las coincidencias de contenido son evidencia de contenido, no de orden ni equivalencia semántica total. Priorizar las 13 divergencias de identificador, después los 22 nombres y la cadena de dependencias de los 224 restantes. Conservar la trazabilidad histórica. No usar `db push` indiscriminadamente sobre este registro.

La auditoría incluye además una tabla interna sin RLS, `turno_jornada_entradas_vinculadas`: ACL solo postgres/service_role, sin grants de columna, sin vistas dependientes; los accesos por rutinas privilegiadas conservan su modelo de autorización. Se requiere verificar la protección adicional en PostgreSQL desechable antes de aplicar DDL a LIVE.
`nRLS applied after disposable Step 7 PASS as LIVE migration 20261208164440. Verified all ordinary public tables have RLS, existing ACL unchanged. No data replay.