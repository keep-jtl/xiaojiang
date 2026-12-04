package com.keepjtl.xiaolicaitong;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import android.util.Log;

import com.getcapacitor.BridgeActivity;
import com.keepjtl.xiaolicaitong.monitor.NewsPowerGate;
import com.keepjtl.xiaolicaitong.monitor.NewsPushManager;
import com.keepjtl.xiaolicaitong.monitor.NewsScheduler;
import com.keepjtl.xiaolicaitong.monitor.XltcMonitorPlugin;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "XltcNewsPush";

    /**
     * 插电即视为"用户要开始看了"：补拉一次。
     * 动态注册（ACTION_POWER_CONNECTED 不在 Android 8+ 的静态豁免名单里），
     * 因此只在 App 进程存活时生效；退到后台后由 15 分钟周期任务兜底，
     * 且充电时 Doze 不会介入，节奏稳定。不新增常驻进程或 Application 类。
     */
    private BroadcastReceiver powerReceiver;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(XltcMonitorPlugin.class);
        super.onCreate(savedInstanceState);
        // 市场事件全天轮询（15 分钟一次，与盯盘服务的交易时段无关）
        NewsScheduler.ensure(getApplicationContext());
        registerPowerReceiver();
        handleDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        // 打开 App 是最可靠的「用户回来了」信号（HyperOS 可能拦掉 SCREEN_ON 广播）。
        // 只要记着一段 ≥15 分钟的熄屏，就立刻补拉一次，不漏掉睡梦中到的消息。
        final Context app = getApplicationContext();
        // 国内 ROM 可能直接把周期任务 cancel 掉，每次回前台重新幂等注册一次，成本极低
        NewsScheduler.ensure(app);
        if (NewsPowerGate.screenOffElapsedMs(app) >= NewsPowerGate.SCREEN_IDLE_AFTER_MS) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    NewsPushManager.pollNowCatchUp(app);
                }
            }, "xltc-news-resume").start();
        }
    }

    @Override
    public void onDestroy() {
        if (powerReceiver != null) {
            try {
                unregisterReceiver(powerReceiver);
            } catch (Throwable ignore) {
                // 未注册时反注册会抛，忽略
            }
            powerReceiver = null;
        }
        super.onDestroy();
    }

    private void handleDeepLink(Intent intent) {
        if (intent == null) {
            return;
        }
        String target = intent.getStringExtra(
                com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_TARGET);
        if (!"news".equals(target)) {
            return;
        }
        String newsId = intent.getStringExtra(
                com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_ID);
        try {
            org.json.JSONObject payload = new org.json.JSONObject();
            payload.put("target", "news");
            if (newsId != null && !newsId.isEmpty()) {
                payload.put("id", newsId);
            }
            // 条目原文一并带走：App 内列表已把这条挤掉时，前端照样能打开同一条的阅读页
            putIfPresent(payload, "title",
                    intent.getStringExtra(com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_TITLE));
            putIfPresent(payload, "content",
                    intent.getStringExtra(com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_CONTENT));
            putIfPresent(payload, "source",
                    intent.getStringExtra(com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_SOURCE));
            putIfPresent(payload, "category",
                    intent.getStringExtra(com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_CATEGORY));
            int level = intent.getIntExtra(
                    com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_LEVEL, 0);
            if (level > 0) {
                payload.put("level", level);
            }
            long ts = intent.getLongExtra(
                    com.keepjtl.xiaolicaitong.push.NotificationHelper.EXTRA_NEWS_TS, 0L);
            if (ts > 0L) {
                payload.put("ts", ts);
            }
            XltcMonitorPlugin.setPendingNews(payload.toString());
        } catch (Exception e) {
            Log.w(TAG, "build news deep link failed: " + e.getMessage());
        }
    }

    private static void putIfPresent(org.json.JSONObject payload, String key, String value) {
        if (value != null && !value.isEmpty()) {
            try {
                payload.put(key, value);
            } catch (Exception ignore) {
                // JSONObject.put 只会抛 JSONException，键名固定故实际不会发生
            }
        }
    }

    private void registerPowerReceiver() {
        if (powerReceiver != null) {
            return;
        }
        powerReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !Intent.ACTION_POWER_CONNECTED.equals(intent.getAction())) {
                    return;
                }
                Log.i(TAG, "power connected, catch-up poll");
                final Context app = context.getApplicationContext();
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        NewsPushManager.pollNowCatchUp(app);
                    }
                }, "xltc-news-charging").start();
            }
        };
        IntentFilter filter = new IntentFilter(Intent.ACTION_POWER_CONNECTED);
        try {
            registerReceiver(powerReceiver, filter);
        } catch (Throwable t) {
            Log.w(TAG, "register power receiver failed: " + t.getMessage());
            powerReceiver = null;
        }
    }
}
