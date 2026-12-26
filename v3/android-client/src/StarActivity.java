package local.xingyu.mobile;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.app.*;
import android.content.*;
import android.content.res.Configuration;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.util.TypedValue;
import android.view.*;
import android.view.animation.DecelerateInterpolator;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 星语 Android 手机 / 平板原生通用客户端（对标 iOS / iPadOS v2.5.0）：
 * - 120Hz 高刷请求与硬件加速，移除模糊卡顿
 * - QQ 风格星结 Logo 开屏呼吸与丝滑隐去动效 + 深浅主题零闪白
 * - 手机端 120Hz 原生会话主页与平滑推拉切换；平板/折叠屏自动双栏分屏与可折叠侧边栏
 * - 原生 16kHz PCM WAV 录音桥接与外接键盘快捷键
 */
public final class StarActivity extends Activity {
    private static final String PREF_HOME = "home";
    private static final String PREF_THEME_DARK = "xingyu_theme_dark";
    private static final String PREF_LAST_CHAT = "xingyu_last_chat_v1";
    private static final int LIGHT_ROOT = 0xFFFFFFFF;
    private static final int DARK_ROOT = 0xFF0A0B0F;
    private static final int LIGHT_CHAT = 0xFFF6F5FA;
    private static final int DARK_CHAT = 0xFF0E0F14;
    private static final int LIGHT_SYSTEM_ICONS = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
    private static final long SPLASH_MIN_MS = 420L;
    private static final long SPLASH_MAX_MS = 1150L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private FrameLayout workspace;
    private NativeHomeView homeView;
    private View splitDivider;
    private FrameLayout chatContainer;
    private LinearLayout emptyDetailView;
    private TextView emptyTitle;
    private TextView emptySub;
    private FrameLayout splashOverlay;
    private ImageView splashLogo;
    private View splashHalo;
    private LinearLayout splashBrand;

    private WebView page;
    private Endpoint endpoint;
    private String currentToken = "";
    private String activeChatId = "";
    private String pendingSplitOpenChatId = null;
    private boolean pageFinished = false;
    private boolean pendingWebViewSpawn = false;
    private boolean inChatPhone = false;
    private boolean isSplitMode = false;
    private boolean isSidebarCollapsed = false;
    private boolean isDarkTheme = false;
    private boolean splashDismissed = false;
    private boolean splashDismissScheduled = false;
    private boolean homeReady = false;
    private long splashAppearedAt = 0L;
    private ValueAnimator haloPulse;

    private Insets bars = Insets.NONE;
    private boolean typing = false;
    private String adapter;
    private MediaPicker media;
    private NativeVoiceRecorder voiceRecorder;
    private AlertDialog menu;
    private float density = 1f;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        density = getResources().getDisplayMetrics().density;
        requestHighRefreshRate();

        Window window = getWindow();
        window.setDecorFitsSystemWindows(false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        window.setNavigationBarContrastEnforced(false);
        window.setStatusBarContrastEnforced(false);

        SharedPreferences prefs = getPreferences(0);
        if (prefs.contains(PREF_THEME_DARK)) {
            isDarkTheme = prefs.getBoolean(PREF_THEME_DARK, false);
        } else {
            int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            isDarkTheme = (night == Configuration.UI_MODE_NIGHT_YES);
        }

        adapter = loadShellAdapter();
        media = new MediaPicker(this);
        voiceRecorder = new NativeVoiceRecorder(this, this::emitVoiceEventToWeb);

        buildRootViews();
        applyTheme(isDarkTheme);
        setContentView(root);
        root.post(() -> setIcons(!isDarkTheme));

        root.setOnApplyWindowInsetsListener((view, insets) -> {
            bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
            typing = keyboard > bars.bottom;
            workspace.setPadding(0, 0, 0, typing ? keyboard : 0);
            homeView.setSystemInsets(bars.top, typing ? 0 : bars.bottom);
            updateInsets();
            return WindowInsets.CONSUMED;
        });

        loadCachedChats();
        updateLayoutMode(true);
        startSplashAnimations();

        String home = prefs.getString(PREF_HOME, "");
        if (home.isEmpty()) {
            markHomeReady();
            connect();
        } else {
            try {
                open(Endpoint.parse(home));
            } catch (IllegalArgumentException ex) {
                markHomeReady();
                connect();
            }
        }
    }

