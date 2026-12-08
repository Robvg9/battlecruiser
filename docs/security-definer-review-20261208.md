# Revisión de funciones privilegiadas · 2026-12-08

Consulta LIVE de solo lectura sobre `pg_proc` y ACL de funciones `SECURITY DEFINER` del esquema public ejecutables por authenticated. No revocar masivamente: pueden ser RPC funcionales que deben ejecutar con su autorización explícita. La clasificación por coincidencias de texto orienta una auditoría; no demuestra ausencia de vulnerabilidades ni certifica RBAC.

| Primera señal observada | Funciones |
|---|---:|
| Referencia a auth.uid | 188 |
| Helper de permisos tiene_permiso | 37 |
| Helper de administrador | 10 |
| Delegación a _validar_usuario_operacion (segunda pasada) | 32 |
| Revisar delegación/lectura directa | 6 |
| Total | 273 |

Se inspeccionó el código LIVE de `_validar_usuario_operacion`: requiere sesión y `tiene_permiso`, con compatibilidad explícita de secciones legacy. Las seis restantes: `bc7_payroll_registrar_gasto_jornada`, `bc_obtener_configuracion_turnos`, `bc_recibir_entrega_inventario_y_crear_sucesor`, sobrecarga legacy `editar_almacen(uuid,uuid,text)`, `obtener_conversion_presentacion`, sobrecarga `registrar_venta(uuid,text,jsonb,text,numeric,text)`. Ninguna tiene EXECUTE para anon según la consulta. Verificar alcance de cada RPC, incluidos usuarios inactivos, autorización sobre objetos y las llamadas delegadas; los dos accesos directos de lectura requieren decidir qué roles deben consultar esos datos. Inspección de código no sustituye pruebas negativas. Conservar 52 INFO de RLS sin políticas solo cuando ACL y uso interno lo justifiquen. Revisar protección de contraseñas filtradas desde configuración Auth del proyecto.

Riesgos específicos de nómina detectados al leer definiciones LIVE: (1) el abono preparado puede recuperar un vínculo diferente al reintentar, especialmente después de volver a LISTO_PARA_PAGO; el candidato económico añade una comprobación bajo bloqueo de fila y pruebas de cambio/desactivación/restauración del vínculo, preservando destinatario y clave. (2) `bc7_payroll_registrar_gasto_jornada` vuelve a escribir los metadatos del retiro al repetir el registro; debe conservar la vinculación y el estado previamente fijados. No realizar operaciones reales durante la validación.

Los inventarios locales de metadatos y revisión se guardaron en `qa-security-definer-metadata.json` y `qa-security-definer-delegates.json` del worktree económico, fuera del commit. No se incluyen datos de usuarios, contraseñas ni credenciales.
