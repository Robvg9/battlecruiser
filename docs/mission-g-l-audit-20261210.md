# BattleCruiser + CuevaCoin — auditoría inicial de G a L

**Corte:** 2026-12-10 (fecha local del propietario)  
**Estado:** auditoría en curso. Este registro no certifica preparación LIVE.

## Alcance y método

Se consultaron en modo de lectura GitHub, los dos proyectos Supabase, ramas principales, PR históricos, migraciones aplicadas y advisories. Se ejecutaron pruebas automatizadas ya existentes contra el checkout local de BattleCruiser en `1b8ce0df4cb9f20826dca5e217f740b4cc1783c2`. Ese checkout pertenece a `work/f-block-refresh`, contiene 22 commits locales por delante y está 7 por detrás de la referencia local `origin/pr-536`; sus resultados no se atribuyen a `main` ni a otro SHA remoto.

No se escribieron datos en los proyectos LIVE, no se ejecutaron RPC comerciales, pagos, migraciones ni despliegues. Las consultas de Supabase se limitaron a estado, versiones, esquema resumido y advisories. Los conteos de tablas no se incluyen.

## Baseline confirmado

| Componente | HEAD/estado observado | Resultado |
|---|---|---|
| BattleCruiser `main` | `893499ac38e4dc34c0e1aa90339a8f983c1a73f8` | Incluye merge de PR #541; el título de ese merge indica 9.5.228, pero no prueba que LIVE sirva esa versión. |
| CuevaCoin `main` | `9770fc611d9045c62f3c3073bd69c31b1a6fd1b1` | Incluye el merge coordinado #74. |
| BattleCruiser PR #536 | Abierto, borrador, HEAD `efd27f5bd6db14692e2bfc41caa4a761cd80cbfc` | Sin fusionar. Quality, Windows Smoke y PostgreSQL 17 de Jornada pasaron en los runs enlazados abajo. |
| CuevaCoin PR #75 | Abierto, borrador, HEAD `d8d15ae80128476bdaeed4bbf0505f9c336f0373` | Sin fusionar. FORTUNA owner UI y authenticated local Supabase E2E pasaron en los runs enlazados abajo. |
| BattleCruiser Supabase | Activo, PostgreSQL 17; 408 migraciones enumeradas | El ledger `20261209232249` aparece aplicado. No aparecen las tres migraciones pendientes de F: `20261210104500`, `20261210105000`, `20261210194657`. |
| CuevaCoin Supabase | Activo, PostgreSQL 17; 76 migraciones enumeradas | El ledger `20261209232222` aparece aplicado. No aparecen las dos migraciones pendientes de F: `20261210103500`, `20261210105500`. |
| Release Android/PWA LIVE | Manifest proporcionado en la misión | La lectura autorizada del endpoint expiró; la versión servida no queda verificada en este corte. |

### Evidencia CI de los HEAD de los PR F