    private void requestHighRefreshRate() {
        try {
            Display display = getDisplay();
            if (display == null) return;
            Display.Mode current = display.getMode();
            Display.Mode best = current;
            for (Display.Mode m : display.getSupportedModes()) {
                if (m.getPhysicalWidth() == current.getPhysicalWidth()
                    && m.getPhysicalHeight() == current.getPhysicalHeight()
                    && m.getRefreshRate() > best.getRefreshRate()) {
                    best = m;
                }
            }
            if (best != null && best.getModeId() != current.getModeId()) {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.preferredDisplayModeId = best.getModeId();
                getWindow().setAttributes(lp);
            }
        } catch (RuntimeException ignored) {}
    }

    private String loadShellAdapter() {
        try (InputStream in = getAssets().open("shell.js");
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] block = new byte[4096];
            int n;
            while ((n = in.read(block)) != -1) bytes.write(block, 0, n);
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void buildRootViews() {
        root = new FrameLayout(this);

        workspace = new FrameLayout(this);
        workspace.setScaleX(0.985f);
        workspace.setScaleY(0.985f);
        root.addView(workspace, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        homeView = new NativeHomeView(this, new NativeHomeView.Delegate() {
            @Override public void onSelectChat(String chatId) { openChatFromNative(chatId); }
            @Override public void onToggleTheme() { toggleThemeFromNative(); }
            @Override public void onRequestNewGroup() { promptNewGroup(); }
            @Override public void onTapBrandMenu() { showBrandMenu(); }
        });
        workspace.addView(homeView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        chatContainer = new FrameLayout(this);
        workspace.addView(chatContainer, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Subtle Star-Knot placeholder shown on Android tablet detail pane while loading
        emptyDetailView = new LinearLayout(this);
        emptyDetailView.setOrientation(LinearLayout.VERTICAL);
        emptyDetailView.setGravity(Gravity.CENTER);
        ImageView emptyLogo = new ImageView(this);
        emptyLogo.setImageResource(R.drawable.star);
        emptyLogo.setAlpha(0.85f);
        emptyDetailView.addView(emptyLogo, new LinearLayout.LayoutParams(dp(72), dp(72)));

        emptyTitle = new TextView(this);
        emptyTitle.setText("星语 · Android");
        emptyTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        emptyTitle.setTypeface(Typeface.DEFAULT_BOLD);
        emptyTitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams etLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        etLp.topMargin = dp(14);
        emptyDetailView.addView(emptyTitle, etLp);

        emptySub = new TextView(this);
        emptySub.setText("从左侧选择一个群聊或私聊开始对话");
        emptySub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        emptySub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams esLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        esLp.topMargin = dp(6);
        emptyDetailView.addView(emptySub, esLp);
        chatContainer.addView(emptyDetailView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        splitDivider = new View(this);
        splitDivider.setVisibility(View.GONE);
        workspace.addView(splitDivider, new FrameLayout.LayoutParams(Math.max(1, dp(1) / 2), ViewGroup.LayoutParams.MATCH_PARENT));

        buildSplashOverlay();
        root.addView(splashOverlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void buildSplashOverlay() {
        splashOverlay = new FrameLayout(this);
        splashOverlay.setClickable(true);

        splashHalo = new View(this);
        FrameLayout.LayoutParams haloLp = new FrameLayout.LayoutParams(dp(240), dp(240), Gravity.CENTER);
        splashOverlay.addView(splashHalo, haloLp);

        splashLogo = new ImageView(this);
        splashLogo.setImageResource(R.drawable.star);
        splashLogo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        splashLogo.setClipToOutline(true);
        splashLogo.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(26));
            }
        });
        splashLogo.setElevation(dp(8));
        FrameLayout.LayoutParams logoLp = new FrameLayout.LayoutParams(dp(104), dp(104), Gravity.CENTER);
        splashOverlay.addView(splashLogo, logoLp);

        splashBrand = new LinearLayout(this);
        splashBrand.setOrientation(LinearLayout.VERTICAL);
        splashBrand.setGravity(Gravity.CENTER_HORIZONTAL);
        splashBrand.setAlpha(0f);
        splashBrand.setTranslationY(dp(8));

        TextView name = new TextView(this);
        name.setText("星 语");
        name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setLetterSpacing(0.24f);
        name.setTag("brandName");
        splashBrand.addView(name);

        TextView sub = new TextView(this);
        sub.setText("XINGYU");
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        sub.setLetterSpacing(0.32f);
        sub.setTag("brandSub");
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(4);
        splashBrand.addView(sub, subLp);

        FrameLayout.LayoutParams brandLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        brandLp.bottomMargin = dp(54);
        splashOverlay.addView(splashBrand, brandLp);
    }

    private void startSplashAnimations() {
        splashAppearedAt = SystemClock.uptimeMillis();
        haloPulse = ValueAnimator.ofFloat(0.92f, 1.08f);
        haloPulse.setDuration(1400);
        haloPulse.setRepeatCount(ValueAnimator.INFINITE);
        haloPulse.setRepeatMode(ValueAnimator.REVERSE);
        haloPulse.addUpdateListener(anim -> {
            float s = (Float) anim.getAnimatedValue();
            splashHalo.setScaleX(s);
            splashHalo.setScaleY(s);
        });
        haloPulse.start();

        splashBrand.animate()
            .alpha(1f)
            .translationY(0f)
            .setStartDelay(60)
            .setDuration(360)
            .setInterpolator(new DecelerateInterpolator())
            .start();

        if (homeReady) scheduleSplashDismiss();
        mainHandler.postDelayed(this::scheduleSplashDismiss, SPLASH_MAX_MS);
    }

    private void markHomeReady() {
        if (homeReady) return;
        homeReady = true;
        mainHandler.post(this::scheduleSplashDismiss);
    }

    private void scheduleSplashDismiss() {
        if (splashDismissScheduled || splashDismissed) return;
        splashDismissScheduled = true;
        long elapsed = SystemClock.uptimeMillis() - splashAppearedAt;
        long wait = Math.max(0L, SPLASH_MIN_MS - elapsed);
        mainHandler.postDelayed(() -> {
            if (splashDismissed || isFinishing() || isDestroyed()) return;
            splashDismissed = true;
            if (haloPulse != null) {
                haloPulse.cancel();
                haloPulse = null;
            }
            DecelerateInterpolator ease = new DecelerateInterpolator(1.6f);
            workspace.animate().scaleX(1f).scaleY(1f).setDuration(380).setInterpolator(ease).start();
            splashLogo.animate().scaleX(1.14f).scaleY(1.14f).alpha(0f).setDuration(340).setInterpolator(ease).start();
            splashBrand.animate().alpha(0f).translationY(dp(10)).setDuration(280).setInterpolator(ease).start();
            splashOverlay.animate().alpha(0f).setDuration(380).setInterpolator(ease)
                .setListener(new AnimatorListenerAdapter() {
                    @Override public void onAnimationEnd(Animator animation) {
                        splashOverlay.setVisibility(View.GONE);
                        if (splashOverlay.getParent() == root) {
                            root.removeView(splashOverlay);
                        }
                    }
                }).start();
        }, wait);
    }

    private boolean shouldUseSplitLayout() {
        int widthDp = getResources().getConfiguration().screenWidthDp;
        return widthDp >= 680;
    }

    private int preferredSidebarWidthPx() {
        int widthDp = getResources().getConfiguration().screenWidthDp;
        return dp(widthDp >= 1000 ? 344 : 316);
    }

    private void updateLayoutMode(boolean initial) {
        boolean targetSplit = shouldUseSplitLayout();
        if (!initial && targetSplit == isSplitMode) {
            if (isSplitMode) applySplitGeometry(false);
            return;
        }
        isSplitMode = targetSplit;
        homeView.setSplitMode(isSplitMode);

        if (isSplitMode) {
            homeView.setTranslationX(0f);
            homeView.setVisibility(View.VISIBLE);
            chatContainer.setTranslationX(0f);
            chatContainer.setAlpha(1f);
            chatContainer.setVisibility(View.VISIBLE);
            if (page != null) {
                page.setAlpha(1f);
                page.setVisibility(View.VISIBLE);
            }
            applySplitGeometry(false);
            ensureSplitDefaultChatSelected();
        } else {
            splitDivider.setVisibility(View.GONE);
            FrameLayout.LayoutParams homeLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            homeView.setLayoutParams(homeLp);
            FrameLayout.LayoutParams chatLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            chatContainer.setLayoutParams(chatLp);
            emptyDetailView.setVisibility(View.GONE);

            boolean restoreChat = !initial && !activeChatId.isEmpty() && page != null;
            inChatPhone = restoreChat;
            if (inChatPhone) {
                homeView.setTranslationX(0f);
                chatContainer.setTranslationX(0f);
                chatContainer.setAlpha(1f);
                chatContainer.setVisibility(View.VISIBLE);
                chatContainer.bringToFront();
            } else {
                homeView.setTranslationX(0f);
                homeView.setVisibility(View.VISIBLE);
                homeView.bringToFront();
                chatContainer.setAlpha(0.01f);
                chatContainer.setTranslationX(getResources().getDisplayMetrics().widthPixels);
                chatContainer.setVisibility(View.VISIBLE);
            }
        }
        pushLayoutStateToWeb();
        updateInsets();
    }

    private void applySplitGeometry(boolean animated) {
        if (!isSplitMode) return;
        int targetW = isSidebarCollapsed ? 0 : preferredSidebarWidthPx();
        FrameLayout.LayoutParams curHome = (FrameLayout.LayoutParams) homeView.getLayoutParams();
        int startW = curHome != null && curHome.width >= 0 ? curHome.width : targetW;

        if (!animated || startW == targetW) {
            setSplitWidths(targetW);
            splitDivider.setVisibility(isSidebarCollapsed ? View.GONE : View.VISIBLE);
            pushLayoutStateToWeb();
            updateInsets();
            return;
        }
        ValueAnimator anim = ValueAnimator.ofInt(startW, targetW);
        anim.setDuration(280);
        anim.setInterpolator(new DecelerateInterpolator(2.0f));
        anim.addUpdateListener(a -> setSplitWidths((Integer) a.getAnimatedValue()));
        anim.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator animation) {
                splitDivider.setVisibility(isSidebarCollapsed ? View.GONE : View.VISIBLE);
                pushLayoutStateToWeb();
                updateInsets();
            }
        });
        anim.start();
    }

