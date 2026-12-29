package app.vela.browser;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;

// A separate, network-disabled WebView. Its origin is fresh on every install.
// Never attach the browser's IPC, assistant, file picker or form scripts here.
final class ExtensionPanel {
    private final Activity activity;
    private final ExtensionStorage storage;
    private ExtensionStorage.Client connection;
    private final SharedPreferences origins;
    private AlertDialog dialog;

    ExtensionPanel(Activity activity, ExtensionStorage storage) {
        this.storage = storage;
        this.activity = activity;
        origins = activity.getSharedPreferences("extension-panels", Context.MODE_PRIVATE);
    }

    void close() {
        if (dialog != null)
            dialog.dismiss();
        if (connection != null)
            connection.close();
        connection = null;
    }

    void forget(String id) {
        close();
        String origin = origins.getString(id, null);
        if (origin == null)
            return;
        origins.edit().remove(id).apply();
        WebStorage.getInstance().deleteOrigin(origin);
    }

    private static String api(Activity activity, String asset) throws IOException {
        try (InputStream in = activity.getAssets().open(asset);
                ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) bytes.write(buf, 0, n);
            return bytes.toString("UTF-8").trim().replaceFirst(";\\s*$", "");
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    boolean show(JSONObject request) {
        String id = request.optString("id");
        if (!id.matches("[a-p]{32}")
                || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
            return false;
        close();
        File folder = new File(activity.getNoBackupFilesDir(), "Extensions/" + id + "/package");
        String origin = origins.getString(id, null);
        if (origin == null) {
            origin = "https://" + UUID.randomUUID() + ".vela-panel.invalid";
            origins.edit().putString(id, origin).apply();
        }
        WebView web = new WebView(activity);
        try {
            LocalFiles files = new LocalFiles(folder, origin);
            String page =
                    Uri.parse(origin).buildUpon().path("/" + request.getString("file")).build().toString();
            if (files.file(Uri.parse(page)) == null)
                throw new IOException();
            JSONObject manifest = new JSONObject(new String(
                    Files.readAllBytes(new File(folder, "manifest.json").toPath()), StandardCharsets.UTF_8));
            boolean hasStorage = request.optBoolean("storage");
            String local = hasStorage ? api(activity, "extension-storage.js") : "null";
            String script = "(" + api(activity, "extension-api.js") + ")(" + JSONObject.quote(id)
                    + ",JSON.parse(" + JSONObject.quote(manifest.toString()) + ")," + local + ");";
            WebSettings settings = web.getSettings();
            settings.setAllowContentAccess(false);
            settings.setAllowFileAccess(false);
            settings.setBlockNetworkLoads(true);
            settings.setGeolocationEnabled(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setDomStorageEnabled(true);
            settings.setJavaScriptEnabled(true);
            web.setSaveEnabled(false);
            web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            web.setDownloadListener((url, agent, disposition, mime, length) -> {});
            web.setWebViewClient(files);
            if (hasStorage) {
                connection = storage.panel(web, id, Collections.singleton(origin));
            }
            final ExtensionStorage.Client client = connection;
            WebViewCompat.addDocumentStartJavaScript(web, script, Collections.singleton(origin));
            FrameLayout frame = new FrameLayout(activity);
            int height = (int) (activity.getResources().getDisplayMetrics().heightPixels * 0.6);
            frame.addView(web, new FrameLayout.LayoutParams(-1, height));
            dialog = new AlertDialog.Builder(activity)
                             .setTitle("Расширение · " + request.getString("name"))
                             .setView(frame)
                             .setPositiveButton("Закрыть", null)
                             .create();
            AlertDialog current = dialog;
            files.onGone = current::dismiss;
            dialog.setOnDismissListener(ignored -> {
                if (client != null)
                    client.close();
                if (connection == client)
                    connection = null;
                frame.removeView(web);
                web.destroy();
                if (dialog == current)
                    dialog = null;
            });
            dialog.show();
            web.loadUrl(page);
            return true;
        } catch (Exception rejected) {
            if (web.getParent() == null)
                web.destroy();
            close();
            return false;
        }
    }

    private static final class LocalFiles extends WebViewClient {
        Runnable onGone;
        @Override
        public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
            if (onGone != null)
                onGone.run();
            else
                web.destroy();
            return true;
        }
        private final File root;
        private final String authority;
        private final Map<String, String> headers = new HashMap<>();
        LocalFiles(File root, String origin) throws IOException {
            this.root = root.getCanonicalFile();
            authority = Uri.parse(origin).getAuthority();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Content-Security-Policy",
                    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' "
                            + "data:; font-src 'self' data:; connect-src 'self'; worker-src 'none'; "
                            + "form-action "
                            + "'none'; base-uri 'none'; frame-ancestors 'none'");
        }

        File file(Uri url) throws IOException {
            String path = url.getPath();
            if (!"https".equals(url.getScheme()) || !authority.equals(url.getAuthority()) || path == null
                    || !path.startsWith("/"))
                return null;
            File asset = new File(root, path.substring(1)).getCanonicalFile();
            if (!asset.getPath().startsWith(root.getPath() + File.separator) || !asset.isFile())
                return null;
            return asset;
        }
        @Override
        public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
            Uri url = request.getUrl();
            return !"https".equals(url.getScheme()) || !authority.equals(url.getAuthority());
        }
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
            try {
                File file = file(request.getUrl());
                if (file != null && "GET".equals(request.getMethod())) {
                    String name = file.getName();
                    String mime = URLConnection.guessContentTypeFromName(name);
                    if (name.endsWith(".js") || name.endsWith(".mjs"))
                        mime = "text/javascript";
                    if (name.endsWith(".css"))
                        mime = "text/css";
                    if (name.endsWith(".html") || name.endsWith(".htm"))
                        mime = "text/html";
                    return new WebResourceResponse(mime == null ? "application/octet-stream" : mime, "UTF-8",
                            200, "OK", headers, new FileInputStream(file));
                }
            } catch (IOException ignored) {
            }
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", Collections.emptyMap(),
                    new ByteArrayInputStream(new byte[0]));
        }
    }
}
