package dev.robvg9.battlecruiser;

import android.net.Uri;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class WhatsAppGroupInviteTest {
    @Test public void acceptsOnlyHttpsGroupInviteLinks() {
        assertTrue(MainActivity.isWhatsAppGroupInvite(
            Uri.parse("https://chat.whatsapp.com/AbCdEfGh12345678")));
        assertTrue(MainActivity.isWhatsAppGroupInvite(
            Uri.parse("https://chat.whatsapp.com/AbCdEfGh_12345678?mode=invite")));
        assertTrue(MainActivity.isWhatsAppGroupInvite(
            Uri.parse("https://chat.whatsapp.com/AbCdEfGh12345678/")));
    }

    @Test public void rejectsOtherHostsAndUnsafeUrlParts() {
        String[] rejected = {
            "http://chat.whatsapp.com/AbCdEfGh12345678",
            "https://whatsapp.com/AbCdEfGh12345678",
            "https://example.com/AbCdEfGh12345678",
            "https://chat.whatsapp.com.evil.example/AbCdEfGh12345678",
            "https://user@chat.whatsapp.com/AbCdEfGh12345678",
            "https://chat.whatsapp.com/AbCdEfGh12345678#fragment",
            "https://chat.whatsapp.com/short",
            "https://chat.whatsapp.com/a".repeat(150)
        };
        for (String url : rejected) {
            assertFalse("Unexpected accepted invite: " + url,
                MainActivity.isWhatsAppGroupInvite(Uri.parse(url)));
        }
    }

    @Test public void rejectsNullUri() {
        assertFalse(MainActivity.isWhatsAppGroupInvite(null));
    }
}