    private void setSplitWidths(int sidebarW) {
        FrameLayout.LayoutParams homeLp = new FrameLayout.LayoutParams(sidebarW, ViewGroup.LayoutParams.MATCH_PARENT);
        homeView.setLayoutParams(homeLp);

        FrameLayout.LayoutParams chatLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        chatLp.leftMargin = sidebarW;
        chatContainer.setLayoutParams(chatLp);

        FrameLayout.LayoutParams divLp = new FrameLayout.LayoutParams(Math.max(1, dp(1) / 2), ViewGroup.LayoutParams.MATCH_PARENT);
        divLp.leftMargin = sidebarW;
        splitDivider.setLayoutParams(divLp);
        splitDivider.bringToFront();
    }

    private void toggleSidebar() {
        if (!isSplitMode) return;
        isSidebarCollapsed = !isSidebarCollapsed;
        applySplitGeometry(true);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        density = getResources().getDisplayMetrics().density;
        updateLayoutMode(false);
    }

    private void applyTheme(boolean dark) {
        isDarkTheme = dark;
        getPreferences(0).edit().putBoolean(PREF_THEME_DARK, dark).apply();
        int rootBg = dark ? DARK_ROOT : LIGHT_ROOT;
        int chatBg = dark ? DARK_CHAT : LIGHT_CHAT;

        root.setBackgroundColor(rootBg);
        workspace.setBackgroundColor(rootBg);
        homeView.applyTheme(dark);
        chatContainer.setBackgroundColor(chatBg);
        emptyDetailView.setBackgroundColor(chatBg);
        splitDivider.setBackgroundColor(dark ? 0x17FFFFFF : 0x1714151C);
        emptyTitle.setTextColor(dark ? 0xFFF2F3FA : 0xFF232436);
        emptySub.setTextColor(dark ? 0xFF8F93A6 : 0xFF73778B);
        if (page != null) page.setBackgroundColor(chatBg);

        if (splashOverlay != null) {
            splashOverlay.setBackgroundColor(rootBg);
            GradientDrawable halo = new GradientDrawable();
            halo.setShape(GradientDrawable.OVAL);
            halo.setGradientType(GradientDrawable.RADIAL_GRADIENT);
            halo.setGradientRadius(dp(120));
            halo.setColors(new int[]{dark ? 0x389B8CF5 : 0x249B8CF5, 0x009B8CF5});
            splashHalo.setBackground(halo);
            TextView name = splashBrand.findViewWithTag("brandName");
            TextView sub = splashBrand.findViewWithTag("brandSub");
            if (name != null) name.setTextColor(dark ? 0xFFF2F3FA : 0xFF232436);
            if (sub != null) sub.setTextColor(dark ? 0xA6A5A8C0 : 0xB8626680);
        }
        setIcons(!dark);
    }

