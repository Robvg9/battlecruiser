# Bloque F — inventario y revisión de riesgo (2026-12-10 UTC)

## Baseline LIVE (solo lectura)
Repositorios BC 91575991afbc6f5c1931a6b2af6b1f58b4b9ab44 y CC 9770fc611d9045c62f3c3073bd69c31b1a6fd1b1. Inventario de pg_proc, pg_namespace, ACL y pg_get_functiondef: 281 BC y 12 CC SECURITY DEFINER en public ejecutables por authenticated; 0 por anon, 0 sin search_path explícito. Las advertencias son superficie de revisión, no vulnerabilidades automáticas.

Clasificación heurística por nombre, de prioridad descendente: identidad/acceso (BC 85, CC 7), financiera (BC 12, CC 2), operación (BC 139, CC 2), otras (BC 45, CC 1). Las categorías son aproximadas: algunos nombres admin/sesión también pertenecen a finanzas/operación. Todos los candidatos BC de identidad/finanzas contienen una referencia a guardas conocidas o identidad Auth en su definición, sin que eso demuestre cobertura por objeto.

Se inspeccionaron definiciones completas de asignar_sesion_operativa, asignar_usuario_operativo, revocar_usuario_operativo, editar_entrega_caja, registrar_conteo_entrega_caja, revisar_entrega_caja, listar_entregas_caja, obtener_entrega_caja y listar_movimientos_caja: todos llaman _validar_usuario_operacion con permisos de sección/acción. No se revocan indiscriminadamente. Queda validar alcance por almacén/objeto y permisos efectivos en pruebas negativas.

F-02: confirmaciones BC archive/restore, accesibles a sesión administrativa, corregidas en candidato.
F-03/F-04: BC password-recovery-admin usaba service_role tras getUser, sin verificación del fence de sesión; candidato reutiliza guardia con JWT del llamante. BC crear-usuario-sin-email ya comprueba permiso mediante cliente JWT. Bootstrap y login tienen flujos distintos. La función LIVE-only bc-step13-emptyfolder-cleanup v4 devuelve 410 y no ejecuta limpieza.
CC: transferencia y FORTUNA usan RPC con JWT. Resolver cuentas, push, foto, correo y alta Google usan service_role tras verificar perfil; candidato CC #76 añade guardia de sesión. CC crear-trabajador v4 comprobaba es_admin sin estado; se recuperó fuente LIVE y se exige activo. CC abandonar-cuenta-google-sin-perfil v3 no comprobaba error de lectura del perfil; candidato falla cerrado. No se han ejecutado estas funciones contra usuarios reales.
F-05: organización Supabase FREE confirmada por get_organization. Advisor de CC indica leaked password protection disabled; la opción nativa requiere Pro+. Referencia https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection. No cambiar suscripción ni aceptar riesgo por el propietario. Verificar política de contraseña, MFA y límites de intentos; riesgo residual de contraseñas filtradas permanece.

## Cierre
No afirmar certificación exhaustiva ni cerrar #533 hasta aprobar los commits exactos, prueba aislada de dos proyectos con sesión revocada, autorización negativa en Edge, configuración segura del secreto, despliegue coordinado, verificación LIVE sin modificar datos comerciales y evidencia de recuperación. No confundir PASS de CI de un commit anterior con PASS del candidato final.
