// ============================================================
// C3: AISLAMIENTO DE COLA OFFLINE POR USUARIO
// ============================================================

test("C3-1: obtenerOperacionesPorEstado NO devuelve operaciones de otro usuario", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  // Usuario A guarda una operación
  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [] }, "key-A")
  );

  // Usuario B guarda una operación
  setUsuario(window, "usuario-B");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("compra", { p_producto_id: "p1", p_almacen_id: "a1", p_cantidad: 1, p_costo_unitario: 1 }, "key-B")
  );

  // Usuario A solo debe ver SU operación
  setUsuario(window, "usuario-A");
  const opsA = await window.obtenerOperacionesPorEstado("PENDIENTE");
  assert.strictEqual(opsA.length, 1, "Usuario A debe ver solo 1 operación (la suya)");
  assert.strictEqual(opsA[0].tipo, "venta", "La operación de A debe ser venta");

  // Usuario B solo debe ver SU operación
  setUsuario(window, "usuario-B");
  const opsB = await window.obtenerOperacionesPorEstado("PENDIENTE");
  assert.strictEqual(opsB.length, 1, "Usuario B debe ver solo 1 operación (la suya)");
  assert.strictEqual(opsB[0].tipo, "compra", "La operación de B debe ser compra");
});

test("C3-2: obtenerTodasLasOperaciones NO devuelve operaciones de otro usuario", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", {}, "key-A1")
  );

  setUsuario(window, "usuario-B");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("compra", {}, "key-B1")
  );

  setUsuario(window, "usuario-A");
  const todasA = await window.obtenerTodasLasOperaciones();
  assert.strictEqual(todasA.length, 1, "Usuario A debe ver solo 1 operación total");
  assert.strictEqual(todasA[0].usuario_id, "usuario-A", "La operación debe ser de usuario-A");
});

test("C3-3: refrescarOperacionesPendientesCache NO mezcla operaciones entre usuarios", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [{ producto_id: "p1", cantidad: 5 }] }, "key-A")
  );

  setUsuario(window, "usuario-B");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [{ producto_id: "p1", cantidad: 10 }] }, "key-B")
  );

  setUsuario(window, "usuario-A");
  await window.refrescarOperacionesPendientesCache();
  assert.strictEqual(window._operacionesPendientesCache.length, 1, "Cache de A debe tener 1 operación");
  assert.strictEqual(window._operacionesPendientesCache[0].usuario_id, "usuario-A");
});

test("C3-4: sincronizarCola NO procesa operaciones de otro usuario", async () => {
  const { window, client } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  // A real offline queue must be enqueued while offline; otherwise the app's
  // automatic reconnect synchronizer can legitimately drain it before B logs in.
  Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [{ producto_id: "p1", cantidad: 1 }] }, "key-A")
  );

  setUsuario(window, "usuario-B");
  Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
  await window.sincronizarCola();
  await esperar(50);

  const ventaRpc = client.__rpcCalls.find((c) => c.nombre === "registrar_venta");
  assert.ok(!ventaRpc, "Usuario B NO debe haber procesado la venta de usuario A");

  setUsuario(window, "usuario-A");
  const opsA = await window.obtenerOperacionesPorEstado("PENDIENTE");
  assert.strictEqual(opsA.length, 1, "La operación de A debe seguir pendiente");
});

test("C3-4B: sincronizarCola aborta si cambia el usuario durante la transición de estado", async () => {
  const { window, client } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [{ producto_id: "p1", cantidad: 1 }] }, "key-A-race")
  );
  Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });

  const actualizarOriginal = window.actualizarOperacionPendiente;
  let cambioForzado = false;
  window.actualizarOperacionPendiente = async function (id, cambios) {
    const resultado = await actualizarOriginal(id, cambios);
    if (!cambioForzado && cambios && cambios.estado === "SINCRONIZANDO") {
      cambioForzado = true;
      setUsuario(window, "usuario-B");
    }
    return resultado;
  };

  await window.sincronizarCola();
  assert.ok(cambioForzado, "La prueba debe forzar el cambio A → B mientras se actualiza IndexedDB");
  assert.ok(
    !client.__rpcCalls.some((c) => c.nombre === "registrar_venta"),
    "El RPC de venta no debe salir después de que cambie la identidad activa"
  );

  setUsuario(window, "usuario-A");
  const opsA = await window.obtenerOperacionesPorEstado("PENDIENTE");
  assert.strictEqual(opsA.length, 1, "La venta de A debe conservarse en la cola");
  assert.strictEqual(opsA[0].estado, "PENDIENTE", "La operación no debe quedar atrapada como SINCRONIZANDO");
});

