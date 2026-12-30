package app.vela.browser;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.File;
import java.io.InputStream;
import java.util.function.Consumer;

/** The camera app gets a temporary URI for one photo. Vela never requests camera access. */
final class PairReader {
    private final ComponentActivity activity;
    private final ActivityResultLauncher<Uri> camera;
    private final ActivityResultLauncher<String[]> photo;
    private final Consumer<String> result;
    private final File file;
    private boolean busy;

    PairReader(ComponentActivity activity, Consumer<String> result) {
        this.activity = activity;
        this.result = result;
        file = new File(activity.getCacheDir(), "vela-pair/invite.jpg");
        camera = activity.registerForActivityResult(new ActivityResultContracts.TakePicture(),
                saved -> read(saved ? Uri.fromFile(file) : null, true));
        photo = activity.registerForActivityResult(new ActivityResultContracts.OpenDocument(),
                uri -> read(uri != null && "content".equals(uri.getScheme()) ? uri : null, false));
        if (!activity.isChangingConfigurations()) file.delete();
    }

    void scan(boolean gallery) {
        if (busy) return;
        busy = true;
        try {
            if (gallery) {
                photo.launch(new String[]{"image/jpeg", "image/png", "image/webp"});
            } else {
                File dir = file.getParentFile();
                if (dir == null || (!dir.isDirectory() && !dir.mkdirs())) throw new IllegalStateException();
                file.delete();
                camera.launch(FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", file));
            }
        } catch (RuntimeException failure) {
            busy = false;
            result.accept("");
        }
    }

    private void read(Uri uri, boolean captured) {
        if (uri == null) {
            if (captured) file.delete();
            busy = false;
            return;
        }
        new Thread(() -> {
            String value = "";
            try {
                String code = decode(uri);
                if (code != null && code.matches("VELA1-([A-Za-z0-9_-]{64}|[A-Za-z0-9_-]{72})"))
                    value = code;
            } catch (Exception ignored) {
            } finally {
                if (captured) file.delete();
            }
            String code = value;
            activity.runOnUiThread(() -> {
                busy = false;
                if (!activity.isDestroyed() && !activity.isFinishing()) result.accept(code);
            });
        }, "vela-qr").start();
    }

    private String decode(Uri uri) throws Exception {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        try (InputStream src = activity.getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(src, null, options);
        }
        int longest = Math.max(options.outWidth, options.outHeight);
        if (longest < 72 || longest > 24000) return null;
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (longest / options.inSampleSize > 1500) options.inSampleSize *= 2;
        try (InputStream src = activity.getContentResolver().openInputStream(uri)) {
            Bitmap image = BitmapFactory.decodeStream(src, null, options);
            if (image == null) return null;
            int width = image.getWidth(), height = image.getHeight();
            if ((long)width * height > 2400000) { image.recycle(); return null; }
            int[] pixels = new int[width * height];
            image.getPixels(pixels, 0, width, 0, 0, width, height);
            image.recycle();
            RGBLuminanceSource source = new RGBLuminanceSource(width, height, pixels);
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
        }
    }
}
