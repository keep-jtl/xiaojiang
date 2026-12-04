package com.keepjtl.xiaolicaitong.monitor;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.ProxyInfo;
import android.os.PowerManager;
import android.util.Log;
import android.util.Xml;

import com.keepjtl.xiaolicaitong.push.NotificationHelper;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;

/**
 * 市场事件后台推送（v2，2026-11-27 第二轮评审后重写）。
 *
 * 数据源分层，保证"不开梯子也能正常运行，开了梯子做得更好"：
 * 1. 国内源（华尔街见闻 + 新浪 7×24 + 金十数据 7×24）：国内直连，每次都拉；
 *    金十自带编辑标注的「重要」标记，海外宏观也是中文，不依赖梯子；
 * 2. 海外源（美联储、BLS 官方 RSS）：仅在代理就绪（或手动强制）时拉取。
 *
 * 分级推送（用户 2026-11-27 定稿，3/2/1 三档）：
 * · L3 很重要：每条都第一时间推，响铃渠道，不做连发冷却
 * · L2 重要：一小时最多一条；若这一小时内已经推过 L3，则不再重复打扰
 * · L1 一般：只入库，不弹通知
 *
 * 2026-11-29 补充（用户定稿）：A股、美股大盘级动态（A股/沪指/深成/创业板/
 * 科创板/北向、美股/纳指/道指/标普等）由 L1 提升到 L2 通知；个股级噪声
 * （板块/个股/成交/涨停/资金等）仍只入库。港股口径不变。
 *
 * 不再发「另有 N 条」「补拉摘要」这类汇总通知；所有条目仍进入事件页，可在 App 内查看。
 *
 * 其他机制：内容指纹去重（标题归一化 SHA-1，3 天滚动）、首拉只发 24 小时内、
 * 单源独立冷却、全失败退避、观测三字段、60 秒去抖。
 */
public final class NewsPushManager {

    private static final String TAG = "XltcNewsPush";
    /** 市场事件模块的 SharedPreferences 名（前端/插件也要读写同一份） */
    public static final String PREFS = "xltc_news_push";

    private static final String KEY_BASELINE = "baseline_done";
    private static final String KEY_FPS = "pushed_fps";
    private static final String KEY_LAST_FETCH = "last_fetch_ms";
    private static final String KEY_LAST_ATTEMPT = "last_attempt_ms";
    private static final String KEY_LAST_SUCCESS = "last_success_ms";
    private static final String KEY_FAIL_STREAK = "fail_streak";
    private static final String KEY_BACKOFF_UNTIL = "backoff_until_ms";
    private static final String KEY_BACKOFF_STEP = "backoff_step";
    private static final String KEY_LAST_RUN_START = "last_run_start_ms";
    private static final String KEY_LAST_L3_PUSH = "last_l3_push_ms";
    private static final String KEY_LAST_L2_PUSH = "last_l2_push_ms";
    private static final String KEY_FAIL_PREFIX = "fail_";
    private static final String KEY_OVERSEAS_MODE = "overseas_mode";

    /** 海外源三态：0=自动（看 VPN/代理） 1=强制开 2=关闭 */
    public static final int OVERSEAS_AUTO = 0;
    public static final int OVERSEAS_FORCE_ON = 1;
    public static final int OVERSEAS_OFF = 2;

    /** 轮询周期（Job 15 分钟；这里留 10 分钟节流余量） */
    private static final long INTERVAL_MS = 10L * 60L * 1000L;
    /** 只推 24 小时内的消息；更早的只入库 */
    private static final long MAX_AGE_MS = 24L * 60L * 60L * 1000L;
    /**
     * 指纹集合上限与保留天数。
     * 三源合计每天新增可达 800–1000 条，去重窗口是 24 小时，300 条只够几小时，
     * 会更早把指纹挤掉、导致旧闻重复入库/重复推送，因此放宽到 1200（约一天量）。
     */
    private static final int MAX_FPS = 1200;
    private static final int FP_KEEP_DAYS = 3;
    /**
     * L2「重要」通知节奏：一小时最多一条。
     * 若同一小时内已经推过 L3，L2 也跳过，避免同一时段重复打扰。
     */
    private static final long L2_QUIET_MS = 60L * 60L * 1000L;
    /** 两个轮询主体（FGS 与 Job）之间的去抖 */
    private static final long RUN_DEBOUNCE_MS = 60L * 1000L;
    /** 退避：429/403/5xx 指数翻倍（30→60→120 分钟封顶 2 小时），普通超时 5 分钟 */
    private static final long BACKOFF_BASE_MS = 30L * 60L * 1000L;
    private static final long BACKOFF_MAX_MS = 2L * 60L * 60L * 1000L;
    private static final long BACKOFF_SHORT_MS = 5L * 60L * 1000L;
    /** 单源失败冷却：普通 30 分钟，限流/服务端错误 60 分钟 */
    private static final long SOURCE_COOLDOWN_MS = 30L * 60L * 1000L;
    private static final long SOURCE_COOLDOWN_LONG_MS = 60L * 60L * 1000L;

