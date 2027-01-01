package app.vela.browser;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;

/** The visible, paired browser forwards only a readiness signal to the pairing worker. */
final class PairNetwork extends ConnectivityManager.NetworkCallback {
    private final ConnectivityManager manager;
    private Network usable;
    private Runnable ready;

    private PairNetwork(ConnectivityManager manager, Runnable ready) {
        this.manager = manager;
        this.ready = ready;
    }

    static PairNetwork watch(Context context, Runnable ready) {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        if (manager == null)
            return null;
        PairNetwork watch = new PairNetwork(manager, ready);
        try {
            // Initial discovery is already in progress. Only signal a later change.
            Network current = manager.getActiveNetwork();
            NetworkCapabilities caps = current == null ? null : manager.getNetworkCapabilities(current);
            if (caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
                watch.usable = current;
            manager.registerDefaultNetworkCallback(watch, new Handler(Looper.getMainLooper()));
            return watch;
        } catch (RuntimeException ignored) {
            // Some systems limit callbacks. The ordinary reconnect timer still runs.
            return null;
        }
    }

    @Override
    public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
        if (ready == null)
            return;
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
            if (network.equals(usable))
                usable = null;
        } else if (!network.equals(usable)) {
            usable = network;
            ready.run();
        }
    }

    @Override
    public void onLost(Network network) {
        if (network.equals(usable))
            usable = null;
    }

    void close() {
        ready = null;
        usable = null;
        try {
            manager.unregisterNetworkCallback(this);
        } catch (RuntimeException ignored) {
            // The system may have already detached the callback.
        }
    }
}
