# Operaciones 9.5.226 — registro de despliegue

Candidato funcional `e285e0e4cd3d9824390bf8a6e01916dea133dc71`: ocho ejecuciones aprobadas, incluyendo Quality [48589754411](https://github.com/Robvg9/battlecruiser/actions/runs/48589754411), PostgreSQL [48589737837](https://github.com/Robvg9/battlecruiser/actions/runs/48589737837), Step 7 [48589754568](https://github.com/Robvg9/battlecruiser/actions/runs/48589754568), Smoke [48589754590](https://github.com/Robvg9/battlecruiser/actions/runs/48589754590), modales [48589754437](https://github.com/Robvg9/battlecruiser/actions/runs/48589754437).

## Supabase BattleCruiser (papxnkkjtkxsitcsvcme)

Aplicadas el 10 de diciembre de 2026, mediante la operación oficial apply_migration (éxito explícito en las cuatro). Solo cambios aditivos de esquema y configuración nueva; no se reejecutó el historial antiguo. Los archivos se renombran a los identificadores asignados por el registro LIVE, sin cambiar su contenido SQL probado.

| Nombre | Identificador CLI candidato | Identificador LIVE |
|---|---|---|
| operator_extend_jornada | 20261210154558 | 20261210162227 |
| operator_purchase_packages | 20261210154600 | 20261210162234 |
| operator_jornada_reports | 20261210154602 | 20261210162236 |
| operator_menu_visibility | 20261210154604 | 20261210162238 |

Verificación LIVE: cinco RPC nuevos, todos sin EXECUTE para anon, con EXECUTE para authenticated y search_path explícito; columnas de evidencia de embalaje presentes; configuración Ventas oculta por defecto. Consulta de reportes en transacción READ ONLY con contexto de rol authenticated: 11 jornadas cerradas, 4 con liquidación congelada, 7 sin evidencia suficiente, 70 productos y ventas disponibles. Se revierte el contexto de prueba; no se modificaron datos comerciales. No se ha comprobado una restauración completa de backup; no es necesaria para afirmar que estos DDL aditivos se aplicaron, pero permanece como garantía pendiente del plan L.

Jornada del 7–9: preflight confirma turno abierto, cierre operativo automático, sin inventario final, declaraciones, conteos de cierre, nómina ni checklist cerrado. No se cambia la jornada real como prueba. El propietario puede ejecutar la ampliación con su propia sesión administrativa una vez publicada la interfaz; el RPC vuelve a validar las condiciones y registra el motivo.

## Publicación
Pendiente de verificar el workflow de publicación en main y la versión LIVE de PWA, APK y OTA. No cerrar #539 hasta comprobar requisitos residuales: cobertura histórica, embalajes y restauración en casos mixtos, pruebas físicas de panel táctil y actualización en teléfono de Sheyla. La compatibilidad criptográfica 9.5.220→9.5.225 está demostrada en [48584344617](https://github.com/Robvg9/battlecruiser/actions/runs/48584344617), no equivale a prueba física. No cerrar F ni #533/#535 como parte de este despliegue.
