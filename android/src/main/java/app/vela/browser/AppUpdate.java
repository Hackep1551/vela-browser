package app.vela.browser;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.provider.Settings;
import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

// Only Rust's signed release path can request a handoff. No URLs or file paths
// from the displayed page or download manager are accepted by this class.
final class AppUpdate {
    private final ComponentActivity activity;
    private final ActivityResultLauncher<Intent> settings, installer;
    private final Consumer<String> report;
    private final BooleanSupplier allowed;
    private String tag, digest;
    private boolean checking;

    AppUpdate(ComponentActivity activity, BooleanSupplier allowed, Consumer<String> report) {
        this.activity = activity;
        this.allowed = allowed;
        this.report = report;
        settings = activity.registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(), result -> {
                    if (tag == null)
                        return;
                    if (activity.getPackageManager().canRequestPackageInstalls())
                        verify();
                    else
                        finish("permission");
                });
        installer = activity.registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(), result -> {
                    if (tag != null)
                        finish(result.getResultCode() == Activity.RESULT_OK ? "installed" : "canceled");
                });
    }

    private File apk() {
        return new File(activity.getCacheDir(), "vela-updates/Vela.apk");
    }

    void begin(String tag, String digest) {
        if (this.tag != null)
            return;
        this.tag = tag;
        this.digest = digest;
        if (!allowed.getAsBoolean()) {
            finish("canceled");
            return;
        }
        verify();
    }

    private void finish(String status) {
        tag = digest = null;
        if (!activity.isDestroyed()) {
            apk().delete();
            report.accept(status);
        }
    }

    private void verify() {
        if (checking || activity.isDestroyed())
            return;
        checking = true;
        String version = tag, expected = digest;
        new Thread(() -> {
            boolean valid = validPackage(activity, apk(), version, expected);
            activity.runOnUiThread(() -> {
                checking = false;
                if (activity.isDestroyed() || activity.isFinishing())
                    return;
                if (!valid)
                    finish("invalid");
                else if (!allowed.getAsBoolean())
                    finish("canceled");
                else
                    handoff();
            });
        }, "Vela-verify-apk").start();
    }

    private void handoff() {
        try {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                report.accept("permissionNeeded");
                settings.launch(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())));
                return;
            }
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", apk());
            Intent intent = new Intent(Intent.ACTION_VIEW)
                                    .setDataAndType(uri, "application/vnd.android.package-archive")
                                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    .putExtra(Intent.EXTRA_RETURN_RESULT, true);
            report.accept("installer");
            installer.launch(intent);
        } catch (RuntimeException denied) {
            finish("permission");
        }
    }

    @SuppressWarnings("deprecation")
    static boolean validPackage(ComponentActivity activity, File apk, String tag, String expected) {
        try {
            if (!apk.isFile() || apk.length() == 0 || apk.length() > 96L * 1024 * 1024)
                return false;
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            try (FileInputStream stream = new FileInputStream(apk)) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = stream.read(buffer)) > 0) hash.update(buffer, 0, count);
            }
            StringBuilder hex = new StringBuilder();
            for (byte value : hash.digest()) {
                hex.append(Character.forDigit((value & 255) >>> 4, 16));
                hex.append(Character.forDigit(value & 15, 16));
            }
            if (!expected.contentEquals(hex))
                return false;
            PackageManager pm = activity.getPackageManager();
            int flags = PackageManager.GET_SIGNING_CERTIFICATES;
            PackageInfo installed = pm.getPackageInfo(activity.getPackageName(), flags);
            PackageInfo next = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (next == null || !installed.packageName.equals(next.packageName)
                    || !tag.equals("v" + next.versionName)
                    || next.getLongVersionCode() <= installed.getLongVersionCode()
                    || installed.signingInfo == null || next.signingInfo == null)
                return false;
            Signature[] current = installed.signingInfo.getApkContentsSigners();
            Signature[] update = next.signingInfo.getApkContentsSigners();
            return current != null && current.length > 0 && Arrays.equals(current, update);
        } catch (Exception invalid) {
            return false;
        }
    }
}
