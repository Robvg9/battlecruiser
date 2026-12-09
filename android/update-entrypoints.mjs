// The APK and signed OTA use this same transformation. A real link tap is
// required by MainActivity's existing same-origin native update interception.
export function nativeUpdateEntrypoints(html) {
  const pairs = [
    ["<button type=\"button\" class=\"login-utility\" id=\"update-app-btn-login\">Comprobar actualizaciones</button>", "<a class=\"login-utility\" id=\"bc-native-update-login\" href=\"/__bc_native_updates__\">Comprobar actualizaciones</a>"],
    ["<section id=\"tab-preferencias\" class=\"tab-panel\" aria-label=\"Preferencias personales\"><section class=\"cc-bloque\" id=\"bc-pwa-update-settings\"><h3>Actualizaciones de BattleCruiser</h3><p class=\"muted\">Comprueba si hay una nueva versión web sin borrar los datos locales.</p><button type=\"button\" class=\"cc-accion\" id=\"bc-pwa-update-btn\">Comprobar actualizaciones</button></section></section>", "<section id=\"tab-preferencias\" class=\"tab-panel\" aria-label=\"Preferencias personales\"><section class=\"cc-bloque\" id=\"bc-native-update-settings\"><h3>Actualizaciones de Battlecruiser</h3><p class=\"muted\">Gestiona la versi&oacute;n instalada y las actualizaciones firmadas.</p><a class=\"cc-accion\" href=\"/__bc_native_updates__\">Gestionar actualizaciones</a></section></section>"],
  ];
  for (const [from,to] of pairs) {
    if (html.split(from).length !== 2) throw new Error("Missing or duplicated native update anchor");
    html = html.replace(from,to);
  }
  return html;
}
