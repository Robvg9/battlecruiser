# BC-28 · Conciliación de migraciones LIVE — 2026-12-09

Fuente Git: ac87e841f30d303be4c275978d20cca2eb87845b (9.5.221). Fuente LIVE: catálogo supabase_migrations.schema_migrations, consulta de solo lectura.
394 filas LIVE; 186 archivos SQL, 161 con prefijo de versión. La huella del baseline de 392 filas, excluidas 20261208164440 y 20261208172624, es af8116fe2d2248df3455253aad8bd98d (MD5 de versión:checksum normalizado, ordenado por versión, separado por LF).

| Clasificación | Cantidad |
|---|---:|
| Versión y contenido exacto | 44 |
| Alias por contenido completo | 90 |
| Alias económico con preflight comprobado | 1 |
| Mismo ID, distinto contenido | 13 |
| Solo nombre | 18 |
| Sin correspondencia demostrada | 228 |

104 IDs de archivos no aparecen literalmente en el ledger. La ausencia literal no demuestra que su SQL falte en producción. No ejecutar estas migraciones ni reparar el historial basándose en nombre, fecha o huella divergente.

El alias económico LIVE 20261208172624 contiene el candidato del repositorio 20261208151000 (blob c1c1ad4517454730d91dc67de682a361e597967d) con 37561 caracteres y MD5 normalizado 133b6cfbf8330d8e3bad40a58a6ecfbd, verificado directamente mediante substring del SQL aplicado; el SQL LIVE completo incluye guardas de preflight adicionales. No reproducir el candidato. RLS inbound 20261208164440 coincide exactamente.

Informe local de comparación: D:/Databank/BattleCruiser-block-e-20261209/migration-ledger-reconciliation.json. Esta es una conciliación de metadatos, no un certificado de reconstrucción completa. Se conservan los registros no mapeados sin reproducir SQL histórico potencialmente sensible. BC-28 permanece abierta hasta resolver las discrepancias y verificar la estrategia de restauración.

## Cambios futuros
Solo aplicar migraciones nuevas, específicas, con prueba desechable, preflight de los objetos LIVE, límite de bloqueo y verificación posterior. Registrar el ID de migración realmente aplicado y la huella; no usar db push indiscriminado contra este historial.
