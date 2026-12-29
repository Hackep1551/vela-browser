package app.vela.browser;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.webkit.JavaScriptExecutionWorld;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

// One set of handlers per ordinary tab, never shared with the shell or private tabs.
final class ExtensionScripts {
    private final ArrayList<ScriptHandler> handlers = new ArrayList<>();

    private final Map<String, Runnable> ports = new HashMap<>();
    private final ExtensionStorage storage;
    ExtensionScripts(ExtensionStorage storage) {
        this.storage = storage;
    }

    void clear() {
        for (ScriptHandler handler : handlers) handler.remove();
        handlers.clear();
        for (Runnable disconnect : ports.values()) disconnect.run();
        ports.clear();
    }

    private final LinkedHashSet<Integer> extraPorts = new LinkedHashSet<>();

    // Chrome match patterns do not constrain ports. AndroidX narrows an origin
    // rule without a port to 80/443. Register visited ports on the same hosts.
    void visiting(WebView web, String url, JSONArray scripts) {
        int port = Uri.parse(url).getPort();
        if (port <= 0 || port > 65535 || !extraPorts.add(port))
            return;
        if (extraPorts.size() > 12)
            extraPorts.remove(extraPorts.iterator().next());
        clear();
        update(web, scripts);
    }

    private void addOrigin(Set<String> origins, String value) {
        origins.add(value);
        for (int port : extraPorts) origins.add(value + ":" + port);
    }

    static String kind(WebResourceRequest request) {
        if (request.isForMainFrame())
            return "main_frame";
        String dest = request.getRequestHeaders().get("Sec-Fetch-Dest");
        if (dest != null) {
            switch (dest) {
                case "iframe":
                case "frame":
                    return "sub_frame";
                case "style":
                    return "stylesheet";
                case "script":
                case "font":
                case "image":
                    return dest;
                case "video":
                case "audio":
                    return "media";
                case "empty":
                    return "xmlhttprequest";
                default:
                    break;
            }
        }
        // Older WebViews don't expose the destination header.
        String path = request.getUrl().getLastPathSegment();
        if (path == null)
            return "other";
        String suffix = path.substring(path.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT);
        switch (suffix) {
            case "js":
            case "mjs":
                return "script";
            case "css":
                return "stylesheet";
            case "png":
            case "jpg":
            case "jpeg":
            case "webp":
            case "gif":
            case "svg":
            case "avif":
            case "ico":
                return "image";
            case "woff":
            case "woff2":
            case "ttf":
                return "font";
            case "mp4":
            case "mp3":
            case "webm":
            case "ogg":
                return "media";
            case "json":
                return "xmlhttprequest";
            default:
                return "other";
        }
    }

    static boolean isolated() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD);
    }

    private Set<String> origins(JSONArray matches) {
        Set<String> origins = new HashSet<>();
        for (int i = 0; i < matches.length(); i++) {
            String pattern = matches.optString(i);
            if ("<all_urls>".equals(pattern))
                return Collections.singleton("*");
            int split = pattern.indexOf("://");
            if (split <= 0)
                continue;
            int end = pattern.indexOf('/', split + 3);
            if (end < 0)
                continue;
            String host = pattern.substring(split + 3, end);
            if ("*".equals(host))
                return Collections.singleton("*");
            String scheme = pattern.substring(0, split);
            for (String prefix : new String[] {"https", "http"}) {
                if (!scheme.equals("*") && !scheme.equals(prefix))
                    continue;
                addOrigin(origins, prefix + "://" + host);
                if (host.startsWith("*."))
                    addOrigin(origins, prefix + "://" + host.substring(2));
            }
        }
        return origins;
    }

    void update(WebView web, JSONArray scripts) {
        for (ScriptHandler handler : handlers) handler.remove();
        handlers.clear();
        Set<String> active = new HashSet<>();
        for (int i = 0; i < scripts.length(); i++) {
            JSONObject entry = scripts.optJSONObject(i);
            if (entry == null)
                continue;
            String code = entry.optString("code");
            if (code.isEmpty())
                continue;
            Set<String> allowed = origins(entry.optJSONArray("sites"));
            if (allowed.isEmpty())
                continue;
            try {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) {
                    String id = entry.optString("id");
                    JavaScriptExecutionWorld world = WebViewCompat.getExecutionWorld(web, "Vela_" + id);
                    if (entry.optBoolean("storage")) {
                        if (!ports.containsKey(id))
                            ports.put(id, storage.content(web, id, allowed, world));
                        active.add(id);
                    }
                    handlers.add(WebViewCompat.addJavaScriptOnEvent(
                            web, code, WebViewCompat.INJECTION_EVENT_DOCUMENT_START, allowed, world));
                } else if (!entry.optBoolean("storage")
                        && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                    handlers.add(WebViewCompat.addDocumentStartJavaScript(web, code, allowed));
                }
            } catch (IllegalArgumentException | UnsupportedOperationException rejected) {
                // Do not fall back to a more permissive host list or page world.
            }
        }
        for (String id : new ArrayList<>(ports.keySet()))
            if (!active.contains(id))
                ports.remove(id).run();
    }

    void finish(WebView web, JSONArray scripts) {
        if (isolated() || WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
            return;
        for (int i = 0; i < scripts.length(); i++) {
            JSONObject entry = scripts.optJSONObject(i);
            if (entry != null && !entry.optBoolean("storage"))
                web.evaluateJavascript(entry.optString("code"), null);
        }
    }
}
