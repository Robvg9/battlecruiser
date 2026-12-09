# Publicación unificada de BattleCruiser — propuesta de activación

## Objetivo y alcance
Una sola ejecución de **Deploy BattleCruiser PWA** prepara, verifica y publica PWA, APK permanente y OTA firmada del mismo SHA. La versión canónica sigue siendo public/app.js; el Service Worker, Gradle y el paquete OTA deben coincidir. No sustituir certificados, cambiar applicationId, borrar datos del teléfono ni usar una clave QA en producción.

## Bloqueo actual
La versión web 9.5.213 está certificada, pero la aplicación permanente conserva OTA 9.5.209. El flujo anterior permite retener un paquete de una versión precedente y existe una compilación APK manual independiente. Las claves privadas existentes se conservan bajo control del propietario. Esta propuesta no aprovisiona ni exporta ninguna clave privada.

## Preparación única obligatoria antes de activar
- Revisar y configurar el entorno protegido android-release con el firmante autorizado del propietario. Deben estar disponibles las credenciales del certificado APK permanente y la clave OTA original mediante los mecanismos de secretos documentados en el flujo Android; no pegar claves, contraseñas o archivos privados en chats ni commits. Una alternativa que mantenga las claves exclusivamente locales requiere un firmante automatizado de confianza, con los mismos contratos y validaciones, antes de habilitar producción.
- Verificar la huella SHA-256 del certificado original mediante BC_ANDROID_CERT_SHA256 y la clave pública OTA de confianza BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64. No cambiar las identidades de firma existentes.
- Desactivar únicamente la publicación automática de producción independiente en Cloudflare Workers Builds; conservar previews si es posible. No cambiar DNS, el Worker activo o los datos comerciales. Mientras existan dos publicadores de producción no se puede garantizar una entrega conjunta.
- Verificar la disponibilidad de recursos de Actions y del entorno protegido para la compilación Android. Configurar BC_UNIFIED_RELEASE_READY=true únicamente después de estas comprobaciones, con aprobación del propietario.
- Revisar pruebas y configuración, fusionar el cambio y realizar una ejecución controlada. Si alguna configuración falta, no fusionar el candidato que bloquea el despliegue anterior.

## Flujo candidato
1. Ejecutar desde main (merge o lanzamiento manual de la misma publicación).
2. Compilar APK y preparar OTA con los mismos recursos del checkout; verificar certificado, package, versionName y versionCode. Verificar firma OTA y SHA exacto. Guardar artefactos de la misma ejecución.
3. El único job de producción descarga esos artefactos, verifica manifiesto e integridad, descarta cualquier ejecución superada por un main más nuevo y prepara los tres canales juntos.
4. Publicar una sola versión de Worker con los recursos PWA, APK y OTA. No se permite retener una OTA anterior como sustituto de la nueva.
5. Verificar los bytes de APK, OTA, metadata y manifiesto en el Worker exacto y el dominio estable. Verificar también la versión web y el inventario de activos. Ejecutar Quality posterior como hasta ahora.
6. El manifiesto de descarga APK estará en /android-release/latest.json y el canal OTA conserva /android-updates/latest.json. La APK descargable se identifica por versión y SHA.
7. No habilitar esta ruta para un archivo que supere el límite conservador de 24 MiB; usar almacenamiento de binarios autorizado con publicación coordinada si fuera necesario. Fallar sin publicar antes que publicar incompleto.

## Diferencia entre publicar e instalar
Una OTA de recursos web se ofrece a la APK existente y conserva WebView, sesión e IndexedDB. Los cambios nativos se distribuyen como APK con la misma identidad y versionCode creciente; Android puede pedir confirmación de instalación. No se promete instalación silenciosa en un dispositivo normal. La primera ejecución integrada y la actualización física in-place requieren evidencia separada.

No cambiar el registro de BC-20/21 hasta verificar firma, disponibilidad real de la versión nueva, actualización física y arranque offline. No iniciar bloque C hasta resolver la incidencia de distribución por petición del propietario.


## Migración definitiva autorizada — diciembre de 2026
La identidad original no pudo recuperarse mediante un firmante autorizado reproducible. El propietario generó un nuevo PKCS12 y una nueva clave RSA OTA cifrada, y registró personalmente los seis secretos en el entorno android-release, restringido a main. La identidad nueva es independiente de la anterior: BC_RELEASE_CERT_SHA256 y BC_RELEASE_OTA_PUBLIC_KEY_DER_BASE64. No alterar las variables antiguas ni pretender instalar una actualización in-place firmada por un certificado distinto.
- El propietario conserva las contraseñas y debe verificar una copia cifrada independiente y su recuperación antes de la activación.
- El propietario confirmó ausencia de operaciones locales pendientes. Revalidar antes de retirar la APK anterior. La primera APK nueva requiere una migración explícita; no desinstalar automáticamente.
- El propietario confirmó el cambio de Cloudflare Workers Builds a versions upload. Comprobar ausencia de publicación independiente antes de activar.
- Mantener BC_UNIFIED_RELEASE_READY sin configurar mientras se certifica el flujo. El lanzamiento manual validate_only=true (predeterminado) construye, firma, verifica y prepara los artefactos sin ejecutar el job de producción. El push automático permanece bloqueado si falta READY. No iniciar publicación hasta probar el resultado firmado y la recuperación de claves.
- Tras la validación, aprobar el cambio de identidad, activar READY y publicar los tres canales conjuntamente; comprobar descarga, instalación, arranque sin conexión y futura capacidad de actualización. No marcar BC-17/19 ni BC-20/21 completadas antes de su evidencia de aceptación.
