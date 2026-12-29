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

    @Test public void acceptsPrivateClickToChatWithInternationalPhone() {
        assertTrue(MainActivity.isWhatsAppDirectContact(Uri.parse("https://wa.me/14155552671")));
        assertTrue(MainActivity.isWhatsAppDirectContact(Uri.parse("https://wa.me/14155552671?text=Hola%20Robert")));
        assertTrue(MainActivity.isWhatsAppDirectContact(Uri.parse("https://wa.me/14155552671/")));
    }

    @Test public void rejectsUnsafeOrNonPrivateContactLinks() {
        String[] rejected = {
            "http://wa.me/14155552671",
            "https://wa.me/+14155552671",
            "https://wa.me/0123456789",
            "https://wa.me/1234567",
            "https://wa.me/1234567890123456",
            "https://wa.me/14155552671?redirect=https://example.com",
            "https://wa.me/14155552671#fragment",
            "https://wa.me.evil.example/14155552671",
            "https://user@wa.me/14155552671",
            "https://wa.me/14155552671?text=" + "x".repeat(520),
            "https://chat.whatsapp.com/AbCdEfGh12345678"
        };
        for (String url : rejected) {
            assertFalse("Unexpected accepted contact: " + url,
                MainActivity.isWhatsAppDirectContact(Uri.parse(url)));
        }
    }

    @Test public void rejectsNullUri() {
        assertFalse(MainActivity.isWhatsAppGroupInvite(null));
        assertFalse(MainActivity.isWhatsAppDirectContact(null));
    }
}