test("C3-5: logout/login no mezcla cola (limpiarContextoUsuario limpia proyección)", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", {}, "key-A")
  );
  await window.refrescarOperacionesPendientesCache();
  assert.strictEqual(window._operacionesPendientesCache.length, 1, "A tiene 1 op en proyección");

  window.limpiarContextoUsuario();
  assert.strictEqual(window._operacionesPendientesCache.length, 0, "Tras logout, proyección debe estar vacía");
  assert.strictEqual(window._usuarioActual, null, "Tras logout, _usuarioActual debe ser null");
});

test("C3-6: obtenerOperacionesVisiblesPanel NO devuelve operaciones de otro usuario", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", {}, "key-A")
  );

  setUsuario(window, "usuario-B");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("compra", {}, "key-B")
  );

  setUsuario(window, "usuario-A");
  const visiblesA = await window.obtenerOperacionesVisiblesPanel();
  assert.strictEqual(visiblesA.length, 1, "Panel de A debe mostrar solo 1 op");
  assert.strictEqual(visiblesA[0].usuario_id, "usuario-A");
});

test("C3-7: actualizarContadorColaPendiente NO cuenta operaciones de otro usuario", async () => {
  const { window, document } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);

  // Keep queued operations pending: this case checks the badge's user scoping,
  // not the online auto-sync path.
  Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
  setUsuario(window, "usuario-A");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", {}, "key-A")
  );
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("compra", {}, "key-A2")
  );

  setUsuario(window, "usuario-B");
  await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", {}, "key-B")
  );

  setUsuario(window, "usuario-A");
  await window.actualizarContadorColaPendiente();
  await esperar(30);
  const badge = document.getElementById("cola-pendientes-badge");
  assert.ok(badge.textContent.includes("2 pendientes"), "Badge de A debe mostrar 2 pendientes (no 3)");
  assert.ok(!badge.textContent.includes("3 pendientes"), "Badge de A NO debe incluir la operación de B");
});

// ============================================================
// C2: AISLAMIENTO DE CACHÉ ENTRE USUARIOS
// ============================================================

test("C2-1: idbSet/idbGet aislan por usuario (B no lee caché de A)", async () => {
  // Este caso verifica el almacén y el espacio de claves, no el refresco online.
  // Iniciar offline evita que el bootstrap de la app reescriba la caché de prueba
  // con respuestas vacías del mock de Supabase mientras cambian los usuarios.
  const env = prepararDOM({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  Object.defineProperty(env.window.navigator, "onLine", { value: false, configurable: true });
  inyectarApp(env.window);
  const { window } = env;
  await esperar(80);

  setUsuario(window, "usuario-A");
  await window.idbSet("productos", [{ id: "p1", nombre: "Producto de A" }]);

  setUsuario(window, "usuario-B");
  const cacheB = await window.idbGet("productos");
  assert.ok(!cacheB || !cacheB.datos || cacheB.datos.length === 0, "Usuario B NO debe ver caché de A");

  setUsuario(window, "usuario-A");
  const cacheA = await window.idbGet("productos");
  assert.ok(cacheA && cacheA.datos && cacheA.datos.length === 1, "Usuario A debe ver SU caché");
  assert.strictEqual(cacheA.datos[0].nombre, "Producto de A");
});

test("C3-2B: direct queue IDs cannot read, edit or delete another user's operation", async () => {
  const { window } = montarEntorno({ perfil: PERFIL, permisos: PERMISOS_TODOS });
  marcarOnline(window);
  await esperar(80);
  Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
  setUsuario(window, "usuario-A");
  const op = await window.guardarOperacionPendiente(
    window.crearOperacionPendiente("venta", { p_almacen_id: "a1", p_lineas: [] }, "key-A-direct")
  );
  assert.ok(op);
  setUsuario(window, "usuario-B");
  assert.strictEqual(await window.obtenerOperacionPendiente(op.id), null);
  assert.strictEqual(await window.actualizarOperacionPendiente(op.id, { estado: "SINCRONIZADA" }), null);
  assert.strictEqual(await window.eliminarOperacionPendiente(op.id), false);
  setUsuario(window, "usuario-A");
  assert.strictEqual((await window.obtenerOperacionPendiente(op.id)).estado, "PENDIENTE");
  const updated = await window.actualizarOperacionPendiente(op.id, {
    estado: "REQUIERE_ATENCION", usuario_id: "usuario-B", idempotency_key: "changed", payload: {}
  });
  assert.strictEqual(updated.usuario_id, "usuario-A");
  assert.strictEqual(updated.idempotency_key, "key-A-direct");
  assert.strictEqual(updated.payload.p_almacen_id, "a1");
  assert.strictEqual(await window.eliminarOperacionPendiente(op.id), true);
});
