package local.xingyu.mobile;

import android.content.Context;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.Base64;
import android.util.LruCache;
import android.util.TypedValue;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native 120Hz Android Home / Tablet Sidebar matching iOS NativeHomeViewController.
 * Features zero-dependency ViewHolder ListView, LruCache + disk avatar cache,
 * Star-Knot header with host menu, live search, and tablet active pill highlight.
 */
final class NativeHomeView extends LinearLayout {
    static final String CACHED_CHATS_KEY = "xingyu_cached_chats_v1";

    interface Delegate {
        void onSelectChat(String chatId);
        void onToggleTheme();
        void onRequestNewGroup();
        void onTapBrandMenu();
    }

    static final class RoleSummary {
        final String name;
        final String site;

        RoleSummary(String name, String site) {
            this.name = name == null ? "" : name;
            this.site = site == null ? "chatgpt" : site;
        }
    }

    static final class ChatSummary {
        final String id;
        final String name;
        final boolean isGroup;
        final List<RoleSummary> roles;
        final String preview;
        final long lastAtMs;

        static ChatSummary fromJson(JSONObject obj) {
            if (obj == null) return null;
            String id = obj.optString("id", "");
            if (id.isEmpty()) return null;
            String name = obj.optString("name", id);
            JSONArray rawRoles = obj.optJSONArray("roles");
            List<RoleSummary> roles = new ArrayList<>();
            if (rawRoles != null) {
                for (int i = 0; i < rawRoles.length(); i++) {
                    JSONObject r = rawRoles.optJSONObject(i);
                    if (r != null) {
                        roles.add(new RoleSummary(r.optString("name", ""), r.optString("site", "chatgpt")));
                    }
                }
            }
            String kind = obj.optString("kind", "");
            boolean isGroup = "group".equals(kind) || (!"dm".equals(kind) && roles.size() > 1);
            String lastPreview = obj.optString("lastPreview", "");
            String preview;
            if (!lastPreview.isEmpty()) {
                preview = lastPreview;
            } else if (!isGroup) {
                preview = "点击开始私聊";
            } else {
                StringBuilder sb = new StringBuilder();
                for (RoleSummary r : roles) {
                    if (!r.name.isEmpty()) {
                        if (sb.length() > 0) sb.append(" · ");
                        sb.append(r.name);
                    }
                }
                preview = sb.length() == 0 ? "群聊对话" : sb.toString();
            }
            long lastAtMs = obj.optLong("lastAt", 0L);
            return new ChatSummary(id, name, isGroup, roles, preview, lastAtMs);
        }

        private ChatSummary(String id, String name, boolean isGroup, List<RoleSummary> roles, String preview, long lastAtMs) {
            this.id = id;
            this.name = name;
            this.isGroup = isGroup;
            this.roles = roles;
            this.preview = preview;
            this.lastAtMs = lastAtMs;
        }
    }

    static final class AvatarCache {
        private static AvatarCache instance;
        private final LruCache<String, Bitmap> memCache;
        private final File diskDir;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final Set<String> inflight = Collections.synchronizedSet(new HashSet<String>());

        interface Callback {
            void onBitmap(Bitmap bmp);
        }

        static synchronized AvatarCache get(Context ctx) {
            if (instance == null) {
                instance = new AvatarCache(ctx.getApplicationContext());
            }
            return instance;
        }

        private AvatarCache(Context ctx) {
            memCache = new LruCache<String, Bitmap>(48);
            diskDir = new File(ctx.getCacheDir(), "xingyu-img-cache");
            if (!diskDir.exists()) diskDir.mkdirs();
        }

        static String avatarPath(RoleSummary role) {
            String s = (role.site + " " + role.name).toLowerCase(Locale.ROOT);
            if (s.contains("gemini") || s.contains("google")) return "/avatar-gemini.png";
            if (s.contains("deepseek") || s.contains("dsh")) return "/avatar-deepseek.png";
            return "/avatar-gpt.png";
        }

        static int fallbackColor(RoleSummary role) {
            String s = (role.site + " " + role.name).toLowerCase(Locale.ROOT);
            if (s.contains("gemini") || s.contains("google")) return 0xFF6D5CE7;
            if (s.contains("deepseek") || s.contains("dsh")) return 0xFF3B82F6;
            return 0xFF10A37F;
        }

