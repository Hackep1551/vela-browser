package app.vela.browser;

import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebView;

// WebView proxy overrides apply to a whole process. Never share that process
// or its storage with the normal browser, even while the proxy is starting.
public final class ProtectedActivity extends BrowserActivity {
    private static boolean initialized;

    @Override
    protected void onCreate(Bundle saved) {
        if (!initialized) {
            WebView.setDataDirectorySuffix("vela-protected");
            initialized = true;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        super.onCreate(saved);
    }
}