    private void setIcons(boolean lightBackground) {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            controller.setSystemBarsAppearance(lightBackground ? LIGHT_SYSTEM_ICONS : 0, LIGHT_SYSTEM_ICONS);
        }
    }

    private void updateInsets() {
        if (page == null) return;
        int leftInset = (isSplitMode && !isSidebarCollapsed) ? 0 : bars.left;
        page.evaluateJavascript(
            "window.starInsets?.(" + leftInset + "," + bars.top + "," + bars.right + "," + (typing ? 0 : bars.bottom) + ");",
            null
        );
    }

    private void pushLayoutStateToWeb() {
        if (page == null) return;
        boolean isTablet = getResources().getConfiguration().smallestScreenWidthDp >= 600 || isSplitMode;
        String js = "window.__xingyuSetLayout?.({isPad:" + isTablet + ",isSplit:" + isSplitMode + ",sidebarCollapsed:" + isSidebarCollapsed + "});";
        page.evaluateJavascript(js, null);
    }

    private void loadCachedChats() {
        String raw = getPreferences(0).getString(NativeHomeView.CACHED_CHATS_KEY, "");
        if (raw.isEmpty()) return;
        try {
            JSONArray arr = new JSONArray(raw);
            if (arr.length() > 0) {
                homeView.updateChatsFromJsonArray(arr);
                markHomeReady();
            }
        } catch (Exception ignored) {}
    }

    private static String extractToken(String launch) {
        if (launch == null) return "";
        int idx = launch.indexOf("token=");
        if (idx < 0) return "";
        String tail = launch.substring(idx + 6);
        int amp = tail.indexOf('&');
        String raw = amp >= 0 ? tail.substring(0, amp) : tail;
        try {
            return URLDecoder.decode(raw, "UTF-8");
        } catch (Exception ignored) {
            return raw;
        }
    }

    private void fetchChatsDirectly() {
        if (endpoint == null || currentToken.isEmpty()) return;
        final String targetUrl = endpoint.origin + "/v1/chats";
        final String tok = currentToken;
        new Thread(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(6000);
                conn.setRequestProperty("Authorization", "Bearer " + tok);
                if (conn.getResponseCode() == 200) {
                    try (InputStream in = conn.getInputStream();
                         ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                        String json = new String(out.toByteArray(), StandardCharsets.UTF_8);
                        JSONObject rootObj = new JSONObject(json);
                        JSONArray chats = rootObj.optJSONArray("chats");
                        if (chats != null) {
                            getPreferences(0).edit().putString(NativeHomeView.CACHED_CHATS_KEY, chats.toString()).apply();
                            mainHandler.post(() -> {
                                homeView.updateChatsFromJsonArray(chats);
                                ensureSplitDefaultChatSelected();
                                markHomeReady();
                            });
                        }
                    }
                }
                conn.disconnect();
            } catch (Exception ignored) {
            } finally {
                markHomeReady();
            }
        }, "xingyu-chats").start();
    }

    private void ensureSplitDefaultChatSelected() {
        if (!isSplitMode) return;
        if (!activeChatId.isEmpty()) {
            homeView.setActiveChatId(activeChatId);
            return;
        }
        String saved = getPreferences(0).getString(PREF_LAST_CHAT, "");
        String initialId = homeView.preferredInitialChatId(saved);
        if (initialId == null || initialId.isEmpty()) return;
        activeChatId = initialId;
        homeView.setActiveChatId(initialId);
        pendingSplitOpenChatId = initialId;
        if (pageFinished) {
            openChatFromNative(initialId);
        }
    }

    private void openChatFromNative(String chatId) {
        if (chatId == null || chatId.isEmpty()) return;
        activeChatId = chatId;
        getPreferences(0).edit().putString(PREF_LAST_CHAT, chatId).apply();
        homeView.setActiveChatId(chatId);
        ensureWebViewReady();
        if (page == null) return;
        emptyDetailView.setVisibility(View.GONE);
        String escaped = chatId.replace("\\", "\\\\").replace("'", "\\'");

        if (isSplitMode) {
            chatContainer.setAlpha(1f);
            chatContainer.setTranslationX(0f);
            updateInsets();
            pushLayoutStateToWeb();
            if (pageFinished) {
                pendingSplitOpenChatId = null;
                page.evaluateJavascript("window.__xingyuOpenChat?.('" + escaped + "');", null);
            } else {
                pendingSplitOpenChatId = chatId;
            }
            return;
        }

        page.evaluateJavascript("window.__xingyuOpenChat?.('" + escaped + "');", null);
        animatePushToChatPhone();
    }

    private void animatePushToChatPhone() {
        if (isSplitMode || inChatPhone) return;
        inChatPhone = true;
        int w = Math.max(1, workspace.getWidth());
        chatContainer.setAlpha(1f);
        chatContainer.setTranslationX(w);
        chatContainer.setVisibility(View.VISIBLE);
        chatContainer.bringToFront();
        DecelerateInterpolator ease = new DecelerateInterpolator(2.2f);
        chatContainer.animate().translationX(0f).setDuration(300).setInterpolator(ease)
            .setListener(new AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(Animator animation) {
                    updateInsets();
                }
            }).start();
        homeView.animate().translationX(-w * 0.24f).setDuration(300).setInterpolator(ease).start();
    }

    private void animatePopToHomePhone() {
        if (isSplitMode || !inChatPhone) return;
        inChatPhone = false;
        homeView.hideKeyboard();
        int w = Math.max(1, workspace.getWidth());
        homeView.setVisibility(View.VISIBLE);
        DecelerateInterpolator ease = new DecelerateInterpolator(2.2f);
        homeView.animate().translationX(0f).setDuration(280).setInterpolator(ease).start();
        chatContainer.animate().translationX(w).setDuration(280).setInterpolator(ease)
            .setListener(new AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(Animator animation) {
                    if (!inChatPhone && !isSplitMode) {
                        chatContainer.setAlpha(0.01f);
                        homeView.bringToFront();
                    }
                    refreshChatsFromNative();
                }
            }).start();
    }

    private void toggleThemeFromNative() {
        if (page != null && pageFinished) {
            page.evaluateJavascript("window.__xingyuToggleTheme?.();", null);
        } else {
            applyTheme(!isDarkTheme);
        }
    }

    private void refreshChatsFromNative() {
        fetchChatsDirectly();
        if (page != null) {
            page.evaluateJavascript("window.__xingyuRefreshChats?.();", null);
        }
    }

    private void promptNewGroup() {
        EditText input = new EditText(this);
        input.setHint("输入群聊名称");
        input.setSingleLine(true);
        int pad = dp(20);
        FrameLayout wrap = new FrameLayout(this);
        wrap.setPadding(pad, dp(8), pad, 0);
        wrap.addView(input);
        new AlertDialog.Builder(this)
            .setTitle("新建群聊")
            .setMessage("默认包含 GPT、Gemini 与 DeepSeek")
            .setView(wrap)
            .setNegativeButton("取消", null)
            .setPositiveButton("创建", (d, which) -> {
                String name = input.getText() == null ? "" : input.getText().toString().trim();
                if (!name.isEmpty() && page != null) {
                    String quoted = JSONObject.quote(name);
                    page.evaluateJavascript("window.__xingyuCreateChat?.(" + quoted + ");", null);
                }
            })
            .show();
    }

    private void showBrandMenu() {
        String title = (endpoint == null) ? "星语" : ("星语 · " + endpoint.origin);
        new AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(new String[]{"更换主机入口 / 粘贴链接", "刷新消息列表", "切换昼夜主题"}, (d, which) -> {
                if (which == 0) connect();
                if (which == 1) refreshChatsFromNative();
                if (which == 2) toggleThemeFromNative();
            })
            .show();
    }

    private void connect() {
        if (menu != null) menu.dismiss();
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(22);
        layout.setPadding(pad, pad / 2, pad, 0);

        TextView tip = new TextView(this);
        tip.setText("粘贴电脑星语桌面端或终端复制的配对链接（含 #token=...），支持局域网 IP、Tailscale / ZeroTier 与 HTTPS。");
        tip.setTextSize(14.5f);
        layout.addView(tip);

        EditText address = new EditText(this);
        address.setHint("粘贴完整星语链接");
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD
            | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        address.setSingleLine(true);
        address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        address.setSaveEnabled(false);
        address.setPadding(0, dp(16), 0, dp(8));
        layout.addView(address);

        TextView preview = new TextView(this);
        preview.setTextSize(13);
        preview.setTextColor(0xFF22A876);
        layout.addView(preview);

        Button pasteBtn = new Button(this);
        pasteBtn.setText("粘贴剪贴板");
        pasteBtn.setAllCaps(false);
        pasteBtn.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                CharSequence clip = cm.getPrimaryClip().getItemAt(0).coerceToText(this);
                if (clip != null) address.setText(clip.toString().trim());
            }
        });
        LinearLayout.LayoutParams pasteLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pasteLp.topMargin = dp(8);
        layout.addView(pasteBtn, pasteLp);

        address.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(android.text.Editable s) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {
                try { preview.setText("将连接到 " + Endpoint.parse(s.toString()).origin); }
                catch (IllegalArgumentException invalid) { preview.setText(""); }
            }
        });

        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("连接星语 v3")
            .setView(layout)
            .setNegativeButton(endpoint == null ? "退出" : "取消", (d, i) -> { if (endpoint == null) finish(); })
            .setPositiveButton("连接", null)
            .create();
        dialog.setOnCancelListener(d -> { if (endpoint == null) finish(); });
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
            .setItems(new String[]{failed ? "重新连接" : "刷新页面", "更换入口", "回到桌面"}, (d, which) -> {
                if (which == 0 && endpoint != null) open(endpoint);
                if (which == 1) connect();
                if (which == 2) moveTaskToBack(true);
            }).create();
        menu.setCanceledOnTouchOutside(!failed);
        menu.show();
    }

    private void disposePage() {
        if (page == null) return;
        media.cancel();
        voiceRecorder.cancel(false);
        WebView old = page;
        page = null;
        pageFinished = false;
        chatContainer.removeView(old);
        old.stopLoading();
        old.setWebChromeClient(null);
        old.destroy();
    }

    private void open(Endpoint chosen) {
        String prevOrigin = endpoint == null ? "" : endpoint.origin;
        boolean originChanged = !prevOrigin.isEmpty() && !prevOrigin.equals(chosen.origin);
        if (originChanged) {
            disposePage();
            activeChatId = "";
            pendingSplitOpenChatId = null;
            getPreferences(0).edit().remove(NativeHomeView.CACHED_CHATS_KEY).remove(PREF_LAST_CHAT).apply();
        }
        endpoint = chosen;
        String tok = extractToken(chosen.launch);
        if (!tok.isEmpty()) currentToken = tok;
        homeView.setOrigin(chosen.origin);
        fetchChatsDirectly();

        if (page != null) {
            loadCurrentEndpointIntoWebView();
        } else if (!pendingWebViewSpawn) {
            pendingWebViewSpawn = true;
            // Defer heavy Chromium WebView init by 1 frame so native splash + cached list render at 120Hz
            mainHandler.postDelayed(() -> {
                pendingWebViewSpawn = false;
                if (isFinishing() || isDestroyed() || endpoint == null) return;
                ensureWebViewReady();
                loadCurrentEndpointIntoWebView();
            }, 50L);
        }
    }

    private void ensureWebViewReady() {
        if (page != null || endpoint == null) return;
        WebView view = new WebView(this);
        page = view;
        view.setBackgroundColor(isDarkTheme ? DARK_CHAT : LIGHT_CHAT);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (v != page || endpoint == null || !endpoint.owns(v.getUrl())) return false;
                media.choose(cb, p);
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (endpoint == null || request == null || request.getOrigin() == null) {
                    if (request != null) request.deny();
                    return;
                }
                if (!endpoint.owns(request.getOrigin().toString())) {
                    request.deny();
                    return;
                }
                String[] res = request.getResources();
                for (String r : res) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        return;
                    }
                }
                request.deny();
            }

            @Override
            public boolean onJsPrompt(WebView v, String address, String msg, String value, JsPromptResult result) {
                if (v != page || endpoint == null || !endpoint.owns(address) || !endpoint.owns(v.getUrl())) {
                    result.cancel();
                    return true;
                }
                if ("xingyu:theme".equals(msg)) {
                    applyTheme("dark".equals(value));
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
                } else if ("xingyu:voice".equals(msg)) {
                    voiceRecorder.handleAction(value);
                } else if ("xingyu:nav".equals(msg)) {
                    handleNavJson(value);
                } else {
                    return false;
                }
                result.confirm("");
                return true;
            }
        });

        view.setWebViewClient(new WebViewClient() {
            private boolean failed;

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return endpoint == null || !endpoint.owns(req.getUrl().toString());
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                failed = false;
                pageFinished = false;
                if (endpoint == null || !endpoint.owns(url)) {
                    v.stopLoading();
                    failed = true;
                    markHomeReady();
                    options(true);
                    return;
                }
                boolean isTablet = getResources().getConfiguration().smallestScreenWidthDp >= 600 || isSplitMode;
                v.evaluateJavascript(
                    "window.__xingyuNativeNav=true;"
                        + "window.__xingyuLayout={isPad:" + isTablet + ",isSplit:" + isSplitMode + ",sidebarCollapsed:" + isSidebarCollapsed + "};"
                        + "document.documentElement.classList.add('native-nav','android-native');"
                        + (isTablet ? "document.documentElement.classList.add('ipad-layout');" : "")
                        + (isSplitMode ? "document.documentElement.classList.add('ipad-split');" : "")
                        + (isSidebarCollapsed ? "document.documentElement.classList.add('ipad-sidebar-collapsed');" : ""),
                    null
                );
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && v == page) {
                    failed = true;
                    markHomeReady();
                    options(true);
                }
            }

            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse resp) {
                if (req.isForMainFrame() && v == page) {
                    failed = true;
                    markHomeReady();
                    options(true);
                }
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                if (v != page || failed || endpoint == null || !endpoint.owns(url)) return;
                Endpoint clean = Endpoint.parse(endpoint.home);
                getPreferences(0).edit().putString(PREF_HOME, clean.home).apply();
                endpoint = clean;
                pageFinished = true;
                v.evaluateJavascript(adapter, null);
                updateInsets();
                pushLayoutStateToWeb();
                emptyDetailView.setVisibility(View.GONE);
                markHomeReady();

                if (isSplitMode) {
                    if (pendingSplitOpenChatId != null && !pendingSplitOpenChatId.isEmpty()) {
                        String target = pendingSplitOpenChatId;
                        pendingSplitOpenChatId = null;
                        openChatFromNative(target);
                    } else {
                        ensureSplitDefaultChatSelected();
                    }
                }
            }
        });

        chatContainer.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        emptyDetailView.bringToFront();
    }

    private void loadCurrentEndpointIntoWebView() {
        if (page == null || endpoint == null) return;
        pageFinished = false;
        page.loadUrl(endpoint.launch);
    }

    private void handleNavJson(String raw) {
        if (raw == null || raw.isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(raw);
            String type = obj.optString("type", "");
            if ("pop".equals(type)) {
                if (isSplitMode) toggleSidebar();
                else animatePopToHomePhone();
            } else if ("toggleSidebar".equals(type)) {
                if (isSplitMode) toggleSidebar();
            } else if ("push".equals(type) || "needPairing".equals(type)) {
                emptyDetailView.setVisibility(View.GONE);
                if (!isSplitMode) animatePushToChatPhone();
            } else if ("syncState".equals(type)) {
                String tok = obj.optString("token", "");
                if (!tok.isEmpty()) currentToken = tok;
                String orig = obj.optString("origin", "");
                if (!orig.isEmpty()) homeView.setOrigin(orig);
                String theme = obj.optString("theme", "");
                if ("dark".equals(theme) || "light".equals(theme)) {
                    boolean dark = "dark".equals(theme);
                    if (dark != isDarkTheme) applyTheme(dark);
                }
                String active = obj.optString("activeChatId", "");
                if (!active.isEmpty() && (pendingSplitOpenChatId == null || pendingSplitOpenChatId.equals(active))) {
                    activeChatId = active;
                    getPreferences(0).edit().putString(PREF_LAST_CHAT, active).apply();
                    homeView.setActiveChatId(active);
                }
                JSONArray chats = obj.optJSONArray("chats");
                if (chats != null) {
                    getPreferences(0).edit().putString(NativeHomeView.CACHED_CHATS_KEY, chats.toString()).apply();
                    homeView.updateChatsFromJsonArray(chats);
                    ensureSplitDefaultChatSelected();
                    markHomeReady();
                }
            }
        } catch (Exception ignored) {}
    }

    private void emitVoiceEventToWeb(String jsonPayload) {
        if (page == null || jsonPayload == null) return;
        page.evaluateJavascript("window.__xingyuNativeVoiceEvent?.(" + jsonPayload + ");", null);
    }

    @Override
    public boolean dispatchKeyShortcutEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN && (event.isCtrlPressed() || event.isMetaPressed())) {
            int code = event.getKeyCode();
            if (code == KeyEvent.KEYCODE_BACKSLASH && isSplitMode) {
                toggleSidebar();
                return true;
            }
            if (code == KeyEvent.KEYCODE_K) {
                if (isSplitMode && isSidebarCollapsed) toggleSidebar();
                homeView.focusSearch();
                return true;
            }
            if (code == KeyEvent.KEYCODE_N) {
                promptNewGroup();
                return true;
            }
            if (code == KeyEvent.KEYCODE_R) {
                refreshChatsFromNative();
                return true;
            }
            if (code == KeyEvent.KEYCODE_COMMA) {
                connect();
                return true;
            }
            if (event.isAltPressed() && code == KeyEvent.KEYCODE_DPAD_UP) {
                homeView.selectRelativeChat(-1);
                return true;
            }
            if (event.isAltPressed() && code == KeyEvent.KEYCODE_DPAD_DOWN) {
                homeView.selectRelativeChat(1);
                return true;
            }
        }
        return super.dispatchKeyShortcutEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (page == null) {
            finish();
            return;
        }
        final WebView current = page;
        current.evaluateJavascript("window.starBack?.()", handled -> {
            if (current != page) return;
            if ("true".equals(handled)) return;
            if (!isSplitMode && inChatPhone) {
                animatePopToHomePhone();
            } else {
                options(false);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        voiceRecorder.onPermissionResult(requestCode, grantResults);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        media.result(request, result, data);
    }

    @Override
    protected void onDestroy() {
        if (haloPulse != null) {
            haloPulse.cancel();
            haloPulse = null;
        }
        disposePage();
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(v * density);
    }
}
