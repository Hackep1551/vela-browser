package app.vela.browser;

import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebHistoryItem;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.ProfileStore;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import java.io.File;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class BrowserActivity extends ComponentActivity {
    private final boolean protectedWindow = this instanceof ProtectedActivity;
    private volatile boolean torRoute;
    private long routeToken;
    private volatile String probe;
    private String marker;
    private boolean routeReady;
    private static final String ORIGIN = "https://vela.browser";
    private static final String EPHEMERAL = "vela-private-";
    private final ActivityResultLauncher<String[]> chooseDocument =
            registerForActivityResult(new ActivityResultContracts.OpenDocument(), this::selectedFile);
    private final AppUpdate appUpdate = new AppUpdate(this, this::canUpdate, this::updateStatus);
    private PairReader pairReader;
    private ExtensionPanel extensionPanel;
    private ExtensionStorage extensionStorage;
    private volatile boolean filtering, shield;
    private JSONArray extensionScripts = new JSONArray();
    private final Map<Long, Tab> tabs = new HashMap<>();
    private NativeBridge bridge;
    private PairNetwork pairNetwork;
    private WebView shell;
    private FrameLayout screen, root;
    private GuestLayer layer, companionLayer;
    private Tab companion;
    private Tab shown;
    private View media;
    private WebChromeClient.CustomViewCallback endMedia;
    private ValueCallback<Uri[]> picker;
    private WebView pickerOwner;
    private long nextDocument;
    private String incognito, watch;
    private boolean privateSupported, testing, loaded, paused, finishing, protectedUi, pagePrivate;
    private String pendingLink;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (protectedWindow && saved != null) {
            finish();
            return;
        }
        if (!protectedWindow) {
            pairReader = new PairReader(this, code -> {
                if (!pagePrivate && !finishing) ui("deviceScan", "code", code);
            });
        }
        testing = BuildConfig.DEBUG && getIntent().getBooleanExtra("velaTest", false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        screen = new FrameLayout(this);
        root = new FrameLayout(this);
        screen.setBackgroundColor(Color.rgb(16, 25, 37));
        screen.addView(root, match());
        setContentView(screen);
        configureInsets();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                navigateBack();
            }
        });
        extensionStorage = new ExtensionStorage(this);
        extensionPanel = new ExtensionPanel(this, extensionStorage);
        File data = getNoBackupFilesDir();
        if (protectedWindow) {
            data = new File(data, "Protected");
            if (!data.isDirectory() && !data.mkdir()) {
                unavailable("Не удалось открыть отдельный профиль.");
                return;
            }
        }
        bridge = new NativeBridge(data, () -> exchange(NativeBridge.DRAIN, "", 0));
        privateSupported = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);
        clearPrivateProfiles();
        if (!bridge.start(data.getAbsolutePath(), getCacheDir().getAbsolutePath(), incoming(getIntent()),
                    testing, protectedWindow)) {
            unavailable("Не удалось открыть профиль Vela.");
            return;
        }
        watch = bridge.watch(testing);
        shell = new WebView(this);
        shell.setBackgroundColor(Color.TRANSPARENT);
        configure(shell, true);
        shell.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        shell.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if ("data".equals(request.getUrl().getScheme()))
                    return null;
                return shellResource(request);
            }
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                unavailable("Интерфейс Vela остановлен. Откройте приложение заново.");
                return true;
            }
        });
        shell.setWebChromeClient(new Chrome(null));
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(shell, "ipc", Collections.singleton(ORIGIN),
                    (view, message, origin, mainFrame, replyProxy) -> {
                        if (view != shell || !mainFrame || !ORIGIN.equals(origin.toString()) || finishing)
                            return;
                        String payload = message.getData();
                        if (payload != null && payload.length() <= 330000)
                            exchange(NativeBridge.COMMAND, payload, 0);
                    });
        } else {
            unavailable("Обновите Android System WebView, чтобы запустить Vela.");
            return;
        }
        root.addView(shell, match());
        layer = addGuestLayer();
        companionLayer = addGuestLayer();
        shell.loadUrl(ORIGIN + "/");
    }

    private GuestLayer addGuestLayer() {
        GuestLayer pane = new GuestLayer(this);
        pane.setOnPanePress(this::focusPane);
        pane.setVisibility(View.INVISIBLE);
        root.addView(pane, match());
        return pane;
    }

    private void focusPane(GuestLayer pressed) {
        if (pressed == companionLayer && companion != null && !paused && !finishing)
            ui("focus", "id", companion.id);
    }

    private WebResourceResponse shellResource(WebResourceRequest request) {
        if (!"GET".equals(request.getMethod()))
            return blocked();
        String url = request.getUrl().toString();
        String file;
        String type;
        if (request.isForMainFrame()) {
            if (!(ORIGIN + "/").equals(url))
                return blocked();
            file = "vela.html";
            type = "text/html";
        } else {
            if (!url.startsWith(ORIGIN + "/theme/"))
                return blocked();
            file = url.substring(ORIGIN.length() + 1);
            switch (file) {
                case "theme/north.webp":
                case "theme/dawn.webp":
                case "theme/orbit.webp":
                case "theme/north-thumb.webp":
                case "theme/dawn-thumb.webp":
                case "theme/orbit-thumb.webp":
                    type = "image/webp";
                    break;
                case "theme/inter-latin.woff2":
                case "theme/inter-cyrillic.woff2":
                case "theme/manrope-latin.woff2":
                case "theme/manrope-cyrillic.woff2":
                case "theme/onest-latin.woff2":
                case "theme/onest-cyrillic.woff2":
                    type = "font/woff2";
                    break;
                default:
                    return blocked();
            }
        }
        try {
            return new WebResourceResponse(type, request.isForMainFrame() ? "UTF-8" : null, 200, "OK",
                    Collections.singletonMap("Cache-Control", "no-store"), getAssets().open(file));
        } catch (IOException ignored) {
            return blocked();
        }
    }

    private void configureInsets() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            screen.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets area = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                root.setPadding(area.left, area.top, area.right, area.bottom);
                return WindowInsets.CONSUMED;
            });
            screen.requestApplyInsets();
        } else {
            screen.setFitsSystemWindows(true);
        }
    }

    private void frame(String skin) {
        boolean light = "dawn".equals(skin);
        int color = light                ? Color.rgb(255, 252, 247)
                : "orbit".equals(skin) ? Color.rgb(24, 24, 31)
                                         : Color.rgb(17, 28, 45);
        screen.setBackgroundColor(color);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            int flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (controller != null)
                controller.setSystemBarsAppearance(light ? flags : 0, flags);
        } else {
            getWindow().setStatusBarColor(color);
            getWindow().setNavigationBarColor(color);
            screen.setSystemUiVisibility(light
                            ? View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                            : 0);
        }
    }

    private void unavailable(String message) {
        TextView text = new TextView(this);
        text.setText(message);
        text.setGravity(Gravity.CENTER);
        text.setTextSize(17);
        text.setPadding(48, 48, 48, 48);
        text.setTextColor(Color.WHITE);
        setContentView(text);
    }

    private static FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private boolean allowed(String url) {
        return url != null && bridge.allowed(url, protectedWindow, torRoute);
    }

    private String incoming(Intent intent) {
        if (protectedWindow)
            return "";
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()))
            return "";
        String url = intent.getDataString();
        return url != null && allowed(url) ? url : "";
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = incoming(intent);
        if (!url.isEmpty()) {
            if (loaded)
                ui("external", "url", url);
            else
                pendingLink = url;
        }
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", Collections.emptyMap(),
                new ByteArrayInputStream(new byte[0]));
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configure(WebView web, boolean chrome) {
        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setJavaScriptEnabled(chrome || !protectedWindow);
        settings.setDomStorageEnabled(chrome || !protectedWindow);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setGeolocationEnabled(false);
        settings.setSupportMultipleWindows(!chrome);
        settings.setBlockNetworkLoads(chrome);
        settings.setUseWideViewPort(!chrome);
        settings.setLoadWithOverviewMode(!chrome);
        settings.setSupportZoom(!chrome);
        settings.setBuiltInZoomControls(!chrome);
        settings.setDisplayZoomControls(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setVerticalScrollBarEnabled(false);
        web.setSaveEnabled(false);
        web.setOverScrollMode(chrome ? View.OVER_SCROLL_NEVER : View.OVER_SCROLL_IF_CONTENT_SCROLLS);
    }

    private void ui(String kind, Object... values) {
        try {
            JSONObject msg = new JSONObject().put("kind", kind);
            for (int i = 0; i < values.length; i += 2) msg.put((String) values[i], values[i + 1]);
            deliver(msg);
        } catch (JSONException ignored) {
        }
    }

    private void watchPairNetwork(boolean enabled) {
        if (!enabled || paused || protectedWindow || pagePrivate || finishing) {
            if (pairNetwork != null)
                pairNetwork.close();
            pairNetwork = null;
        } else if (pairNetwork == null) {
            pairNetwork = PairNetwork.watch(this, () -> exchange(NativeBridge.NETWORK_READY, "", 0));
        }
    }

    private void deliver(JSONObject msg) throws JSONException {
        if (shell == null || finishing)
            return;
        if ("devices".equals(msg.optString("kind"))) {
            String stage = msg.optString("stage");
            watchPairNetwork(msg.optBoolean("paired") && ("offline".equals(stage) || "online".equals(stage)));
        }
        if ("ready".equals(msg.optString("kind"))) {
            loaded = true;
            msg.put("privateSupported", privateSupported);
            msg.put("tor",
                    privateSupported && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE));
            if (protectedWindow) {
                Intent entry = getIntent();
                msg.put("routeProxy", entry.getStringExtra("proxy"));
                msg.put("routeTarget", entry.getStringExtra("url"));
                msg.put("routeSkin", entry.getStringExtra("skin"));
                msg.put("routeEngine", entry.getStringExtra("engine"));
                entry.replaceExtras((Bundle) null);
            }
            msg.put("isolatedScripts", ExtensionScripts.isolated());
        }
        shell.evaluateJavascript(
                "window.__vela?.(JSON.parse(" + JSONObject.quote(msg.toString()) + "))", null);
        if (loaded && pendingLink != null) {
            String url = pendingLink;
            pendingLink = null;
            ui("external", "url", url);
        }
    }

    private void exchange(int kind, String raw, long ticket) {
        if (finishing || bridge == null || shell == null)
            return;
        Tab active = shown;
        boolean pageReady = active != null && !active.secret && !active.loading && !active.failed && !paused
                && media == null;
        boolean live = pageReady && layer.available();
        // The permission drawer masks the guest. Rust still needs its URL
        // for the store ID check. Keep the page and document handles zero
        // while masked, so assistant and autofill cannot access the guest.
        String url = pageReady && (live || kind == NativeBridge.COMMAND) ? active.web.getUrl() : "";
        String data = bridge.exchange(
                kind, raw, ticket, url == null ? "" : url, live ? active.id : 0, live ? active.document : 0);
        if (data == null || data.equals("[]"))
            return;
        try {
            JSONArray batch = new JSONArray(data);
            for (int i = 0; i < batch.length(); i++) {
                JSONObject item = batch.getJSONObject(i);
                switch (item.getString("channel")) {
                    case "host":
                        host(item.getJSONObject("command"));
                        break;
                    case "ui":
                        deliver(item.getJSONObject("message"));
                        break;
                    case "guest":
                        evaluate(item);
                        break;
                    default:
                        break;
                }
            }
        } catch (JSONException error) {
            ui("toast", "message", "Команда Vela недоступна.");
        }
    }

    private boolean matches(Tab tab, long document, String url) {
        return tab != null && shown == tab && !tab.secret && tab.document == document && !tab.loading
                && !tab.failed && !paused && media == null && layer.available()
                && url.equals(tab.web.getUrl());
    }

    private void evaluate(JSONObject job) throws JSONException {
        long ticket = job.getLong("ticket"), key = job.getLong("key");
        String url = job.getString("at");
        Tab tab = tabs.get(job.getLong("id"));
        if (!matches(tab, key, url)) {
            shell.post(() -> exchange(NativeBridge.RESULT, "null", ticket));
            return;
        }
        tab.web.evaluateJavascript(job.getString("script"), result -> {
            boolean valid = matches(tab, key, url) && result != null && result.length() <= 300000;
            exchange(NativeBridge.RESULT, valid ? result : "null", ticket);
        });
    }

    private boolean canUpdate() {
        return !finishing && !paused && !pagePrivate && !testing;
    }

    private void updateStatus(String state) {
        boolean stage =
                "permissionNeeded".equals(state) || "installer".equals(state) || "installed".equals(state);
        ui("installation", "status", stage ? state : "failed", "reason", state);
    }

    private void configureRoute(JSONObject command) throws JSONException {
        if (!protectedWindow || !tabs.isEmpty())
            return;
        long token = command.getLong("token");
        routeToken = token;
        routeReady = false;
        torRoute = command.getBoolean("tor");
        probe = command.getString("probe");
        marker = command.getString("marker");
        if (privateSupported && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            try {
                ProxyConfig config = new ProxyConfig.Builder()
                                             .addProxyRule("socks://127.0.0.1:" + command.getInt("port"))
                                             .removeImplicitRules()
                                             .build();
                ProxyController.getInstance().setProxyOverride(config, getMainExecutor(), () -> {
                    if (!finishing && routeToken == token) {
                        routeReady = true;
                        ui("route", "token", token, "state", "ready", "tor", torRoute);
                    }
                });
                shell.postDelayed(() -> {
                    if (!finishing && routeToken == token && !routeReady) {
                        routeToken = 0;
                        ui("route", "token", token, "state", "error", "message",
                                "WebView не включил прокси. Сайты не загружались.");
                    }
                }, 12000);
                return;
            } catch (RuntimeException ignored) {
            }
        }
        ui("route", "token", token, "state", "error", "message",
                "Для этого режима обновите Android System WebView.");
    }

    private void host(JSONObject command) throws JSONException {
        long id = command.optLong("id");
        Tab tab = tabs.get(id);
        switch (command.getString("cmd")) {
            case "launchProtected":
                if (!protectedWindow) {
                    Intent launch = new Intent(this, ProtectedActivity.class);
                    for (String key : new String[] {"proxy", "url", "engine", "skin"}) {
                        if (!command.isNull(key))
                            launch.putExtra(key, command.getString(key));
                    }
                    startActivity(launch);
                }
                break;
            case "leaveProtected":
                if (protectedWindow)
                    finish();
                break;
            case "configureRoute":
                configureRoute(command);
                break;
            case "stopRoute":
                if (protectedWindow && command.getLong("token") == routeToken) {
                    for (long old : new ArrayList<>(tabs.keySet()))
                        destroy(old);
                    routeReady = false;
                    routeToken = 0;
                    // Never clear the override. A subsequent session replaces it.
                }
                break;
            case "openChatGpt":
                if (paused || protectedWindow || pagePrivate) return;
                Uri login = Uri.parse(command.getString("url"));
                if (!"https".equals(login.getScheme()) || !"auth.openai.com".equals(login.getAuthority())
                        || !"/api/accounts/authorize".equals(login.getPath())) return;
                try {
                    Intent external = new Intent(Intent.ACTION_VIEW, login);
                    external.addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY);
                    Intent picker = Intent.createChooser(external, "Войти в ChatGPT через браузер");
                    picker.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS,
                            new android.content.ComponentName[]{getComponentName()});
                    startActivity(picker);
                } catch (ActivityNotFoundException ex) {
                    ui("aiConfigError", "message", "Установите системный браузер для входа.");
                }
                break;
            case "shield":
                shield = command.optBoolean("enabled");
                break;
            case "scanPair":
                if (!paused && !pagePrivate && !protectedWindow && pairReader != null)
                    pairReader.scan(command.optBoolean("gallery"));
                break;
            case "pageTool":
                if (tab == null || protectedWindow || pagePrivate || paused || tab.secret || tab.loading || tab.failed)
                    return;
                final Tab toolPage = tab;
                long document = toolPage.document;
                String operation = command.getString("action");
                int call = command.optInt("call");
                toolPage.web.evaluateJavascript(command.getString("script"), raw -> {
                    if (finishing || raw == null || raw.length()>48000 || pagePrivate || paused ||
                        tabs.get(id)!=toolPage || document!=toolPage.document || toolPage.loading || toolPage.failed)
                        return;
                    boolean selected = shown==toolPage, other = companion==toolPage;
                    if (operation.equals("idle") && (selected || other)) return;
                    if (operation.equals("excerpt") && !selected && !other) return;
                    if ((operation.equals("selection") || operation.equals("transcript")) && !selected) return;
                    try {
                        JSONObject value = new JSONObject(raw);
                        String text = value.optString("text","");
                        ui("pageTool","id",id,"action",operation,"call",call,"ok",value.optBoolean("ok"),
                            "playing",value.optBoolean("playing"),"text",text.length()<=5500?text:"");
                    } catch (JSONException ignored) {}
                });
                break;
            case "open":
                String url = command.getString("url");
                boolean secret = command.getBoolean("private");
                if (protectedWindow
                        && (!routeReady || !secret || routeToken == 0
                                || command.optLong("route") != routeToken)) {
                    ui("error", "id", id, "message", "Прокси недоступен. Прямое соединение отключено.");
                    return;
                }
                if (tab == null) {
                    if (tabs.size() >= 128) {
                        ui("error", "id", id, "message", "Закройте несколько вкладок");
                        return;
                    }
                    if (secret && !privateSupported) {
                        ui("error", "id", id, "message",
                                "Для приватной вкладки обновите Android System WebView.");
                        return;
                    }
                    try {
                        tab = new Tab(id, secret);
                        tabs.put(id, tab);
                    } catch (RuntimeException unavailable) {
                        ui("error", "id", id, "message", "Не удалось создать отдельный профиль.");
                        return;
                    }
                }
                if (tab.secret == secret && allowed(url)) {
                    tab.loading = true;
                    tab.failed = false;
                    if (!tab.secret)
                        tab.extensions.visiting(tab.web, url, extensionScripts);
                    tab.siteView(url);
                    tab.load(url);
                }
                break;
            case "show":
                show(command.getJSONObject("layout"));
                break;
            case "close":
                destroy(id);
                break;
            case "focus":
                shell.requestFocus();
                break;
            case "frame":
                frame(command.optString("skin"));
                break;
            case "navigate":
                if (tab == null || tab.pending != null)
                    return;
                switch (command.getString("action")) {
                    case "back":
                        tab.traverse(-1);
                        break;
                    case "forward":
                        tab.traverse(1);
                        break;
                    case "reload":
                        if (tab.failed && protectedWindow && allowed(tab.requested)) {
                            tab.failed = false;
                            tab.loading = true;
                            tab.load(tab.requested);
                        } else {
                            tab.failed = false;
                            tab.web.reload();
                        }
                        break;
                    case "stop":
                        tab.web.stopLoading();
                        tab.loading = false;
                        tab.state(false);
                        break;
                    default:
                        break;
                }
                break;
            case "zoom":
                if (tab != null)
                    tab.web.getSettings().setTextZoom((int) Math.round(command.getDouble("scale") * 100));
                break;
            case "clearCache":
                shell.clearCache(true);
                ui("cache", "ok", true);
                break;
            case "extensionPanel":
                if (!pagePrivate && !paused && extensionPanel.show(command)) {
                    ui("extensions", "call", command.getLong("call"), "data", JSONObject.NULL);
                } else {
                    ui("extensions", "call", command.getLong("call"), "error",
                            "Не удалось открыть окно. Проверьте пакет и версию WebView.");
                }
                break;
            case "extensionForget":
                extensionPanel.forget(command.getString("id"));
                extensionStorage.forget(command.getString("id"));
                break;
            case "extensionScripts":
                extensionScripts = command.getJSONArray("scripts");
                filtering = command.optBoolean("filtering");
                for (Tab guest : tabs.values())
                    if (!guest.secret)
                        guest.extensions.update(guest.web, extensionScripts);
                break;
            case "installApk":
                appUpdate.begin(command.getString("tag"), command.getString("hash"));
                break;
            case "downloads":
                try {
                    startActivity(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS));
                } catch (ActivityNotFoundException unavailable) {
                    ui("toast", "message", "Откройте папку «Загрузки».");
                }
                break;
            default:
                break;
        }
    }

    private void show(JSONObject layout) {
        long id = layout.optLong("id");
        Tab next = tabs.get(id);
        pagePrivate = layout.optBoolean("private");
        if (pagePrivate) {
            watchPairNetwork(false);
            extensionPanel.close();
        }
        if (next != null && pagePrivate != next.secret)
            next = null;
        boolean cover = layout.optBoolean("covered");
        boolean secure = protectedWindow || cover || pagePrivate;
        if (protectedUi != secure) {
            protectedUi = secure;
            if (secure)
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
        JSONObject side = layout.optJSONObject("beside");
        Tab second = pagePrivate || next == null || side == null ? null : tabs.get(side.optLong("id"));
        if (second == next || (second != null && second.secret)) second = null;
        if (companion != null && next==companion && second==shown) {
            GuestLayer previous = layer;
            layer = companionLayer;
            companionLayer = previous;
            shown=next;
            companion=second;
        }
        boolean changed = second != companion;
        if (changed && companion != null) {
            companion.web.onPause();
            companionLayer.removeAllViews();
        }
        if (next != shown) {
            if (media != null)
                closeMedia();
            if (shown != null)
                shown.web.onPause();
            layer.removeAllViews();
            shown = next;
            if (shown != null) {
                layer.addView(shown.web, match());
                if (!paused)
                    shown.web.onResume();
            }
        }
        companion = second;
        if (second != null) {
            if (changed) {
                companionLayer.addView(second.web, match());
                if (!paused) second.web.onResume();
            }
            companionLayer.place(layout, side.optJSONObject("area"),getResources().getDisplayMetrics().density);
        } else companionLayer.setVisibility(View.INVISIBLE);
        if (next == null)
            layer.setVisibility(View.INVISIBLE);
        else
            layer.place(layout, getResources().getDisplayMetrics().density);
        if (cover)
            shell.requestFocus();
    }

    private void clearPrivateProfiles() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            try {
                ProfileStore store = ProfileStore.getInstance();
                for (String name : new ArrayList<>(store.getAllProfileNames())) {
                    if (name.startsWith(EPHEMERAL))
                        store.deleteProfile(name);
                }
            } catch (RuntimeException ignored) {
                // Profiles may still be unloading. Each new session uses a fresh name.
            }
        }
    }

    private void destroy(long id) {
        Tab tab = tabs.remove(id);
        if (tab == null)
            return;
        if (tab == shown) {
            closeMedia();
            layer.removeAllViews();
            layer.setVisibility(View.INVISIBLE);
            shown = null;
        }
        if (tab == companion) {
            companionLayer.removeAllViews();
            companionLayer.setVisibility(View.INVISIBLE);
            companion = null;
        }
        if (tab.web == pickerOwner)
            finishPick(null);
        tab.extensions.clear();
        tab.web.destroy();
        if (tab.secret && tabs.values().stream().noneMatch(other -> other.secret)) {
            String old = incognito;
            incognito = null;
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                try {
                    ProfileStore.getInstance().deleteProfile(old);
                } catch (RuntimeException ignored) {
                }
            }
        }
    }

    private final class Tab {
        final long id;
        final boolean secret;
        final WebView web;
        final ExtensionScripts extensions = new ExtensionScripts(extensionStorage);
        boolean failed, loading = true, posted, storeView;
        long document;
        volatile String location = "";
        volatile String pending;
        String requested = "";
        boolean verified;

        void load(String url) {
            requested = url;
            if (!protectedWindow || verified) {
                web.loadUrl(url);
                return;
            }
            if (pending != null) {
                pending = url;
                return;
            }
            pending = url;
            web.setVisibility(View.INVISIBLE);
            web.loadUrl(probe);
            shell.postDelayed(() -> {
                if (!finishing && tabs.get(id) == this && pending != null)
                    reject();
            }, 12000);
        }

        void reject() {
            destroy(id);
            ui("error", "id", id, "message", "WebView не подтвердил прокси. Сайт не загружался.");
        }

        Tab(long id, boolean secret) {
            this.id = id;
            this.secret = secret;
            web = new WebView(BrowserActivity.this);
            if (secret) {
                if (incognito == null)
                    incognito = EPHEMERAL + UUID.randomUUID();
                if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                    try {
                        WebViewCompat.setProfile(web, incognito);
                    } catch (RuntimeException error) {
                        web.destroy();
                        throw error;
                    }
                } else {
                    web.destroy();
                    throw new IllegalStateException("Separate profile unavailable");
                }
                web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            }
            configure(web, false);
            WebSettings options = web.getSettings();
            if (secret)
                options.setCacheMode(WebSettings.LOAD_NO_CACHE);
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
            if (!secret && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(web, watch, Collections.singleton("*"));
            }
            if (!secret)
                extensions.update(web, extensionScripts);
            web.setWebViewClient(new Site(this));
            web.setWebChromeClient(new Chrome(this));
            web.setDownloadListener(
                    (url, agent, disposition, mime, length) -> confirmDownload(this, url, disposition, mime));
            web.setOnLongClickListener(v -> {
                WebView.HitTestResult hit = web.getHitTestResult();
                if (hit == null || hit.getExtra() == null
                        || (hit.getType() != WebView.HitTestResult.SRC_ANCHOR_TYPE
                                && hit.getType() != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE))
                    return false;
                String url = hit.getExtra();
                if (!allowed(url))
                    return false;
                new AlertDialog.Builder(BrowserActivity.this)
                        .setTitle(Uri.parse(url).getHost())
                        .setItems(secret ? new String[] {"Открыть в новой вкладке", "Скопировать ссылку"}
                                : new String[] {"Открыть в новой вкладке", "Скопировать ссылку", "Быстрый просмотр"},
                                (d, i) -> {
                                    if (shown != this)
                                        return;
                                    if (i == 0)
                                        ui("popup", "id", id, "url", url);
                                    else if (i == 2 && !secret)
                                        ui("peek", "id", id, "url", url);
                                    else
                                        getSystemService(android.content.ClipboardManager.class)
                                                .setPrimaryClip(
                                                        android.content.ClipData.newPlainText("Ссылка", url));
                                })
                        .show();
                return true;
            });
        }

        // Request the desktop catalog only on the public store origin. Its
        // phone home/search pages otherwise redirect to /unsupported.
        // Keep the actual WebView engine version and identify Vela.
        void siteView(String url) {
            if (secret)
                return;
            // Consent can return via POST. That return isn't guaranteed to
            // trigger shouldOverrideUrlLoading before the catalog request.
            if (storeView && url.startsWith("https://consent.google.com/")) {
                String next = Uri.parse(url).getQueryParameter("continue");
                if (next != null && next.startsWith("https://chromewebstore.google.com/"))
                    return;
            }
            boolean catalog = url.startsWith("https://chromewebstore.google.com/");
            if (storeView == catalog)
                return;
            storeView = catalog;
            WebSettings settings = web.getSettings();
            String desktop = null;
            if (catalog) {
                String engine =
                        settings.getUserAgentString().replaceFirst("\\(Linux;[^)]*\\)", "(Linux; WebView)");
                desktop = engine.replace(" Mobile Safari/", " Safari/") + " Vela/" + BuildConfig.VERSION_NAME;
            }
            settings.setUserAgentString(desktop);
        }

        void traverse(int offset) {
            if (!web.canGoBackOrForward(offset))
                return;
            WebBackForwardList list = web.copyBackForwardList();
            WebHistoryItem item = list.getItemAtIndex(list.getCurrentIndex() + offset);
            if (item != null && item.getUrl() != null)
                siteView(item.getUrl());
            web.goBackOrForward(offset);
        }

        void state(boolean finished) {
            if (finishing || tabs.get(id) != this || pending != null)
                return;
            // The last committed document can differ from a pending or
            // refused navigation. Keep the destination for the retry button.
            String url = web.getUrl();
            if (!loading && !failed && url != null && allowed(url))
                location = url;
            if (location.isEmpty())
                return;
            String title = failed ? "" : web.getTitle();
            if (title == null)
                title = "";
            title = title.replaceAll("[\\p{Cc}\\u202a-\\u202e\\u2066-\\u2069]", "");
            if (title.length() > 210)
                title = title.substring(0, 210);
            String message = "Не удалось загрузить страницу. Проверьте соединение и адрес.";
            if (protectedWindow)
                message = torRoute
                        ? "Не удалось открыть сайт через Tor. Попробуйте ещё раз. Прямой доступ отключён."
                        : "Прокси не смог открыть сайт. Проверьте соединение и повторите попытку.";
            ui("state", "id", id, "url", location, "title", title, "loading", loading, "finished",
                    finished && !failed, "back", web.canGoBack(), "forward", web.canGoForward(), "error",
                    failed ? message : JSONObject.NULL);
        }

        void started(String url) {
            if (pending != null && url.equals(probe))
                return;
            if (pending != null || !allowed(url)) {
                web.stopLoading();
                return;
            }
            if (shown == this)
                exchange(NativeBridge.NAVIGATION, "", 0);
            document = ++nextDocument;
            location = requested = url;
            loading = true;
            failed = false;
            posted = false;
            state(false);
        }
    }

    private final class Site extends WebViewClient {
        final Tab tab;
        Site(Tab tab) {
            this.tab = tab;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame())
                return false;
            String url = request.getUrl().toString();
            if (allowed(url)) {
                tab.siteView(url);
                if (!tab.secret)
                    tab.extensions.visiting(view, url, extensionScripts);
                return false;
            }
            if (shown == tab && request.hasGesture())
                ui("toast", "message", "Vela открывает только веб-адреса HTTP и HTTPS.");
            return true;
        }
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String host = uri.getHost();
            if (host != null
                    && (host.equalsIgnoreCase("vela.browser") || host.equalsIgnoreCase("vela.browser.")))
                return blocked();
            if (tab.pending != null && request.isForMainFrame() && uri.toString().equals(probe))
                return null;
            if ((protectedWindow || request.isForMainFrame()) && !allowed(uri.toString()))
                return blocked();
            if (!tab.secret && (filtering || shield)
                    && ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))) {
                String ref = request.getRequestHeaders().get("Referer");
                String origin = Uri.parse(ref != null ? ref : tab.location).getHost();
                String topHost = shield ? Uri.parse(tab.location).getHost() : null;
                if (bridge.blocked(uri.toString(), origin == null ? "" : origin,
                            ExtensionScripts.kind(request), request.getMethod(), topHost == null ? "" : topHost))
                    return blocked();
            }
            return null;
        }
        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            tab.started(url);
        }
        @Override
        public void onPageFinished(WebView view, String url) {
            if (protectedWindow && tabs.get(tab.id) == tab && url.equals(probe)
                    && url.equals(view.getUrl())) {
                if (tab.pending == null) {
                    ui("protectedHome", "id", tab.id);
                    return;
                }
                if (!routeReady || !marker.equals(view.getTitle())) {
                    tab.reject();
                    return;
                }
                String next = tab.pending;
                tab.verified = true;
                tab.pending = null;
                view.clearHistory();
                view.loadUrl(next);
                view.setVisibility(View.VISIBLE);
                return;
            }
            if (tabs.get(tab.id) != tab || !url.equals(view.getUrl()) || !allowed(url) || tab.failed)
                return;
            if (!tab.secret)
                tab.extensions.finish(view, extensionScripts);
            if (!tab.secret && !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
                view.evaluateJavascript(
                        "if (!Object.prototype.hasOwnProperty.call(window,'__velaField')) {" + watch + "}",
                        null);
            tab.loading = false;
            tab.state(!tab.posted);
            tab.posted = true;
        }
        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            if (allowed(url) && !tab.loading && !url.equals(tab.location)) {
                if (tab == shown)
                    exchange(NativeBridge.NAVIGATION, "", 0);
                tab.document = ++nextDocument;
                tab.location = url;
                tab.state(true);
            }
        }
        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || tabs.get(tab.id) != tab)
                return;
            String failedUrl = request.getUrl().toString();
            if (tab.pending != null) {
                if (failedUrl.equals(probe))
                    view.post(() -> {
                        if (tabs.get(tab.id) == tab && tab.pending != null)
                            tab.reject();
                    });
                return;
            }
            // For a failed SOCKS connection getUrl() can still point at the
            // preceding document. Match the current request as well.
            if (!failedUrl.equals(tab.requested) && !failedUrl.equals(view.getUrl()))
                return;
            tab.failed = true;
            tab.loading = false;
            tab.location = tab.requested = failedUrl;
            view.post(() -> {
                if (tabs.get(tab.id) == tab && tab.failed)
                    tab.state(false);
            });
        }
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            destroy(tab.id);
            ui("error", "id", tab.id, "message", "Страница закрылась. Перезагрузите её.");
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        private final Tab tab;
        Chrome(Tab tab) {
            this.tab = tab;
        }

        @Override
        public void onReceivedTitle(WebView view, String title) {
            if (tab != null)
                tab.state(false);
        }
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            request.deny();
        }
        @Override
        public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, Message result) {
            if (protectedWindow || tab == null || !gesture || shown != tab || !layer.available())
                return false;
            WebView popup = new WebView(BrowserActivity.this);
            popup.getSettings().setJavaScriptEnabled(false);
            popup.getSettings().setAllowContentAccess(false);
            popup.getSettings().setAllowFileAccess(false);
            popup.getSettings().setBlockNetworkLoads(true);
            Runnable dispose = popup::destroy;
            popup.setWebViewClient(new WebViewClient() {
                boolean consumed;
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    shell.removeCallbacks(dispose);
                    view.destroy();
                    return true;
                }
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    String url = request.getUrl().toString();
                    if (!consumed && shown == tab && request.isForMainFrame() && allowed(url)) {
                        consumed = true;
                        ui("popup", "id", tab.id, "url", url);
                    }
                    return true;
                }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) result.obj;
            transport.setWebView(popup);
            result.sendToTarget();
            shell.postDelayed(dispose, 5000);
            return true;
        }
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (tab == null || shown != tab || media != null) {
                callback.onCustomViewHidden();
                return;
            }
            media = view;
            endMedia = callback;
            root.setVisibility(View.INVISIBLE);
            screen.addView(media, match());
            if (Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null)
                getWindow().getInsetsController().hide(WindowInsets.Type.systemBars());
        }
        @Override
        public void onHideCustomView() {
            closeMedia();
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> reply, FileChooserParams params) {
            if (protectedWindow || picker != null || (tab != null && (shown != tab || !layer.available())))
                return false;
            picker = reply;
            pickerOwner = view;
            String[] accepted = params.getAcceptTypes();
            String[] types = tab != null && accepted.length == 1 && accepted[0].contains("/")
                    ? accepted
                    : new String[] {"*/*"};
            try {
                chooseDocument.launch(types);
            } catch (ActivityNotFoundException error) {
                finishPick(null);
            }
            return true;
        }
    }

    private void finishPick(Uri[] files) {
        ValueCallback<Uri[]> pending = picker;
        picker = null;
        pickerOwner = null;
        if (pending != null)
            pending.onReceiveValue(files);
    }
    private void selectedFile(Uri uri) {
        if (picker == null)
            return;
        if (uri == null || !"content".equals(uri.getScheme())
                || (pickerOwner != shell && (shown == null || pickerOwner != shown.web)))
            finishPick(null);
        else
            finishPick(new Uri[] {uri});
    }

    private void confirmDownload(Tab tab, String url, String disposition, String mime) {
        if (protectedWindow || tab != shown || !allowed(url) || !layer.available())
            return;
        String guessed = URLUtil.guessFileName(url, disposition, mime).replaceAll("[^\\p{L}\\p{N}_. -]", "_");
        if (guessed.trim().isEmpty() || guessed.equals(".") || guessed.equals(".."))
            guessed = "download";
        String name = guessed.substring(0, Math.min(guessed.length(), 120));
        new AlertDialog.Builder(this)
                .setTitle("Скачать файл?")
                .setMessage(name + "\n" + Uri.parse(url).getHost() + "\nФайл останется в папке «Загрузки».")
                .setNegativeButton("Отмена", null)
                .setPositiveButton("Скачать",
                        (d, which) -> {
                            if (shown != tab)
                                return;
                            try {
                                DownloadManager.Request request =
                                        new DownloadManager.Request(Uri.parse(url))
                                                .setNotificationVisibility(
                                                        DownloadManager.Request
                                                                .VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                                                .setTitle(name);
                                if (Build.VERSION.SDK_INT >= 29)
                                    request.setDestinationInExternalPublicDir(
                                            Environment.DIRECTORY_DOWNLOADS, name);
                                else
                                    request.setDestinationInExternalFilesDir(
                                            this, Environment.DIRECTORY_DOWNLOADS, name);
                                getSystemService(DownloadManager.class).enqueue(request);
                                ui("toast", "message", "Загрузка передана Android");
                            } catch (RuntimeException ex) {
                                ui("toast", "message", "Не удалось начать загрузку.");
                            }
                        })
                .show();
    }

    private void closeMedia() {
        if (media == null)
            return;
        screen.removeView(media);
        media = null;
        root.setVisibility(View.VISIBLE);
        if (Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null)
            getWindow().getInsetsController().show(WindowInsets.Type.systemBars());
        WebChromeClient.CustomViewCallback callback = endMedia;
        endMedia = null;
        if (callback != null)
            callback.onCustomViewHidden();
    }
    private void navigateBack() {
        if (media != null) {
            closeMedia();
            return;
        }
        if (!loaded || shell == null) {
            finish();
            return;
        }
        shell.evaluateJavascript("window.__velaBack?.() === true", result -> {
            if (!"true".equals(result)) {
                if (protectedWindow)
                    finish();
                else
                    moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (companion != null) companion.web.onPause();
        if (shown != null)
            shown.web.onPause();
        if (shell != null)
            shell.onPause();
        CookieManager.getInstance().flush();
    }
    @Override
    protected void onStop() {
        if (loaded && pickerOwner != shell) {
            paused = true;
            watchPairNetwork(false);
            exchange(NativeBridge.SUSPEND, "", 0);
        }
        super.onStop();
    }
    @Override
    protected void onResume() {
        super.onResume();
        if (companion != null) companion.web.onResume();
        boolean restore = paused;
        paused = false;
        if (shell != null)
            shell.onResume();
        if (shown != null)
            shown.web.onResume();
        if (restore)
            exchange(NativeBridge.RESUME, "", 0);
    }
    @Override
    protected void onDestroy() {
        finishing = true;
        watchPairNetwork(false);
        if (extensionPanel != null)
            extensionPanel.close();
        finishPick(null);
        closeMedia();
        for (long id : new ArrayList<>(tabs.keySet())) destroy(id);
        if (shell != null) {
            root.removeView(shell);
            shell.destroy();
            shell = null;
        }
        if (bridge != null)
            bridge.release();
        super.onDestroy();
    }
}