    /** 服务内轮询与后台任务可能同时触发，串行化避免重复请求 */
    private static final Object RUN_LOCK = new Object();

    private static final String UA =
            "Mozilla/5.0 (Linux; Android 16; 2211133C) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

    private static final int KIND_WSCN = 0;
    private static final int KIND_SINA = 1;
    private static final int KIND_RSS = 2;
    private static final int KIND_JIN10 = 3;

    /** 金十快讯要求带的头（公开客户端标识，仅用于读取公开快讯） */
    private static final String JIN10_APP_ID = "bVBF4FyRTn5NJF5n";
    private static final String JIN10_VERSION = "1.0.0";

    private static final class Source {
        final String id;
        final String name;
        final String url;
        final boolean overseas;
        final int kind;

        Source(String id, String name, String url, boolean overseas, int kind) {
            this.id = id;
            this.name = name;
            this.url = url;
            this.overseas = overseas;
            this.kind = kind;
        }
    }

    private static final List<Source> SOURCES = new ArrayList<>();

    static {
        SOURCES.add(new Source("wscn", "华尔街见闻",
                "https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=20",
                false, KIND_WSCN));
        SOURCES.add(new Source("sina", "新浪7×24",
                "https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=20&zhibo_id=152&tag_id=0&type=0",
                false, KIND_SINA));
        // 金十数据：同类 App 里普遍采用的 7×24 中文全球快讯，自带编辑打的「重要」标记。
        // 用它补上"不开梯子也能看到海外宏观"的那一半，并且不再自己猜重要性。
        SOURCES.add(new Source("jin10", "金十数据",
                "https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1",
                false, KIND_JIN10));
        SOURCES.add(new Source("fed_rss", "美联储",
                "https://www.federalreserve.gov/feeds/press_all.xml", true, KIND_RSS));
        // BLS 的 RSS 对代理/VPN 出口 IP 一律 403（2026-11-27 实测：手机 curl 带浏览器头
        // 仍是 403，换 /rss/ 路径也 403），留着只会每 30 分钟失败一次、制造假告警，
        // 因此默认不接；美国 CPI/非农等数据仍由金十中文快讯覆盖。
    }

    static final class NewsItem {
        final String id;
        final String sourceName;
        final String title;
        final String category;
        final int level;
        final long pubMs;
        /**
         * 快讯正文。多数中文源正文就一句话，与标题同源；
         * 通知点击时随 Intent 带走，App 内列表已把这条挤掉时仍能还原完整阅读页。
         */
        final String summary;
        /** 关联到的本机基金（持仓/自选），无关联为空列表，推送时据此标注。 */
        List<FundLinkResolver.FundRef> linkedFunds = new ArrayList<>();

        NewsItem(String id, String sourceName, String title, String category,
                 int level, long pubMs) {
            this(id, sourceName, title, category, level, pubMs, "");
        }

        NewsItem(String id, String sourceName, String title, String category,
                 int level, long pubMs, String summary) {
            this.id = id;
            this.sourceName = sourceName;
            this.title = title;
            this.category = category;
            this.level = level;
            this.pubMs = pubMs;
            this.summary = summary == null ? "" : summary;
        }
    }

    private static final class Classified {
        final String category;
        final int level;

        Classified(String category, int level) {
            this.category = category;
            this.level = level;
        }
    }

    private NewsPushManager() {
    }

    // ------------------------------------------------------------------
    // 对外入口

    /** 定时调用（后台任务、服务内轮询）：自愈 → 闸门 → 退避 → 节流 → 去抖 */
    public static boolean pollIfDue(Context context) {
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean interactive = pm != null && pm.isInteractive();
        long screenOffMs = NewsPowerGate.screenOffElapsedMs(context);
        if (interactive && screenOffMs > 0L) {
            NewsPowerGate.markScreenOn(context);
            if (screenOffMs >= NewsPowerGate.SCREEN_IDLE_AFTER_MS) {
                Log.i(TAG, "catch-up after screen on (" + (screenOffMs / 60_000L) + "min)");
                return run(context, true);
            }
        }

        NewsPowerGate.Decision decision = NewsPowerGate.evaluate(context);
        Log.i(TAG, "gate kind=" + decision.kind + " reason=" + decision.reason
                + " screenOffMin=" + (NewsPowerGate.screenOffElapsedMs(context) / 60_000L)
                + " charging=" + NewsPowerGate.isCharging(context)
                + " battery=" + NewsPowerGate.batteryPercent(context) + "%");
        if (decision.kind == NewsPowerGate.KIND_STOP) {
            Log.i(TAG, "skip poll: " + decision.reason);
            return false;
        }

        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        long backoffUntil = sp.getLong(KEY_BACKOFF_UNTIL, 0L);
        if (now < backoffUntil) {
            Log.i(TAG, "backoff " + ((backoffUntil - now) / 60_000L) + "min left");
            return false;
        }

        long required = Math.max(INTERVAL_MS, decision.minIntervalMs);
        long last = sp.getLong(KEY_LAST_FETCH, 0L);
        if (now - last < required) {
            return false;
        }
        long lastRun = sp.getLong(KEY_LAST_RUN_START, 0L);
        if (now - lastRun < RUN_DEBOUNCE_MS) {
            Log.i(TAG, "debounce: another run started " + ((now - lastRun) / 1000L) + "s ago");
            return false;
        }
        if (decision.kind == NewsPowerGate.KIND_SLOW) {
            Log.i(TAG, "slow poll (" + decision.reason + ")");
        }
        return run(context, false);
    }

