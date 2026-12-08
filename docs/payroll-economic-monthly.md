# Control económico mensual y nómina

Candidato 9.5.210; no activado ni desplegado en producción.

## Reglas aprobadas
- Un salario gestionado espera al sucesor consecutivo del mismo almacén y su entrega física aceptada.
- Los sobrantes anteriores no consumidos y el sobrante del sucesor se aplican una sola vez al faltante, del más antiguo al más reciente.
- Si el sucesor no tiene sobrante, requiere revisión aunque existan sobrantes anteriores. Si el residual supera el salario disponible, se retiene todo.
- Un neto cero requiere cierre administrativo sin transferencia ficticia. Descuentos existentes requieren clasificación antes de descontar nuevamente un faltante. Una evidencia incompleta o varios trabajadores para un turno requiere revisión.
- Un faltante inicial positivo reserva los sobrantes futuros hasta cubrirlo; no se descuenta automáticamente de un trabajador ajeno.
- La acreditación conserva el puente CuevaCoin y la clave de idempotencia existente. La transacción de resolución no envía dinero.

## Activación y conciliación
La política está desactivada inicialmente. Un administrador debe certificar almacén, fecha de inicio en límite de turno y saldo de apertura con motivo. No se reescriben salarios pagados, no se importan los valores históricos de la hoja privada y no se presume saldo cero.
Positivo = faltante; negativo = sobrante. El mes se asigna por fecha final del turno. Los pagos conservan su fecha efectiva. El saldo calculado puede cambiar al resolver un turno previo.
El informe solo incluye nóminas congeladas disponibles: no representa meses históricos completos. Si falta evidencia de un turno gestionado no se certifica el saldo. Ganancia limpia queda pendiente hasta validar su fórmula; las bajas se muestran como costo estimado, no como cifra manual certificada.

## Verificación
Prueba SQL en PostgreSQL 17 aislado mediante test/step7-jornada-postgres-windows-ci.js; contratos de compensación, retención, revisión, sucesión física, acreditación simulada, reintentos y ACL. Interfaz: test/payroll-economic-ui.test.js.
No llamar al servicio CuevaCoin real para pruebas. Exportación CSV compatible con Excel.
Antes de publicar: conciliación histórica, fórmula contable, CI, firma y prueba de dispositivo. El informe muestra cobertura de turnos cerrados con nómina, separa netos retenidos de importes acreditables y no certifica un saldo si falta evidencia gestionada. El saldo histórico es recalculado, no cierre contable inmutable. No activar automáticamente al instalar la migración.

Auditoría LIVE de solo lectura (2026-12-08): noviembre, 9 turnos cerrados con jornada completada y programación trabajada, 2 con nómina congelada, 7 sin ella; diciembre, 2 de 2. No equiparar cobertura de nómina con totalidad de datos comerciales históricos ni con la hoja privada.

La preparación de acreditaciones bloquea reintentos si el vínculo activo de CuevaCoin cambia, desaparece o no coincide con el beneficiario ya fijado. El administrador debe conciliar el intento original; no se cambia automáticamente el destinatario ni la clave de idempotencia.
