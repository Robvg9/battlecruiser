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
                assertEquals("WebView fills the app; no permanent update toolbar",1,root.getChildCount());
                assertSame(a.webForTest(),root.getChildAt(0));
            });
            CountDownLatch menuLatch=new CountDownLatch(1);
            AtomicReference<String> menuState=new AtomicReference<>("");
            scenario.onActivity(a -> a.webForTest().evaluateJavascript(
                "Boolean(document.querySelector('#tab-preferencias #bc-native-update-settings a')?.getAttribute('href')===' /__bc_native_updates__'.trim() && !document.querySelector('body > #bc-native-update-settings'))",
                value -> { menuState.set(value); menuLatch.countDown(); }));
            assertTrue("Preferences callback timeout",menuLatch.await(10,TimeUnit.SECONDS));
            assertEquals("Update option exists only in Preferences","true",menuState.get());
        }
    }
}