    /** 强制拉取一次（手动按钮、晚间补查）。不受闸门与节流限制 */
    public static boolean pollNow(Context context) {
        return run(context, false);
    }

    /** 亮屏 / 插电后的补拉：按同一套分级规则处理，不再额外发汇总通知 */
    public static boolean pollNowCatchUp(Context context) {
        return run(context, true);
    }

    /** 给前端的状态快照（JSON 字符串） */
    public static String statusJson(Context context) {
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject obj = new JSONObject();
        try {
            obj.put("lastAttempt", sp.getLong(KEY_LAST_ATTEMPT, 0L));
            obj.put("lastSuccess", sp.getLong(KEY_LAST_SUCCESS, 0L));
            obj.put("lastFetch", sp.getLong(KEY_LAST_FETCH, 0L));
            obj.put("failStreak", sp.getInt(KEY_FAIL_STREAK, 0));
            obj.put("overseasMode", sp.getInt(KEY_OVERSEAS_MODE, OVERSEAS_AUTO));
            obj.put("overseasReady", isOverseasNetworkReady(context));
            obj.put("baseline", sp.getBoolean(KEY_BASELINE, false));
            obj.put("now", System.currentTimeMillis());
        } catch (Exception ignore) {
            // JSONObject 不会抛，兜底而已
        }
        return obj.toString();
    }

    // ------------------------------------------------------------------
    // 主流程

    private static boolean run(Context context, boolean catchUp) {
        synchronized (RUN_LOCK) {
            return runLocked(context, catchUp);
        }
    }

