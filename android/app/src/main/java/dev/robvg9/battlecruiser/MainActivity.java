package dev.robvg9.battlecruiser;

import android.app.Activity;
import android.content.Intent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.ServiceWorkerClientCompat;
import androidx.webkit.WebViewFeature;
import android.widget.Toast;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.ProgressBar;

import android.app.AlertDialog;
import java.io.File;
import java.util.List;
import java.util.concurrent.TimeUnit;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;
import android.view.View;
import android.view.autofill.AutofillManager;
import org.json.JSONObject;
import java.util.Collections;
import androidx.webkit.WebViewCompat;
import android.view.WindowInsets;
import android.graphics.Color;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String HOST = "battlecruiser.robvg9.workers.dev";
    private static final String HOME = "https://" + HOST + "/";
    private static final String WHATSAPP_PACKAGE = "com.whatsapp";
    private static final String WHATSAPP_BUSINESS_PACKAGE = "com.whatsapp.w4b";
    private static final String WHATSAPP_PREFS = "bc_whatsapp";
    private static final String WHATSAPP_PACKAGE_PREF = "preferred_package";
    private WebView web;
    private WebReleaseStore releases;
    private volatile WebViewAssetLoader loader;
    private final Handler updateHandler = new Handler(Looper.getMainLooper());
    private boolean updateInProgress;
    private boolean activityResumed;
    private AlertDialog updateMenu;
    private AlertDialog readyDialog;
    private LinearLayout updateBanner;
    private TextView updateBannerText;
    private ProgressBar updateBannerProgress;
    private Runnable updatePromptRunnable;
    private NativePasswordManager passwords;
    private long documentGeneration;
    private androidx.lifecycle.LiveData<List<WorkInfo>> updateWorkLiveData;
    private androidx.lifecycle.Observer<List<WorkInfo>> updateWorkObserver;

    private boolean trustedLoginDocument() {
        if (web == null || isFinishing() || isDestroyed() || web.getUrl() == null) return false;
        Uri uri = Uri.parse(web.getUrl());
        return local(uri) && ("/".equals(uri.getPath()) || "/index.html".equals(uri.getPath()));
    }

    private void credentialNotice(String text) {
        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    private boolean restoreRequested=false;
    private void requestSavedPassword() { requestSavedPassword(false); }
    private void requestSavedPassword(boolean automatic) {
        if (!trustedLoginDocument() || passwords == null) return;
        final long generation = documentGeneration;
        // A link on an authenticated page must not open a password chooser.
        web.evaluateJavascript("Boolean((function(){const f=document.getElementById('login-form'),p=document.getElementById('password'),b=document.getElementById('login-btn');return f&&p&&b&&!f.classList.contains('hidden')&&f.getClientRects().length&&!b.disabled&&!p.value;})())",
            visible -> {
            if (!"true".equals(visible) || generation != documentGeneration || !trustedLoginDocument()) return;
            passwords.fill((id, password) -> {
            if (generation != documentGeneration || !trustedLoginDocument()) return;
            if (id == null || password == null) {
                if(automatic)return;
                credentialNotice("No se recuperó ninguna credencial. Puedes iniciar sesión manualmente.");
                return;
            }
            if (id.isEmpty() || id.length() > 320 || password.isEmpty() || password.length() > 4096) return;
            // Only the signed local login document, never a URL, log or persistent storage.
            // Ignore late results if the user has started typing.
            web.evaluateJavascript("(function(){const f=document.getElementById('login-form'),u=document.getElementById('email'),p=document.getElementById('password'),b=document.getElementById('login-btn');if(!f||!u||!p||!b||f.classList.contains('hidden')||!f.getClientRects().length||b.disabled||p.value)return;if("+automatic+"&&(u.value!=="+JSONObject.quote(id)+"||f.dataset.edited||f.dataset.submitted||localStorage.getItem('bc-explicit-logout')))return;u.value="
                + JSONObject.quote(id) + ";p.value=" + JSONObject.quote(password)
                + ";u.dispatchEvent(new Event('input',{bubbles:true}));p.dispatchEvent(new Event('input',{bubbles:true}));if("+automatic+")window.dispatchEvent(new Event('bc:saved-filled'));})()", null);
            });
        });
    }

    private static boolean local(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    static boolean isWhatsAppGroupInvite(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                || !"chat.whatsapp.com".equalsIgnoreCase(uri.getHost())
                || (uri.getPort() != -1 && uri.getPort() != 443)
                || uri.getUserInfo() != null || uri.getFragment() != null) return false;
        String path = uri.getPath();
        return path != null && path.matches("/[A-Za-z0-9_-]{8,128}/?");
    }

    static boolean isWhatsAppDirectContact(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                || !"wa.me".equalsIgnoreCase(uri.getHost())
                || (uri.getPort() != -1 && uri.getPort() != 443)
                || uri.getUserInfo() != null || uri.getFragment() != null
                || uri.toString().length() > 512) return false;
        String path = uri.getPath();
        if (path == null || !path.matches("/[1-9][0-9]{7,14}/?")) return false;
        try {
            java.util.Set<String> keys = uri.getQueryParameterNames();
            if (keys.size() > 1 || (keys.size() == 1 && !keys.contains("text"))) return false;
            java.util.List<String> texts = uri.getQueryParameters("text");
            return texts.size() <= 1 && (texts.isEmpty() || texts.get(0).length() <= 4096);
        } catch (UnsupportedOperationException error) {
            return false;
        }
    }

    private boolean isWhatsAppPackageInstalled(String packageName) {
        try {
            getPackageManager().getApplicationInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException missing) {
            return false;
        }
    }

    private void copyWhatsAppMessage(String text) {
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        if (clipboard == null) {
            whatsappNotice("No se pudo copiar el mensaje.");
            return;
        }
        clipboard.setPrimaryClip(ClipData.newPlainText("BattleCruiser", text));
        whatsappNotice("Mensaje copiado. Pégalo en el grupo y envíalo.");
    }

    private void shareWhatsAppGroup(String url, String text) {
        Uri uri = Uri.parse(url == null ? "" : url);
        if (!isWhatsAppGroupInvite(uri) || text == null || text.length() > 400000) {
            whatsappNotice("El enlace del grupo o el mensaje no es válido. No se abrió ningún navegador.");
            return;
        }

        copyWhatsAppMessage(text);
        boolean messengerInstalled = isWhatsAppPackageInstalled(WHATSAPP_PACKAGE);
        boolean businessInstalled = isWhatsAppPackageInstalled(WHATSAPP_BUSINESS_PACKAGE);
        if (!messengerInstalled && !businessInstalled) {
            whatsappNotice("No se encontró WhatsApp instalado. El mensaje quedó copiado.");
            return;
        }

        String preferred = getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE)
            .getString(WHATSAPP_PACKAGE_PREF, "");
        if (WHATSAPP_PACKAGE.equals(preferred) && messengerInstalled) {
            openWhatsAppGroup(WHATSAPP_PACKAGE, uri);
            return;
        }
        if (WHATSAPP_BUSINESS_PACKAGE.equals(preferred) && businessInstalled) {
            openWhatsAppGroup(WHATSAPP_BUSINESS_PACKAGE, uri);
            return;
        }

        if (messengerInstalled && businessInstalled) {
            new AlertDialog.Builder(this)
                .setTitle("¿Con cuál WhatsApp abrir el grupo?")
                .setItems(new String[]{"WhatsApp Business", "WhatsApp"}, (dialog, which) -> {
                    String selected = which == 0 ? WHATSAPP_BUSINESS_PACKAGE : WHATSAPP_PACKAGE;
                    getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE).edit()
                        .putString(WHATSAPP_PACKAGE_PREF, selected).apply();
                    openWhatsAppGroup(selected, uri);
                })
                .setNegativeButton("Cancelar", (dialog, which) ->
                    whatsappNotice("El mensaje quedó copiado. Puedes abrir el grupo más tarde."))
                .show();
            return;
        }

        openWhatsAppGroup(businessInstalled ? WHATSAPP_BUSINESS_PACKAGE : WHATSAPP_PACKAGE, uri);
    }

    private void shareWhatsAppContact(String url, String text) {
        Uri configured = Uri.parse(url == null ? "" : url);
        if (!isWhatsAppDirectContact(configured) || text == null || text.length() > 400000) {
            whatsappNotice("El enlace del contacto o el mensaje no es válido. No se abrió WhatsApp.");
            return;
        }
        Uri chat = configured.buildUpon().clearQuery().appendQueryParameter("text", text).build();
        boolean messengerInstalled = isWhatsAppPackageInstalled(WHATSAPP_PACKAGE);
        boolean businessInstalled = isWhatsAppPackageInstalled(WHATSAPP_BUSINESS_PACKAGE);
        if (!messengerInstalled && !businessInstalled) {
            whatsappNotice("No se encontró WhatsApp instalado. El mensaje no se envió.");
            return;
        }
        String preferred = getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE)
            .getString(WHATSAPP_PACKAGE_PREF, "");
        if (WHATSAPP_PACKAGE.equals(preferred) && messengerInstalled) {
            openWhatsAppContactForPackage(WHATSAPP_PACKAGE, chat);
            return;
        }
        if (WHATSAPP_BUSINESS_PACKAGE.equals(preferred) && businessInstalled) {
            openWhatsAppContactForPackage(WHATSAPP_BUSINESS_PACKAGE, chat);
            return;
        }
        if (messengerInstalled && businessInstalled) {
            new AlertDialog.Builder(this)
                .setTitle("¿Con cuál WhatsApp abrir el contacto?")
                .setItems(new String[]{"WhatsApp Business", "WhatsApp"}, (dialog, which) -> {
                    String selected = which == 0 ? WHATSAPP_BUSINESS_PACKAGE : WHATSAPP_PACKAGE;
                    getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE).edit()
                        .putString(WHATSAPP_PACKAGE_PREF, selected).apply();
                    openWhatsAppContactForPackage(selected, chat);
                })
                .setNegativeButton("Cancelar", (dialog, which) ->
                    whatsappNotice("No se abrió el contacto. El mensaje no se envió."))
                .show();
            return;
        }
        openWhatsAppContactForPackage(businessInstalled ? WHATSAPP_BUSINESS_PACKAGE : WHATSAPP_PACKAGE, chat);
    }

    private void openWhatsAppContactForPackage(String packageName, Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.setPackage(packageName);
            startActivity(intent);
            whatsappNotice("Mensaje preparado en el contacto. Revísalo y pulsa Enviar.");
        } catch (Exception error) {
            getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE).edit()
                .remove(WHATSAPP_PACKAGE_PREF).apply();
            whatsappNotice("No se pudo abrir el contacto. El mensaje no se envió.");
        }
    }

    private void openWhatsAppGroup(String packageName, Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.setPackage(packageName);
            startActivity(intent);
        } catch (Exception error) {
            getSharedPreferences(WHATSAPP_PREFS, MODE_PRIVATE).edit()
                .remove(WHATSAPP_PACKAGE_PREF).apply();
            whatsappNotice("No se pudo abrir WhatsApp. El mensaje sigue copiado.");
        }
    }

    private void whatsappNotice(String text) {
        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(Color.rgb(12,28,24));
        getWindow().setNavigationBarColor(Color.rgb(12,28,24));
        web = new WebView(this);
        web.setId(View.generateViewId());
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        web.setBackgroundColor(Color.rgb(12,28,24));
        releases=new WebReleaseStore(this);
        LinearLayout layout=new LinearLayout(this);layout.setOrientation(LinearLayout.VERTICAL);
        updateBanner = new LinearLayout(this);
        updateBanner.setOrientation(LinearLayout.VERTICAL);
        updateBanner.setPadding(16, 7, 16, 7);
        updateBanner.setBackgroundColor(Color.rgb(28, 47, 41));
        updateBannerText = new TextView(this);
        updateBannerText.setTextColor(Color.WHITE);
        updateBannerText.setTextSize(12);
        updateBannerText.setText("Comprobando actualizaciones de BattleCruiser...");
        updateBannerProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        updateBannerProgress.setMax(100);
        updateBannerProgress.setIndeterminate(true);
        updateBanner.addView(updateBannerText, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams progressParams = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 5);
        progressParams.topMargin = 5;
        updateBanner.addView(updateBannerProgress, progressParams);
        updateBanner.setVisibility(View.GONE);
        layout.addView(updateBanner, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        layout.addView(web,new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,0,1));
        layout.setOnApplyWindowInsetsListener((view,insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(layout);
        observeUpdateWork();
        restoreUpdateBanner();
        WebUpdateWorker.enqueue(getApplicationContext());
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings=web.getSettings();
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSafeBrowsingEnabled(true);
        passwords = new NativePasswordManager(this);
        // Only the exact bundled HTTPS origin can request an Autofill save prompt.
        // The message contains no user name, password, token or other secret.
        if(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)){
            WebViewCompat.addWebMessageListener(web,"BcNativeAutofill",Collections.singleton(HOME.substring(0,HOME.length()-1)),
                (view,message,sourceOrigin,isMainFrame,reply)->{
                    if(!isMainFrame||!local(sourceOrigin)||!"login-success".equals(message.getData()))return;
                    AutofillManager manager=getSystemService(AutofillManager.class);
                    try { if(manager!=null&&manager.isEnabled())manager.commit(); }
                    finally { reply.postMessage("finished"); }
                });
            // Separate capability: older APKs continue to use the legacy non-secret message.
            WebViewCompat.addWebMessageListener(web,"BcNativeCredentialSave",Collections.singleton(HOME.substring(0,HOME.length()-1)),
                (view,message,sourceOrigin,isMainFrame,reply)->{
                    if(view!=web || !isMainFrame || !local(sourceOrigin) || !trustedLoginDocument()) return;
                    try {
                        String raw=message.getData();
                        if("restore-remembered".equals(raw)){
                            if(!restoreRequested){restoreRequested=true;requestSavedPassword(true);}
                            return;
                        }
                        if(raw==null || raw.length()>30000) { reply.postMessage("rejected"); return; }
                        JSONObject data=new JSONObject(raw);
                        if(data.length()!=3 || !"save-after-login".equals(data.optString("action"))) { reply.postMessage("rejected"); return; }
                        String id=data.getString("id"),password=data.getString("password");
                        if(id.isEmpty() || id.length()>320 || password.isEmpty() || password.length()>4096) { reply.postMessage("rejected"); return; }
                        AutofillManager manager=getSystemService(AutofillManager.class);
                        if(manager!=null && manager.isEnabled()) manager.cancel();
                        boolean accepted=passwords.save(id,password,credentialSaved->credentialNotice(credentialSaved
                            ? "Credenciales guardadas en el gestor seguro."
                            : "No se guardaron las credenciales. Puedes comprobar tu gestor seguro o seguir usando el acceso manual."));
                        // An acknowledgment means only that the provider request started, not that it saved.
                        reply.postMessage(accepted?"requested":"rejected");
                    } catch(Exception error) { reply.postMessage("rejected"); }
                });
            // Only the authenticated first-party WebView can request a native
            // WhatsApp group launch. The invitation URL is revalidated natively.
            WebViewCompat.addWebMessageListener(web,"BcNativeWhatsApp",Collections.singleton(HOME.substring(0,HOME.length()-1)),
                (view,message,sourceOrigin,isMainFrame,reply)->{
                    if(view!=web || !isMainFrame || !local(sourceOrigin)) return;
                    try {
                        String raw=message.getData();
                        if(raw==null || raw.length()>500000) { reply.postMessage("rejected"); return; }
                        JSONObject data=new JSONObject(raw);
                        String action=data.optString("action");
                        if(data.length()!=3 || !("open-group".equals(action) || "open-contact".equals(action))) {
                            reply.postMessage("rejected");
                            return;
                        }
                        String url=data.getString("url");
                        String text=data.getString("text");
                        Uri destination=Uri.parse(url);
                        if(text.length()>400000) {
                            reply.postMessage("rejected");
                            return;
                        }
                        if("open-group".equals(action)) {
                            if(!isWhatsAppGroupInvite(destination)) { reply.postMessage("rejected"); return; }
                            shareWhatsAppGroup(url,text);
                        } else {
                            if(!isWhatsAppDirectContact(destination)) { reply.postMessage("rejected"); return; }
                            shareWhatsAppContact(url,text);
                        }
                        reply.postMessage("requested");
                    } catch(Exception error) { reply.postMessage("rejected"); }
                });
        }
        loader=makeLoader();
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap favicon) {
                documentGeneration++;
                if(passwords!=null) passwords.cancel();
                super.onPageStarted(view,url,favicon);
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return resolve(loader,request);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri uri=request.getUrl();
                if (local(uri) && "/__bc_native_credentials__".equals(uri.getPath())) {
                    if (request.hasGesture() && uri.getQuery()==null && uri.getFragment()==null
                            && "GET".equals(request.getMethod())) requestSavedPassword();
                    return true;
                }
                if (local(uri) && "/__bc_native_updates__".equals(uri.getPath())) {
                    if (request.hasGesture() && uri.getQuery()==null && uri.getFragment()==null
                            && "GET".equals(request.getMethod())) showUpdateMenu();
                    return true;
                }
                if (local(uri)) return false;
                if (request.hasGesture() && ("https".equals(uri.getScheme()) || "whatsapp".equals(uri.getScheme()))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW,uri)); }
                    catch (Exception error) { Toast.makeText(MainActivity.this,"No hay aplicación para abrir el enlace.",Toast.LENGTH_SHORT).show(); }
                }
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                Uri uri = Uri.parse(url);
                if (!local(uri)) return;
                view.evaluateJavascript(
                    "(function(){if(window.__BC_NATIVE_UPDATE_GUARD__)return;window.__BC_NATIVE_UPDATE_GUARD__=true;" +
                    "function mark(e){var t=e.target;if(!t||!t.matches||!t.matches('input,textarea,select,[contenteditable=\"true\"]'))return;" +
                    "var f=t.closest('form');if(f)f.setAttribute('data-bc-native-update-dirty','1');else t.setAttribute('data-bc-native-update-dirty','1');}" +
                    "document.addEventListener('input',mark,true);document.addEventListener('change',mark,true);" +
                    "document.addEventListener('submit',function(e){var f=e.target;if(f&&f.matches&&f.matches('form')&&f.hasAttribute('data-bc-native-update-dirty'))f.setAttribute('data-bc-native-update-saving','1');},true);" +
                    "document.addEventListener('reset',function(e){var f=e.target;setTimeout(function(){if(f&&f.removeAttribute){f.removeAttribute('data-bc-native-update-dirty');f.removeAttribute('data-bc-native-update-saving');}},0);},true);" +
                    "window.addEventListener('bc:data-changed',function(){document.querySelectorAll('form[data-bc-native-update-saving=\"1\"]').forEach(function(f){f.removeAttribute('data-bc-native-update-dirty');f.removeAttribute('data-bc-native-update-saving');});});" +
                    "window.__bcHasUnsavedUpdateForm=function(){var a=document.activeElement;" +
                    "if(a&&a.matches&&a.matches('input,textarea,select,[contenteditable=\"true\"]')&&a.closest('form'))return true;" +
                    "return !!document.querySelector('form[data-bc-native-update-dirty=\"1\"],input[data-bc-native-update-dirty=\"1\"],textarea[data-bc-native-update-dirty=\"1\"],select[data-bc-native-update-dirty=\"1\"],[contenteditable=\"true\"][data-bc-native-update-dirty=\"1\"]');};})();",
                    null);
                maybeShowStagedUpdate();
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
            && WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat() {
                @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return resolve(loader,request);
                }
            });
        }
        if(saved==null || web.restoreState(saved)==null) web.loadUrl(HOME);
    }

    private WebViewAssetLoader makeLoader(){
        File active=releases.activeDirectory();
        WebViewAssetLoader.PathHandler handler=active==null?new WebViewAssetLoader.AssetsPathHandler(this):
            new WebViewAssetLoader.InternalStoragePathHandler(this,active);
        return new WebViewAssetLoader.Builder().setDomain(HOST)
            .addPathHandler("/",path->handler.handle(path.isEmpty()?"index.html":path)).build();
    }
    private void reloadLocal(){
        loader=makeLoader();web.stopLoading();
        web.loadUrl(HOME+"?android_release="+releases.currentVersion()+"&t="+System.currentTimeMillis());
    }
    private void showUpdateMenu(){
        if(isFinishing()||isDestroyed()||(updateMenu!=null&&updateMenu.isShowing()))return;
        updateMenu=new AlertDialog.Builder(this)
            .setTitle("Actualizaciones de BattleCruiser")
            .setMessage("Versi\u00f3n instalada: "+releases.currentVersion())
            .setPositiveButton("Buscar actualizaci\u00f3n",(d,w)->checkUpdate())
            .setNeutralButton("Versi\u00f3n anterior",(d,w)->confirmRollback())
            .setNegativeButton("Cerrar",null).create();
        updateMenu.show();
        updateMenu.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!updateInProgress);
        updateMenu.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(!updateInProgress&&releases.hasPrevious());
    }

    private void confirmRollback(){
        if(updateInProgress||!releases.hasPrevious())return;
        new AlertDialog.Builder(this).setTitle("Volver a la versi\u00f3n anterior")
            .setMessage("Guarda los formularios abiertos. Las operaciones guardadas localmente se conservan.")
            .setNegativeButton("Cancelar",null).setPositiveButton("Volver",(d,w)->{
                if(releases.rollback())reloadLocal();
                else Toast.makeText(this,"No hay una versi\u00f3n anterior.",Toast.LENGTH_SHORT).show();
            }).show();
    }

    private void checkUpdate(){
        if(updateInProgress)return;
        if(!releases.configured()){
            Toast.makeText(this,"El canal de actualizaciones firmadas no esta configurado.",Toast.LENGTH_LONG).show();
            return;
        }
        updateInProgress=true;
        renderUpdateBanner("Comprobando si existe una version nueva...",0,0);
        WebUpdateWorker.enqueue(getApplicationContext());
        Toast.makeText(this,"Comprobacion automatica iniciada. Puedes seguir usando BattleCruiser.",Toast.LENGTH_SHORT).show();
    }

    private void observeUpdateWork(){
        if(updateWorkObserver!=null)return;
        updateWorkObserver = infos -> {
                if(infos==null||infos.isEmpty())return;
                WorkInfo info=infos.get(infos.size()-1);
                WorkInfo.State state=info.getState();
                android.content.SharedPreferences prefs=getSharedPreferences("bc_web_release",MODE_PRIVATE);
                int saved=prefs.getInt("auto_update_downloaded_bytes",0);
                int totalSaved=prefs.getInt("auto_update_total_bytes",0);
                if(state==WorkInfo.State.RUNNING){
                    updateInProgress=true;
                    int downloaded=info.getProgress().getInt("downloadedBytes",saved);
                    int total=info.getProgress().getInt("totalBytes",totalSaved);
                    renderUpdateBanner(total>0?"Descargando actualizacion. El progreso se guarda y se reanuda al volver internet.":"Comprobando el canal de actualizaciones...",downloaded,total);
                }else if(state==WorkInfo.State.ENQUEUED||state==WorkInfo.State.BLOCKED){
                    updateInProgress=true;
                    renderUpdateBanner(saved>0&&totalSaved>0
                        ?"Esperando conexión. Descarga conservada: "+formatBytes(saved)+" de "+formatBytes(totalSaved)+"."
                        :"Esperando una conexion para comprobar o continuar la actualizacion...",saved,totalSaved);
                }else if(state==WorkInfo.State.SUCCEEDED){
                    updateInProgress=false;
                    String result=prefs.getString("auto_update_state","");
                    if("failed".equals(result)){
                        renderUpdateBanner("No se pudo verificar la actualizacion. La version instalada sigue intacta.",0,0);
                    }else{
                        hideUpdateBanner();
                        maybeShowStagedUpdate();
                    }
                }else if(state==WorkInfo.State.FAILED){
                    updateInProgress=false;
                    String error=prefs.getString("auto_update_error","Error al comprobar la actualizacion.");
                    renderUpdateBanner("No se pudo completar la actualizacion: "+error,0,0);
                }else if(state==WorkInfo.State.CANCELLED){
                    updateInProgress=false;
                    hideUpdateBanner();
                }
                if(updateMenu!=null&&updateMenu.isShowing()){
                    updateMenu.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!updateInProgress);
                    updateMenu.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(!updateInProgress&&releases.hasPrevious());
                }
        };
        updateWorkLiveData = WorkManager.getInstance(getApplicationContext())
            .getWorkInfosForUniqueWorkLiveData(WebUpdateWorker.UNIQUE_WORK_NAME);
        updateWorkLiveData.observeForever(updateWorkObserver);
    }

    private static String formatBytes(int bytes){
        if(bytes<1024)return bytes+" B";
        if(bytes<1024*1024)return String.format(java.util.Locale.ROOT,"%.0f KB",bytes/1024.0);
        return String.format(java.util.Locale.ROOT,"%.1f MB",bytes/(1024.0*1024.0));
    }

    private void renderUpdateBanner(String message,int downloaded,int total){
        if(updateBanner==null||isFinishing()||isDestroyed())return;
        updateBannerText.setText(message);
        updateBanner.setVisibility(View.VISIBLE);
        if(total>0){
            int percent=Math.max(0,Math.min(100,(int)(downloaded*100L/total)));
            updateBannerProgress.setIndeterminate(false);
            updateBannerProgress.setProgress(percent);
            updateBannerText.setText(message+" "+percent+"% ("+formatBytes(downloaded)+" de "+formatBytes(total)+").");
        }else{
            updateBannerProgress.setIndeterminate(true);
        }
    }

    private void hideUpdateBanner(){
        if(updateBanner!=null)updateBanner.setVisibility(View.GONE);
    }

    private void restoreUpdateBanner(){
        android.content.SharedPreferences prefs=getSharedPreferences("bc_web_release",MODE_PRIVATE);
        String state=prefs.getString("auto_update_state","");
        int downloaded=prefs.getInt("auto_update_downloaded_bytes",0);
        int total=prefs.getInt("auto_update_total_bytes",0);
        if("downloading".equals(state)||"waiting_for_network".equals(state)){
            renderUpdateBanner("Descarga guardada. Esperando para continuar...",downloaded,total);
        }else if("ready".equals(state)){
            maybeShowStagedUpdate();
        }
    }

    private void maybeShowStagedUpdate(){
        if(!activityResumed||isFinishing()||isDestroyed()||web==null||(readyDialog!=null&&readyDialog.isShowing()))return;
        if(web.getUrl()==null||!local(Uri.parse(web.getUrl())))return;
        String version=releases.stagedVersion();
        if(version==null)return;
        android.content.SharedPreferences prefs=getSharedPreferences("bc_web_release",MODE_PRIVATE);
        long until=prefs.getLong("update_prompt_snooze_until",0L);
        long remaining=until-System.currentTimeMillis();
        if(remaining>0){
            if(updatePromptRunnable!=null)updateHandler.removeCallbacks(updatePromptRunnable);
            updatePromptRunnable=()->maybeShowStagedUpdate();
            updateHandler.postDelayed(updatePromptRunnable,Math.max(1000L,remaining));
            return;
        }
        if(updatePromptRunnable!=null){updateHandler.removeCallbacks(updatePromptRunnable);updatePromptRunnable=null;}
        readyDialog=new AlertDialog.Builder(this)
            .setTitle("Actualizacion "+version+" lista")
            .setMessage("La descarga termino y la firma y los archivos fueron verificados. Quieres aplicar la actualizacion ahora? Los datos guardados se conservan.")
            .setPositiveButton("Aplicar ahora",(dialog,which)->applyStagedUpdate(version))
            .setNeutralButton("En 10 segundos",(dialog,which)->deferUpdate(10_000L))
            .setNegativeButton("En 1 minuto",(dialog,which)->deferUpdate(60_000L))
            .create();
        readyDialog.setCancelable(false);
        readyDialog.show();
    }

    private void deferUpdate(long milliseconds){
        getSharedPreferences("bc_web_release",MODE_PRIVATE).edit()
            .putLong("update_prompt_snooze_until",System.currentTimeMillis()+milliseconds).apply();
        readyDialog=null;
        if(updatePromptRunnable!=null)updateHandler.removeCallbacks(updatePromptRunnable);
        updatePromptRunnable=()->maybeShowStagedUpdate();
        updateHandler.postDelayed(updatePromptRunnable,milliseconds);
    }

    private void applyStagedUpdate(String expectedVersion){
        if(web==null||isFinishing()||isDestroyed())return;
        web.evaluateJavascript("(function(){return !!(window.__bcHasUnsavedUpdateForm&&window.__bcHasUnsavedUpdateForm());})()",value->{
            if(isFinishing()||isDestroyed())return;
            if("true".equals(value)){
                new AlertDialog.Builder(this)
                    .setTitle("Hay un formulario en edicion")
                    .setMessage("BattleCruiser detecto un formulario activo o modificado. Guardalo o cancelalo primero. La actualizacion descargada permanecera guardada.")
                    .setPositiveButton("Revisar en 10 segundos",(d,w)->deferUpdate(10_000L))
                    .setNegativeButton("En 1 minuto",(d,w)->deferUpdate(60_000L))
                    .show();
                return;
            }
            String staged=releases.stagedVersion();
            if(staged==null||!staged.equals(expectedVersion)||!releases.activateStaged()){
                Toast.makeText(this,"No se pudo activar la actualizacion. La version instalada sigue intacta.",Toast.LENGTH_LONG).show();
                return;
            }
            getSharedPreferences("bc_web_release",MODE_PRIVATE).edit()
                .remove("update_prompt_snooze_until").putString("auto_update_state","applied").apply();
            reloadLocal();
        });
    }

    @Override protected void onResume(){
        super.onResume();
        activityResumed=true;
        maybeShowStagedUpdate();
    }

    @Override protected void onPause(){
        activityResumed=false;
        super.onPause();
    }

    private static WebResourceResponse resolve(WebViewAssetLoader loader, WebResourceRequest request) {
        if(!local(request.getUrl())) return null;
        if(!"GET".equals(request.getMethod()) && !"HEAD".equals(request.getMethod())) {
            return error(405,"Method Not Allowed");
        }
        WebResourceResponse result=loader.shouldInterceptRequest(request.getUrl());
        return result!=null?result:error(404,"Not Found");
    }

    private static WebResourceResponse error(int status,String reason) {
        return new WebResourceResponse("text/plain","UTF-8",status,reason,
            java.util.Collections.emptyMap(),new ByteArrayInputStream(reason.getBytes(StandardCharsets.UTF_8)));
    }

    WebView webForTest() { return web; }
    @Override protected void onSaveInstanceState(Bundle out) { web.saveState(out); super.onSaveInstanceState(out); }
    @Override public void onBackPressed() { if(web.canGoBack()) web.goBack(); else super.onBackPressed(); }
    @Override protected void onDestroy() {
        activityResumed=false;
        if(updateWorkLiveData!=null&&updateWorkObserver!=null){
            updateWorkLiveData.removeObserver(updateWorkObserver);
            updateWorkLiveData=null;
            updateWorkObserver=null;
        }
        if(updatePromptRunnable!=null)updateHandler.removeCallbacks(updatePromptRunnable);
        if(readyDialog!=null&&readyDialog.isShowing())readyDialog.dismiss();
        if(updateMenu!=null&&updateMenu.isShowing())updateMenu.dismiss();
        if(passwords!=null)passwords.cancel();
        if(web!=null){web.destroy();web=null;}
        super.onDestroy();
    }
}
