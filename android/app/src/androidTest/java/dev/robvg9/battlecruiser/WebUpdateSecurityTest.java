package dev.robvg9.battlecruiser;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import android.util.Base64;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.security.*;
import java.io.File;
import java.nio.charset.StandardCharsets;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class WebUpdateSecurityTest {
    @Test public void authenticMetadataAcceptedAndTamperingRejected() throws Exception {
        KeyPairGenerator gen=KeyPairGenerator.getInstance("RSA");gen.initialize(2048);
        KeyPair pair=gen.generateKeyPair();
        String hash=WebReleaseStore.sha("fixture".getBytes(StandardCharsets.UTF_8));
        JSONObject metadata=new JSONObject().put("protocol",1).put("version","9.5.202").put("bytes",7)
            .put("sha256",hash).put("file","web-"+hash+".json.gz");
        byte[] payload=metadata.toString().getBytes(StandardCharsets.UTF_8);
        Signature signer=Signature.getInstance("SHA256withRSA");signer.initSign(pair.getPrivate());signer.update(payload);
        JSONObject envelope=new JSONObject().put("metadata",Base64.encodeToString(payload,Base64.NO_WRAP))
            .put("signature",Base64.encodeToString(signer.sign(),Base64.NO_WRAP));
        assertEquals("9.5.202",WebReleaseStore.verifyMetadata(envelope.toString().getBytes(StandardCharsets.UTF_8),pair.getPublic().getEncoded()).getString("version"));
        envelope.put("metadata",Base64.encodeToString(metadata.put("version","9.5.203").toString().getBytes(StandardCharsets.UTF_8),Base64.NO_WRAP));
        try{WebReleaseStore.verifyMetadata(envelope.toString().getBytes(StandardCharsets.UTF_8),pair.getPublic().getEncoded());fail("Unsigned alteration accepted");}catch(SecurityException expected){}
        assertTrue(WebReleaseStore.newer("9.5.202","9.5.201"));
        assertFalse(WebReleaseStore.newer("9.5.200","9.5.201"));
    }
    @Test public void packagePathsCannotEscapeLocalReleaseDirectory() throws Exception {
        File root=new File(InstrumentationRegistry.getInstrumentation().getTargetContext().getFilesDir(),"web-update-test");
        assertEquals(new File(root,"js/app.js").getCanonicalPath(),WebReleaseStore.checkedFile(root,"js/app.js").getCanonicalPath());
        for(String path:new String[]{"../secret","/absolute","a/../../b","a//b","a\\b"}) {
            try{WebReleaseStore.checkedFile(root,path);fail("Unsafe path accepted: "+path);}catch(java.io.IOException expected){}
        }
    }
}