    private static boolean runLocked(Context context, boolean catchUp) {
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        sp.edit().putLong(KEY_LAST_RUN_START, now)
                .putLong(KEY_LAST_ATTEMPT, now).apply();

        int mode = sp.getInt(KEY_OVERSEAS_MODE, OVERSEAS_AUTO);
        boolean overseasReady = mode == OVERSEAS_FORCE_ON
                || (mode == OVERSEAS_AUTO && isOverseasNetworkReady(context));

        List<NewsItem> items = new ArrayList<>();
        int okCount = 0;
        String lastError = null;
        for (Source source : SOURCES) {
            if (source.overseas && !overseasReady) {
                Log.i(TAG, "skip " + source.name + " (no VPN/proxy)");
                continue;
            }
            long cooldownUntil = sp.getLong(KEY_FAIL_PREFIX + source.id + "_until", 0L);
            if (now < cooldownUntil) {
                Log.i(TAG, "skip " + source.name + " (cooldown "
                        + ((cooldownUntil - now) / 60_000L) + "min)");
                continue;
            }
            try {
                String body = httpGet(source.url, source.kind == KIND_JIN10);
                if (source.kind == KIND_WSCN) {
                    items.addAll(parseWallstreet(body));
                } else if (source.kind == KIND_SINA) {
                    items.addAll(parseSina(body));
                } else if (source.kind == KIND_JIN10) {
                    items.addAll(parseJin10(body));
                } else {
                    items.addAll(parseRss(body, source));
                }
                okCount++;
                sp.edit().remove(KEY_FAIL_PREFIX + source.id + "_until").apply();
            } catch (Exception e) {
                lastError = e.getMessage();
                long cool = isThrottleOrServerError(lastError)
                        ? SOURCE_COOLDOWN_LONG_MS : SOURCE_COOLDOWN_MS;
                sp.edit().putLong(KEY_FAIL_PREFIX + source.id + "_until", now + cool).apply();
                Log.w(TAG, source.name + " fetch/parse failed: " + lastError
                        + " cooldown=" + (cool / 60_000L) + "min");
            }
        }

        if (okCount == 0) {
            int streak = sp.getInt(KEY_FAIL_STREAK, 0) + 1;
            sp.edit().putInt(KEY_FAIL_STREAK, streak).apply();
            applyBackoff(sp, lastError);
            Log.w(TAG, "no source ok, streak=" + streak + " backoff; last=" + lastError);
            return false;
        }

        sp.edit().putLong(KEY_LAST_FETCH, now)
                .putLong(KEY_LAST_SUCCESS, now)
                .putInt(KEY_FAIL_STREAK, 0)
                .remove(KEY_BACKOFF_UNTIL)
                .putInt(KEY_BACKOFF_STEP, 0)
                .apply();

        if (items.isEmpty()) {
            Log.i(TAG, "poll ok but no items");
            return true;
        }

        Set<String> fps = new HashSet<>(sp.getStringSet(KEY_FPS, new HashSet<String>()));
        pruneFps(fps, now);

        // 旧版用的是 pushed_ids，升级到指纹版时集合为空：
        // 这种情况按「首次」处理，重建基线，避免升级后把 24 小时内的旧闻全弹一遍。
        if (!sp.getBoolean(KEY_BASELINE, false) || fps.isEmpty()) {
            for (NewsItem item : items) {
                fps.add(fpKey(item.title, now));
            }
            sp.edit().putStringSet(KEY_FPS, fps)
                    .putBoolean(KEY_BASELINE, true).apply();
            Log.i(TAG, "baseline built items=" + items.size());
            return true;
        }

        List<NewsItem> fresh = new ArrayList<>();
        for (NewsItem item : items) {
            String fp = fingerprint(item.title);
            if (containsFp(fps, fp)) {
                continue;
            }
            fps.add(fp + "|" + dayIndex(now));
            if (now - item.pubMs > MAX_AGE_MS) {
                continue;
            }
            if (now - item.pubMs < -6L * 60L * 60L * 1000L) {
                // 源站时间明显超前（时区/字段异常），不推
                continue;
            }
            fresh.add(item);
        }

        SharedPreferences.Editor editor = sp.edit().putStringSet(KEY_FPS, fps);
        if (fps.size() > MAX_FPS) {
            editor.putStringSet(KEY_FPS, rebuildFps(fps, now));
        }
        editor.apply();

        if (fresh.isEmpty()) {
            Log.i(TAG, "poll ran ok=" + okCount + " fresh=0");
            return true;
        }

        Collections.sort(fresh, new Comparator<NewsItem>() {
            @Override
            public int compare(NewsItem a, NewsItem b) {
                return Long.compare(a.pubMs, b.pubMs);
            }
        });

        // 关联本机基金：只读打开本机 SQLite，按代码与核心关键词匹配新闻标题。
        List<FundLinkResolver.FundRef> linkFunds = FundLinkResolver.loadFunds(context);
        int linked = 0;
        for (NewsItem item : fresh) {
            item.linkedFunds = FundLinkResolver.match(item.title, linkFunds);
            if (!item.linkedFunds.isEmpty()) {
                linked++;
            }
        }
        if (linked > 0) {
            Log.i(TAG, "fresh items linked to funds: " + linked + "/" + fresh.size());
        }

        int pushed = 0;
        int held = 0;
        // L3 很重要：逐条第一时间推；L2 重要：一小时最多一条；L1 一般：只入库。
        List<NewsItem> l3 = new ArrayList<>();
        List<NewsItem> l2 = new ArrayList<>();
        for (NewsItem item : fresh) {
            if (item.level >= 3) {
                l3.add(item);
            } else if (item.level == 2) {
                l2.add(item);
            } else {
                held++;
                Log.i(TAG, "store only " + item.id + " (" + item.category + ")");
            }
        }
        pushed += pushTopLevel(context, sp, l3);
        pushed += pushImportant(context, sp, l2);

        Log.i(TAG, "poll ran ok=" + okCount + " fresh=" + fresh.size()
                + " push=" + pushed + " store=" + held);
        return true;
    }

    // ------------------------------------------------------------------
    // 推送

    /** 通知正文：来源·分类，关联基金行（若有），标题。 */
    private static String newsBody(NewsItem item) {
        StringBuilder sb = new StringBuilder();
        sb.append(item.sourceName).append(" · ").append(item.category);
        if (!item.linkedFunds.isEmpty()) {
            sb.append('\n').append(FundLinkResolver.labelLine(item.linkedFunds));
        }
        sb.append('\n').append(item.title);
        return sb.toString();
    }

    /**
     * 通知点击带走的条目元数据。前端列表只留最近 36 条，
     * 半小时后再点通知可能已经找不到同一条，靠这份数据还原完整阅读页。
     */
    private static NotificationHelper.NewsMeta metaOf(NewsItem item) {
        String content = (item.summary == null || item.summary.isEmpty()) ? item.title : item.summary;
        return new NotificationHelper.NewsMeta(
                item.title, content, item.sourceName, item.category, item.level, item.pubMs);
    }

