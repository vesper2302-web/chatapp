package local.xingyu.mobile;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.nio.charset.StandardCharsets;

public final class StarActivity extends Activity {
    private static final int LIGHT = 0xfff6f4fc;
    private static final int ICONS = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
    private FrameLayout root;
    private WebView page;
    private Endpoint endpoint;
    private Insets bars = Insets.NONE;
    private boolean typing;
    private String adapter;
    private MediaPicker media;
    private AlertDialog menu;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Window window = getWindow();
        window.setDecorFitsSystemWindows(false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        window.setNavigationBarContrastEnforced(false);
        window.setStatusBarContrastEnforced(false);
        root = new FrameLayout(this);
        root.setBackgroundColor(LIGHT);
        setContentView(root);
        media = new MediaPicker(this);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
            typing = keyboard > bars.bottom;
            // Keep the page behind both bars. Only the keyboard shrinks the web viewport.
            root.setPadding(0, 0, 0, typing ? keyboard : 0);
            updateInsets();
            return WindowInsets.CONSUMED;
        });
        try (InputStream in = getAssets().open("shell.js");
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] block = new byte[4096];
            int n;
            while ((n = in.read(block)) != -1) bytes.write(block, 0, n);
            adapter = bytes.toString(StandardCharsets.UTF_8.name());
        } catch (IOException impossible) { throw new IllegalStateException(impossible); }
        String home = getPreferences(0).getString("home", "");
        if (home.isEmpty()) connect();
        else {
            try { open(Endpoint.parse(home)); }
            catch (IllegalArgumentException ex) { connect(); }
        }
    }

    private void setIcons(boolean lightBackground) {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) controller.setSystemBarsAppearance(lightBackground ? ICONS : 0, ICONS);
    }

    private void updateInsets() {
        if (page == null) return;
        page.evaluateJavascript("window.starInsets?.(" + bars.left + "," + bars.top + ","
            + bars.right + "," + (typing ? 0 : bars.bottom) + ")", null);
    }

    private void connect() {
        if (menu != null) menu.dismiss();
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = Math.round(24 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, pad / 2, pad, 0);
        TextView tip = new TextView(this);
        tip.setText("在电脑星语托盘复制手机链接，粘贴完整地址。只使用自己的电脑和可信网络。");
        tip.setTextSize(15);
        layout.addView(tip);
        EditText address = new EditText(this);
        address.setHint("粘贴星语链接");
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD
            | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        address.setSingleLine(true);
        address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        address.setSaveEnabled(false);
        address.setPadding(0, pad, 0, pad / 2);
        layout.addView(address);
        TextView preview = new TextView(this);
        preview.setTextSize(13);
        layout.addView(preview);
        address.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            public void afterTextChanged(android.text.Editable s) {}
            public void onTextChanged(CharSequence s, int a, int b, int c) {
                try { preview.setText("连接到 " + Endpoint.parse(s.toString()).origin); }
                catch (IllegalArgumentException invalid) { preview.setText(""); }
            }
        });
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("连接星语").setView(layout)
            .setNegativeButton(page == null ? "退出" : "取消", (d,i) -> { if (page == null) finish(); })
            .setPositiveButton("连接", null).create();
        dialog.setOnCancelListener(d -> { if (page == null) finish(); });
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            Endpoint chosen;
            try { chosen = Endpoint.parse(address.getText().toString()); }
            catch (IllegalArgumentException bad) {
                address.setError("请粘贴完整的局域网、组网 IP 或 HTTPS 链接");
                return;
            }
            address.setText("");
            dialog.dismiss();
            open(chosen);
        });
    }

    private void options(boolean failed) {
        if (isFinishing() || isDestroyed() || (menu != null && menu.isShowing())) return;
        menu = new AlertDialog.Builder(this)
            .setTitle(failed ? "暂时连不上星语" : "星语")
            .setItems(new String[]{failed ? "重新连接" : "刷新页面", "更换入口", "回到桌面"}, (d,which) -> {
                if (which == 0) open(endpoint);
                if (which == 1) connect();
                if (which == 2) moveTaskToBack(true);
            }).create();
        menu.setCanceledOnTouchOutside(!failed);
        menu.show();
    }

    private void disposePage() {
        if (page == null) return;
        media.cancel();
        WebView old = page;
        page = null;
        root.removeView(old);
        old.stopLoading();
        old.setWebChromeClient(null);
        old.destroy();
    }

    private void open(Endpoint chosen) {
        disposePage();
        endpoint = chosen;
        WebView view = new WebView(this);
        page = view;
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        view.setBackgroundColor(LIGHT);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (v != page || !endpoint.owns(v.getUrl())) return false;
                media.choose(cb, p);
                return true;
            }
            @Override public boolean onJsPrompt(WebView v, String address, String msg, String value, JsPromptResult result) {
                if (v != page || !endpoint.owns(address) || !endpoint.owns(v.getUrl())) {
                    result.cancel();
                    return true;
                }
                if ("xingyu:theme".equals(msg)) {
                    setIcons(!"dark".equals(value));
                } else if ("xingyu:haptic".equals(msg)) {
                    if (v.hasWindowFocus()) {
                        int feedback = "send".equals(value) ? HapticFeedbackConstants.CONFIRM
                                : "hold".equals(value) ? HapticFeedbackConstants.LONG_PRESS
                                : HapticFeedbackConstants.KEYBOARD_TAP;
                        v.performHapticFeedback(feedback);
                    }
                } else if ("xingyu:save".equals(msg)) {
                    result.cancel();
                    media.save(value);
                    return true;
                } else return false;
                result.confirm("");
                return true;
            }
        });
        final Endpoint site = Endpoint.parse(chosen.home);
        view.setWebViewClient(new WebViewClient() {
            private boolean failed;
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !site.owns(req.getUrl().toString());
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap favicon) {
                failed = false;
                if (!site.owns(url)) { v.stopLoading(); failed = true; options(true); }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && v == page) { failed = true; options(true); }
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse resp) {
                if (req.isForMainFrame() && v == page) { failed = true; options(true); }
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (v != page || failed || !site.owns(url)) return;
                getPreferences(0).edit().putString("home", site.home).apply();
                endpoint = site;
                v.evaluateJavascript(adapter, null);
                updateInsets();
            }
        });
        view.loadUrl(chosen.launch);
    }

    @Override public void onBackPressed() {
        if (page == null) { finish(); return; }
        WebView current = page;
        current.evaluateJavascript("window.starBack?.()", handled -> {
            if (current == page && !"true".equals(handled)) options(false);
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        media.result(request, result, data);
    }

    @Override public void onDestroy() {
        disposePage();
        super.onDestroy();
    }
}
