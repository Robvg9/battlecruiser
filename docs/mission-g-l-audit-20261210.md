# BattleCruiser + CuevaCoin — auditoría inicial de G a L

**Corte:** 2026-12-10 (fecha local del propietario)  
**Estado:** auditoría en curso. Este registro no certifica preparación LIVE.

## Alcance y método

Se consultaron en modo de lectura GitHub, los dos proyectos Supabase, ramas principales, PR históricos, migraciones aplicadas y advisories. Se ejecutaron pruebas automatizadas ya existentes contra el checkout local de BattleCruiser en `1b8ce0df4cb9f20826dca5e217f740b4cc1783c2`. Ese checkout pertenece a `work/f-block-refresh`, contiene 22 commits locales por delante y está 7 por detrás de la referencia local `origin/pr-536`; sus resultados no se atribuyen a `main` ni a otro SHA remoto.

No se escribieron datos en los proyectos LIVE, no se ejecutaron RPC comerciales, pagos, migraciones ni despliegues. Las consultas de Supabase se limitaron a estado, versiones, esquema resumido y advisories. Los conteos de tablas no se incluyen.

## Baseline confirmado

| Componente | HEAD/estado observado | Resultado |
|---|---|---|
| BattleCruiser `main` | `893499ac38e4dc34e0c1aa90339a8f983c1a73f8` | Incluye merge de #541. El workflow de release [48625719068](https://github.com/Robvg9/battlecruiser/actions/runs/48625719068) verificó en LIVE PWA/SW 9.5.228, 217 assets y OTA/APK/manifest del mismo SHA; ver límites de gobernanza y alcance en bloque I. |
| CuevaCoin `main` | `9770fc611d9045c62f3c3073bd69c31b1a6fd1b1` | Incluye el merge coordinado #74. |
| BattleCruiser PR #536 | Abierto, borrador, HEAD `efd27f5bd6db14692e2bfc41caa4a761cd80cbfc` | Sin fusionar. Quality, Windows Smoke y PostgreSQL 17 de Jornada pasaron en los runs enlazados abajo. |
| CuevaCoin PR #75 | Abierto, borrador, HEAD `d8d15ae80128476bdaeed4bbf0505f9c336f0373` | Sin fusionar. FORTUNA owner UI y authenticated local Supabase E2E pasaron en los runs enlazados abajo. |
| BattleCruiser Supabase | Activo, PostgreSQL 17; 408 migraciones enumeradas en el estado read-only de 2026-12-11 | El ledger incluye `20261209232249` y cinco versiones posteriores observadas: `20261210162227`, `20261210162234`, `20261210162236`, `20261210162238` y `20261210173249`. No aparecen las tres versiones F `20261210104500`, `20261210105000`, `20261210194657`. Como hay discrepancias de procedencia pendientes en #527, este orden no prueba equivalencia ni autoriza aplicar/reconciliar migraciones. |
| CuevaCoin Supabase | Activo, PostgreSQL 17; 76 migraciones enumeradas | El ledger `20261209232222` aparece aplicado. No aparecen las dos migraciones pendientes de F: `20261210103500`, `20261210105500`. |
| Release Android/PWA LIVE | BC main `893499ac38e4dc34e0c1aa90339a8f983c1a73f8` | El workflow Deploy BattleCruiser PWA run [48625719068](https://github.com/Robvg9/battlecruiser/actions/runs/48625719068) terminó SUCCESS. El smoke LIVE verificó SHA exacto, 217 assets con SHA-256, app/SW 9.5.228 y OTA de 1,427,607 bytes en el Worker exacto y endpoint estable. |

### Evidencia CI adicional sobre CuevaCoin main

En el SHA exacto de CuevaCoin main `9770fc611d9045c62f3c3073bd69c31b1a6fd1b1` concluyeron SUCCESS:

- [CuevaCoin Step 10 SQL safety checks, run 48429737386](https://github.com/Robvg9/CuevaCoin/actions/runs/48429737386)
- [FORTUNA authenticated local Supabase E2E, run 48429737267](https://github.com/Robvg9/CuevaCoin/actions/runs/48429737267)
- [FORTUNA native PostgreSQL concurrency tests, run 48429737507](https://github.com/Robvg9/CuevaCoin/actions/runs/48429737507)
- [CuevaCoin Step 10 atomic UI verification, run 48429737161](https://github.com/Robvg9/CuevaCoin/actions/runs/48429737161)

Estas ejecuciones son QA/CI en el SHA indicado; no son transacciones ni certificación LIVE.
### Evidencia CI de los HEAD de los PR F

- [BattleCruiser Quality, run 48654549769](https://github.com/Robvg9/battlecruiser/actions/runs/48654549769)
- [BattleCruiser Windows Smoke & Fase C Regression, run 48654549907](https://github.com/Robvg9/battlecruiser/actions/runs/48654549907)
- [BattleCruiser Step 7 PostgreSQL 17, run 48654549804](https://github.com/Robvg9/battlecruiser/actions/runs/48654549804)
- [CuevaCoin FORTUNA owner UI, run 48634013570](https://github.com/Robvg9/CuevaCoin/actions/runs/48634013570)
- [CuevaCoin authenticated local Supabase E2E, run 48634013509](https://github.com/Robvg9/CuevaCoin/actions/runs/48634013509)

Los estados CI pertenecen a los SHA indicados de los PR F. No certifican otros commits ni el entorno LIVE. La consulta read-only del ledger el 2026-12-11 encontró 408 entradas en BC y 76 en CuevaCoin; BC incluye cinco versiones de operador posteriores a `20261209232249`, mientras las tres versiones F referidas en la tabla siguen ausentes por su número exacto. CuevaCoin llega a `20261209232222` y no muestra las dos versiones F. No se deduce equivalencia a partir del orden: #527 conserva correspondencias de procedencia sin resolver.

## Matriz inicial G–L

| Bloque | Estado en este corte | Evidencia y trabajo pendiente |
|---|---|---|
| G Nómina | **QA parcial** | Además de las 18 comprobaciones locales del checkout anotado arriba y el contrato de salario retenido PostgreSQL 17 del PR #543, pasó el test sintético dual F-04 en [run 48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138), con BC PR #536 HEAD `efd27f5bd6db14692e2bfc41caa4a761cd80cbfc` y CC PR #75 HEAD `d8d15ae80128476bdaeed4bbf0505f9c336f0373`: dos PostgreSQL/PostgREST aislados, recibos HMAC para crédito y retiro, rechazo de firma falsificada y de replay con UUID distinto, reintento exacto y conciliación con balance sin cambios al denegar. El contrato Step 7 [48711281169](https://github.com/Robvg9/battlecruiser/actions/runs/48711281169) pasa; Windows Smoke [48711281287](https://github.com/Robvg9/battlecruiser/actions/runs/48711281287) pasa. La Quality final del PR #543 [run 48714132716](https://github.com/Robvg9/battlecruiser/actions/runs/48714132716) pasó en el HEAD actual `e6814e1956e0310d134f6d4b49a4b8030c58e705`, incluidas las regresiones enfocadas y la suite completa. El test dual sigue siendo QA de ramas draft, no de `main` o LIVE; el primer ciclo comercial autorizado sigue pendiente. Sin pagos LIVE. Los escenarios históricos se recuperaron en #497/#535; sus importes reales no se copiaron a fixtures ni a Actions. La prueba dual es QA en ramas draft, no en `main` o LIVE; el primer ciclo comercial autorizado sigue pendiente. Sin pagos LIVE. |
| H Inventario | **QA parcial** | Pasaron 27 pruebas locales existentes de auditoría, sincronización de operaciones e inventario de Jornada; la suite mixta local obtuvo 5/6 porque falta `jsdom`. La rama integrada de #294–#296 corrigió las tarjetas de mínimos, el trigger de mínimos de transferencia y el selector Android de Bajas; en el HEAD de integración `9e8f9fb4276a4d6520685128c1fec6d1a635dbde` pasaron Quality [42611332649](https://github.com/Robvg9/battlecruiser/actions/runs/42611332649), Step 7 [42611332789](https://github.com/Robvg9/battlecruiser/actions/runs/42611332789), Windows [42611332782](https://github.com/Robvg9/battlecruiser/actions/runs/42611332782) y las regresiones enfocadas [42611332724](https://github.com/Robvg9/battlecruiser/actions/runs/42611332724), [42611332640](https://github.com/Robvg9/battlecruiser/actions/runs/42611332640), [42611332714](https://github.com/Robvg9/battlecruiser/actions/runs/42611332714). El issue #293 permanece abierto para la aceptación física Android posterior a un release verificado. No se hicieron transferencias ni ajustes LIVE. |
| I PWA/APK/OTA/offline | **PASS LIVE acotado (entrega de release) / PASS FÍSICO QA (APK independiente)** | El run [48625719068](https://github.com/Robvg9/battlecruiser/actions/runs/48625719068), sobre main `893499ac38e4dc34e0c1aa90339a8f983c1a73f8`, verificó en LIVE PWA y Service Worker 9.5.228, 217 assets con SHA-256 y OTA de 1,427,607 bytes en Worker exacto y endpoint estable. El APK firmado 9.5.228 (versionCode 9050228) pasó verificación de firma v2/v3 y se verificó junto a OTA y manifest en LIVE; artifact ZIP firmado ID 16443058777, SHA-256 `7eec1581df198a845c70431e83352dfdcd0433068ff88b008a6749f63565aa56`; provenance ID 16443173898, SHA-256 `92712425ce5f08e99ce34163b685bc56960ab268739dbc53d58246d1f6b2c940`. Esto acredita entrega y contenido del release, no instalación física comercial 9.5.228. La APK QA independiente `dev.robvg9.battlecruiser.fqa20261210`, desde BC `efd27f5`, pasó 4/4 pruebas físicas en Samsung SM-A165M; incluye revocación persistente, conservación de cola, seguridad de rutas y rollback offline. Pasaron además 34 pruebas locales offline. [Evidencia física QA](https://github.com/Robvg9/battlecruiser/pull/536#issuecomment-7603311811). |
| J Deuda histórica | **Disposición parcial** | #481, #496 y #514 están fusionados; #334, #479, #476, #461 y #474 permanecen abiertos con las disposiciones limitadas del historial abajo. Los tests de ownership de conectividad y carga PWA de #474/#476 se portaron y adaptaron al `main` vigente en el PR de pruebas borrador [#543](https://github.com/Robvg9/battlecruiser/pull/543), HEAD actual `e6814e1956e0310d134f6d4b49a4b8030c58e705`. La Quality final [48714132716](https://github.com/Robvg9/battlecruiser/actions/runs/48714132716), Step 7 PostgreSQL 17 [48714132717](https://github.com/Robvg9/battlecruiser/actions/runs/48714132717) y Windows Smoke [48714132707](https://github.com/Robvg9/battlecruiser/actions/runs/48714132707) concluyeron SUCCESS en ese SHA; Quality incluye las pruebas enfocadas, la suite completa, E2E real-browser de recuperación offline y benchmark de arranque frío/tibio. El PR sigue borrador y sin fusionar. El #527 está cerrado con 257 correspondencias del ledger sin resolver; no afirma equivalencia. #535 sigue abierto. |
| K Arquitectura/seguridad | **Auditoría parcial; sin cambio de esquema** | Issue #467 sigue abierto. En ambos proyectos los checks de seguridad, rendimiento y salud del advisor están disponibles. BC advierte 291 funciones SECURITY DEFINER ejecutables por authenticated, 1 política RLS con plan de inicialización y protección de contraseñas filtradas desactivada. El conteo read-only encontró 346 funciones public SECURITY DEFINER, 0 EXECUTE efectivo para anon, 0 sin search_path explícito; se revisaron las 2 RPC sin marcador inline y ambas delegan autorización (`bc_anular_turno` → `bc_actor_is_admin`; `bc_reportes_jornadas_v2` → reporte cerrado con `auth.uid()` y permisos). CuevaCoin advierte 12 funciones SECURITY DEFINER, 29 políticas RLS, 2 pares de índices duplicados, 26 casos de políticas permisivas múltiples y la misma opción de contraseña desactivada; el conteo encontró 14 SECURITY DEFINER públicas, 0 EXECUTE para anon, 0 sin search_path explícito y 0 sin marcador de guardia en el muestreo heurístico. La consulta ACL de nómina/inventario encontró EXECUTE denegado a `anon` en las RPC SECURITY DEFINER revisadas; varias RPC previstas sí son ejecutables por `authenticated`, por lo que sus guardas internas requieren pruebas negativas. Se detectó que los dos índices únicos de `solicitudes_retiro(idempotency_key)` son estructuralmente idénticos y ambos aparecen en LIVE; sus nombres solo aparecen en las migraciones locales, no en llamadas de aplicación. No se corrigió porque el CLI `supabase` no está disponible en PATH para generar la migración requerida por el flujo seguro. No se revocó EXECUTE masivamente, no se borró el índice LIVE y no se alteró el plan gratuito. |
| L Certificación integral | **En curso** | Esta matriz es una primera línea base, no el inventario integral. Los respaldos cifrados y su lectura íntegra pasaron, y el propietario verificó 11/11 hashes de archivos cifrados y recuperación local de la clave cifrada. La copia USB es temporal y comparte riesgo de reutilización; la copia permanente local comparte disco. La restauración integral compatible, configuración/secretos de plataforma, respaldo coordinado fresco y corte F-06 siguen pendientes. No se declara PASS LIVE. [Evidencia F-05](https://github.com/Robvg9/battlecruiser/pull/536#issuecomment-7607578548). |


### G — lectura de esquema y RPC LIVE (solo lectura)

- Las columnas monetarias revisadas en `bc_nomina_salarios` y asignaciones BC son `numeric(14,2)`; `transacciones.cantidad` en CuevaCoin es `numeric(12,2)`.
- `admin_pagar_salarios_individuales` valida importes positivos con como máximo dos decimales, rechaza destinatarias/días duplicados, persiste una clave única por lote, exige que una repetición traiga el mismo payload y bloquea todas las cuentas antes de mutar saldos.
- `admin_operar_nomina_integrado` es ejecutable únicamente por `service_role`; valida importe de dos decimales, referencia externa e idempotency key, y bloquea perfiles antes de cambiar saldos.
- BC bloquea filas de nómina y conserva el vínculo de CuevaCoin a través de reintentos. La función de `main` `bc7_payroll_finish_credit` aún recibe UUID de transacción sin recibo HMAC; #536 y #75 implementan la frontera en PRs draft. El run dual [48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138) la probó en PostgreSQL/PostgREST efímeros y con claves sintéticas separadas, pero esas migraciones no están aplicadas en LIVE ni fusionadas; la conciliación del flujo productivo sigue PENDIENTE LIVE.
- Se llamó por `SELECT` a la función pura `bc7_payroll_economic_plan` con cuatro juegos de argumentos sintéticos: compensación exacta y parcial (incluido `10.01 - 4.00 = 6.01`, neto `1.99`) quedaron `RESUELTO`; descuento superior al salario y ausencia de sobrante sucesor quedaron en `REVISION`. No escribió filas ni usó las cantidades históricas mencionadas en la misión. Esto es un smoke check aritmético del esquema LIVE, no una prueba de conciliación ni aceptación de nómina. La inspección no leyó filas de nómina, saldos o transacciones.

### H — lectura LIVE de RPC de conteo físico (solo metadatos y código)

Se revisaron las seis RPC `inventario_auditoria_*` en `pg_proc` y sus ACL: son `SECURITY DEFINER`, las seis niegan EXECUTE a `anon` y sus cuerpos consultados contienen `auth.uid()`. En sus cuerpos directos no aparecen INSERT/UPDATE/DELETE sobre `public.stock`; esto coincide con el contrato de conteo que registra variaciones sin aplicarlas automáticamente al stock global. La consulta no inspeccionó filas ni llamó las RPC. La revisión de permisos por almacén/objeto y concurrencia sigue limitada a las pruebas sintéticas locales; no se certifica el control integral de RLS ni el comportamiento de otras rutas de movimientos.
La revisión de compras comprobó que `bc_registrar_compra_embalajes` bloquea productos/familias alfabéticamente, valida variantes y archivado, y pasa por la RPC con permiso de restauración para reactivar la misma ficha y registrar historial. El catálogo de empaques está aislado en `private.bc_purchase_presentations`, con UI administrativa en `public/js/presentaciones.js`; la compra de empaques y productos archivados exige conexión y usa idempotencia.

Se añadió al PR de caracterización [#543](https://github.com/Robvg9/battlecruiser/pull/543) una regresión PostgreSQL 17 sólo sintética: caja de 24 por 240 suma 24 unidades/costo base 10; tras archivar, actualizar el factor a 12 y comprar por 120, comprueba restauración de la misma ficha, historial ARCHIVADO/RESTAURADO, stock exacto, costo base e idempotencia. También rechaza el catálogo obsoleto y el de otro producto. Operator followup PostgreSQL [run 48747128871](https://github.com/Robvg9/battlecruiser/actions/runs/48747128871), Quality [48747129015](https://github.com/Robvg9/battlecruiser/actions/runs/48747129015), Step 7 PostgreSQL [48747128876](https://github.com/Robvg9/battlecruiser/actions/runs/48747128876) y Windows [48747128848](https://github.com/Robvg9/battlecruiser/actions/runs/48747128848) pasaron en HEAD `e52c79bd9e9a6787f711cace32e409d7bf9517e6`. No se compró ni modificó inventario LIVE.

### Matriz de componentes de L (25 categorías requeridas)

| Componente | Estado permitido | Evidencia acotada / límite |
|---|---|---|
| BattleCruiser web | PASS LIVE | Run 48625719068 verificó en LIVE el SHA exacto, 217 activos y hashes; no certifica operaciones autenticadas/comerciales. |
| BattleCruiser PWA / Service Worker | PASS LIVE | Run 48625719068 verificó PWA/SW 9.5.228; 34 pruebas locales adicionales cubrieron shell, cola, reintento Auth y locks. Algunas pruebas locales requieren `jsdom`. |
| BattleCruiser APK | PASS FÍSICO | APK independiente de QA, 4/4 en Samsung SM-A165M, BC `efd27f5`; no es la APK comercial. |
| OTA | PASS LIVE | Run 48625719068 verificó bytes OTA 9.5.228 (1,427,607 bytes), Worker y endpoint estable; no prueba una actualización ni rollback del dispositivo comercial. |
| CuevaCoin | PASS QA | PR #75 tiene pruebas FORTUNA de UI y E2E con Supabase local; no son operaciones LIVE. |
| PostgreSQL | PASS INTEGRACIÓN | Step 7 y el test dual PostgREST pasaron en bases efímeras de los HEAD F; no se ejecutó SQL comercial LIVE. |
| Supabase Auth | PASS QA | Run 48655545806 ejercitó Auth sintético aislado; no usó cuentas LIVE. |
| Supabase Storage | PASS QA | Run 48655545806 verificó Storage y RLS con objetos sintéticos aislados; no inspeccionó ni cambió objetos LIVE. |
| Realtime | PASS QA | Run 48655545806 comprobó suscripciones en entorno aislado; no certifica entrega LIVE. |
| Edge Functions | PASS QA | Typechecks en Quality 48654549769; no se invocaron funciones privilegiadas LIVE. |
| RPC | PASS QA | Contratos sintéticos y doble PostgREST aprobaron; no es cobertura de cada RPC LIVE. |
| RLS | PASS QA | La integración aislada incluyó políticas y Storage RLS; queda pendiente la matriz exhaustiva de roles/objetos y el efecto de advisories LIVE. |
| Nómina | PASS QA | Contrato sintético retenido, recibos HMAC duales y 18 pruebas locales; el primer ciclo comercial autorizado sigue pendiente. |
| Inventario | PASS QA | 27 pruebas locales y CI exacta de #294–#296 aprobaron; el contrato sintético PostgreSQL de compra/restauración #543 también pasó (run 48747128871). Suite mixta local incompleta por `jsdom`; no hubo cambios de stock LIVE. |
| Operaciones offline | PASS QA | Pruebas locales y E2E de navegador cubren cola, reintentos, revocación y recuperación; no certifica servicios comerciales LIVE. |
| Sincronización | PASS QA | E2E de recuperación y pruebas de cola pasaron; contratos de conectividad/ownership pasaron en #543; no sustituye ciclo LIVE. |
| Seguridad | PENDIENTE LIVE | Asesores LIVE conservan advertencias: BC 291 funciones SECURITY DEFINER ejecutables por authenticated y contraseña filtrada desactivada; CuevaCoin 12, más advertencias de políticas/índices. Sin cambios de permisos. |
| Ledger y migraciones | BLOQUEADO | #527 deja 257 correspondencias de procedencia sin resolver. Las versiones F faltan en el ledger observado; no reaplicar ni reconciliar automáticamente. |
| Auditoría | PENDIENTE LIVE | Hay inspección read-only de esquema, permisos, código y advisors; no constituye una revisión exhaustiva de cada rol, RPC, movimiento o evidencia comercial. |
| Recuperación | BLOQUEADO | No se restauró un backup real; falta un destino aislado compatible y recuperar configuración/plataforma según F-05. |
| Respaldos | PASS QA | El propietario reportó lectura íntegra y verificó 11/11 hashes; la copia externa es temporal y la redundancia física permanente está pendiente. |
| Rollback | PASS FÍSICO | Rollback offline pasó con APK QA independiente; no es rollback del release comercial LIVE. |
| GitHub Actions | PASS QA | Quality, Windows, PostgreSQL, integración dual, y regresiones G/J concluyeron SUCCESS en SHAs exactos citados en esta auditoría. |
| Documentación técnica | PASS QA | PR #542 contiene la matriz ampliada y evidencia posterior; sigue en borrador para revisión, sin merge. |
| Compatibilidad BattleCruiser/CuevaCoin | PASS INTEGRACIÓN | Recibos HMAC y transacciones duales sintéticas pasaron con dos PostgREST; los PR F siguen separados y borrador. |

## Disposición ampliada de referencias J y publicación observada

Revisión de PRs y comentarios disponible al 2026-12-10:

| Referencia | Estado actual y evidencia | Disposición en esta auditoría |
|---|---|---|
| #334 (loader PWA) | Abierto. #481 integró manualmente el índice/carga diferida y guards de sesión descritos por la fase integrada. En main actual, `public/app.js` blob `6f7ce44bdfca5751833d38548865ab2a9c32100b` declara el registro de módulos y el loader con reconciliación síncrona. Quality exact-head pasó en [run 47425940687](https://github.com/Robvg9/battlecruiser/actions/runs/47425940687); hay evidencia Android/PWA histórica sobre 9.5.191, no prueba de versión actual. | Parcialmente incorporado por #481. El estado actual prueba loader integrado; mantener abierto hasta cotejar todos los hunks/criterios que el PR aún reclama. |
| #479 (M76) | Abierto. En `public/app.js` actual, M76 se registra como versión 76.5; #481 integró el batching y ownership descritos por el PR. Quality exact-head pasó en [run 47423218556](https://github.com/Robvg9/battlecruiser/actions/runs/47423218556). La revisión de #481 reporta mediciones frías más lentas que #334 bajo condiciones no emparejadas, así que no permite atribuir la diferencia al código ni afirmar mejora. | Comportamiento integrado en main en parte verificable; rendimiento no certificado como mejora causal. |
| #481 | Fusionado como `a53b9da4047ebca80c67e95d0f5c9bc1e077df9e`. El workflow “Deploy BattleCruiser PWA” sobre `main` SHA `893499ac38e4dc34e0c1aa90339a8f983c1a73f8` concluyó SUCCESS en [run 48625719068](https://github.com/Robvg9/battlecruiser/actions/runs/48625719068). | Integración y ejecución del workflow confirmadas. El éxito del job no establece el manifest/version/hash que responde hoy el endpoint LIVE. |
| #476 y #474 | Abiertos, borradores de caracterización/cobertura. Quality y Windows Smoke pasaron en sus HEAD exactos: #476 [47356864380](https://github.com/Robvg9/battlecruiser/actions/runs/47356864380), [47356858858](https://github.com/Robvg9/battlecruiser/actions/runs/47356858858); #474 [47361504561](https://github.com/Robvg9/battlecruiser/actions/runs/47361504561), [47361504588](https://github.com/Robvg9/battlecruiser/actions/runs/47361504588). Sus rutas de test específicas devolvieron 404 al consultarlas en `main`. | Tests validados en sus ramas, aún no integrados en main bajo esas rutas; mantener abiertos o sustituir por cobertura equivalente antes de disponerlos. |
| #461 | Abierto. Los blobs de main actual son `online-offline-guard.js` `1afc5b1c6ecae1c698e338690bf3970bc0074113`, `bc7-jornada-ui.js` `92ac32ee12c1368adc2c46e87a2e9cfb078df2d1` y `jornada-price-changes.js` `0758bfa8aac21c9b08da4e6663850ae63fbb7603`. `app.js` carga versiones 1.2, 7.91 y 1.0.13. Quality del HEAD #461 [run 46978806385](https://github.com/Robvg9/battlecruiser/actions/runs/46978806385) falló únicamente en el E2E offline al esperar un `click` trusted que Chromium no emitió tras pointerup/touchend; los checks restantes citados pasaron. El guard actual delega sondas a `network-core.js` y recuperación confirmada a `offline.js`; #496/#514 integran parte de este comportamiento. | La lógica clave de conectividad/Jornada está incorporada en main; el PR abierto no se marca resuelto porque faltan comparación completa de cambios, resolver/retirar el test E2E fallido y cobertura exacta equivalente. |
| #496 y #514 | Fusionados. #514 reportó un A/B sintético sin escrituras: redujo consultas Auth/reintentos duplicados y mantuvo un refresh confirmado de Jornada; el comentario del run de ese momento indica que Quality del nuevo workflow seguía pendiente. | Comportamiento integrado en main; el A/B prueba ese candidato concreto, no certificación LIVE ni CI completo del HEAD actual. |

La matriz contiene las 25 categorías pedidas y asigna un estado verificable a cada una. La presencia de evidencia por categoría no equivale a cumplir todos sus criterios. No calculo un porcentaje integral: la misión mezcla requisitos, controles, artefactos y gates con distinta granularidad, por lo que una fracción sin una lista atómica de criterios daría una precisión falsa. Ningún bloque G–L queda cerrado integralmente por este corte.
### Nota de gobernanza de release

El run 48625719068 acredita que el workflow automatizado publicó y verificó el release en los endpoints LIVE desde el SHA actual de main. Esta auditoría solo leyó sus runs, pasos, logs y metadatos de artefactos; no inició el workflow, no fusionó código ni publicó archivos. La misión mantiene F-05/F-06 como dependencias y prohíbe una publicación comercial mientras sigan pendientes; esa condición debe tratarse separadamente del hecho técnico de que el run quedó exitoso. No se alteró ni se revirtió el release.
#### Evidencia de nómina y pruebas de conectividad/PWA (2026-12-11 UTC)

- La integración dual [run 48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138) pasó sobre los HEAD exactos de BC #536 y CC #75. Su job ejecutó el contrato SQL de F-04, que emitió `F04_PAYROLL_SERVER_RECEIPTS_PASS`, y después el flujo dual emitió `BLOCK_F_DUAL_POSTGREST_PASS`. El log confirma dos PostgreSQL/PostgREST desechables, claves HMAC sintéticas distintas por propósito, identidad autenticada por servicio, rechazo de firma inválida/replay y balance intacto en denegación. No usó datos ni credenciales de producción.
- La comparación Quality [run 48712224610](https://github.com/Robvg9/battlecruiser/actions/runs/48712224610), en un PR que solo cambia esta documentación sobre el mismo código de `main`, completó `Full automated suite` como SUCCESS. Esto sirve como control del baseline; no prueba que los tests nuevos de #543 estén corregidos.

### Evidencia nueva exacta para G y J (2026-12-11 UTC)

- PR de caracterización [#543](https://github.com/Robvg9/battlecruiser/pull/543) sigue abierto y en borrador sobre `main`; HEAD actual `e6814e1956e0310d134f6d4b49a4b8030c58e705`.
- [Quality, run 48714132716](https://github.com/Robvg9/battlecruiser/actions/runs/48714132716): SUCCESS en el HEAD actual. Pasaron las dos regresiones enfocadas portadas, la suite automatizada completa, E2E de recuperación offline en navegador real y benchmark repetible de arranque 3x frío / 3x tibio. La comparación A/B emparejada fue omitida por tratarse de evento PR.
- [Step 7 PostgreSQL 17, run 48714132717](https://github.com/Robvg9/battlecruiser/actions/runs/48714132717): SUCCESS en el mismo SHA; ejecutó en base efímera el contrato sintético que rechaza comenzar crédito para una nómina `RETENIDO`, conserva ese estado y verifica UUID nulo.
- [Windows Smoke, run 48714132707](https://github.com/Robvg9/battlecruiser/actions/runs/48714132707): SUCCESS para el mismo SHA.
- La ejecución diagnóstica previa [48713203979](https://github.com/Robvg9/battlecruiser/actions/runs/48713203979) detectó expectativas obsoletas en las pruebas portadas; se corrigieron antes de la validación final. El PR #543 permanece draft y sin fusionar. Esta evidencia es QA de rama, no certificación LIVE.
- El test dual F-04 [48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138) también pasó con claves y datos sintéticos en bases aisladas; no acredita un ciclo comercial autorizado.

## Pruebas locales realizadas

En el checkout local BC `1b8ce0df` pasaron 113 pruebas enfocadas (18 de nómina, 27 de inventario, 34 de offline y 34 de conectividad/PWA):

- Nómina: `payroll-hold-cuevacoin-bridge.test.js` (7), `payroll-mapping-eligibility.test.js` (3), `payroll-release-upgrade.test.js` (1), `warehouse-dependent-salary-config.test.js` (7).
- Inventario: `inventory-audit-transfer-share.test.js` (8), `operations-inventory-sync-regression.test.js` (8), `jornada-product-catalog-and-inventory.test.js` (11).
- PWA/offline: `service-worker-offline-shell.test.js` (19), `offline-canonical-writes.test.js` (9), `offline-auth-reconnect-retry.test.js` (2), `offline-crash-lock-recovery.test.js` (4), `connectivity-watchdog.test.js` (5), `version-alignment.test.js` (15), `pwa-startup-coherence.test.js` (14).

Limitaciones reproducidas: no hay `node_modules` en este checkout. `payroll-economic-ui.test.js`, una prueba de `mixed-inventory-ui.test.js`, `worker-offline-permission-parity.test.js` y `m76-pwa-loader-integration.test.js` no pueden cargar `jsdom`. `scripts/validate-change.cjs` terminó en `spawnSync git EPERM` antes de validar el cambio. No se intentó instalar dependencias ni ejecutar Docker/PostgreSQL en la computadora del propietario.

## Recuperación de escenarios históricos

La búsqueda inicial quedó superada al consultar comentarios de los issues [#497](https://github.com/Robvg9/battlecruiser/issues/497) y [#535](https://github.com/Robvg9/battlecruiser/issues/535), además de la evidencia del PR #536. Allí se distingue un salario que permaneció `RETENIDO` y no tuvo operación de crédito de un retiro previo de categoría salarial que ya estaba incluido en una conciliación histórica. Son operaciones distintas y no deben tratarse como el abono y débito de un único salario. Esta auditoría no volvió a leer filas comerciales ni ejecutó operaciones. Sus cantidades reales no se copiaron a GitHub Actions; el contrato añadido usa identidades y cifras sintéticas y verifica el bloqueo de crédito de una fila `RETENIDO`. La prueba dual sintética de recibos HMAC pasó en el run [48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138), en ramas draft y con claves de prueba. La aceptación de los casos reales sigue pendiente de recibos de sus operaciones concretas, evidencia íntegra del ciclo y autorización del dueño.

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


## Seguimiento verificado — 2026-12-11 (07:12 UTC)

### Disposición actual de referencias históricas

Consulta de metadatos GitHub:

- Inventario: #294, #295 y #296 están fusionados; #293 sigue abierto. La aceptación física Android sigue pendiente.
- J/K: #481, #496 y #514 están fusionados; #334, #479 y #461 siguen abiertos. #474 y #476 continúan abiertos en borrador; sus contratos portados/adaptados en #543 pasaron Quality [48714132716](https://github.com/Robvg9/battlecruiser/actions/runs/48714132716), PostgreSQL 17 [48714132717](https://github.com/Robvg9/battlecruiser/actions/runs/48714132717) y Windows Smoke [48714132707](https://github.com/Robvg9/battlecruiser/actions/runs/48714132707) en el SHA exacto `e6814e1956e0310d134f6d4b49a4b8030c58e705`. Esto prueba esos contratos portados; no cierra los PR históricos.
- #527 está cerrado manteniendo 257 correspondencias de procedencia sin resolver; #535 sigue abierto. #467 sigue abierto como auditoría incremental de arquitectura.

### Manifest LIVE de BattleCruiser

En una nueva lectura HTTP de solo lectura desde RobVG, el endpoint `/android-release/latest.json` devolvió la versión `9.5.228`, `source_sha=893499ac38e4dc34e0c1aa90339a8f983c1a73f8`, aplicación `dev.robvg9.battlecruiser` y certificado SHA-256 `31934e74201065984ee4573428b00ce8a77372b848556603bdca54f33bf3d678`.

- APK: `BattleCruiser-9.5.228-893499ac38e4dc34e0c1aa90339a8f983c1a73f8.apk`, 4,662,587 bytes, SHA-256 `fa8aeffcf1c76fa73466539d614c58d9460e1b429a415c05664e6586bbb7541b`.
- OTA: 1,427,607 bytes, SHA-256 `aa94423e3cccb817bc320cf628f61fdc3ff9dfc2a566bc1bb9ba573c6d4bbbdb`.
- Manifest: 902 bytes, SHA-256 `0b1ee7022cd9ab253d6fd9cd0a80b3987b557cefeb947826d4830c434f03f100`.

Se comprobó el manifest y sus metadatos; no se instaló la APK comercial ni se publicó una OTA.

### CuevaCoin: candidato K de índices duplicados

El PR draft [CuevaCoin #77](https://github.com/Robvg9/CuevaCoin/pull/77) está en HEAD de harness `3abe7fd6c7e0ccd138ab396c988e0211103555a3`. La migración y el fixture sin cambios desde `dfd5c0228373426aae246ac3dc3feb38393ece78` tienen:
- Step 10 SQL safety [48732901323](https://github.com/Robvg9/CuevaCoin/actions/runs/48732901323), PostgreSQL nativo 17.11 [48732901160](https://github.com/Robvg9/CuevaCoin/actions/runs/48732901160), Step 10 atomic UI [48732901186](https://github.com/Robvg9/CuevaCoin/actions/runs/48732901186), E2E Supabase aislado [48732906256](https://github.com/Robvg9/CuevaCoin/actions/runs/48732906256) y contrato FORTUNA owner UI [48732906268](https://github.com/Robvg9/CuevaCoin/actions/runs/48732906268): SUCCESS.
- El HEAD actual añade una prueba sintética que mantiene un bloqueo RowExclusive y exige que la migración falle por el `lock_timeout` antes de validar índices. Su workflow nativo 17.11 [48733943583](https://github.com/Robvg9/CuevaCoin/actions/runs/48733943583) está en curso.
- La migración continúa `applied_to_live=false` y `pending_review_not_applied`. No hubo cambios LIVE. El preview de Cloudflare es de rama/commit; el PR no solicitó ni ejecutó release comercial.

### Progreso medido por la matriz L

**21 de 25 categorías (84%) tienen al menos una evidencia verificada de QA, integración, estado físico o LIVE acotado.** Este es un indicador de cobertura de evidencia por categorías con igual peso; no significa aceptación integral ni preparación LIVE. Las cuatro categorías restantes son seguridad (PENDIENTE LIVE), ledger/migraciones (BLOQUEADO por procedencia), auditoría integral (PENDIENTE LIVE) y recuperación (BLOQUEADO por restauración F-05). G y H siguen en QA parcial. F-05 sigue parcial y F-06 sigue pendiente; no se autoriza fusión ni despliegue LIVE.


## Seguimiento de seguridad y CI — 2026-12-11 (07:48 UTC)

- BattleCruiser PR draft [#544](https://github.com/Robvg9/battlecruiser/pull/544), HEAD `6ea4fa42a556faa22ed5df263c166147a2f6e27a`: npm audit del lock exacto de main halló cuatro grupos de alta severidad en Wrangler y dependencias transitivas de herramientas de desarrollo. Se actualizó Wrangler `4.151.0 → 4.173.1`; el lock-only update quedó auditado con **0 vulnerabilidades**. Quality [48738231625](https://github.com/Robvg9/battlecruiser/actions/runs/48738231625) y Windows Smoke [48738231378](https://github.com/Robvg9/battlecruiser/actions/runs/48738231378) pasaron. No cambió código runtime.
- CuevaCoin PR draft [#78](https://github.com/Robvg9/CuevaCoin/pull/78), HEAD `3d1789ad4391d12ec6941282f6204fe9675e7b77`: se fijaron 11 imports Edge de `@supabase/supabase-js` a `2.120.0`. E2E Auth/PostgREST [48738981343](https://github.com/Robvg9/CuevaCoin/actions/runs/48738981343) y contrato Owner UI [48738981363](https://github.com/Robvg9/CuevaCoin/actions/runs/48738981363) pasaron con datos sintéticos.
- CuevaCoin duplicate-index PR draft [#77](https://github.com/Robvg9/CuevaCoin/pull/77): el harness final `c0581737402ab854c1a3cfd05aebdeb01e1a90d4` pasó PostgreSQL 17.11 [48734999338](https://github.com/Robvg9/CuevaCoin/actions/runs/48734999338), incluida la prueba de concurrencia que confirma timeout antes de validar o modificar índices.
- El estado de dependencias mejora, pero no cierra la categoría de seguridad: siguen pendientes los findings de permisos/RLS de Supabase y la revisión integral. No se fusionó ni desplegó ningún PR. El progreso de la matriz continúa en **21/25 categorías con estado PASS acotado (84%)**; cuatro siguen PENDIENTE LIVE o BLOQUEADO.

## Edge dependency verification — 2026-12-11 (08:25 UTC)

CuevaCoin draft [#78](https://github.com/Robvg9/CuevaCoin/pull/78), HEAD `8073166cc0fa1f59cf953630b5955d72d9d7ec6d`, pins all 11 Edge Function imports, the browser CDN script in `index.html`, and the PWA service-worker pre-cache URL to Supabase JS v2.120.0. The static guard covers all three client/server surfaces. PR/push path filters include both browser files and all Edge functions. A read-only scan of 99 browser/runtime JS and TS files at this HEAD found no additional Supabase JS CDN reference.

- Authenticated local Supabase E2E [run 48744186195](https://github.com/Robvg9/CuevaCoin/actions/runs/48744186195), attempt 1 — passed; includes static pin guard, dispatcher contract, disposable migrations, and authenticated two-owner integration. A prior run at the earlier HEAD initially got HTTP 502 at the local gateway; rerun [48741513314, attempt 2](https://github.com/Robvg9/CuevaCoin/actions/runs/48741513314) passed.
- FORTUNA owner UI contract [run 48744186276](https://github.com/Robvg9/CuevaCoin/actions/runs/48744186276) — passed.
- Read-only requests to the Cloudflare commit preview [returned HTTP 200](https://ba41fc3e-cuevacoin.robvg9.workers.dev) for both the page and `service-worker.js`; both served the exact pinned version. This checks the branch preview files, not login or a physical browser flow.
- CuevaCoin duplicate-index draft [#77](https://github.com/Robvg9/CuevaCoin/pull/77), HEAD `685ea9d78c8c4cab3b896d40e4abcbf05a2dca2a`: authenticated local Supabase E2E [48735924237](https://github.com/Robvg9/CuevaCoin/actions/runs/48735924237) and Owner UI [48735924257](https://github.com/Robvg9/CuevaCoin/actions/runs/48735924257) passed; PostgreSQL 17.11 lock-timeout harness [48734999338](https://github.com/Robvg9/CuevaCoin/actions/runs/48734999338) passed.

Both CuevaCoin PRs remain drafts. Cloudflare generated commit/branch previews automatically; no LIVE invocation, production release, secret mutation, schema change, or production data mutation occurred. Security/RLS findings remain open; evidence coverage remains 21/25 categories (84%), not LIVE readiness.


## Corte de Supabase en lectura — 2026-12-11 09:01:07 UTC

Lectura de metadatos, ledger de migraciones y advisories mediante la conexión existente. Ambos proyectos están `ACTIVE_HEALTHY`; no se ejecutó SQL de escritura ni se aplicaron migraciones.

- BattleCruiser `papxnkkjtkxsitcsvcme`: PostgreSQL 17.6.1.155; 408 versiones en el ledger, última `20261210173249 operator_followup`.
- CuevaCoin `zqgmjwfvluboiporytcq`: PostgreSQL 17.11.0.003; 76 versiones, última `20261209232222 bc533_employee_archive_bridge`.
- Los candidatos F anotados por la misión siguen ausentes del ledger LIVE: BC `20261210104500`, `20261210105000`, `20261210194657`; CC `20261210103500`, `20261210105500`. No se reaplicó ninguna versión. La diferencia de nombres/versión mantiene la reconciliación de ledger en BLOQUEADO hasta verificación explícita; no se dedujo equivalencia.
- El análisis de seguridad reporta en ambos proyectos protección de contraseñas filtradas deshabilitada y SECURITY DEFINER ejecutables por authenticated: 291 funciones afectadas en BC y 12 en CC. Esos conteos de advisor requieren revisar función, grants y autorización; por sí solos no demuestran explotación. BC y CC mantienen esa decisión pendiente, sin cambiar configuración de Auth ni grants LIVE.
- CuevaCoin también reporta 2 grupos de índices duplicados (los pares de `solicitudes_retiro` cubiertos por [#77](https://github.com/Robvg9/CuevaCoin/pull/77)), 29 hallazgos de init plan RLS y 26 de políticas permisivas múltiples. El candidato de índices sigue sin aplicar; las señales de advisor no sustituyen la revisión de comportamiento.
- Seguridad, performance y health advisory checks devolvieron estado `complete`; eso sólo describe disponibilidad de las comprobaciones y sus findings actuales, no certifica seguridad ni preparación LIVE.

F-05 continúa PARCIAL y F-06 PENDIENTE. Esta lectura no modificó configuración, datos, ledger, sesiones, Auth, Storage ni Edge Functions.


## Corte incremental de recibos, dependencias y compras — 2026-12-11 09:20 UTC

- CuevaCoin #75, HEAD `b5cc649356e0e9f7ec0e6621be4e00512145e061`: se recuperó como regresión sintética el contrato del helper HMAC actual. El test local Node 24.19 y el paso de recibos dentro del E2E authenticated local [48752823744](https://github.com/Robvg9/CuevaCoin/actions/runs/48752823744) pasaron para depósito/retiro y variantes negativas de resultado/fila durable. Owner UI [48752823641](https://github.com/Robvg9/CuevaCoin/actions/runs/48752823641) también pasó. Un primer intento del harness falló antes de assertions por una variable JS indefinida; se corrigió con valores sintéticos no comerciales. El run fallido permanece en Actions, sin salida de importes. El test helper no acredita una conciliación integrada real entre ambos servicios, ni reemplaza el test SQL RPC específico perdido descrito en #535. No se concluye aceptación de nómina.
- BattleCruiser #543, HEAD `0cba68b5f0f17a2f5f5e7f7e3d55fbccc5632615`: Quality [48749596207](https://github.com/Robvg9/battlecruiser/actions/runs/48749596207), Step 7 PostgreSQL 17 [48749596286](https://github.com/Robvg9/battlecruiser/actions/runs/48749596286), Operator followup aislado [48749596204](https://github.com/Robvg9/battlecruiser/actions/runs/48749596204) y Windows Smoke [48749596230](https://github.com/Robvg9/battlecruiser/actions/runs/48749596230) concluyeron SUCCESS en ese SHA. La regresión de variante perteneciente a familia archivada prepara directamente el estado en fixture desechable y prueba sólo la barrera de compra. Sin escritura de inventario LIVE.
- CuevaCoin #77, HEAD `685ea9d78c8c4cab3b896d40e4abcbf05a2dca2a`: segunda consulta PostgreSQL LIVE de sólo lectura confirmó los cuatro índices únicos duplicados, válidos y listos, dos pares con definiciones idénticas, 16 kB cada índice. Redundancia: 32 kB. PR/fixture y CI quedan pendientes de revisión; ninguna migración LIVE aplicada.
- CuevaCoin #78 mantiene el pin en 2.120.0 para 11 funciones Edge y 2 URLs PWA; E2E [48744186195](https://github.com/Robvg9/CuevaCoin/actions/runs/48744186195) y Owner UI [48744186276](https://github.com/Robvg9/CuevaCoin/actions/runs/48744186276) pasaron; Preview sólo fue leído.
- BattleCruiser #544 fija Wrangler 4.173.1, elimina cuatro grupos vulnerables altos en el audit del lock (resultado 0 vulnerabilidades) y tiene Quality [48738231625](https://github.com/Robvg9/battlecruiser/actions/runs/48738231625) y Windows [48738231378](https://github.com/Robvg9/battlecruiser/actions/runs/48738231378) SUCCESS.

Todos los PR de esta sección siguen drafts y sin merge. La evidencia es de CI o consultas read-only, no de aceptación LIVE. No cambia la lectura del corte de Supabase a las 09:01 UTC: ambos proyectos healthy; faltan las cinco versiones F anotadas; findings de protección de contraseñas y SECURITY DEFINER continúan abiertos. F-05 parcial, F-06 pendiente, #293 conserva la aceptación física Android y #527 conserva 257 asignaciones sin resolver.


## Segunda lectura del ledger y advisors Supabase — 2026-12-11 09:27 UTC

Se repitieron `get_project`, `list_migrations` y advisors de warnings en modo de lectura:

- BC: `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.155`, 408 migraciones; última `20261210173249 operator_followup`. No aparecen las versiones F `20261210104500`, `20261210105000`, `20261210194657`.
- CuevaCoin: `ACTIVE_HEALTHY`, PostgreSQL `17.11.0.003`, 76 migraciones; última `20261209232222 bc533_employee_archive_bridge`. No aparecen `20261210103500`, `20261210105500`.
- Las comprobaciones advisor constan como disponibles/completas; siguen warnings: contraseña filtrada deshabilitada (ambos), SECURITY DEFINER ejecutable por authenticated (291 BC, 12 CC), 29 findings de init-plan RLS y 26 de políticas permisivas múltiples en CC. CC aún reporta dos grupos de índices duplicados cubiertos por #77.
- No se ejecutó SQL ni se cambiaron datos, Auth, configuración, grants o migraciones. Los resultados de advisor son findings para revisión, no prueba de explotación ni certificación.

Este corte read-only confirma el estado anotado a las 09:01 UTC; F-05 sigue parcial, F-06 pendiente y el ledger no debe reconciliarse automáticamente.


## Verificación LIVE read-only del manifest Android — 2026-12-11 09:31 UTC

Un GET desde el equipo RobVG al manifest estable mantuvo versión `9.5.228`, source SHA `893499ac38e4dc34e0c1aa90339a8f983c1a73f8`, certificado SHA-256 `31934e74201065984ee4573428b00ce8a77372b848556603bdca54f33bf3d678`, APK 4,662,587 bytes / SHA-256 `fa8aeffcf1c76fa73466539d614c58d9460e1b429a415c05664e6586bbb7541b`, OTA 1,427,607 bytes / SHA-256 `aa94423e3cccb817bc320cf628f61fdc3ff9dfc2a566bc1bb9ba573c6d4bbbdb`; el manifest es 902 bytes / SHA-256 `0b1ee7022cd9ab253d6fd9cd0a80b3987b557cefeb947826d4830c434f03f100`. Esta lectura vuelve a verificar metadatos servidos; no instala APK, no solicita OTA y no prueba aceptación física de la APK comercial. #293 permanece abierto.


## Recibos sintéticos ampliados y disponibilidad física — 2026-12-11 09:37 UTC

- CuevaCoin #75, HEAD `417eb322c93d726bd50885045b2d73f28987c7a1`: el test ahora cubre firma HMAC canónica para depósito y retiro; resultados falsos y campos de resultado alterados; cuenta, importe, referencia, tipo y transacción; rechazo de subcentavos; y campos de vinculación durable, además de registro ausente/duplicado. Copia aislada exacta del script y función pasó con Node 24.19; E2E [48755489543](https://github.com/Robvg9/CuevaCoin/actions/runs/48755489543) reportó recibos sintéticos PASS y completó la suite autenticada local; Owner UI [48755489552](https://github.com/Robvg9/CuevaCoin/actions/runs/48755489552) pasó.
- Durante la ampliación hubo dos fallos previos de harness en los HEAD anteriores: el primero esperaba un mensaje equivocado cuando la transacción no coincidía con la fila durable; el siguiente usó una UUID sintética idéntica al valor esperado. Se corrigieron matcher e identificadores, y el HEAD actual pasó local/CI. El inicial #48751250442 por ReferenceError fue antes de assertions. No se ejecutó ningún pago ni se registraron datos comerciales en esos tests.
- La comprobación local de Android `adb devices -l` a las 09:37 UTC devolvió cero dispositivos conectados. No se pudo repetir interacción física; la evidencia QA previa del Samsung corresponde a APK independiente, no aceptación comercial 9.5.228. #293 sigue bloqueado por aceptación física.

La cobertura de nómina sigue clasificada como QA parcial: recibos unitarios sintéticos actuales y E2E financiero local no acreditan la conciliación real BC↔CC ni un ciclo autorizado.


## Integración dual F-04 vinculada al runtime actual — 2026-12-11 09:40 UTC

El test dual PostgreSQL/PostgREST [run 48654534138](https://github.com/Robvg9/battlecruiser/actions/runs/48654534138) pasó con BattleCruiser #536 HEAD `efd27f5bd6db14692e2bfc41caa4a761cd80cbfc` y CuevaCoin #75 SHA `d8d15ae80128476bdaeed4bbf0505f9c336f0373`. Verifiqué que el blob de `supabase/functions/bc-payroll-bridge/index.ts` en el HEAD actual CC #75 `417eb322c93d726bd50885045b2d73f28987c7a1` es idéntico al usado en el run dual (`32c76fbb207dbc949a93ddd36b031b58ebad5c87`). El test unitario sintético ampliado y E2E local se ejecutan ahora en el HEAD actual. Esta trazabilidad acredita la implementación/runtime dual cubierto por aquel run; los checks posteriores adicionales cubren tests/configuración y no son un nuevo run de todo el repositorio dual. No sustituye una conciliación LIVE o el primer ciclo autorizado.


## Verificación de clave HMAC sintética — 2026-12-11 09:45 UTC

CuevaCoin #75 HEAD `5e08b24139f1e202c96fb34d3bd1ef49a85f0e7e` añade y pasa casos de firma de depósito/retiro y validación de clave dedicada: clave ausente, no hexadecimal y longitud incorrecta se rechazan. Además cubre enlaces/valores en respuesta y fila durable, importes con subcentavos, ausencia y duplicados. La prueba local sobre copia aislada Node 24.19 pasó; el E2E [48756686634](https://github.com/Robvg9/CuevaCoin/actions/runs/48756686634) y Owner UI [48756686650](https://github.com/Robvg9/CuevaCoin/actions/runs/48756686650) concluyeron SUCCESS en el SHA actual. Solo usa HMAC y UUID sintéticos. Esto endurece QA de G/F-04, pero sigue sin sustituir el ciclo salarial de aceptación.


## Corrección de trazabilidad del primer harness — 2026-12-11 09:50 UTC

Aclaración de gobernanza para CuevaCoin #75: el primer run fallido [48751250442](https://github.com/Robvg9/CuevaCoin/actions/runs/48751250442) revisó el checkout de un harness cuya fixture fuente todavía incluía los importes históricos de referencia incluidos en la misión. El paso paró por `ReferenceError: tipo is not defined` antes de las assertions; se omitió el stack local y no se generó una transacción ni un resultado de pago. El log no muestra esos importes. Se reescribió la rama; el HEAD actual y su historial alcanzable contienen solo casos sintéticos. GitHub conserva el run inicial en el historial de Actions. No se reproducen aquí los valores históricos.


## Runbook de recuperación y publicación coordinada (preparación documental, no ejecutado)

F-05/F-06 siguen siendo gates. Esta secuencia define el handoff técnico; no autoriza ejecución ni declara readiness LIVE.

### Recuperación F-05
1. El propietario verifica custodia independiente de la clave y autoriza a un operador a usarla; mantener claves, frases de paso, credenciales y volcados descifrados fuera de GitHub, chat y checkout.
2. Preparar un destino aislado y compatible con las versiones PostgreSQL identificadas, red externa bloqueada y capacidad suficiente para BD y Storage.
3. Verificar `SHA256.json` contra los 11 artefactos cifrados. Descifrar únicamente en el destino aislado bajo control del propietario; comprobar que los volcados pueden leerse íntegramente y que los cinco objetos de Storage coinciden con sus hashes.
4. Restaurar cada proyecto en el destino aislado sin rutas a producción. Comparar esquema, funciones, extensiones, políticas, buckets/objetos y ledger. Documentar configuración de plataforma/secrets como pasos de reingreso separados; no imprimir valores.
5. Ejecutar pruebas sintéticas/negativas de Auth, RLS, Storage, nómina, inventario y recuperación de sesiones. Registrar logs sanitizados y destruir el entorno efímero cuando el dueño acepte el resultado.
6. Mantener F-05 PARCIAL hasta validar restauración integral, recuperación de configuración y réplica física independiente permanente.

### Ventana y despliegue F-06
1. Cerrar F-05 según la secuencia anterior; crear backup coordinado fresco, lectura íntegra/hash verificados y conservar una copia física independiente.
2. Confirmar ventana explícita sin actividad comercial; declarar responsables y secuencia BC↔CC. Detenerse si hay nómina/retiros/jornadas o escrituras pendientes.
3. Congelar los SHA aprobados; exigir CI completa en esos SHA, test dual con los mismos códigos/migraciones, auditoría de dependencias y revisión de migraciones contra ledgers actuales. Resolver #527; nunca reaplicar versiones por similitud de nombre.
4. Verificar la presencia de dos claves HMAC distintas (archivo y nómina) en el gestor de secrets acordado; comprobar acceso sin leer/imprimir su contenido. Validar grants y findings de advisor en scope de cada RPC.
5. Solo con aprobación del propietario para la ventana, aplicar la secuencia de migraciones/Edge/Workers aprobada en el runbook específico; verificar cada paso antes de avanzar. No publicar APK/OTA aparte de esta coordinación.
6. Ejecutar postchecks no mutantes: health, versión/SHA servida, manifest/artefactos y permisos de endpoint. Las pruebas financieras siguen sintéticas; toda transacción real requiere autorización y aceptación aparte.
7. Conservar logs, SHAs, hashes y resultados. Cerrar F-06 solo después de aceptación del propietario y de evidencia completa en ambos servicios.

### Rollback y stop conditions
- Ante discrepancia de SHA, health, permisos, migración o manifest: detener la secuencia, deshabilitar nuevos pasos y no reintentar operaciones financieras.
- Volver al artefacto previo compatible solo mediante el mecanismo versionado aprobado de cada servicio; comprobar versión y smoke no mutante en ambos lados antes de permitir nuevas escrituras.
- Si el fallo afecta esquema/datos, no ejecutar `down` automático, no restaurar backup sobre producción y no editar ledger. Mantener sistema sin nueva actividad y elevar al propietario para un plan específico de reparación/restauración con copia coordinada.
- Conservar idempotency keys y colas pendientes; no borrar/recrear operaciones para forzar consistencia.

Este runbook no es un procedimiento de recuperación probado; su primera ejecución restaurada debe seguir siendo aislada y aprobada como parte de F-05. La publicación F-06 queda bloqueada hasta completar los criterios y coordinar explícitamente ambos servicios.


## CI de la documentación y pruebas no mutantes — 2026-12-11

En la documentación HEAD `3c11f67ebdfcf4a38c21bccdfe07384fc1d6fbd4`, BattleCruiser Quality [run 48757742803](https://github.com/Robvg9/battlecruiser/actions/runs/48757742803) concluyó SUCCESS. Pasaron typechecks Edge, integrity/syntax, suites enfocadas, suite automatizada completa, deploy de Preview aislado, E2E de recuperación offline en navegador real y benchmark repetible 3x frío/3x tibio. Los pasos de deploy/lectura de producción y el A/B fueron OMITIDOS por ser un evento PR; no se ejecutó publicación LIVE. La ejecución confirma que el runbook/registro documental sigue acompañando un checkout que pasa Quality; no certifica preparación operacional de F-05/F-06.

## Revisión de referencias históricas J — 2026-12-11 10:53 UTC

Revisión read-only contra GitHub de las ocho PR de la lista J. Se consultó estado, head/base, archivos cambiados, blobs y runs del SHA exacto. Ninguna PR histórica se fusionó o cerró en esta revisión.

| PR | Estado actual y evidencia | Disposición verificable al corte |
|---|---|---|
| [#334](https://github.com/Robvg9/battlecruiser/pull/334) | OPEN, no draft, mergeable=false; HEAD `6eefe2df4a0d491794f9ec2e828ac20e128faa41`, base antigua `e4fac21dd4aa9f16d0ae0d775f4de1a49e5f2e8d`; última actualización 2026-12-06. | **Abierta / sin disposición final.** El PR contiene afirmaciones y mediciones de versiones previas; no se atribuye a `main` actual ni se acepta por sus CI históricos. Requiere comparación por requisito y resolución del conflicto antes de una eventual sustitución. |
| [#479](https://github.com/Robvg9/battlecruiser/pull/479) | OPEN, no draft, mergeable=false; HEAD `a5faf186cd5174c4ba0b5a23f01c00ec0af08b8e`, base `e4fac21dd4aa9f16d0ae0d775f4de1a49e5f2e8d`. M76 runtime blob en PR y `main`: `5ca20fec0addab39b73a38a88e223bf90b793bcd` (igual). Test de historial de operaciones también idéntico; test M76 tiene nueve nombres de caso coincidentes, pero blobs distintos; `app.js` y Service Worker divergen por la evolución de versiones. | **Cambio principal M76 incorporado en main; PR completa no idéntica al estado actual.** Quality y pruebas históricas de PR no certifican el release actual. Revisar las diferencias restantes antes de marcar la referencia totalmente sustituida o cerrar el PR. |
| [#481](https://github.com/Robvg9/battlecruiser/pull/481) | CLOSED/MERGED el 2026-12-06; título “integrate M76 batching with indexed PWA loader”. | **Resuelta por merge** en la línea histórica. |
| [#476](https://github.com/Robvg9/battlecruiser/pull/476) | OPEN/DRAFT, mergeable=true; HEAD `d6f36ecd0a0ca1199daaa21e31b8fc77153316d3`. Quality [47356864380](https://github.com/Robvg9/battlecruiser/actions/runs/47356864380) y Windows Smoke [47356858858](https://github.com/Robvg9/battlecruiser/actions/runs/47356858858) SUCCESS sobre ese SHA. | **Caracterización aprobada en QA, PR aún sin integrar.** Su test tiene blob distinto en #543; no se confunde con integración a main. |
| [#461](https://github.com/Robvg9/battlecruiser/pull/461) | OPEN, no draft, mergeable=false; HEAD `735bd73b9d1d8a0ab92e7030888b3b35f6f4a3d9`, base `d325f785170ec34c7a45ecbd5c510d2a71f53fd3`, 39 archivos. | **Abierta / parcialmente sustituida.** La delegación de conectividad converge con el trabajo ya fusionado en #496 y #514 y el watchdog central actual, pero #461 incluye además cambios de Jornada, precios y una lista amplia de tests; no se atribuye su comportamiento completo a main sin comparación individual. |
| [#496](https://github.com/Robvg9/battlecruiser/pull/496) | CLOSED/MERGED el 2026-12-08; título “consolidate legacy connectivity health checks”. | **Consolidación histórica resuelta por merge.** No acredita por sí sola eliminación de todos los owners observados en PR #476. |
| [#514](https://github.com/Robvg9/battlecruiser/pull/514) | CLOSED/MERGED el 2026-12-09; “Block C: consolidate connectivity and Jornada refresh (9.5.214)”. | **Consolidación histórica resuelta por merge.** Los cambios de #461 que no estén cubiertos siguen pendientes de disposición específica. |
| [#474](https://github.com/Robvg9/battlecruiser/pull/474) | OPEN/DRAFT, mergeable=true; HEAD `2e33639f05ee273484cf676ed2ebe233f2913cea`. Quality [47361504561](https://github.com/Robvg9/battlecruiser/actions/runs/47361504561) y Windows Smoke [47361504588](https://github.com/Robvg9/battlecruiser/actions/runs/47361504588) SUCCESS sobre ese SHA. | **Caracterización aprobada en QA, PR aún sin integrar.** La prueba aparece adaptada en #543 con blob diferente; el resultado exacto de #543 debe evaluarse por separado. |

BattleCruiser #543 incluye los paths adaptados de #474 y #476, además de contratos de nómina; en su HEAD `0cba68b5f0f17a2f5f5e7f7e3d55fbccc5632615` pasaron Quality [48749596207](https://github.com/Robvg9/battlecruiser/actions/runs/48749596207), PostgreSQL 17 [48749596286](https://github.com/Robvg9/battlecruiser/actions/runs/48749596286), Operator followup [48749596204](https://github.com/Robvg9/battlecruiser/actions/runs/48749596204) y Windows [48749596230](https://github.com/Robvg9/battlecruiser/actions/runs/48749596230). #543 sigue draft y sin merge: esta evidencia es QA en PR, no certificación de main/producción.

**Resultado de J al corte:** #481/#496/#514 están resueltas históricamente por merge; el runtime M76 principal de #479 está incorporado con divergencia documental/restante; #334/#461 continúan sin disposición completa; #474/#476 tienen caracterización aprobada y versión adaptada probada en #543, que aún no está integrada. J permanece **parcial**, sin declarar cerradas las referencias abiertas.

### Verificación adicional de #334 — subalcance del índice del loader

El prototipo de índice de scripts del loader sí está incorporado en `main`: los fragmentos delimitados desde `moduleScriptPath` hasta `findModuleScript` y el cuerpo de `findModuleScript` tienen contenido idéntico al HEAD de #334. `test/app-module-script-index.test.js` también tiene el mismo blob `aa19ea64952b9d20dce73581ec5a69dbd2a5a105` en main y en esa rama. La versión de app en main es 9.5.228; la versión en #334 es 9.5.189. Otros archivos/versiones de release, M68, SW y pruebas del PR divergen. Por tanto: **loader index incorporado y probado; PR #334 completo parcialmente sustituido, sigue abierto/no mergeable sin disposición final del resto**. No se afirma que las mediciones históricas de #334 correspondan al release actual.

## Repetición física Android QA — 2026-12-11 10:58 UTC

En el Samsung SM-A165M conectado por ADB TCP/IP se verificó de solo lectura que está instalada la app aislada `dev.robvg9.battlecruiser.fqa20261210`, versión `9.5.228-qa` / versionCode `9050228`, con el mismo identificador y versión de paquete documentados previamente para QA; la evidencia histórica enlaza el run [48655011606](https://github.com/Robvg9/battlecruiser/actions/runs/48655011606), pero no se recogió el hash de la APK instalada en esta repetición. El paquete no declara permiso `INTERNET`; tiene un runner AndroidJUnit propio. No se abrió ni modificó el paquete comercial `dev.robvg9.battlecruiser`.

- La primera corrida del runner informó 4/5: revocation/recreate falló porque la actividad quedó `STOPPED` cuando la bandeja de notificaciones estaba cubriendo la pantalla; los otros cuatro casos pasaron.
- Tras cerrar la bandeja y confirmar que la pantalla estaba despierta, el caso aislado `revocationPersistsWithoutDeletingPendingWork` pasó.
- Repetición completa posterior: **5/5 PASS**, `OK (5 tests)`, proceso de instrumentación completado. Incluyó persistencia de revocación sin borrar trabajo pendiente, arranque offline del shell, actualización sintética firmada con rollback offline, protección contra escape de rutas y validación/rechazo de metadata manipulada.
- No hubo reinstalación, no se introdujeron operaciones comerciales, pagos, nómina ni ajustes de inventario. El teléfono quedó en Home y se liberó al propietario.

Esto añade una repetición física instrumentada a la evidencia anterior de 4/4 del mismo APK/HEAD. Clasificación: **PASS FÍSICO QA de APK independiente**, no instalación/aceptación de la APK comercial ni PASS LIVE. El issue #293 debe conservar explícitamente su alcance comercial pendiente.

## Corte de estado read-only — 2026-12-11 11:11 UTC

Se actualizaron estado de proyectos, migraciones y advisors de Supabase, además del estado de los PR de misión. No se ejecutó SQL, se aplicaron migraciones ni se modificaron Auth, Storage, configuración, grants o datos.

| Proyecto | Estado y versión | Ledger | Versiones F ausentes |
|---|---|---|---|
| BattleCruiser | `ACTIVE_HEALTHY`, PostgreSQL 17.6.1.155 | 408 entradas; última `20261210173249 operator_followup` | `20261210104500`, `20261210105000`, `20261210194657` |
| CuevaCoin | `ACTIVE_HEALTHY`, PostgreSQL 17.11.0.003 | 76 entradas; última `20261209232222 bc533_employee_archive_bridge` | `20261210103500`, `20261210105500` |

Los advisors continúan devolviendo los mismos hallazgos registrados antes: BC — 291 SECURITY DEFINER accesibles a `authenticated`, protección de contraseñas filtradas desactivada y una advertencia RLS de init plan; CC — 12 SECURITY DEFINER accesibles a `authenticated`, protección desactivada, 29 advertencias RLS init-plan, 26 grupos de políticas permisivas múltiples y 2 grupos de índices duplicados. Los hallazgos necesitan revisión por función y permiso; no se revocaron grants ni se cambió Auth.

### Estado de candidatos al corte

Los siguientes permanecen **OPEN/DRAFT/unmerged**, con cabezas exactos y CI ya verificado salvo la Quality documental del propio corte que vuelve a correr sobre el commit que incorpora esta sección:

- BC [#536](https://github.com/Robvg9/battlecruiser/pull/536) `efd27f5bd6db14692e2bfc41caa4a761cd80cbfc`; CC [#75](https://github.com/Robvg9/CuevaCoin/pull/75) `5e08b24139f1e202c96fb34d3bd1ef49a85f0e7e`.
- BC [#543](https://github.com/Robvg9/battlecruiser/pull/543) `0cba68b5f0f17a2f5f5e7f7e3d55fbccc5632615`, Quality [48749596207](https://github.com/Robvg9/battlecruiser/actions/runs/48749596207), PostgreSQL [48749596286](https://github.com/Robvg9/battlecruiser/actions/runs/48749596286), Operator followup [48749596204](https://github.com/Robvg9/battlecruiser/actions/runs/48749596204), Windows [48749596230](https://github.com/Robvg9/battlecruiser/actions/runs/48749596230): SUCCESS.
- BC [#544](https://github.com/Robvg9/battlecruiser/pull/544) `6ea4fa42a556faa22ed5df263c166147a2f6e27a`; CC [#77](https://github.com/Robvg9/CuevaCoin/pull/77) `685ea9d78c8c4cab3b896d40e4abcbf05a2dca2a`; CC [#78](https://github.com/Robvg9/CuevaCoin/pull/78) `8073166cc0fa1f59cf953630b5955d72d9d7ec6d`.
- La Quality del corte documental anterior [48770118726](https://github.com/Robvg9/battlecruiser/actions/runs/48770118726) pasó sobre el SHA exacto `3c0524a2745df1dce48671638f1f6e4cdc90fc2f`; la presente adición documental requiere CI en su nuevo SHA.

Ninguno de estos estados convierte los PR en producción. F-05 permanece PARCIAL; F-06, G LIVE, H aceptación física de los controles de inventario de #293, y la certificación comercial del APK continúan pendientes.


### Nota de integridad del artefacto Android probado

La inspección en el Samsung confirma package `dev.robvg9.battlecruiser.fqa20261210`, versionName `9.5.228-qa` y versionCode `9050228`; el paquete no declara permiso `INTERNET`. **No se obtuvo el SHA-256 del APK instalado.** El registro anterior del run 48655011606 describe cuatro pruebas físicas, mientras que el runner instalado durante esta repetición ejecutó cinco. Por ello, el resultado 5/5 acredita el paquete/version instalados en el Samsung, pero no se afirma que los bytes sean idénticos al artefacto de ese run ni se ata el resultado a un SHA de fuente. La prueba sigue clasificada PASS FÍSICO QA con esa limitación.


## Corte autónomo F–L — 2026-12-11 2026-12-11 15:19:40 UTC

Este corte agrega evidencia de ejecución y separa candidatos, QA, validación física comercial y producción. Los estados siguientes no sustituyen la aceptación del propietario.

### F — seguridad de transiciones y recuperación

- BattleCruiser [#536](https://github.com/Robvg9/battlecruiser/pull/536), HEAD `5d2c4b1fe509c4e6c4bca1f01f4ded11fefba977`: Quality [48796241177](https://github.com/Robvg9/battlecruiser/actions/runs/48796241177), Windows [48796241257](https://github.com/Robvg9/battlecruiser/actions/runs/48796241257), PostgreSQL 17 [48796241251](https://github.com/Robvg9/battlecruiser/actions/runs/48796241251): SUCCESS.
- CuevaCoin [#75](https://github.com/Robvg9/CuevaCoin/pull/75), HEAD `bdb6e345e65dace086490d59c82fc15e3474a743`: E2E autenticado [48792451298](https://github.com/Robvg9/CuevaCoin/actions/runs/48792451298) y contrato de UI [48792451598](https://github.com/Robvg9/CuevaCoin/actions/runs/48792451598): SUCCESS.
- **F sigue abierto.** F-05 permanece parcial porque faltan una restauración integral aislada, verificación de configuración/secrets en el entorno restaurado y redundancia física permanente bajo custodia independiente. F-06 no se ejecutó. Los ledgers actuales siguen en BC 408 entradas, última `20261210173249`, y CC 76, última `20261209232222`; las migraciones candidatas F no se aplicaron.
- **Acción del propietario:** seguir el runbook F-05/F-06 de las líneas anteriores de este documento: autorizar custodia de la clave fuera del chat, restaurar ambos proyectos en destinos aislados, comprobar hashes/esquema/Storage/Auth/RLS, validar secretos sin imprimirlos, conservar copia física independiente, resolver los 257 mapeos de procedencia aún sin resolver registrados en #527 y acordar una ventana solo después de esos checks.

### G — nómina y recibos

- La comprobación dual sintética registró nómina `9,113.50`, retiro `5,960.00` y saldo `3,153.50`; no generó pago real. El recibo durable de CuevaCoin y el contrato de PostgreSQL del candidato pasan; el inicio de BattleCruiser sigue usando un stub de fixture, por lo que esto no certifica el primer ciclo de salario.
- **G no está cerrado.** Falta un ciclo real aceptado por el propietario y la persona beneficiaria, con recibo de servidor de ambos lados e idempotencia verificada.
- **Acción del propietario:** antes del próximo ciclo, conciliar destinatario e importe; cuando autorice el pago, confirmar el recibo generado por BattleCruiser, verificar en CuevaCoin el recibo HMAC y la referencia de nómina, comprobar que reintentar la misma clave no duplica el pago, y aceptar el resultado con la beneficiaria.

### H e I — regresiones, UX y Android comercial

- BattleCruiser #543, HEAD `7b6eced2ee1f6d2b4dd4605be660f7f180a630ce`: Quality [48790773888](https://github.com/Robvg9/battlecruiser/actions/runs/48790773888), PostgreSQL 17 [48790773786](https://github.com/Robvg9/battlecruiser/actions/runs/48790773786), Operator [48790773734](https://github.com/Robvg9/battlecruiser/actions/runs/48790773734) y Windows [48790773706](https://github.com/Robvg9/battlecruiser/actions/runs/48790773706): SUCCESS.
- En #545, Quality [48809600003](https://github.com/Robvg9/battlecruiser/actions/runs/48809600003) pasó la suite completa, E2E offline en Preview aislado y benchmark 3x frío/3x tibio; Windows [48809600006](https://github.com/Robvg9/battlecruiser/actions/runs/48809600006), PostgreSQL 17 [48809599980](https://github.com/Robvg9/battlecruiser/actions/runs/48809599980), UI [48809599991](https://github.com/Robvg9/battlecruiser/actions/runs/48809599991), modal [48809600147](https://github.com/Robvg9/battlecruiser/actions/runs/48809600147) y catálogo [48809601055](https://github.com/Robvg9/battlecruiser/actions/runs/48809601055) pasaron sobre HEAD `7999467171cf3bd639da64e26e9bbd8d9fe90319`. La comprobación de procedencia de producción y A/B de Phase 3 fueron OMITIDAS; el PR quedó listo para revisión, no fusionado.
- La versión LIVE verificada continúa siendo `9.5.228` sobre SHA `893499ac38e4dc34e0c1aa90339a8f983c1a73f8`. La instalación comercial Samsung que se había leído era `9.5.220`; el APK aislado `dev.robvg9.battlecruiser.fqa20261210` `9.5.228-qa` obtuvo 5/5 QA instrumental. No se usó ni alteró el dispositivo durante este corte.
- **H/I siguen parcialmente abiertos** por falta de aceptación Android del paquete comercial y de los controles visuales de #293.
- **Acción del propietario:** actualizar el Samsung solo desde el artefacto oficial verificado `9.5.228`, confirmar que el package es `dev.robvg9.battlecruiser` (sin sufijo QA), abrir Inventario y Bajas, probar búsqueda/teclado/foco del picker compartido, cerrar sin guardar ni crear una Baja/transferencia y adjuntar versión + capturas al #293.

### J — estabilidad de main y referencias históricas

- BattleCruiser [#545](https://github.com/Robvg9/battlecruiser/pull/545) está OPEN y listo para revisión en HEAD `7999467171cf3bd639da64e26e9bbd8d9fe90319`; los seis checks del SHA pasaron. El candidato retarda el indicador de sincronización hasta confirmar cola pendiente, conserva el permiso de dueño frente a fallos transitorios y acota el timeout de red a lecturas permitidas. No contiene cambios de BD, pagos, datos comerciales ni despliegue LIVE.
- La disposición de las demás referencias J permanece como en las tablas anteriores: #334/#461 todavía tienen partes sin disposición completa; #479 está parcialmente sustituida; las demás caracterizaciones verdes no equivalen a merge en main.
- **J de implementación está listo para review; el bloque histórico J permanece parcial** hasta resolver las diferencias abiertas, sin fusionar ni desplegar automáticamente.

### K — exposición SQL, versiones y plan de Auth

- Lectura actual de los ledgers: BC 408 / última `20261210173249`; CC 76 / última `20261209232222`. Ninguna migración fue aplicada.
- Los avisos de seguridad Supabase muestran BC: 291 funciones SECURITY DEFINER ejecutables por authenticated y protección contra contraseñas filtradas desactivada; CC: 12 funciones y la misma protección desactivada. Son avisos agregados para revisión por RPC; no justifican revocar grants en masa sin revisar cada función.
- BC [#544](https://github.com/Robvg9/battlecruiser/pull/544) mantiene Wrangler/lockfile de desarrollo sin cambio runtime, con Quality [48738231625](https://github.com/Robvg9/battlecruiser/actions/runs/48738231625) y Windows [48738231378](https://github.com/Robvg9/battlecruiser/actions/runs/48738231378) SUCCESS. CC [#77](https://github.com/Robvg9/CuevaCoin/pull/77) mantiene en borrador la validación del índice duplicado, con E2E [48735924237](https://github.com/Robvg9/CuevaCoin/actions/runs/48735924237) y UI [48735924257](https://github.com/Robvg9/CuevaCoin/actions/runs/48735924257) SUCCESS. No hubo DDL en LIVE.
- **K permanece parcial.**
- **Acción del propietario:** decidir explícitamente si asume el plan Supabase Pro+ para habilitar leaked-password protection; si no, registrar la excepción aceptada. Revisar funciones SECURITY DEFINER sensibles individualmente con su caller/grants y criterios de Auth/RLS. No aplicar migraciones con procedencia dudosa.

### L — estado documental

Este agregado sube la evidencia documental para la auditoría G–L; la cobertura de categorías registrada sigue siendo 21/25 (84%) y no mide readiness LIVE. La nueva versión del documento aún necesita su propio CI y revisión en #542. No se modificaron datos comerciales, migraciones, grants ni configuración de producción.