    private static int pushTopLevel(Context context, SharedPreferences sp, List<NewsItem> l3) {
        if (l3.isEmpty()) {
            return 0;
        }
        long now = System.currentTimeMillis();
        int count = 0;
        // 每条很重要消息都第一时间单独推；是否重复由标题指纹 + eventId 去重负责。
        for (NewsItem item : l3) {
            NotificationHelper.show(context, "news_" + item.id,
                    "小财通 · 很重要",
                    newsBody(item),
                    null, NotificationHelper.CHANNEL_NEWS_HIGH, metaOf(item));
            count++;
        }
        sp.edit().putLong(KEY_LAST_L3_PUSH, now).apply();
        return count;
    }

    private static int pushImportant(Context context, SharedPreferences sp,
                                     List<NewsItem> l2) {
        if (l2.isEmpty()) {
            return 0;
        }
        long now = System.currentTimeMillis();
        long lastL3 = sp.getLong(KEY_LAST_L3_PUSH, 0L);
        long lastL2 = sp.getLong(KEY_LAST_L2_PUSH, 0L);

        // 同一小时内已经响过很重要消息，就不再拿重要消息重复打扰。
        if (now - lastL3 < L2_QUIET_MS) {
            Log.i(TAG, "skip L2: L3 pushed within last hour, count=" + l2.size());
            return 0;
        }
        if (now - lastL2 < L2_QUIET_MS) {
            Log.i(TAG, "skip L2: hourly cap, count=" + l2.size());
            return 0;
        }

        NewsItem item = l2.get(0);
        boolean quiet = NewsPowerGate.isQuietHours();
        String channel = quiet ? NotificationHelper.CHANNEL_NEWS_NIGHT
                : NotificationHelper.CHANNEL_NEWS;
        NotificationHelper.show(context, "news_" + item.id,
                "小财通 · 重要",
                newsBody(item),
                null, channel, metaOf(item));
        sp.edit().putLong(KEY_LAST_L2_PUSH, now).apply();
        return 1;
    }

    // ------------------------------------------------------------------
    // 去重指纹

    private static String fingerprint(String title) {
        String normalized = normalizeTitle(title);
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] digest = md.digest(normalized.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) {
                sb.append(String.format(Locale.US, "%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(normalized.hashCode());
        }
    }

    /** 标题归一化：去【】前缀、去标点与空白、全角转半角、统一小写 */
    private static String normalizeTitle(String title) {
        if (title == null) {
            return "";
        }
        String t = title.trim();
        while (t.startsWith("【") || t.startsWith("[")) {
            int close = Math.max(t.indexOf('】'), t.indexOf(']'));
            if (close <= 0 || close > 12) {
                break;
            }
            t = t.substring(close + 1).trim();
        }
        StringBuilder sb = new StringBuilder(t.length());
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            if (c >= 0xFF01 && c <= 0xFF5E) {
                c = (char) (c - 0xFEE0);
            }
            if (Character.isWhitespace(c)) {
                continue;
            }
            if (c == '　') {
                continue;
            }
            if ("，。、；：？！“”‘’（）《》【】—…·,.;:?!\"'()<>[]-_/\\|@#$%^&*+=~`"
                    .indexOf(c) >= 0) {
                continue;
            }
            sb.append(Character.toLowerCase(c));
        }
        String out = sb.toString();
        return out.length() > 80 ? out.substring(0, 80) : out;
    }

    private static String fpKey(String title, long now) {
        return fingerprint(title) + "|" + dayIndex(now);
    }

    private static long dayIndex(long ms) {
        return ms / (24L * 60L * 60L * 1000L);
    }

    private static boolean containsFp(Set<String> fps, String fp) {
        for (String entry : fps) {
            int sep = entry.indexOf('|');
            String value = sep > 0 ? entry.substring(0, sep) : entry;
            if (value.equals(fp)) {
                return true;
            }
        }
        return false;
    }

    private static void pruneFps(Set<String> fps, long now) {
        long today = dayIndex(now);
        Iterator<String> it = fps.iterator();
        while (it.hasNext()) {
            String entry = it.next();
            int sep = entry.indexOf('|');
            if (sep <= 0) {
                it.remove();
                continue;
            }
            try {
                long day = Long.parseLong(entry.substring(sep + 1));
                if (today - day > FP_KEEP_DAYS) {
                    it.remove();
                }
            } catch (Exception e) {
                it.remove();
            }
        }
    }

    /** 超限时按天重建：只保留最近两天的指纹 */
    private static Set<String> rebuildFps(Set<String> fps, long now) {
        long today = dayIndex(now);
        Set<String> rebuilt = new HashSet<>();
        for (String entry : fps) {
            int sep = entry.indexOf('|');
            if (sep <= 0) {
                continue;
            }
            try {
                long day = Long.parseLong(entry.substring(sep + 1));
                if (today - day <= 2) {
                    rebuilt.add(entry);
                }
            } catch (Exception ignore) {
                // 丢弃异常条目
            }
        }
        return rebuilt;
    }

