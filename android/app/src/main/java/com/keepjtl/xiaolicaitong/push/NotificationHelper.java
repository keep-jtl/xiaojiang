package com.keepjtl.xiaolicaitong.push;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import com.keepjtl.xiaolicaitong.MainActivity;

/**
 * 统一通知展示层。
 * 所有通道都只把 event_id/title/body/fund_code 交给这里，保证去重与点击跳转只有一份实现。
 *
 * 渠道分四类（v2，2026-11-27）：
 * · xltc_alerts      盯盘提醒（HIGH，响铃）
 * · xltc_news_high   市场事件顶格（HIGH，响铃；夜间也响）
 * · xltc_news        市场事件常规（DEFAULT，静音，进通知栏不响）
 * · xltc_news_night  市场事件夜间（LOW，静音、无震动、不亮屏打扰）
 */
public final class NotificationHelper {

    public static final String CHANNEL_ID = "xltc_alerts";
    public static final String CHANNEL_NEWS_HIGH = "xltc_news_high";
    public static final String CHANNEL_NEWS = "xltc_news";
    public static final String CHANNEL_NEWS_NIGHT = "xltc_news_night";

    private static final String CHANNEL_NAME = "盯盘提醒";
    private static final String PREFS_DEDUPE = "xltc_push_dedupe";
    private static final int DEDUPE_KEEP_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

    public static final String EXTRA_TARGET = "xltc_target";
    public static final String EXTRA_NEWS_ID = "xltc_news_id";
    /** 通知点击要还原的原始条目（列表里已被新消息挤掉时，仍能打开同一条的阅读页） */
    public static final String EXTRA_NEWS_TITLE = "xltc_news_title";
    public static final String EXTRA_NEWS_CONTENT = "xltc_news_content";
    public static final String EXTRA_NEWS_SOURCE = "xltc_news_source";
    public static final String EXTRA_NEWS_CATEGORY = "xltc_news_category";
    public static final String EXTRA_NEWS_LEVEL = "xltc_news_level";
    public static final String EXTRA_NEWS_TS = "xltc_news_ts";

    /** 市场事件条目随点击带走的元数据；只有新闻推送才需要，盯盘提醒传 null。 */
    public static final class NewsMeta {
        public final String title;
        public final String content;
        public final String source;
        public final String category;
        public final int level;
        public final long publishedMs;

        public NewsMeta(String title, String content, String source, String category,
                        int level, long publishedMs) {
            this.title = title == null ? "" : title;
            this.content = content == null ? "" : content;
            this.source = source == null ? "" : source;
            this.category = category == null ? "" : category;
            this.level = level;
            this.publishedMs = publishedMs;
        }
    }

    private NotificationHelper() {
    }

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) {
            return;
        }
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("基金规则触发提醒");
            channel.enableVibration(true);
            nm.createNotificationChannel(channel);
        }
        if (nm.getNotificationChannel(CHANNEL_NEWS_HIGH) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_NEWS_HIGH, "市场事件·重要", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("顶格事件：降准降息、监管新规、熔断、关税等，夜间也响");
            channel.enableVibration(true);
            nm.createNotificationChannel(channel);
        }
        if (nm.getNotificationChannel(CHANNEL_NEWS) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_NEWS, "市场事件·常规", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("重要经济数据与官员讲话，静音进通知栏");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.enableLights(false);
            nm.createNotificationChannel(channel);
        }
        if (nm.getNotificationChannel(CHANNEL_NEWS_NIGHT) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_NEWS_NIGHT, "市场事件·夜间静默", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("夜间到达的常规事件，只进通知栏，不响不震动");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.enableLights(false);
            nm.createNotificationChannel(channel);
        }
    }

    /** 同一 event_id 只展示一次，避免多通道重复下发时刷屏 */
    public static boolean isDuplicate(Context context, String eventId) {
        if (eventId == null || eventId.isEmpty()) {
            return false;
        }
        SharedPreferences sp = context.getSharedPreferences(PREFS_DEDUPE, Context.MODE_PRIVATE);
        long seenAt = sp.getLong(eventId, 0L);
        return seenAt > 0 && (System.currentTimeMillis() - seenAt) < DEDUPE_KEEP_DAYS_MS;
    }

    public static void markShown(Context context, String eventId) {
        if (eventId == null || eventId.isEmpty()) {
            return;
        }
        SharedPreferences sp = context.getSharedPreferences(PREFS_DEDUPE, Context.MODE_PRIVATE);
        sp.edit().putLong(eventId, System.currentTimeMillis()).apply();
    }

    /** 盯盘提醒默认入口（响铃渠道） */
    public static void show(Context context, String eventId, String title, String body, String fundCode) {
        show(context, eventId, title, body, fundCode, CHANNEL_ID);
    }

    public static void show(Context context, String eventId, String title, String body,
                            String fundCode, String channelId) {
        show(context, eventId, title, body, fundCode, channelId, null);
    }

    public static void show(Context context, String eventId, String title, String body,
                            String fundCode, String channelId, NewsMeta news) {
        if (isDuplicate(context, eventId)) {
            return;
        }
        ensureChannel(context);

        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (fundCode != null && !fundCode.isEmpty()) {
            intent.putExtra("fund_code", fundCode);
        }
        if (eventId != null && !eventId.isEmpty()) {
            intent.putExtra("event_id", eventId);
        }
        // 市场事件通知：点击后进入这条消息的完整阅读页（市场事件 → 原文阅读），
        // 找不到同一条时前端退回事件列表。汇总类（另有 N 条 / 补拉摘要）只进事件页。
        if (eventId != null && eventId.startsWith("news_")) {
            String rest = eventId.substring("news_".length());
            intent.putExtra(EXTRA_TARGET, "news");
            boolean summary = rest.startsWith("l3_more_")
                    || rest.startsWith("l2_more_")
                    || rest.startsWith("catchup_");
            if (!summary && !rest.isEmpty()) {
                intent.putExtra(EXTRA_NEWS_ID, rest);
            }
            if (!summary && news != null) {
                intent.putExtra(EXTRA_NEWS_TITLE, news.title);
                intent.putExtra(EXTRA_NEWS_CONTENT, news.content);
                intent.putExtra(EXTRA_NEWS_SOURCE, news.source);
                intent.putExtra(EXTRA_NEWS_CATEGORY, news.category);
                intent.putExtra(EXTRA_NEWS_LEVEL, news.level);
                intent.putExtra(EXTRA_NEWS_TS, news.publishedMs);
            }
        }

        int requestCode = (eventId == null || eventId.isEmpty())
                ? (int) (System.currentTimeMillis() % Integer.MAX_VALUE)
                : eventId.hashCode();

        PendingIntent pi = PendingIntent.getActivity(
                context, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        boolean loud = CHANNEL_ID.equals(channelId) || CHANNEL_NEWS_HIGH.equals(channelId);
        int priority = loud ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_LOW;
        if (CHANNEL_NEWS.equals(channelId)) {
            priority = NotificationCompat.PRIORITY_DEFAULT;
        }

        Notification notification = new NotificationCompat.Builder(context, channelId)
                .setSmallIcon(context.getApplicationInfo().icon)
                .setContentTitle(title == null || title.isEmpty() ? "盯盘提醒" : title)
                .setContentText(body == null ? "" : body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body == null ? "" : body))
                .setPriority(priority)
                .setCategory(CHANNEL_ID.equals(channelId)
                        ? NotificationCompat.CATEGORY_REMINDER
                        : NotificationCompat.CATEGORY_EVENT)
                .setSilent(!loud)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            return;
        }
        nm.notify(requestCode, notification);
        markShown(context, eventId);
    }
}
