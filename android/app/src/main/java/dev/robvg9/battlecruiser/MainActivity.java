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
import android.view.View;
import android.view.WindowInsets;
import android.graphics.Color;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String HOST = "battlecruiser.robvg9.workers.dev";
    private static final String HOME = "https://" + HOST + "/";
    private WebView web;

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
        web.setBackgroundColor(Color.rgb(12,28,24));
        web.setOnApplyWindowInsetsListener((view,insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(web);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSafeBrowsingEnabled(true);
        WebViewAssetLoader.AssetsPathHandler assets=new WebViewAssetLoader.AssetsPathHandler(this);
        WebViewAssetLoader loader=new WebViewAssetLoader.Builder().setDomain(HOST)
            .addPathHandler("/", path -> assets.handle(path.isEmpty() ? "index.html" : path))
            .build();
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return resolve(loader,request);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri uri=request.getUrl();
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
    @Override protected void onDestroy() { if(web!=null){ web.destroy(); web=null; } super.onDestroy(); }
}