    // ------------------------------------------------------------------
    // 退避

    private static void applyBackoff(SharedPreferences sp, String error) {
        long now = System.currentTimeMillis();
        int step = sp.getInt(KEY_BACKOFF_STEP, 0);
        long delay;
        if (isThrottleOrServerError(error)) {
            step = Math.min(step + 1, 4);
            delay = Math.min(BACKOFF_BASE_MS * (1L << (step - 1)), BACKOFF_MAX_MS);
        } else {
            delay = BACKOFF_SHORT_MS;
        }
        sp.edit().putLong(KEY_BACKOFF_UNTIL, now + delay)
                .putInt(KEY_BACKOFF_STEP, step).apply();
        Log.i(TAG, "backoff set " + (delay / 60_000L) + "min step=" + step);
    }

    private static boolean isThrottleOrServerError(String msg) {
        if (msg == null) {
            return false;
        }
        if (msg.contains("HTTP 429") || msg.contains("HTTP 403")) {
            return true;
        }
        for (int code = 500; code <= 599; code++) {
            if (msg.contains("HTTP " + code)) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------
    // 代理就绪判断

    private static boolean isOverseasNetworkReady(Context context) {
        ConnectivityManager cm = (ConnectivityManager)
                context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) {
            return false;
        }
        Network active = cm.getActiveNetwork();
        if (active == null) {
            return false;
        }
        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return true;
        }
        ProxyInfo proxy = cm.getDefaultProxy();
        return proxy != null && proxy.getHost() != null && !proxy.getHost().isEmpty();
    }

    // ------------------------------------------------------------------
    // HTTP

