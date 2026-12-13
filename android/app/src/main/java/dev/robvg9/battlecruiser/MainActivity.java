package dev.robvg9.battlecruiser;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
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

import android.app.AlertDialog;
import java.io.File;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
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
    private WebView web;
    private WebReleaseStore releases;
    private volatile WebViewAssetLoader loader;
    private final ExecutorService updater=Executors.newSingleThreadExecutor();
    private boolean updateInProgress;
    private AlertDialog updateMenu;
    private NativePasswordManager passwords;
    private long documentGeneration;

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
        layout.addView(web,new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,0,1));
        layout.setOnApplyWindowInsetsListener((view,insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(layout);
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
            .setTitle("Actualizaciones de Battlecruiser")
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
        if(!releases.configured()){Toast.makeText(this,"Canal firmado de actualizaciones todav\u00eda no configurado.",Toast.LENGTH_LONG).show();return;}
        updateInProgress=true;
        Toast.makeText(this,"Comprobando actualizaciones...",Toast.LENGTH_SHORT).show();
        updater.submit(()->{
            try{
                String next=releases.stageLatest();
                runOnUiThread(()->{
                    if(isFinishing()||isDestroyed())return;
                    updateInProgress=false;
                    if(next==null){Toast.makeText(this,"No hay versi\u00f3n nueva disponible.",Toast.LENGTH_SHORT).show();return;}
                    new AlertDialog.Builder(this).setTitle("Versi\u00f3n "+next+" lista")
                        .setMessage("Guarda cualquier formulario abierto antes de aplicar. La sesi\u00f3n, datos locales y cola persistente no se borran.")
                        .setNegativeButton("M\u00e1s tarde",null).setPositiveButton("Aplicar y recargar",(d,w)->{
                            if(releases.activateStaged())reloadLocal();
                            else Toast.makeText(this,"No se pudo activar. Se conserva la versi\u00f3n actual.",Toast.LENGTH_LONG).show();
                        }).show();
                });
            }catch(Exception error){runOnUiThread(()->{
                if(isFinishing()||isDestroyed())return;
                updateInProgress=false;
                String message=error instanceof WebReleaseStore.DownloadUnavailableException
                    ?"Conexión interrumpida. Pulsa Buscar actualización para reintentar y recuperar el progreso disponible."
                    :"No se pudo actualizar. Se conserva la versi\u00f3n actual.";
                Toast.makeText(this,message,Toast.LENGTH_LONG).show();
            });}
        });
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
    @Override protected void onDestroy() { if(passwords!=null) passwords.cancel(); updater.shutdownNow(); if(web!=null){ web.destroy(); web=null; } super.onDestroy(); }
}