        static String fallbackLetter(RoleSummary role) {
            String s = (role.site + " " + role.name).toLowerCase(Locale.ROOT);
            if (s.contains("gemini") || s.contains("google")) return "G";
            if (s.contains("deepseek") || s.contains("dsh")) return "D";
            return "C";
        }

        Bitmap getCached(String url) {
            if (url == null || url.isEmpty()) return null;
            return memCache.get(url);
        }

        void load(final String url, final Callback cb) {
            if (url == null || url.isEmpty()) return;
            Bitmap cached = memCache.get(url);
            if (cached != null) {
                cb.onBitmap(cached);
                return;
            }
            if (!inflight.add(url)) return;
            new Thread(() -> {
                try {
                    File diskFile = diskFileFor(url);
                    if (diskFile.exists() && diskFile.length() > 0) {
                        Bitmap diskBmp = BitmapFactory.decodeFile(diskFile.getAbsolutePath());
                        if (diskBmp != null) {
                            memCache.put(url, diskBmp);
                            main.post(() -> cb.onBitmap(diskBmp));
                            return;
                        }
                    }
                    HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setConnectTimeout(4500);
                    conn.setReadTimeout(6000);
                    if (conn.getResponseCode() == 200) {
                        try (InputStream in = conn.getInputStream();
                             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                            byte[] buf = new byte[4096];
                            int n;
                            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                            byte[] raw = out.toByteArray();
                            Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length);
                            if (bmp != null) {
                                memCache.put(url, bmp);
                                try (FileOutputStream fos = new FileOutputStream(diskFile)) {
                                    fos.write(raw);
                                } catch (IOException ignored) {}
                                main.post(() -> cb.onBitmap(bmp));
                            }
                        }
                    }
                    conn.disconnect();
                } catch (Exception ignored) {
                } finally {
                    inflight.remove(url);
                }
            }, "xingyu-avatar").start();
        }