- [BattleCruiser Quality, run 48654549769](https://github.com/Robvg9/battlecruiser/actions/runs/48654549769)
- [BattleCruiser Windows Smoke & Fase C Regression, run 48654549907](https://github.com/Robvg9/battlecruiser/actions/runs/48654549907)
- [BattleCruiser Step 7 PostgreSQL 17, run 48654549804](https://github.com/Robvg9/battlecruiser/actions/runs/48654549804)
- [CuevaCoin FORTUNA owner UI, run 48634013570](https://github.com/Robvg9/CuevaCoin/actions/runs/48634013570)
- [CuevaCoin authenticated local Supabase E2E, run 48634013509](https://github.com/Robvg9/CuevaCoin/actions/runs/48634013509)

Los estados CI pertenecen a los SHA indicados de los PR F. No certifican otros commits ni el entorno LIVE.

## Matriz inicial G–L

| Bloque | Estado en este corte | Evidencia y trabajo pendiente |
|---|---|---|
| G Nómina | **QA parcial** | Pasaron 18 comprobaciones existentes de integración UI/configuración/mapeo en el checkout local (7 + 3 + 1 + 7). La prueba UI económica no pudo arrancar porque falta `jsdom` en el checkout. No se recuperó el escenario original de 9113.50; 5960 solo aparece como dato de presentación en un fixture de UI, no como escenario de aceptación reproducible. Falta SQL PostgreSQL 17 aislado, reintentos/fallos parciales completos y reconciliación de dos servicios en los SHA vigentes. Sin pagos LIVE. |
| H Inventario | **QA parcial** | Pasaron 27 pruebas existentes de auditoría de inventario, sincronización de operaciones e inventario de Jornada. La suite de inventario mixto obtuvo 5/6; el único fallo fue `MODULE_NOT_FOUND: jsdom`. Las pruebas que también requieren `jsdom` siguen sin ejecutar. PR #294, #295 y #296 están fusionados; el issue #293 sigue abierto. No se cambiaron existencias LIVE. |
| I PWA/APK/OTA/offline | **QA parcial / LIVE pendiente** | Pasaron 34 pruebas locales de Service Worker, cola offline, reconexión y recuperación de locks. El chequeo de permisos offline requiere `jsdom`, ausente. Issue #513 y #521 están cerrados; #460 permanece abierto. La versión 9.5.228 consta en el título de merge #541, pero la lectura del manifest LIVE expiró y falta revalidación física con artefacto/versión actuales. |
| J Deuda histórica | **Disposición parcial** | #481, #496 y #514 están fusionados. #334, #479, #476, #461 y #474 siguen abiertos. El #527 está cerrado con una auditoría del ledger de migraciones que deja 257 correspondencias sin resolver; no afirma equivalencia. #535 sigue abierto. Los PR antiguos no se fusionaron indiscriminadamente. |
| K Arquitectura/seguridad | **Auditoría parcial; sin cambio de esquema** | Issue #467 sigue abierto. En ambos proyectos los checks de seguridad, rendimiento y salud del advisor están disponibles. BC advierte 291 funciones SECURITY DEFINER ejecutables por authenticated, 1 política RLS con plan de inicialización y protección de contraseñas filtradas desactivada. CuevaCoin advierte 12 funciones SECURITY DEFINER, 29 políticas RLS, 2 pares de índices duplicados, 26 casos de políticas permisivas múltiples y la misma opción de contraseña desactivada. Son hallazgos que requieren revisión de permisos/contexto; no se revocó EXECUTE masivamente ni se alteró el plan gratuito. |
| L Certificación integral | **En curso** | Esta matriz es una primera línea base, no el inventario integral. F-05 conserva como pendiente la restauración integral y redundancia física independiente. F-06 y la publicación siguen bloqueados por las puertas de recuperación y corte coordinado. No se declara PASS LIVE. |

### Pruebas locales realizadas

En el checkout local BC `1b8ce0df` pasaron:

- Nómina: `payroll-hold-cuevacoin-bridge.test.js` (7), `payroll-mapping-eligibility.test.js` (3), `payroll-release-upgrade.test.js` (1), `warehouse-dependent-salary-config.test.js` (7).
- Inventario: `inventory-audit-transfer-share.test.js` (8), `operations-inventory-sync-regression.test.js` (8), `jornada-product-catalog-and-inventory.test.js` (11).
- PWA/offline: `service-worker-offline-shell.test.js` (19), `offline-canonical-writes.test.js` (9), `offline-auth-reconnect-retry.test.js` (2), `offline-crash-lock-recovery.test.js` (4).

Limitaciones reproducidas: no hay `node_modules` en este checkout. `payroll-economic-ui.test.js`, una prueba de `mixed-inventory-ui.test.js` y `worker-offline-permission-parity.test.js` no pueden cargar `jsdom`. `scripts/validate-change.cjs` terminó en `spawnSync git EPERM` antes de validar el cambio. No se intentó instalar dependencias ni ejecutar Docker/PostgreSQL en la computadora del propietario.

## Recuperación de escenarios históricos

Se buscó `9113.50` y `5960` en los checkouts locales y en GitHub Code Search / búsqueda de issues de los dos repositorios accesibles. No hubo resultados para `9113.50`. `5960` aparece en una prueba local como importe renderizado de un retiro sintético, sin el escenario de origen ni aserciones de conciliación; no se usó como evidencia de aceptación. La lectura de objetos históricos faltantes por Git falló porque el clone parcial intentó conectarse a GitHub a través de un proxy inaccesible; el origen completo de esos escenarios continúa pendiente.

## Referencias GitHub revisadas

- PRs de inventario: [#294](https://github.com/Robvg9/battlecruiser/pull/294), [#295](https://github.com/Robvg9/battlecruiser/pull/295), [#296](https://github.com/Robvg9/battlecruiser/pull/296); issue [#293](https://github.com/Robvg9/battlecruiser/issues/293).
- Entrega PWA y deuda: [#334](https://github.com/Robvg9/battlecruiser/pull/334), [#479](https://github.com/Robvg9/battlecruiser/pull/479), [#481](https://github.com/Robvg9/battlecruiser/pull/481), [#476](https://github.com/Robvg9/battlecruiser/pull/476), [#461](https://github.com/Robvg9/battlecruiser/pull/461), [#496](https://github.com/Robvg9/battlecruiser/pull/496), [#514](https://github.com/Robvg9/battlecruiser/pull/514), [#474](https://github.com/Robvg9/battlecruiser/pull/474).
- Riesgo/ledger: [#467](https://github.com/Robvg9/battlecruiser/issues/467), [#527](https://github.com/Robvg9/battlecruiser/issues/527), [#535](https://github.com/Robvg9/battlecruiser/issues/535).
- Android/offline: [#460](https://github.com/Robvg9/battlecruiser/issues/460), [#513](https://github.com/Robvg9/battlecruiser/issues/513), [#521](https://github.com/Robvg9/battlecruiser/issues/521).

## Siguientes pasos del trabajo

1. Reconciliar la rama local divergente con los HEAD remotos sin incorporar cambios de F a otra rama por accidente.
2. Recuperar el origen del escenario 9113.50 y distinguir datos de fixture de evidencia de aceptación.
3. Repetir QA con dependencias ya disponibles en un runner de CI, fijando SHAs de ambos repositorios; ampliar conciliación de nómina e inventario con datos sintéticos.
4. Resolver disposición por referencia abierta de J/K mediante código y evidencia actuales; no cerrar issues desde QA solamente.
5. Completar la matriz L con hashes/versiones de artefactos, flujo de rollback y recuperación, y estado LIVE únicamente tras lectura directa reproducible.
6. Mantener F-05/F-06 y las puertas de despliegue como dependencias explícitas. No publicar OTA, APK comercial ni aplicar migraciones pendientes durante esta auditoría.
