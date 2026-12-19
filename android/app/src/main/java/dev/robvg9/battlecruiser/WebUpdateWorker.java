package dev.robvg9.battlecruiser;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import androidx.work.Data;

import java.io.IOException;
import java.util.concurrent.TimeUnit;

/**
 * Checks for signed web releases whenever BattleCruiser starts.
 * WorkManager keeps the request across process death/reboot and waits for
 * connectivity. WebReleaseStore persists the partial archive and resumes it
 * with HTTP Range requests after connectivity returns.
 */
public final class WebUpdateWorker extends Worker {
    public static final String UNIQUE_WORK_NAME = "battlecruiser-auto-web-update";
    private static final String PREFS = "bc_web_release";
    private static final String KEY_STATE = "auto_update_state";
    private static final String KEY_DOWNLOADED = "auto_update_downloaded_bytes";
    private static final String KEY_TOTAL = "auto_update_total_bytes";

    public WebUpdateWorker(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    public static void enqueue(@NonNull Context context) {
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(WebUpdateWorker.class)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(context.getApplicationContext())
            .enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.KEEP, request);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_STATE, "checking").apply();
        try {
            WebReleaseStore releases = new WebReleaseStore(context);
            if (!releases.configured()) {
                prefs.edit().putString(KEY_STATE, "unconfigured").apply();
                return Result.failure();
            }

            final int[] lastReported = new int[] { -65536 };
            String version = releases.stageLatest((downloaded, total) -> {
                if (isStopped()) return;
                if (downloaded - lastReported[0] < 65536 && downloaded < total) return;
                lastReported[0] = downloaded;
                prefs.edit()
                    .putString(KEY_STATE, "downloading")
                    .putInt(KEY_DOWNLOADED, downloaded)
                    .putInt(KEY_TOTAL, total)
                    .apply();
                setProgressAsync(new Data.Builder()
                    .putString("state", "downloading")
                    .putInt("downloadedBytes", downloaded)
                    .putInt("totalBytes", total)
                    .build());
            });

            if (isStopped()) return Result.retry();
            if (version == null) {
                prefs.edit()
                    .putString(KEY_STATE, "up_to_date")
                    .putInt(KEY_DOWNLOADED, 0)
                    .putInt(KEY_TOTAL, 0)
                    .apply();
                setProgressAsync(new Data.Builder().putString("state", "up_to_date").build());
                return Result.success();
            }

            prefs.edit()
                .putString(KEY_STATE, "ready")
                .putString("auto_update_ready_version", version)
                .putInt(KEY_DOWNLOADED, 0)
                .putInt(KEY_TOTAL, 0)
                .apply();
            setProgressAsync(new Data.Builder()
                .putString("state", "ready")
                .putString("version", version)
                .build());
            return Result.success();
        } catch (WebReleaseStore.DownloadUnavailableException interrupted) {
            if (isStopped()) return Result.retry();
            prefs.edit().putString(KEY_STATE, "waiting_for_network").apply();
            return Result.retry();
        } catch (IOException invalidRelease) {
            if (isStopped()) return Result.retry();
            prefs.edit()
                .putString(KEY_STATE, "failed")
                .putString("auto_update_error", safeMessage(invalidRelease))
                .apply();
            return Result.failure();
        } catch (SecurityException invalidSignature) {
            prefs.edit()
                .putString(KEY_STATE, "failed")
                .putString("auto_update_error", safeMessage(invalidSignature))
                .apply();
            return Result.failure();
        } catch (Exception failure) {
            if (isStopped()) return Result.retry();
            prefs.edit()
                .putString(KEY_STATE, "failed")
                .putString("auto_update_error", safeMessage(failure))
                .apply();
            return Result.failure();
        }
    }

    private static String safeMessage(Exception error) {
        String message = error == null ? null : error.getMessage();
        if (message == null || message.trim().isEmpty()) return "No se pudo comprobar la actualizacion.";
        return message.length() > 240 ? message.substring(0, 240) : message;
    }
}
