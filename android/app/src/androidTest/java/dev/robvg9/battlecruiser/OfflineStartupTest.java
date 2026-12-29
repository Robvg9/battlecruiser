package dev.robvg9.battlecruiser;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class OfflineStartupTest {
    @Test public void bundledShellStartsWithoutNetwork() throws Exception {
        try(ActivityScenario<MainActivity> scenario=ActivityScenario.launch(MainActivity.class)) {
            String state="";
            for(int i=0;i<30;i++) {
                CountDownLatch latch=new CountDownLatch(1);
                AtomicReference<String> result=new AtomicReference<>("");
                scenario.onActivity(a -> a.webForTest().evaluateJavascript(
                    "Boolean(window.__BC_VERSION__==='"+BuildConfig.BUNDLED_WEB_VERSION+"' && window.supabase && window.isSecureContext && window.crypto.subtle && window.indexedDB && document.getElementById('login-form') && !navigator.onLine)",
                    value -> { result.set(value); latch.countDown(); }));
                assertTrue("WebView callback timeout",latch.await(10,TimeUnit.SECONDS));
                state=result.get();
                if("true".equals(state))break;
                Thread.sleep(1000);
            }
            assertEquals("Bundled login, Supabase SDK and secure offline context must work without connectivity","true",state);
            scenario.onActivity(a -> {
                android.view.ViewGroup root=(android.view.ViewGroup)a.webForTest().getParent();
                assertEquals("The update banner remains allocated but hidden alongside the app WebView",2,root.getChildCount());
                assertEquals("No permanent update toolbar is visible",android.view.View.GONE,root.getChildAt(0).getVisibility());
                int visibleChildren=0;
                for(int i=0;i<root.getChildCount();i++) {
                    if(root.getChildAt(i).getVisibility()==android.view.View.VISIBLE) visibleChildren++;
                }
                assertEquals("Only the WebView is visible in the app shell",1,visibleChildren);
                assertSame(a.webForTest(),root.getChildAt(root.getChildCount()-1));
            });
            CountDownLatch menuLatch=new CountDownLatch(1);
            AtomicReference<String> menuState=new AtomicReference<>("");
            scenario.onActivity(a -> a.webForTest().evaluateJavascript(
                "Boolean(document.querySelector('#tab-preferencias #bc-native-update-settings a')?.getAttribute('href')==='/__bc_native_updates__' && document.querySelector('#login-form #bc-native-update-login')?.getAttribute('href')==='/__bc_native_updates__' && !document.querySelector('#update-app-btn-login,#bc-pwa-update-btn,#cfg-actualizar-app') && !document.querySelector('body > #bc-native-update-settings'))",
                value -> { menuState.set(value); menuLatch.countDown(); }));
            assertTrue("Preferences callback timeout",menuLatch.await(10,TimeUnit.SECONDS));
            assertEquals("Native update links exist in login and Preferences only","true",menuState.get());
            CountDownLatch rememberLatch=new CountDownLatch(1);
            AtomicReference<String> rememberState=new AtomicReference<>("");
            scenario.onActivity(a -> a.webForTest().evaluateJavascript(
                "(()=>{const i=document.getElementById('email'),p=document.getElementById('password'),c=document.getElementById('bc-remember-access');if(!i||!p||!c||typeof bcInitRememberAccess!=='function'||!window.BcNativeAutofill||!window.BcNativeCredentialSave||document.querySelector('#login-form #bc-native-credentials-login')?.getAttribute('href')!=='/__bc_native_credentials__')return false;const key='bc-remembered-username-v1';try{localStorage.removeItem(key);const fixture={value:''},check={checked:true,addEventListener(){}};bcRememberIdentifier('qa-synthetic-user',check);bcInitRememberAccess(fixture,check);return fixture.value==='qa-synthetic-user'&&check.checked&&localStorage.getItem(key)==='qa-synthetic-user'&&p.autocomplete==='current-password'&&i.autocomplete==='username';}finally{localStorage.removeItem(key);}})()",
                value -> { rememberState.set(value); rememberLatch.countDown(); }));
            assertTrue("Remember access callback timeout",rememberLatch.await(10,TimeUnit.SECONDS));
            assertEquals("Remembered identifier and explicit Android credential provider available","true",rememberState.get());
        }
    }
}
