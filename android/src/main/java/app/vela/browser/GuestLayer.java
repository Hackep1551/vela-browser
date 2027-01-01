package app.vela.browser;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.view.MotionEvent;
import android.widget.FrameLayout;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** Openings for chrome (drawer, suggestions, toast) above the native site's surface. */
final class GuestLayer extends FrameLayout {
    private final List<Rect> exclusions = new ArrayList<>();
    private Consumer<GuestLayer> onPress;
    private boolean covered;

    GuestLayer(Context context) {
        super(context);
        setClipChildren(true);
    }

    void setOnPanePress(Consumer<GuestLayer> listener) {
        onPress = listener;
    }

    private int px(JSONObject obj, String key, float density) {
        return Math.round((float) obj.optDouble(key, 0) * density);
    }

    void place(JSONObject layout, float density) {
        place(layout, layout.optJSONObject("area"), density);
    }

    void place(JSONObject layout, JSONObject area, float density) {
        covered = layout.optBoolean("covered");
        if (area == null || covered) {
            setVisibility(INVISIBLE);
            return;
        }
        int left = px(area, "x", density);
        int top = px(area, "y", density);
        int width = px(area, "w", density);
        int height = px(area, "h", density);
        FrameLayout.LayoutParams box = (FrameLayout.LayoutParams) getLayoutParams();
        // A menu may change only the cutouts. Avoid measuring the WebView again.
        if (box.width != width || box.height != height || box.leftMargin != left || box.topMargin != top) {
            box.width = width;
            box.height = height;
            box.leftMargin = left;
            box.topMargin = top;
            setLayoutParams(box);
        }
        JSONArray masks = layout.optJSONArray("masks");
        exclusions.clear();
        if (masks != null) {
            for (int i = 0; i < masks.length(); i++) {
                JSONObject item = masks.optJSONObject(i);
                if (item == null)
                    continue;
                int x = px(item, "x", density) - left;
                int y = px(item, "y", density) - top;
                exclusions.add(new Rect(x, y, x + px(item, "w", density), y + px(item, "h", density)));
            }
        }
        setVisibility(VISIBLE);
        invalidate();
    }

    boolean available() {
        return getVisibility() == VISIBLE && !covered && exclusions.isEmpty();
    }

    @Override
    protected void dispatchDraw(Canvas canvas) {
        int save = canvas.save();
        for (Rect r : exclusions) canvas.clipOutRect(r);
        super.dispatchDraw(canvas);
        canvas.restoreToCount(save);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
            for (Rect r : exclusions) {
                if (r.contains((int) event.getX(), (int) event.getY()))
                    return false;
            }
            // Observe pane changes once here. The WebView owns taps, scrolling and long presses.
            if (onPress != null && getChildCount() != 0)
                onPress.accept(this);
        }
        return super.dispatchTouchEvent(event);
    }
}
