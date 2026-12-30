package app.vela.browser;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonToken;
import android.webkit.WebView;
import androidx.webkit.JavaScriptExecutionWorld;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.json.JSONArray;

// Only the extension's own offline origin or its isolated world receives this
// object. The ID is bound by the host and is never taken from the message.
final class ExtensionStorage {
    private static final String PORT = "__velaExtensionLocal";
    private static final int MAX_BYTES = 512 * 1024;
    private static final int MAX_KEYS = 1024;
    private static final int SYNC_BYTES = 102_400;
    private static final int SYNC_ITEM_BYTES = 8192;
    private static final int SYNC_KEYS = 512;
    private final SharedPreferences disk;
    private final Set<Client> clients = new HashSet<>();

    ExtensionStorage(Context context) {
        disk = context.getSharedPreferences("extension-local", Context.MODE_PRIVATE);
    }

    void forget(String id) {
        for (Client client : new ArrayList<>(clients))
            if (client.id.equals(id))
                client.close();
        disk.edit().remove(id).remove(syncKey(id)).apply();
    }

    // Local records from older Vela versions keep their original keys.
    // Host-issued extension IDs never contain dots. There is no cloud account.
    private static String syncKey(String id) {
        return id + ".sync";
    }

    private static void checkSyncQuota(Map<String, String> entries) throws IOException {
        if (entries.size() > SYNC_KEYS)
            throw new IOException();
        int total = 0;
        for (Map.Entry<String, String> entry : entries.entrySet()) {
            int size = entry.getKey().getBytes(StandardCharsets.UTF_8).length
                    + entry.getValue().getBytes(StandardCharsets.UTF_8).length;
            total += size;
            if (size > SYNC_ITEM_BYTES || total > SYNC_BYTES)
                throw new IOException();
        }
    }

    // The wire format is a flat array of strings. Values are opaque JSON
    // written and interpreted only by extensions. Never parse nested JS input.
    private static ArrayList<String> read(String line) throws IOException {
        if (line == null || line.length() > MAX_BYTES * 2)
            throw new IOException();
        ArrayList<String> values = new ArrayList<>();
        try (JsonReader r = new JsonReader(new StringReader(line))) {
            r.beginArray();
            while (r.hasNext()) {
                if (values.size() >= 2 * MAX_KEYS + 2 || r.peek() != JsonToken.STRING)
                    throw new IOException();
                values.add(r.nextString());
            }
            r.endArray();
            if (r.peek() != JsonToken.END_DOCUMENT)
                throw new IOException();
        }
        return values;
    }

    private static JSONArray flatten(Map<String, String> values, JSONArray result) {
        for (Map.Entry<String, String> e : values.entrySet()) result.put(e.getKey()).put(e.getValue());
        return result;
    }

    private JSONArray run(Client client, JavaScriptReplyProxy proxy, ArrayList<String> args)
            throws IOException {
        String call = args.get(0);
        String action = args.get(1);
        JSONArray ok = new JSONArray().put(call).put("ok");
        if ("listen".equals(action)) {
            client.proxies.add(proxy);
            if (client.proxies.size() > 32)
                client.proxies.remove(client.proxies.iterator().next());
            return ok;
        }
        boolean sync = action.startsWith("sync.");
        if (sync)
            action = action.substring("sync.".length());
        String record = sync ? syncKey(client.id) : client.id;
        Map<String, String> old = new LinkedHashMap<>();
        String saved = disk.getString(record, null);
        if (saved != null) {
            ArrayList<String> fields =
                    read(new String(Base64.decode(saved, Base64.NO_WRAP), StandardCharsets.UTF_8));
            for (int i = 0; i < fields.size(); i += 2) old.put(fields.get(i), fields.get(i + 1));
        }
        if ("get".equals(action))
            return flatten(old, ok);
        Map<String, String> next = new LinkedHashMap<>(old);
        switch (action) {
            case "clear":
                next.clear();
                break;
            case "remove":
                for (int i = 2; i < args.size(); i++) next.remove(args.get(i));
                break;
            case "set":
                if (args.size() % 2 != 0)
                    throw new IOException();
                for (int i = 2; i < args.size(); i += 2) next.put(args.get(i), args.get(i + 1));
                break;
            default:
                throw new IOException();
        }
        if (old.equals(next))
            return ok;
        if (sync)
            checkSyncQuota(next);
        byte[] bytes = flatten(next, new JSONArray()).toString().getBytes(StandardCharsets.UTF_8);
        if (next.size() > MAX_KEYS || bytes.length > MAX_BYTES)
            throw new IOException();
        disk.edit().putString(record, Base64.encodeToString(bytes, Base64.NO_WRAP)).apply();
        JSONArray diff = new JSONArray().put("").put(sync ? "sync.change" : "change");
        Set<String> keys = new HashSet<>(old.keySet());
        keys.addAll(next.keySet());
        for (String key : keys)
            if (!Objects.equals(old.get(key), next.get(key))) {
                diff.put(key).put(old.get(key)).put(next.get(key));
            }
        String delta = diff.toString();
        for (Client other : clients)
            if (other.id.equals(client.id))
                other.broadcast(delta);
        return ok;
    }

    final class Client implements WebViewCompat.WebMessageListener {
        private final String id;
        private final Set<JavaScriptReplyProxy> proxies = new LinkedHashSet<>();
        private Client(String id) {
            this.id = id;
        }
        void close() {
            proxies.clear();
            clients.remove(this);
        }
        void broadcast(String text) {
            proxies.removeIf(proxy -> !send(proxy, text));
        }
        private boolean send(JavaScriptReplyProxy proxy, String text) {
            try {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
                    return false;
                proxy.postMessage(text);
                return true;
            } catch (RuntimeException closed) {
                return false;
            }
        }
        @Override
        public void onPostMessage(WebView view, WebMessageCompat message, Uri origin, boolean main,
                JavaScriptReplyProxy proxy) {
            if (!clients.contains(this)
                    || !("https".equals(origin.getScheme()) || "http".equals(origin.getScheme())))
                return;
            String call = "";
            try {
                ArrayList<String> args = read(message.getData());
                if (args.size() < 2 || !args.get(0).matches("[0-9]{1,12}"))
                    return;
                call = args.get(0);
                send(proxy, run(this, proxy, args).toString());
            } catch (IOException | RuntimeException rejected) {
                send(proxy, new JSONArray().put(call).put("error").toString());
            }
        }
    }

    Client panel(WebView web, String id, Set<String> origins) {
        Client client = new Client(id);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, PORT, origins, client);
        } else {
            throw new UnsupportedOperationException();
        }
        clients.add(client);
        return client;
    }

    Runnable content(WebView web, String id, Set<String> origins, JavaScriptExecutionWorld world) {
        Client client = new Client(id);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) {
            WebViewCompat.addWebMessageListener(web, PORT, origins, world, client);
        } else {
            throw new UnsupportedOperationException();
        }
        clients.add(client);
        return () -> {
            client.close();
            if (WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD))
                WebViewCompat.removeWebMessageListener(web, world, PORT);
        };
    }
}
