package dev.robvg9.battlecruiser;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePasswordRequest;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPasswordOption;
import androidx.credentials.PasswordCredential;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialException;
import java.util.Collections;

/** Device credential provider only. No private store, credential logs or network. */
final class NativePasswordManager {
    interface SaveResult { void finished(boolean saved); }
    interface FillResult { void finished(String id, String password); }

    private final Activity activity;
    private CancellationSignal pending;

    NativePasswordManager(Activity activity) { this.activity = activity; }

    private CancellationSignal begin() {
        if (pending != null) return null;
        pending = new CancellationSignal();
        return pending;
    }

    private boolean finish(CancellationSignal request) {
        if (pending != request) return false;
        pending = null;
        return !request.isCanceled() && !activity.isFinishing() && !activity.isDestroyed();
    }

    void cancel() {
        CancellationSignal request = pending;
        pending = null;
        if (request != null) request.cancel();
    }

    boolean save(String id, String password, SaveResult result) {
        CancellationSignal request = begin();
        if (request == null) return false;
        try {
            // No origin override, no silent auto-selection; system owns consent.
            CreatePasswordRequest credential = new CreatePasswordRequest(id, password, null, false, false);
            CredentialManager.create(activity).createCredentialAsync(activity, credential,
                request, activity::runOnUiThread,
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                    @Override public void onResult(CreateCredentialResponse response) {
                        if (finish(request)) result.finished(true);
                    }
                    @Override public void onError(CreateCredentialException error) {
                        if (finish(request)) result.finished(false);
                    }
                });
            return true;
        } catch (RuntimeException failure) {
            if (finish(request)) result.finished(false);
            return false;
        }
    }

    boolean fill(FillResult result) {
        CancellationSignal request = begin();
        if (request == null) return false;
        try {
            GetCredentialRequest credential = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetPasswordOption(Collections.emptySet(), false, Collections.emptySet()))
                .build();
            CredentialManager.create(activity).getCredentialAsync(activity, credential,
                request, activity::runOnUiThread,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse response) {
                        if (!finish(request)) return;
                        if (response.getCredential() instanceof PasswordCredential) {
                            PasswordCredential password = (PasswordCredential) response.getCredential();
                            result.finished(password.getId(), password.getPassword());
                        } else result.finished(null, null);
                    }
                    @Override public void onError(GetCredentialException error) {
                        if (finish(request)) result.finished(null, null);
                    }
                });
            return true;
        } catch (RuntimeException failure) {
            if (finish(request)) result.finished(null, null);
            return false;
        }
    }
}
