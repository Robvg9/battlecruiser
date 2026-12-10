# Registro maestro de ejecución F–L

**Corte inicial:** 2026-12-10 UTC  
**Orden obligatorio:** F → G → H → I → J → K → L  
**Estado global:** F pendiente de cutover coordinado y verificación LIVE; G–L sin iniciar formalmente. No hay certificación global.

Este registro es un punto de recuperación vivo. Actualizarlo después de cada avance relevante, registrando SHA, pruebas, publicación, evidencia LIVE y dependencias. Un check aislado, una fusión o un comentario previo no certifican una versión posterior ni prueban LIVE.

## Reglas de evidencia

- **PASS aislado** significa probado en QA con los límites indicados; no significa desplegado.
- **LIVE** solo se marca con verificación directa del servicio y SHA/configuración observados.
- No usar datos comerciales reales para QA, no alterar jornadas cerradas, cuentas, saldos ni nóminas, y no generar costes.
- No aplicar migraciones históricas. No desplegar una sola mitad del protocolo BC↔CC.
- No incluir valores de secretos en este registro, GitHub, comandos, argumentos o logs.
- El estado de controles posteriores a F es «sin iniciar» hasta certificar F.

## Estado de los candidatos y evidencia inicial

| Componente | Estado observado | SHA | Evidencia |
|---|---|---|---|
| BattleCruiser #536 | Abierto, draft, no fusionado | `ce97ac16d0b240511f5dc71a77aaa3c6391499b0` | [PR #536](https://github.com/Robvg9/battlecruiser/pull/536) |
| CuevaCoin #75 | Abierto, draft, no fusionado | `67583c1a74c6813b149f6b15c9bcef9fa868bdba` | [PR #75](https://github.com/Robvg9/CuevaCoin/pull/75) |
| Integración dual | PASS en dos PostgreSQL y dos PostgREST desechables; adaptador Auth /user verificado por JWT, no stack GoTrue/Storage/Realtime/dispositivo completo | Los dos SHA candidatos exactos, según el acta | [Run 48532304982](https://github.com/Robvg9/battlecruiser/actions/runs/48532304982/job/149102546217) |
| BattleCruiser | Quality, PostgreSQL 17 y Windows smoke/regresión reportados como SUCCESS para los candidatos | #536: `ce97ac16d0b240511f5dc71a77aaa3c6391499b0` | [Quality](https://github.com/Robvg9/battlecruiser/actions/runs/48532315340), [PostgreSQL 17](https://github.com/Robvg9/battlecruiser/actions/runs/48532315359), [Windows](https://github.com/Robvg9/battlecruiser/actions/runs/48532315227) |
| CuevaCoin | Auth/Edge E2E y UI integration SUCCESS observados; revalidar checks completos antes del cutover | #75: `67583c1a74c6813b149f6b15c9bcef9fa868bdba` | [Auth E2E](https://github.com/Robvg9/CuevaCoin/actions/runs/48529810565), [UI integration](https://github.com/Robvg9/CuevaCoin/actions/runs/48529810544) |
| Producción / secreto | Solo lectura: sin cambios LIVE; BC sync=0, las dos migraciones candidatas ausentes; CC archive links=3 y archive_id no nulo=0; secreto Edge BC_ARCHIVE_RECEIPT_KEY ausente | Sin SHA LIVE nuevo | Verificación CLI remota con consultas de solo lectura a papxnkkjtkxsitcsvcme y zqgmjwfvluboiporytcq |
| Recuperación del entorno | PASS: D:\Databank\node\npx.cmd ejecuta Supabase CLI 3.2.0; autenticación CLI verificada; lista exactamente BC papxnkkjtkxsitcsvcme y CC zqgmjwfvluboiporytcq, ambos ACTIVE_HEALTHY en org slytrsaxmsqmqwakkhfl | N/A | projects list --output json; PostgreSQL 17.6.1.155 / 17.11.0.003. El aviso de proyecto no enlazado no impide consultas con --remote |

## Controles técnicos

| ID | Requisito | Estado al corte | Evidencia / SHA / PR | Pruebas y LIVE | Riesgo residual o dependencia |
|---|---|---|---|---|---|
| F-01 | Fence persistente contra replay de UUIDs antiguos; idempotencia y ciclos archivado/restauración sin cambiar saldo ni historial | PASS aislado; esquema LIVE sin migrar | #75, SHA 67583c1a74c6813b149f6b15c9bcef9fa868bdba; prueba dual exacta | Run 48532304982 PASS; LIVE previo intacto: BC sync=0, CC links=3/archivados=0; cuatro migraciones candidatas ausentes | Falta cutover coordinado y readback LIVE tras aplicar |
| F-02 | Recibos HMAC-SHA256 vinculados a acción y UUIDs; credencial dedicada compartida provisionada de forma segura | PASS aislado; secreto no provisionado | #536 `ce97ac16d0b240511f5dc71a77aaa3c6391499b0`; #75 `67583c1a74c6813b149f6b15c9bcef9fa868bdba` | Contrato y puente PASS en integración dual; sin LIVE | Provisionar 32 bytes por canales seguros en BC private singleton y secreto Edge CC; comprobar coincidencia sin revelar; documentar recuperación |
| F-03 | Archivado, restauración inactiva, reactivación explícita, fencing de sesiones y reintentos tras fallos | PASS aislado parcial | Mismos SHA de #536/#75 | Casos de estado/reintento/sesiones PASS en run 48532304982 | GoTrue, Storage API, Realtime, APIs reales, caché offline y Android físico pendientes; caché desconectada no puede borrarse remotamente |
| F-04 | Revisar RPC/SECURITY DEFINER/Edge privilegiadas y cubrir nómina/identidad con autorización verificable | CRÍTICO ABIERTO: las RPC LIVE finish_credit/finish_withdrawal aceptan UUID CC sin prueba independiente | SQL read-only en LIVE BC: ambas SECURITY DEFINER, EXECUTE para authenticated; solo comprueban admin, estado y que el UUID no sea NULL. Mapping excluye self y valida dependienta activa; search_path explícito | Auditoría anterior por riesgo; brecha financiera confirmada el 2026-12-10 en papxnkkjtkxsitcsvcme | Bloquea cierre F: exigir recibo de servidor CC vinculado a operación, usuario, tipo, cantidad, idempotency key y UUID transacción; integrar y probar en ambos candidatos sin transacciones LIVE |
| F-05 | Confirmar plan y límites Supabase; documentar leaked-password, backups, auth, compensaciones y riesgos | DOCUMENTADO; aceptación de riesgos residuales pendiente | Organización slytrsaxmsqmqwakkhfl confirmada como Free por Supabase MCP | CLI backups list: BC backups=[]/PITR=false; CC backups=[]/PITR=false. Docs: Free no incluye backups automáticos ni leaked-password protection (Pro+); [backups](https://supabase.com/docs/guides/platform/backups), [password security](https://supabase.com/docs/guides/auth/password-security) | Sin copias administradas disponibles; requieren exportación lógica cifrada y restauración aislada. No subir de plan ni presumir aceptación de la protección ausente |
| F-06 | Certificar/cerrar #533 tras provisión, recuperación, cutover emparejado y LIVE | ABIERTO; candidatos y checks revalidados | #533; #536 SHA ce97ac16d0b240511f5dc71a77aaa3c6391499b0; #75 SHA 67583c1a74c6813b149f6b15c9bcef9fa868bdba | Todos los checks reportados para esos SHA están SUCCESS; sin migraciones, despliegues ni cambios de secretos en esta ejecución | Recuperación/cutover pendiente; ambos PR son draft. #536 activa deploy PWA por test/**; CC deploy requiere workflow_dispatch y Edge CLI separada |
| G-01 | Prueba salarial aislada con funciones reales, identidades, importes de referencia, permisos e historial | SIN INICIAR | Issue #535; sin SHA certificado para este control | No ejecutar transacciones reales | Entorno aislado accesible |
| G-02 | Fallos de comunicación antes/después de confirmación, reintentos e idempotencia sin duplicados | SIN INICIAR | Issue #535 | Sin prueba atribuible a un SHA actual | Depende de F y QA aislado |
| G-03 | Conciliar huérfanos, duplicados, discrepancias, claves y confirmaciones incompletas | SIN INICIAR | Issue #535 | La conciliación histórica anterior no sustituye esta prueba | Depende de F y fixture aislado |
| G-04 | Activar política económica tras jornada real cerrada, saldo certificado y autorización | SIN INICIAR | Issues #497/#535 | No cambiar jornadas | Depende de hechos comerciales auténticos y autorización |
| G-05 | Certificar primer ciclo real con nueva política y conciliar BC↔CC | SIN INICIAR | Issue #535 | No simular ciclo comercial | Depende de ciclo auténtico y autorización |
| H-01 | Contrastar main y ejecutar pruebas existentes de regresión | SIN INICIAR | Issue #293; PRs #294–#296 | Sin verificación en este turno | Inicia tras cierre F |
| H-02 | PostgreSQL aislado: mínimos, transferencias, variantes, bajas, idempotencia, existencias y concurrencia | SIN INICIAR | PRs #294/#295/#296 | Sin verificación en este turno | QA aislado |
| H-03 | Android físico: selectores de bajas, teclado, scroll y selección táctil | SIN INICIAR | Issue #293 | Sin dispositivo comprobado | Requiere dispositivo físico |
| H-04 | Cerrar #293 solo si no quedan regresiones | SIN INICIAR | Issue #293 | Sin prueba actual | Depende de H-01–H-03 |
| I-01 | Verificar versión instalada y correspondencia APK/OTA/PWA | SIN INICIAR | PR #513 y manifiestos | Sin dispositivo ni LIVE nuevo | Requiere acceso a dispositivo/Cloudflare |
| I-02 | Probar pendientes y comprobantes WhatsApp online/offline sin comunicaciones innecesarias | SIN INICIAR | PR #521 | Sin prueba actual | QA aislado |
| I-03 | Flujo Android/backend aislado: cola, reinicio, reconexión, sync y confirmación | SIN INICIAR | PRs #513/#521 | Sin prueba actual | Requiere dispositivo y backend QA |
| I-04 | Revocación al reconectar; caché no restaura permisos ni operaciones no autorizadas | SIN INICIAR | Coordina F-03 | Sin prueba física | Dependencia de dispositivo; no prometer borrado remoto offline |
| I-05 | Resolver #460 con pulsaciones reales y actualización firmada | SIN INICIAR | Issue #460; PRs #513/#521 | Sin prueba táctil ni versión LIVE | Requiere dispositivo |
| J-01 | Revisar y cerrar PR sustituidos #334/#479 por #481 tras recuperar código útil | SIN INICIAR | PRs #334/#479/#481 | Sin diff auditado | Recuperar solo código todavía necesario |
| J-02 | Conciliar pruebas de conectividad de #476/#461/#496/#514 | SIN INICIAR | PRs indicados | Sin diff auditado | No duplicar correcciones |
| J-03 | Recuperar cobertura útil de #474 sin fusionar rama antigua completa | SIN INICIAR | PR #474 | Sin diff auditado | Revisión de cobertura |
| J-04 | Resolver #460 con evidencia del bloque I | SIN INICIAR | Issue #460 | Sin evidencia del dispositivo | No reabrir si ya está correctamente cerrada |
| J-05 | Auditar ledger de migraciones; recuperar procedencia; no replay histórico | SIN INICIAR | PR #527; issue #535 | Cifras previas no revalidadas | Baseline LIVE requiere decisión expresa si aún pendiente |
| J-06 | Consolidar documentación y cerrar expedientes solo con evidencia | SIN INICIAR | Repositorio BC | Sin auditoría | Mantener trazabilidad |
| K-01 | Actualizar mapa real de módulos, servicios e integraciones | SIN INICIAR | Repositorio BC | Sin revisión de arquitectura | Basarse en main vigente |
| K-02 | Identificar redundancias y demostrar que pueden retirarse | SIN INICIAR | Repositorio BC | Sin análisis | No eliminar sin prueba |
| K-03 | Revisar listeners, observers, timers, CSS, dependencias, recursos y arranque | SIN INICIAR | Repositorio BC | Sin mediciones | Alcance acotado |
| K-04 | Elegir piloto reversible de modernización acotada | SIN INICIAR | Repositorio BC | Sin piloto | No reescritura general |
| K-05 | Comparar arranque, memoria, respuesta, módulos, estabilidad, Android y offline | SIN INICIAR | Repositorio BC | Sin benchmark actual | Incorporar solo si mejora |
| K-06 | Cerrar auditoría #467 aprovechando optimizaciones existentes | SIN INICIAR | Issue #467; PR #481 | Sin verificación actual | Depende de K-01–K-05 |
| L-01 | Ejecutar matriz final funcional, seguridad, integración y regresión | SIN INICIAR | SHA final por determinar | Sin matriz final | Solo con candidatos finales |
| L-02 | Verificar conexiones BC, CC, Supabase, Cloudflare, GitHub, Android y OTA | SIN INICIAR | Infraestructura final | Sin verificación integral | Requiere accesos y dispositivo |
| L-03 | Verificar backups y restaurar copia en entorno aislado | SIN INICIAR | Proyectos Supabase por confirmar | Sin restore de prueba | No restaurar sobre producción; no generar coste |
| L-04 | Conciliar main, commit publicado, APK, OTA, PWA, Edge, migraciones y esquemas | SIN INICIAR | SHA/artefactos finales | Sin evidencia LIVE integral | Firmas y procedencia pendientes |
| L-05 | Entregar guía de operación, mantenimiento, recuperación y seguridad | SIN INICIAR | Documentación BC | Este registro es solo el checkpoint inicial | Completar luego de L-01–L-04 |
| L-06 | Revisar PR/issues y cerrar solo lo satisfecho; conservar #535 por pendientes | SIN INICIAR | Issues #533/#535 y expedientes | Sin cierre certificado | Solicitar aceptación global al final |

## Aceptación global del propietario

**Estado:** PENDIENTE. No solicitar aceptación mientras quede algún control obligatorio sin comprobar. El propietario debe aceptar explícitamente solo las excepciones que requieran decisión comercial o riesgo residual; no se presume aceptación de plan FREE ni de protección de contraseñas filtradas desactivada.

## Punto de reanudación

1. Preflight completado en RobVG: Supabase CLI 3.2.0 vía npx.cmd, autenticación verificada y listado exacto de los dos proyectos objetivo; no autenticarse ni actuar sobre otros proyectos.
2. Revalidar checks: #536 y #75 están OPEN/DRAFT sobre los SHA registrados y todos sus checks observados están SUCCESS. LIVE permanece sin migrar: BC sync=0, CC archive links=3/0 archive_id, cuatro migraciones nuevas ausentes y secreto CC ausente. La organización es Free; backups físicos=[] y PITR=false en ambos.
3. Antes de provisionar, completar evidencia de recuperación y plan/capacidades Supabase. Después generar 32 bytes en canal local restringido, configurar CC Edge secret y BC private singleton sin imprimir valor, comparar de forma segura y verificar solo presencia/fingerprint.
4. Revisar y ensayar restauración/rollback compatible con el plan disponible, verificando que no reproduzca migraciones históricas; confirmar coordinación de deploy PWA BC, workflow manual CC y deploy separado de Edge.
5. Publicar emparejado solo cuando checks, secreto, recuperación y coordinación estén probados; verificar funciones, migraciones y UI LIVE de ambos proyectos.
6. Actualizar F-01–F-06 con evidencia posterior al cutover. No cerrar F ni marcar G formalmente iniciado mientras queden requisitos F sin comprobar.

## Historial de actualizaciones

- 2026-12-10: checkpoint creado desde misión adjunta y estado de PRs, Actions e incidencias consultados. No se cambiaron aplicaciones, bases LIVE, secretos ni datos comerciales. Supabase MCP devolvió Unknown tool; Desktop Commander primero agotó tiempo de espera y luego respondió. En RobVG, `Get-Command`/`where.exe` no encontraron Supabase CLI en PATH ni ubicaciones comunes; la consulta npm global se quedó esperando y fue terminada sin salida. Aún no se verificó si hay un CLI fuera de PATH en otras ubicaciones. Reabrir el preflight al recuperar la CLI/conector.


- 2026-12-10: preflight recuperado en RobVG mediante D:\Databank\node\npx.cmd y Supabase CLI 3.2.0; autenticación CLI verificada, solo los dos proyectos objetivo listados ACTIVE_HEALTHY en la organización indicada. PR #536 y #75 siguen abiertos/draft en los SHA exactos; todos los checks observados están SUCCESS. Lecturas remotas read-only: BC archive sync=0 y ambas migraciones candidatas ausentes; CC archive links=3, sin archive_id, y ambas migraciones candidatas ausentes; BC_ARCHIVE_RECEIPT_KEY ausente. No se aplicaron migraciones, no se cambiaron secretos ni se alteraron datos comerciales. Riesgo de despliegue: merge de #536 activa deploy-pwa.yml por cambios test/**; CuevaCoin requiere workflow_dispatch y deploy Edge separado. F sigue abierto hasta recuperar/ensayar rollback y verificar plan, secreto, cutover y LIVE.

- 2026-12-10: F-05 revalidado con Supabase MCP: organización slytrsaxmsqmqwakkhfl plan=free; CLI 3.2.0 backups list --remote confirmó en ambos proyectos backups=[] y pitr_enabled=false. La documentación oficial actual confirma que Free no incluye copias automáticas ni leaked-password protection (disponible Pro+). No se cambió de plan ni se alteraron Auth, datos o secretos. Riesgo residual: preparar exportación lógica cifrada y restauración aislada; no presumir aceptación del propietario.

- 2026-12-10: lectura SQL LIVE de bc7_payroll_finish_credit y bc7_payroll_finish_withdrawal confirmó que cualquier administrador con permiso de ejecución puede aportar un UUID CC no nulo; no hay verificación de prueba de pago en esas RPC. Confirmado también que bc7_payroll_set_mapping valida dependienta activa, no auto-vínculo y unicidad básica. Brecha clasificada CRÍTICA y no cerrada; no se modificaron datos. Se revisa recibo criptográfico independiente antes de cerrar F.