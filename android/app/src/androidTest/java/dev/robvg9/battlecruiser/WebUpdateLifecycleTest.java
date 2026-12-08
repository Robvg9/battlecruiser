package dev.robvg9.battlecruiser;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Base64;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.zip.GZIPOutputStream;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class WebUpdateLifecycleTest {
    private static String eval(ActivityScenario<MainActivity> scenario,String js)throws Exception {
        CountDownLatch latch=new CountDownLatch(1);
        AtomicReference<String> result=new AtomicReference<>("");
        scenario.onActivity(a->a.webForTest().evaluateJavascript(js,v->{result.set(v);latch.countDown();}));
        assertTrue("JS callback timed out",latch.await(10,TimeUnit.SECONDS));return result.get();
    }
    private static void waitForVersion(ActivityScenario<MainActivity> scenario,String version)throws Exception{
        for(int i=0;i<45;i++){
            if("true".equals(eval(scenario,"Boolean(window.__BC_VERSION__==='"+version+"' && window.supabase && window.isSecureContext)")))return;
            Thread.sleep(500);
        }
        fail("Expected local version "+version+" did not start");
    }
    private static void assets(AssetManager source,String folder,JSONObject files,String version)throws Exception{
        String[] children=source.list(folder);
        if(children!=null&&children.length>0){
            for(String name:children)assets(source,folder.isEmpty()?name:folder+"/"+name,files,version);
            return;
        }
        if(folder.isEmpty()||folder.equals("update-public-key.der")||!folder.matches("[A-Za-z0-9._/-]+"))return;
        byte[] bytes;
        try(InputStream in=source.open(folder)){bytes=in.readAllBytes();}
        catch(IOException e){return;}
        if(folder.equals("app.js")||folder.equals("index.html")||folder.equals("service-worker.js")){
            bytes=new String(bytes,StandardCharsets.UTF_8).replace(BuildConfig.BUNDLED_WEB_VERSION,version).getBytes(StandardCharsets.UTF_8);
        }
        files.put(folder,Base64.encodeToString(bytes,Base64.NO_WRAP));
    }
    @Test public void signedUpdatePreservesStorageAndRollsBackOffline()throws Exception{
        assertTrue("Synthetic fixture must never execute on production APK",BuildConfig.DEBUG);
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        c.getSharedPreferences("bc_web_release",Context.MODE_PRIVATE).edit().clear().commit();
        String initial=BuildConfig.BUNDLED_WEB_VERSION;
        String[] parts=initial.split("\\.");
        String next=parts[0]+"."+parts[1]+"."+(Integer.parseInt(parts[2])+1);
        WebReleaseStore store=new WebReleaseStore(c);
        KeyPairGenerator gen=KeyPairGenerator.getInstance("RSA");gen.initialize(2048);KeyPair keys=gen.generateKeyPair();
        JSONObject files=new JSONObject();assets(c.getAssets(),"",files,next);
        assertTrue("Fixture is a complete bundled release",files.length()>=100);
        ByteArrayOutputStream raw=new ByteArrayOutputStream();
        try(GZIPOutputStream gzip=new GZIPOutputStream(raw)){
            gzip.write(new JSONObject().put("version",next).put("files",files).toString().getBytes(StandardCharsets.UTF_8));
        }
        byte[] packed=raw.toByteArray();String hash=WebReleaseStore.sha(packed);
        byte[] metadata=new JSONObject().put("protocol",1).put("version",next).put("bytes",packed.length).put("sha256",hash).put("file","web-"+hash+".json.gz").toString().getBytes(StandardCharsets.UTF_8);
        Signature signer=Signature.getInstance("SHA256withRSA");signer.initSign(keys.getPrivate());signer.update(metadata);
        byte[] envelope=new JSONObject().put("metadata",Base64.encodeToString(metadata,Base64.NO_WRAP)).put("signature",Base64.encodeToString(signer.sign(),Base64.NO_WRAP)).toString().getBytes(StandardCharsets.UTF_8);
        try(ActivityScenario<MainActivity> scenario=ActivityScenario.launch(MainActivity.class)){
            waitForVersion(scenario,initial);
            assertEquals("true",eval(scenario,"(localStorage.setItem('bc-qa-ota','retained'),true)"));
            eval(scenario,"(()=>{window.__qaDone=false;const r=indexedDB.open('bc-qa-ota',1);r.onupgradeneeded=()=>r.result.createObjectStore('records');r.onsuccess=()=>{const t=r.result.transaction('records','readwrite');t.objectStore('records').put('pending-fixture','op');t.oncomplete=()=>{r.result.close();window.__qaDone=true;};};return true})()");
            for(int i=0;i<40&&!"true".equals(eval(scenario,"Boolean(window.__qaDone)"));i++)Thread.sleep(100);
            assertEquals("true",eval(scenario,"Boolean(window.__qaDone)"));
            byte[] corrupt=packed.clone();corrupt[corrupt.length/2]^=1;
            try{store.stageSignedBundle(envelope,keys.getPublic().getEncoded(),corrupt);fail("Corrupted update accepted");}catch(SecurityException expected){}
            assertEquals(initial,store.currentVersion());assertNull(store.activeDirectory());
            assertEquals(next,store.stageSignedBundle(envelope,keys.getPublic().getEncoded(),packed));
            assertEquals("Staging must not activate",initial,store.currentVersion());
            assertTrue(store.activateStaged());
            scenario.recreate();waitForVersion(scenario,next);
            assertEquals("true",eval(scenario,"localStorage.getItem('bc-qa-ota')==='retained'"));
            eval(scenario,"(()=>{window.__qaRead=false;const r=indexedDB.open('bc-qa-ota',1);r.onsuccess=()=>{const q=r.result.transaction('records','readonly').objectStore('records').get('op');q.onsuccess=()=>{window.__qaRead=q.result==='pending-fixture';r.result.close();};};return true})()");
            for(int i=0;i<40&&!"true".equals(eval(scenario,"Boolean(window.__qaRead)"));i++)Thread.sleep(100);
            assertEquals("true",eval(scenario,"Boolean(window.__qaRead)"));
            assertTrue(store.rollback());scenario.recreate();waitForVersion(scenario,initial);
            assertEquals("true",eval(scenario,"localStorage.getItem('bc-qa-ota')==='retained'"));
            assertNull("A replayed update is rejected",store.stageSignedBundle(envelope,keys.getPublic().getEncoded(),packed));
        }finally{
            if(!initial.equals(store.currentVersion()))store.rollback();
            c.getSharedPreferences("bc_web_release",Context.MODE_PRIVATE).edit().clear().commit();
        }
    }
}