        private File diskFileFor(String url) {
            String safe = Base64.encodeToString(url.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP);
            if (safe.length() > 80) safe = safe.substring(0, 80);
            return new File(diskDir, safe + ".img");
        }
    }

    private final Delegate delegate;
    private final AvatarCache avatarCache;
    private final float density;

    private final LinearLayout headerContainer;
    private final FrameLayout brandCircle;
    private final View onlineDot;
    private final TextView titleLabel;
    private final TextView themeBtn;
    private final TextView newGroupBtn;
    private final LinearLayout searchBox;
    private final TextView searchIcon;
    private final EditText searchField;
    private final ListView listView;
    private final ChatListAdapter adapter;

    private final List<ChatSummary> allChats = new ArrayList<>();
    private final List<ChatSummary> filteredChats = new ArrayList<>();
    private String lastSignature = "";
    private String origin = "";
    private String activeChatId = "";
    private boolean isDark = false;
    private boolean isSplitMode = false;
    private int topInsetPx = 0;
    private int bottomInsetPx = 0;

    NativeHomeView(Context context, Delegate delegate) {
        super(context);
        this.delegate = delegate;
        this.avatarCache = AvatarCache.get(context);
        this.density = context.getResources().getDisplayMetrics().density;
        setOrientation(VERTICAL);
        setClickable(true);

        headerContainer = new LinearLayout(context);
        headerContainer.setOrientation(VERTICAL);
        addView(headerContainer, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));

        // Top nav bar row
        FrameLayout navRow = new FrameLayout(context);
        navRow.setPadding(dp(16), dp(8), dp(12), dp(4));
        headerContainer.addView(navRow, new LayoutParams(LayoutParams.MATCH_PARENT, dp(52)));

        // Left Star-Knot brand medallion + emerald online dot
        brandCircle = new FrameLayout(context);
        brandCircle.setClickable(true);
        brandCircle.setOnClickListener(v -> delegate.onTapBrandMenu());
        FrameLayout.LayoutParams brandLp = new FrameLayout.LayoutParams(dp(36), dp(36), Gravity.START | Gravity.CENTER_VERTICAL);
        navRow.addView(brandCircle, brandLp);

        ImageView logoImg = new ImageView(context);
        logoImg.setImageResource(R.drawable.star);
        logoImg.setScaleType(ImageView.ScaleType.CENTER_CROP);
        logoImg.setClipToOutline(true);
        logoImg.setOutlineProvider(circleOutline());
        FrameLayout.LayoutParams logoLp = new FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER);
        brandCircle.addView(logoImg, logoLp);

        onlineDot = new View(context);
        FrameLayout.LayoutParams dotLp = new FrameLayout.LayoutParams(dp(10), dp(10), Gravity.END | Gravity.BOTTOM);
        brandCircle.addView(onlineDot, dotLp);

        // Centered "消息" title
        titleLabel = new TextView(context);
        titleLabel.setText("消息");
        titleLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        titleLabel.setTypeface(Typeface.DEFAULT_BOLD);
        titleLabel.setGravity(Gravity.CENTER);
        navRow.addView(titleLabel, new FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        // Right action buttons (Theme + New Group)
        LinearLayout actions = new LinearLayout(context);
        actions.setOrientation(HORIZONTAL);
        actions.setGravity(Gravity.CENTER_VERTICAL);
        navRow.addView(actions, new FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.END | Gravity.CENTER_VERTICAL));

        themeBtn = makeIconButton(context, "☾", 18);
        themeBtn.setContentDescription("切换昼夜主题");
        themeBtn.setOnClickListener(v -> delegate.onToggleTheme());
        actions.addView(themeBtn, new LayoutParams(dp(36), dp(36)));

        newGroupBtn = makeIconButton(context, "+", 24);
        newGroupBtn.setContentDescription("新建群聊");
        newGroupBtn.setOnClickListener(v -> delegate.onRequestNewGroup());
        actions.addView(newGroupBtn, new LayoutParams(dp(36), dp(36)));

        // Apple/QQ Pill search bar
        searchBox = new LinearLayout(context);
        searchBox.setOrientation(HORIZONTAL);
        searchBox.setGravity(Gravity.CENTER_VERTICAL);
        searchBox.setPadding(dp(13), 0, dp(10), 0);
        LayoutParams searchLp = new LayoutParams(LayoutParams.MATCH_PARENT, dp(36));
        searchLp.setMargins(dp(16), dp(6), dp(16), dp(10));
        headerContainer.addView(searchBox, searchLp);

        searchIcon = new TextView(context);
        searchIcon.setText("⌕");
        searchIcon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        searchBox.addView(searchIcon, new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));

        searchField = new EditText(context);
        searchField.setHint("搜索");
        searchField.setBackground(null);
        searchField.setSingleLine(true);
        searchField.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        searchField.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        searchField.setPadding(dp(8), 0, dp(4), 0);
        searchField.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void afterTextChanged(Editable s) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                applyFilter();
            }
        });
        searchBox.addView(searchField, new LayoutParams(0, LayoutParams.MATCH_PARENT, 1f));

        // 120Hz Native ListView
        listView = new ListView(context);
        listView.setDivider(null);
        listView.setDividerHeight(0);
        listView.setClipToPadding(false);
        listView.setOverScrollMode(OVER_SCROLL_ALWAYS);
        listView.setFastScrollEnabled(false);
        adapter = new ChatListAdapter();
        listView.setAdapter(adapter);
        listView.setOnItemClickListener((parent, view, position, id) -> {
            if (position < 0 || position >= filteredChats.size()) return;
            hideKeyboard();
            ChatSummary item = filteredChats.get(position);
            delegate.onSelectChat(item.id);
        });
        addView(listView, new LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f));

        applyTheme(false);
    }

    private TextView makeIconButton(Context ctx, String symbol, int sp) {
        TextView btn = new TextView(ctx);
        btn.setText(symbol);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        btn.setGravity(Gravity.CENTER);
        btn.setClickable(true);
        btn.setFocusable(true);
        return btn;
    }

    void setSystemInsets(int topPx, int bottomPx) {
        if (topInsetPx == topPx && bottomInsetPx == bottomPx) return;
        topInsetPx = topPx;
        bottomInsetPx = bottomPx;
        headerContainer.setPadding(0, topPx, 0, 0);
        listView.setPadding(0, 0, 0, bottomPx + dp(8));
    }

    void setOrigin(String newOrigin) {
        String clean = newOrigin == null ? "" : newOrigin;
        if (!clean.equals(origin)) {
            origin = clean;
            if (!filteredChats.isEmpty()) adapter.notifyDataSetChanged();
        }
    }

    void setSplitMode(boolean split) {
        if (isSplitMode != split) {
            isSplitMode = split;
            adapter.notifyDataSetChanged();
        }
    }

    void setActiveChatId(String chatId) {
        String next = chatId == null ? "" : chatId;
        if (!next.equals(activeChatId)) {
            activeChatId = next;
            if (isSplitMode) adapter.notifyDataSetChanged();
        }
    }

    String preferredInitialChatId(String savedId) {
        if (savedId != null && !savedId.isEmpty()) {
            for (ChatSummary c : allChats) {
                if (savedId.equals(c.id)) return savedId;
            }
        }
        return allChats.isEmpty() ? null : allChats.get(0).id;
    }

    void selectRelativeChat(int delta) {
        if (filteredChats.isEmpty()) return;
        int cur = -1;
        for (int i = 0; i < filteredChats.size(); i++) {
            if (filteredChats.get(i).id.equals(activeChatId)) {
                cur = i;
                break;
            }
        }
        int next = cur < 0 ? 0 : Math.max(0, Math.min(filteredChats.size() - 1, cur + delta));
        ChatSummary item = filteredChats.get(next);
        delegate.onSelectChat(item.id);
        listView.smoothScrollToPosition(next);
    }

    void focusSearch() {
        searchField.requestFocus();
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.showSoftInput(searchField, InputMethodManager.SHOW_IMPLICIT);
    }

    void hideKeyboard() {
        searchField.clearFocus();
        InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(searchField.getWindowToken(), 0);
    }

    void updateChatsFromJsonArray(JSONArray rawChats) {
        if (rawChats == null) return;
        List<ChatSummary> parsed = new ArrayList<>();
        for (int i = 0; i < rawChats.length(); i++) {
            ChatSummary item = ChatSummary.fromJson(rawChats.optJSONObject(i));
            if (item != null) parsed.add(item);
        }
        updateChats(parsed);
    }

    void updateChats(List<ChatSummary> chats) {
        StringBuilder sig = new StringBuilder();
        for (ChatSummary c : chats) {
            sig.append(c.id).append('|').append(c.name).append('|').append(c.preview)
               .append('|').append(c.lastAtMs).append('|').append(c.roles.size()).append('\n');
        }
        String nextSig = sig.toString();
        if (nextSig.equals(lastSignature) && !allChats.isEmpty()) return;
        lastSignature = nextSig;
        allChats.clear();
        allChats.addAll(chats);
        applyFilter();
    }

    private void applyFilter() {
        String q = searchField.getText() == null ? "" : searchField.getText().toString().trim().toLowerCase(Locale.ROOT);
        filteredChats.clear();
        if (q.isEmpty()) {
            filteredChats.addAll(allChats);
        } else {
            for (ChatSummary c : allChats) {
                boolean match = c.name.toLowerCase(Locale.ROOT).contains(q)
                    || c.preview.toLowerCase(Locale.ROOT).contains(q);
                if (!match) {
                    for (RoleSummary r : c.roles) {
                        if (r.name.toLowerCase(Locale.ROOT).contains(q)) {
                            match = true;
                            break;
                        }
                    }
                }
                if (match) filteredChats.add(c);
            }
        }
        adapter.notifyDataSetChanged();
    }

    void applyTheme(boolean dark) {
        isDark = dark;
        int bg = dark ? 0xFF0A0B0F : 0xFFFFFFFF;
        int titleColor = dark ? 0xFFF3F4F8 : 0xFF14151C;
        int iconColor = dark ? 0xFFCFD2DF : 0xFF3A3D4D;
        int searchBg = dark ? 0xFF16171F : 0xFFF2F3F7;
        int hintColor = dark ? 0xFF666A7D : 0xFF8E92A4;

        setBackgroundColor(bg);
        headerContainer.setBackgroundColor(bg);
        listView.setBackgroundColor(bg);
        titleLabel.setTextColor(titleColor);
        themeBtn.setText(dark ? "☀" : "☾");
        themeBtn.setTextColor(iconColor);
        newGroupBtn.setTextColor(iconColor);

        GradientDrawable brandBg = new GradientDrawable();
        brandBg.setShape(GradientDrawable.OVAL);
        brandBg.setColor(dark ? 0xFF1B1B26 : 0xFFF4F1FE);
        brandBg.setStroke(Math.max(1, dp(1) / 2), dark ? 0x29C4B6FF : 0x2E8472D4);
        brandCircle.setBackground(brandBg);

        GradientDrawable dotBg = new GradientDrawable();
        dotBg.setShape(GradientDrawable.OVAL);
        dotBg.setColor(0xFF28C882);
        dotBg.setStroke(dp(2), bg);
        onlineDot.setBackground(dotBg);

        GradientDrawable pill = new GradientDrawable();
        pill.setColor(searchBg);
        pill.setCornerRadius(dp(18));
        if (dark) pill.setStroke(Math.max(1, dp(1) / 2), 0x12FFFFFF);
        searchBox.setBackground(pill);

        searchIcon.setTextColor(hintColor);
        searchField.setTextColor(titleColor);
        searchField.setHintTextColor(hintColor);
        adapter.notifyDataSetChanged();
    }

    private int dp(int v) {
        return Math.round(v * density);
    }

    private static ViewOutlineProvider circleOutline() {
        return new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setOval(0, 0, view.getWidth(), view.getHeight());
            }
        };
    }

    private ViewOutlineProvider roundedOutline(final int radiusDp) {
        final float r = radiusDp * density;
        return new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), r);
            }
        };
    }

    private static final SimpleDateFormat FMT_TIME = new SimpleDateFormat("HH:mm", Locale.CHINA);
    private static final SimpleDateFormat FMT_DATE = new SimpleDateFormat("M/d", Locale.CHINA);

    private static String formatTime(long ms) {
        if (ms <= 0) return "";
        Calendar now = Calendar.getInstance();
        Calendar t = Calendar.getInstance();
        t.setTimeInMillis(ms);
        if (now.get(Calendar.YEAR) == t.get(Calendar.YEAR) && now.get(Calendar.DAY_OF_YEAR) == t.get(Calendar.DAY_OF_YEAR)) {
            synchronized (FMT_TIME) { return FMT_TIME.format(t.getTime()); }
        }
        now.add(Calendar.DAY_OF_YEAR, -1);
        if (now.get(Calendar.YEAR) == t.get(Calendar.YEAR) && now.get(Calendar.DAY_OF_YEAR) == t.get(Calendar.DAY_OF_YEAR)) {
            return "昨天";
        }
        synchronized (FMT_DATE) { return FMT_DATE.format(t.getTime()); }
    }

    private final class ChatListAdapter extends BaseAdapter {
        @Override public int getCount() { return filteredChats.size(); }
        @Override public ChatSummary getItem(int position) { return filteredChats.get(position); }
        @Override public long getItemId(int position) { return position; }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            RowHolder h;
            if (convertView == null) {
                h = new RowHolder(getContext());
                convertView = h.root;
                convertView.setTag(h);
            } else {
                h = (RowHolder) convertView.getTag();
            }
            ChatSummary item = filteredChats.get(position);
            boolean isActive = isSplitMode && item.id.equals(activeChatId);
            boolean nextActive = isSplitMode && (position + 1 < filteredChats.size()) && filteredChats.get(position + 1).id.equals(activeChatId);
            boolean hideDivider = (position == filteredChats.size() - 1) || isActive || nextActive;
            h.bind(item, isActive, hideDivider);
            return convertView;
        }
    }

    private final class RowHolder {
        final FrameLayout root;
        final View selectionCard;
        final FrameLayout avatarBox;
        final ImageView singleAvatar;
        final TextView singleFallback;
        final ImageView[] mosaic = new ImageView[4];
        final TextView[] mosaicFallback = new TextView[4];
        final TextView nameLabel;
        final TextView timeLabel;
        final TextView previewLabel;
        final TextView groupBadge;
        final View divider;
        String boundChatId = "";

        RowHolder(Context ctx) {
            root = new FrameLayout(ctx);
            root.setLayoutParams(new AbsListView.LayoutParams(LayoutParams.MATCH_PARENT, dp(76)));

            selectionCard = new View(ctx);
            FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
            cardLp.setMargins(dp(8), dp(3), dp(8), dp(3));
            root.addView(selectionCard, cardLp);

            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(16), 0, dp(16), 0);
            root.addView(row, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

            avatarBox = new FrameLayout(ctx);
            avatarBox.setClipToOutline(true);
            row.addView(avatarBox, new LayoutParams(dp(50), dp(50)));

            singleFallback = new TextView(ctx);
            singleFallback.setGravity(Gravity.CENTER);
            singleFallback.setTextColor(Color.WHITE);
            singleFallback.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
            singleFallback.setTypeface(Typeface.DEFAULT_BOLD);
            avatarBox.addView(singleFallback, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

            singleAvatar = new ImageView(ctx);
            singleAvatar.setScaleType(ImageView.ScaleType.CENTER_CROP);
            avatarBox.addView(singleAvatar, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

            int pad = dp(3);
            int gap = dp(2);
            int tile = (dp(50) - pad * 2 - gap) / 2;
            int[][] pos = new int[][]{
                {pad, pad},
                {pad + tile + gap, pad},
                {pad, pad + tile + gap},
                {pad + tile + gap, pad + tile + gap},
            };
            for (int i = 0; i < 4; i++) {
                FrameLayout cell = new FrameLayout(ctx);
                cell.setClipToOutline(true);
                cell.setOutlineProvider(roundedOutline(5));
                FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(tile, tile);
                lp.leftMargin = pos[i][0];
                lp.topMargin = pos[i][1];
                avatarBox.addView(cell, lp);

                TextView fb = new TextView(ctx);
                fb.setGravity(Gravity.CENTER);
                fb.setTextColor(Color.WHITE);
                fb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
                fb.setTypeface(Typeface.DEFAULT_BOLD);
                cell.addView(fb, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
                mosaicFallback[i] = fb;

                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                cell.addView(iv, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
                mosaic[i] = iv;
            }

            LinearLayout body = new LinearLayout(ctx);
            body.setOrientation(VERTICAL);
            LayoutParams bodyLp = new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f);
            bodyLp.leftMargin = dp(13);
            row.addView(body, bodyLp);

            LinearLayout topLine = new LinearLayout(ctx);
            topLine.setOrientation(HORIZONTAL);
            topLine.setGravity(Gravity.CENTER_VERTICAL);
            body.addView(topLine, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));

            nameLabel = new TextView(ctx);
            nameLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            nameLabel.setTypeface(Typeface.DEFAULT_BOLD);
            nameLabel.setSingleLine(true);
            nameLabel.setEllipsize(TextUtils.TruncateAt.END);
            topLine.addView(nameLabel, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f));

            timeLabel = new TextView(ctx);
            timeLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            LayoutParams timeLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
            timeLp.leftMargin = dp(8);
            topLine.addView(timeLabel, timeLp);

            LinearLayout bottomLine = new LinearLayout(ctx);
            bottomLine.setOrientation(HORIZONTAL);
            bottomLine.setGravity(Gravity.CENTER_VERTICAL);
            LayoutParams botLp = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
            botLp.topMargin = dp(4);
            body.addView(bottomLine, botLp);

            previewLabel = new TextView(ctx);
            previewLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
            previewLabel.setSingleLine(true);
            previewLabel.setEllipsize(TextUtils.TruncateAt.END);
            bottomLine.addView(previewLabel, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f));

            groupBadge = new TextView(ctx);
            groupBadge.setText("群");
            groupBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
            groupBadge.setGravity(Gravity.CENTER);
            LayoutParams badgeLp = new LayoutParams(dp(20), dp(17));
            badgeLp.leftMargin = dp(8);
            bottomLine.addView(groupBadge, badgeLp);

            divider = new View(ctx);
            FrameLayout.LayoutParams divLp = new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, Math.max(1, dp(1) / 2), Gravity.BOTTOM);
            divLp.leftMargin = dp(79);
            divLp.rightMargin = dp(16);
            root.addView(divider, divLp);
        }

        void bind(ChatSummary item, boolean isActive, boolean hideDivider) {
            boundChatId = item.id;
            nameLabel.setText(item.name);
            previewLabel.setText(item.preview);
            timeLabel.setText(formatTime(item.lastAtMs));
            groupBadge.setVisibility(item.isGroup ? VISIBLE : GONE);
            divider.setVisibility(hideDivider ? GONE : VISIBLE);

            if (isActive) {
                GradientDrawable card = new GradientDrawable();
                card.setCornerRadius(dp(13));
                card.setColor(isDark ? 0x29B2A2FC : 0x1F8472D4);
                selectionCard.setBackground(card);
                selectionCard.setVisibility(VISIBLE);
                nameLabel.setTextColor(isDark ? 0xFFDFD6FF : 0xFF59419E);
            } else {
                selectionCard.setVisibility(GONE);
                nameLabel.setTextColor(isDark ? 0xFFF3F4F8 : 0xFF14151C);
            }

            previewLabel.setTextColor(isDark ? 0xFF84889A : 0xFF7C8092);
            timeLabel.setTextColor(isDark ? 0xFF606475 : 0xFF9BA0B2);
            divider.setBackgroundColor(isDark ? 0x11FFFFFF : 0x1114151C);

            GradientDrawable badgeBg = new GradientDrawable();
            badgeBg.setCornerRadius(dp(5));
            badgeBg.setColor(isDark ? 0x24B2A2FC : 0x1C8472D4);
            groupBadge.setBackground(badgeBg);
            groupBadge.setTextColor(isDark ? 0xFFBFB0FF : 0xFF6C53AD);

            GradientDrawable avBg = new GradientDrawable();
            avBg.setColor(isDark ? 0xFF1E1F2A : 0xFFEEECFB);
            avBg.setCornerRadius(item.isGroup ? dp(14) : dp(25));
            avatarBox.setBackground(avBg);
            avatarBox.setOutlineProvider(item.isGroup ? roundedOutline(14) : circleOutline());

            if (!item.isGroup) {
                singleAvatar.setVisibility(VISIBLE);
                singleFallback.setVisibility(VISIBLE);
                for (int i = 0; i < 4; i++) {
                    ((View) mosaic[i].getParent()).setVisibility(GONE);
                }
                if (!item.roles.isEmpty()) {
                    RoleSummary role = item.roles.get(0);
                    singleFallback.setBackgroundColor(AvatarCache.fallbackColor(role));
                    singleFallback.setText(AvatarCache.fallbackLetter(role));
                    bindAvatarImage(singleAvatar, item.id, role);
                } else {
                    singleAvatar.setImageBitmap(null);
                    singleFallback.setBackgroundColor(0xFF8472D4);
                    singleFallback.setText("星");
                }
            } else {
                singleAvatar.setVisibility(GONE);
                singleFallback.setVisibility(GONE);
                int count = Math.min(4, item.roles.size());
                for (int i = 0; i < 4; i++) {
                    View cell = (View) mosaic[i].getParent();
                    if (i < count) {
                        cell.setVisibility(VISIBLE);
                        RoleSummary role = item.roles.get(i);
                        mosaicFallback[i].setBackgroundColor(AvatarCache.fallbackColor(role));
                        mosaicFallback[i].setText(AvatarCache.fallbackLetter(role));
                        bindAvatarImage(mosaic[i], item.id, role);
                    } else {
                        cell.setVisibility(GONE);
                        mosaic[i].setImageBitmap(null);
                    }
                }
            }
        }

        private void bindAvatarImage(final ImageView target, final String chatId, RoleSummary role) {
            if (origin.isEmpty()) {
                target.setImageBitmap(null);
                return;
            }
            String url = origin + AvatarCache.avatarPath(role);
            Bitmap cached = avatarCache.getCached(url);
            if (cached != null) {
                target.setImageBitmap(cached);
                return;
            }
            target.setImageBitmap(null);
            avatarCache.load(url, bmp -> {
                if (chatId.equals(boundChatId)) {
                    target.setImageBitmap(bmp);
                }
            });
        }
    }
}
