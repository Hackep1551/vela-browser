package app.vela.browser;

import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** This object lives in the host process and is never exposed to a WebView. */
final class NativeBridge {
    static {
        System.loadLibrary("vela");
    }
    static final int COMMAND = 0, RESULT = 1, NAVIGATION = 2, SUSPEND = 3, RESUME = 4, DRAIN = 5, NETWORK_READY = 6;
    private final File directory;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean scheduled = new AtomicBoolean();
    private volatile Runnable drain;

    NativeBridge(File directory, Runnable drain) {
        this.directory = directory;
        this.drain = drain;
    }

    native boolean start(String root, String cache, String address, boolean testing, boolean protectedWindow);
    native void close();
    native boolean allowed(String url, boolean protectedWindow, boolean tor);
    native boolean blocked(String url, String initiatorHost, String resource, String method, String site);
    native String watch(boolean testing);
    native String exchange(int kind, String data, long ticket, String url, long tab, long document);

    void release() {
        drain = null;
        close();
        handler.removeCallbacksAndMessages(null);
    }

    // Called by Rust from the worker threads. All WebView access remains on the main thread.
    private void wake() {
        if (scheduled.compareAndSet(false, true)) {
            handler.post(() -> {
                scheduled.set(false);
                Runnable task = drain;
                if (task != null)
                    task.run();
            });
        }
    }

    private String alias(String name) {
        if (!"assistant".equals(name) && !"wallet".equals(name) && !"devices".equals(name) && !"chatgpt".equals(name))
            throw new IllegalArgumentException();
        return "vela." + name + ".v1";
    }

    private SecretKey key(String alias, boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(alias))
            return (SecretKey) store.getKey(alias, null);
        if (!create)
            return null;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec
                               .Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                               .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                               .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                               .setKeySize(256)
                               .build());
        return generator.generateKey();
    }

    private synchronized byte[] readSecret(String name) {
        try {
            String label = alias(name);
            AtomicFile file = new AtomicFile(new File(directory, label));
            if (!file.getBaseFile().exists())
                return new byte[0];
            if (file.getBaseFile().length() > 24576)
                return null;
            byte[] encoded = file.readFully();
            if (encoded.length < 28)
                return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(label, false), new GCMParameterSpec(128, encoded, 0, 12));
            cipher.updateAAD(label.getBytes(StandardCharsets.UTF_8));
            return cipher.doFinal(encoded, 12, encoded.length - 12);
        } catch (Exception ex) {
            return null;
        }
    }

    private synchronized boolean writeSecret(String name, byte[] data) {
        String label = alias(name);
        AtomicFile file = new AtomicFile(new File(directory, label));
        FileOutputStream stream = null;
        try {
            if (data.length == 0) {
                KeyStore store = KeyStore.getInstance("AndroidKeyStore");
                store.load(null);
                if (store.containsAlias(label))
                    store.deleteEntry(label);
                file.delete();
                return !file.getBaseFile().exists();
            }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(label, true));
            cipher.updateAAD(label.getBytes(StandardCharsets.UTF_8));
            if (cipher.getIV().length != 12)
                return false;
            byte[] encoded = cipher.doFinal(data);
            stream = file.startWrite();
            stream.write(cipher.getIV());
            stream.write(encoded);
            file.finishWrite(stream);
            return true;
        } catch (Exception ex) {
            if (stream != null)
                file.failWrite(stream);
            return false;
        } finally {
            Arrays.fill(data, (byte) 0);
        }
    }
}
