# Operaciones 9.5.227 — seguimiento de revisión del propietario

Candidato funcional probado: 5902c9746ac18a3d1677afc45f1f7aa5a55f9799, PR #540.
SQL aislado: https://github.com/Robvg9/battlecruiser/actions/runs/48604613041 (FOLLOWUP_SQL_PASS).
Regresión Windows: 48604613121; modales: 48604613211; almacenes: 48604613272; UI: 48604613242; Jornada PG17: 48604613117; suite integral en 48604613051 aprobada, restantes controles de navegador/benchmark pendientes al registrar este documento.

Supabase BattleCruiser papxnkkjtkxsitcsvcme: apply_migration éxito explícito, version 20261210173249, nombre operator_followup. El archivo generado por CLI 20261210171801 se renombra al registro LIVE sin cambiar bytes SQL. No se ejecutó historial antiguo. Cinco RPC con search_path explícito, authenticated EXECUTE y anon denegado. Tabla privada con RLS y sin SELECT directo para authenticated ni anon. Catálogo nuevo vacío, sin inventar formatos para productos existentes. Lectura LIVE en transacción READ ONLY, rol authenticated con permisos de administrador: 4 jornadas con datos, 23 días con efectivo aprobado, 70 productos, 0 archivados y 0 ganancias limpias con evidencia. No se cambió ningún registro comercial.

La vista diaria no imputa ventas, bajas ni ganancias a partir del efectivo. El ranking de ganancia bruta es estimado; el beneficio neto por producto no se puede certificar sin asignar gastos comunes. No se eliminan productos ni lotes históricos al archivar. No se cambian las restricciones existentes de existencias o jornadas abiertas. Pendiente publicación PWA y prueba física del propietario; no cerrar #533/#535 ni el bloque F con este PR.