    private static String httpGet(String urlString, boolean jin10) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlString);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("User-Agent", UA);
            if (jin10) {
                conn.setRequestProperty("x-app-id", JIN10_APP_ID);
                conn.setRequestProperty("x-version", JIN10_VERSION);
            }
            conn.setRequestProperty("Accept",
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
            conn.setInstanceFollowRedirects(true);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }
            StringBuilder sb = new StringBuilder();
            try (InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) != -1) {
                    sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
                }
            }
            return sb.toString();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    // ------------------------------------------------------------------
    // 国内源 1：华尔街见闻 JSON

    private static List<NewsItem> parseWallstreet(String json) throws Exception {
        List<NewsItem> result = new ArrayList<>();
        JSONObject root = new JSONObject(json);
        JSONArray array = root.getJSONObject("data").getJSONArray("items");
        for (int i = 0; i < array.length(); i++) {
            JSONObject node = array.getJSONObject(i);
            long id = node.optLong("id", 0);
            String title = node.optString("title", "").trim();
            String content = node.optString("content_text", "").trim();
            long display = node.optLong("display_time", 0);
            if (id == 0 || display == 0) {
                continue;
            }
            if (title.isEmpty()) {
                title = content.length() > 40 ? content.substring(0, 40) + "…" : content;
            }
            if (title.isEmpty()) {
                continue;
            }
            Classified meta = classifyChinese(title + " " + content);
            result.add(new NewsItem("wscn:" + id, "华尔街见闻", title,
                    meta.category, meta.level, display * 1000L, content));
        }
        return result;
    }

    // ------------------------------------------------------------------
    // 国内源 2：新浪 7×24 JSON

    private static List<NewsItem> parseSina(String json) throws Exception {
        List<NewsItem> result = new ArrayList<>();
        JSONObject root = new JSONObject(json);
        JSONObject data = root.getJSONObject("result").getJSONObject("data");
        JSONArray array = data.getJSONObject("feed").getJSONArray("list");
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);
        fmt.setTimeZone(TimeZone.getDefault());
        for (int i = 0; i < array.length(); i++) {
            JSONObject node = array.getJSONObject(i);
            long id = node.optLong("id", 0);
            String text = stripHtml(node.optString("rich_text", "")).trim();
            String time = node.optString("create_time", "");
            if (id == 0 || text.isEmpty() || time.isEmpty()) {
                continue;
            }
            Date date;
            try {
                date = fmt.parse(time);
            } catch (Exception e) {
                continue;
            }
            if (date == null) {
                continue;
            }
            String title = text.length() > 60 ? text.substring(0, 60) + "…" : text;
            Classified meta = classifyChinese(text);
            result.add(new NewsItem("sina:" + id, "新浪7×24", title,
                    meta.category, meta.level, date.getTime(), text));
        }
        return result;
    }

    private static String stripHtml(String html) {
        if (html == null) {
            return "";
        }
        String text = html.replaceAll("<[^>]+>", " ")
                .replace("&nbsp;", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'");
        return text.replaceAll("\\s+", " ").trim();
    }

    // ------------------------------------------------------------------
    // 中文分级（3=顶格 2=重要 1=常规）

    private static final String[] L3_KEYS = {
            "降准", "降息", "加息", "lpr", "mlf", "议息", "利率决议", "fomc",
            "缩表", "购债", "货币政策", "准备金率", "政策利率",
            "暂停申购", "暂停赎回", "降费", "费率下调", "qdii", "熔断", "关税",
            "制裁", "汇率破", "破7", "破8", "emergency rate", "circuit breaker", "tariff"
    };
    private static final String[] REG_HARD_KEYS = {
            "新规", "管理办法", "指导意见", "条例", "修订", "注册制", "退市",
            "暂停申购", "降费", "费率", "qdii", "额度收紧"
    };
    private static final String[] REG_KEYS = {
            "证监会", "银保监", "金融监管", "监管", "处罚", "立案", "罚款",
            "警示", "问询", "监管函"
    };
    private static final String[] DATA_KEYS = {
            "cpi", "ppi", "gdp", "pmi", "社融", "就业", "失业", "非农",
            "进出口", "通胀", "物价", "工业增加值", "消费品零售", "经济数据",
            "payroll", "unemployment", "consumer price", "producer price"
    };
    private static final String[] SPEECH_KEYS = {
            "讲话", "表态", "发布会", "记者会", "行长", "主席", "部长", "纪要",
            "听证", "出席", "会见", "演讲", "声明", "remarks", "speech", "testimony"
    };
    /**
     * 个股级市场噪声：只入库（L1），不弹通知。
     * A股/美股大盘级关键词已拆到 A_SHARE_KEYS / US_STOCK_KEYS。
     */
    private static final String[] MARKET_KEYS = {
            "股市", "收涨", "收跌", "指数", "板块", "个股", "成交",
            "涨停", "跌停", "资金", "恒生"
    };
    /**
     * A股大盘级关键词（2026-11-29 用户定稿）：命中按 L2「重要」通知，
     * 仍受一小时一条、同小时有 L3 不重复的节奏约束。
     */
    private static final String[] A_SHARE_KEYS = {
            "a股", "沪指", "深成", "创业板", "科创板", "北证",
            "沪深", "上证", "深证", "北向"
    };
    /** 美股大盘级关键词（2026-11-29 用户定稿），规则同 A_SHARE_KEYS */
    private static final String[] US_STOCK_KEYS = {
            "美股", "纳指", "纳斯达克", "道指", "标普"
    };

    private static Classified classifyChinese(String text) {
        String t = text == null ? "" : text.toLowerCase(Locale.US);
        if (containsAny(t, L3_KEYS)) {
            return new Classified("顶格事件", 3);
        }
        if (containsAny(t, REG_HARD_KEYS)) {
            return new Classified("监管政策", 3);
        }
        if (containsAny(t, DATA_KEYS)) {
            return new Classified("经济数据", 2);
        }
        if (containsAny(t, REG_KEYS)) {
            return new Classified("监管政策", 2);
        }
        if (containsAny(t, SPEECH_KEYS)) {
            return new Classified("官员讲话", 2);
        }
        if (containsAny(t, US_STOCK_KEYS)) {
            return new Classified("美股动态", 2);
        }
        if (containsAny(t, A_SHARE_KEYS)) {
            return new Classified("A股动态", 2);
        }
        if (containsAny(t, MARKET_KEYS)) {
            return new Classified("市场动态", 1);
        }
        return new Classified("财经快讯", 1);
    }

    private static boolean containsAny(String t, String... keys) {
        for (String key : keys) {
            if (t.contains(key.toLowerCase(Locale.US))) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------
    // 国内源 3：金十数据 7×24（重要标记由对方编辑给出）

    private static List<NewsItem> parseJin10(String json) throws Exception {
        List<NewsItem> result = new ArrayList<>();
        JSONObject root = new JSONObject(json);
        JSONArray array = root.optJSONArray("data");
        if (array == null) {
            return result;
        }
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);
        fmt.setTimeZone(TimeZone.getDefault());
        for (int i = 0; i < array.length(); i++) {
            JSONObject node = array.getJSONObject(i);
            JSONObject data = node.optJSONObject("data");
            if (data == null) {
                continue;
            }
            String id = node.optString("id", "").trim();
            String content = data.optString("content", "").trim();
            String title = data.optString("title", "").trim();
            if (title.isEmpty()) {
                title = bracketTitle(content);
            }
            if (title.isEmpty()) {
                title = content.length() > 60 ? content.substring(0, 60) + "…" : content;
            }
            if (id.isEmpty() || title.isEmpty()) {
                continue;
            }
            Date date;
            try {
                date = fmt.parse(node.optString("time", ""));
            } catch (Exception e) {
                continue;
            }
            if (date == null) {
                continue;
            }
            boolean important = node.optInt("important", 0) == 1;
            Classified meta = classifyChinese(title + " " + content);
            int level = meta.level;
            String category = meta.category;
            if (level < 2 && important) {
                // 用对方编辑的「重要」标记兜底，替代纯关键词猜测
                level = 2;
                if ("财经快讯".equals(category)) {
                    category = "重要快讯";
                }
            }
            result.add(new NewsItem("jin10:" + id, "金十数据", title,
                    category, level, date.getTime(), content));
        }
        return result;
    }

    /** 金十的正文常写成「【标题】金十数据…讯，正文」，优先取【】里的标题 */
    private static String bracketTitle(String content) {
        if (content == null || !content.startsWith("【")) {
            return "";
        }
        int close = content.indexOf('】');
        if (close <= 1 || close > 40) {
            return "";
        }
        return content.substring(1, close).trim();
    }

    // ------------------------------------------------------------------
    // 海外源：RSS

    private static List<NewsItem> parseRss(String xml, Source source) throws Exception {
        // 美联储的 XML 带 UTF-8 BOM（U+FEFF），KXmlParser 会直接抛
        // "Unexpected token (position:TEXT ...)"，所以先把 BOM 和前导空白去掉。
        String body = xml == null ? "" : xml.replace("\uFEFF", "").trim();

        List<NewsItem> result = new ArrayList<>();
        XmlPullParser parser = Xml.newPullParser();
        parser.setInput(new java.io.StringReader(body));

        boolean inItem = false;
        String currentTag = null;
        String title = null;
        String link = null;
        String pubDate = null;

        int event = parser.getEventType();
        while (event != XmlPullParser.END_DOCUMENT) {
            String name = parser.getName();
            switch (event) {
                case XmlPullParser.START_TAG:
                    if ("item".equals(name)) {
                        inItem = true;
                        title = null;
                        link = null;
                        pubDate = null;
                    } else if (inItem) {
                        currentTag = name;
                    }
                    break;
                case XmlPullParser.TEXT:
                    if (inItem && currentTag != null) {
                        String text = parser.getText();
                        if ("title".equals(currentTag)) {
                            title = text;
                        } else if ("link".equals(currentTag)) {
                            link = text;
                        } else if ("pubDate".equals(currentTag)) {
                            pubDate = text;
                        }
                    }
                    break;
                case XmlPullParser.END_TAG:
                    if ("item".equals(name)) {
                        NewsItem item = buildRssItem(source, title, link, pubDate);
                        if (item != null) {
                            result.add(item);
                        }
                        inItem = false;
                        currentTag = null;
                    } else if (inItem) {
                        currentTag = null;
                    }
                    break;
                default:
                    break;
            }
            event = parser.next();
        }
        return result;
    }

    private static NewsItem buildRssItem(Source source, String title, String link, String pubDate) {
        if (title == null || link == null || pubDate == null) {
            return null;
        }
        String t = title.trim();
        String l = link.trim();
        Long pub = parsePubDate(pubDate.trim());
        if (t.isEmpty() || l.isEmpty() || pub == null) {
            return null;
        }
        Classified meta = classifyRss(t, source.id);
        if (meta == null) {
            return null;
        }
        return new NewsItem(source.id + ":" + l, source.name, t, meta.category,
                meta.level, pub);
    }

    private static Long parsePubDate(String value) {
        String[] patterns = {
                "EEE, dd MMM yyyy HH:mm:ss zzz",
                "EEE, dd MMM yyyy HH:mm zzz",
                "EEE, dd MMM yyyy HH:mm:ss Z",
                "dd MMM yyyy HH:mm:ss zzz"
        };
        for (String pattern : patterns) {
            try {
                SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.US);
                Date date = format.parse(value);
                if (date != null) {
                    return date.getTime();
                }
            } catch (Exception ignore) {
                // 尝试下一种格式
            }
        }
        return null;
    }

    private static Classified classifyRss(String title, String sourceId) {
        String t = title.toLowerCase(Locale.US);
        if ("fed_rss".equals(sourceId)) {
            if (t.contains("enforcement")) {
                return null;
            }
            if (t.contains("monetary policy") || t.contains("fomc")
                    || t.contains("federal funds") || t.contains("interest rate")
                    || t.contains("rate cut") || t.contains("rate hike")
                    || t.contains("discount rate")) {
                return new Classified("货币政策", 3);
            }
            if (t.contains("speech") || t.contains("remarks") || t.contains("testimony")) {
                return new Classified("官员讲话", 2);
            }
            if (t.contains("supervision") || t.contains("regulatory")
                    || t.contains("regulation")) {
                return new Classified("监管政策", 2);
            }
            return new Classified("美联储动态", 1);
        }
        if (t.contains("consumer price") || t.contains("producer")
                || t.contains("employment") || t.contains("job")
                || t.contains("payroll") || t.contains("unemployment")
                || t.contains("cpi") || t.contains("ppi")) {
            return new Classified("美国经济数据", 2);
        }
        return new Classified("美国经济数据", 1);
    }
}
