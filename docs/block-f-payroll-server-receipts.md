# F-04 · Recibos verificables de nómina

El puente de CuevaCoin puede finalizar una operación salarial en BattleCruiser solo después de que la RPC segura confirme el resultado y el registro durable de idempotencia. El puente verifica administrador, beneficiaria, tipo, importe, referencia, clave de idempotencia, UUID de transacción y `completada=true`; luego firma el recibo con HMAC-SHA256.

El protocolo `bc-cc-payroll-v1` firma, en este orden, acción (`CREDIT` o `WITHDRAWAL`), UUID de la operación BattleCruiser, UUID del administrador autenticado en BattleCruiser, perfil de CuevaCoin, tipo (`DEPOSITO` o `RETIRO`), importe entero en centavos, clave de idempotencia, referencia externa y UUID de transacción. BattleCruiser deriva los valores esperados de sus propias filas y no acepta los antiguos finalizadores que solo recibían un UUID.

La credencial de nómina es independiente de `BC_ARCHIVE_RECEIPT_KEY`. En CuevaCoin, `BC_PAYROLL_RECEIPT_KEY` debe contener 32 bytes aleatorios en hexadecimal minúsculo. En BattleCruiser, el mismo secreto se guarda como `bytea` de 32 bytes en la tabla privada `private.bc_payroll_bridge_key`. No se guarda el valor en Git, Actions, argumentos de terminal, historial SQL ni registros. Una ausencia o formato incorrecto bloquea la operación antes de modificar el saldo de CuevaCoin.

La CI utiliza dos credenciales desechables distintas para archivo y nómina, dos PostgreSQL/PostgREST independientes y una beneficiaria sintética. Comprueba depósito y retiro compensados, rechazo de firma falsa, repetición idempotente y ausencia de acceso a los finalizadores UUID-only. Esa prueba no certifica despliegue LIVE.

El corte LIVE requiere aprobar y ejecutar el despliegue emparejado de BC y CuevaCoin, provisionar la credencial por canales administrativos seguros, aplicar solo la migración nueva, verificar presencia sin revelar el secreto y comprobar los RPC con consultas de solo lectura. No ejecutar pagos de nómina LIVE para validar el protocolo.
