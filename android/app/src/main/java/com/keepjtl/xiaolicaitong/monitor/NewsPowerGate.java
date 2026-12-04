package com.keepjtl.xiaolicaitong.monitor;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.PowerManager;

import java.util.Calendar;

/**
 * 市场事件轮询的省电闸门（v2 口径，2026-11-27 第二轮评审后定稿）。
 *
 * 判定顺序：无网络 → 熄屏（充电先豁免）→ 省电模式 / Doze → 电量（充电则跳过）→ 活跃
 *
 * · 无网络 / 飞行模式        → 停
 * · 熄屏满 15 分钟、未充电    → 停，亮屏立刻补拉
 * · 熄屏满 15 分钟、充电中    → 活跃（插电过夜 = 不间断值守；Doze 的进入条件之一是"未充电"）
 * · 省电模式 / DeviceIdle    → 停（"进一步省电"的最省解）
 * · 电量 ≤15%、未充电        → 降频 1 小时一次
 * · 电量 ≤5%、未充电         → 停
 *
 * 状态全部靠系统查询与一次性时间戳获得，不新增常驻进程、不新增轮询线程：
 * 熄屏起点存 SharedPreferences，进程被杀也能算出"已经熄屏多久"。
 */
public final class NewsPowerGate {

    public static final int KIND_ALLOW = 0;
    public static final int KIND_SLOW = 1;
    public static final int KIND_STOP = 2;

    private static final String PREFS = "xltc_news_push";
    private static final String KEY_SCREEN_OFF_AT = "screen_off_at";

    /** 熄屏满这个时长才停（用户原话口径） */
    public static final long SCREEN_IDLE_AFTER_MS = 15L * 60L * 1000L;
    /** 唯一保留的降频档：低电量未充电 */
    public static final long SLOW_INTERVAL_MS = 60L * 60L * 1000L;

    /** 夜间静默窗口：这期间 L2 事件进通知栏但不响 */
    private static final int QUIET_START_MIN = 23 * 60;
    private static final int QUIET_END_MIN = 7 * 60;

    private static final int LOW_BATTERY_PERCENT = 15;
    private static final int CRITICAL_BATTERY_PERCENT = 5;

    public static final class Decision {
        public final int kind;
        public final long minIntervalMs;
        public final String reason;

        Decision(int kind, long minIntervalMs, String reason) {
            this.kind = kind;
            this.minIntervalMs = minIntervalMs;
            this.reason = reason;
        }
    }

    private NewsPowerGate() {
    }

    /** 夜间静默窗口：23:00–次日 07:00（只影响声音，不影响是否推送） */
    public static boolean isQuietHours() {
        Calendar now = Calendar.getInstance();
        int minute = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE);
        return minute >= QUIET_START_MIN || minute < QUIET_END_MIN;
    }

    /**
     * 是否处于"插电值守"状态。
     *
     * 不用 BatteryManager.isCharging()：真机（HyperOS / Android 16）上出现过
     * USB 已插、系统 status=2，但 isCharging() 返回 false 的情况，导致充电豁免形同失效。
     * 这里直接读 sticky 广播：status 为充电/满电，或 plugged 非 0（AC/USB/无线）都算插电。
     * 语义上也更贴近需求——"插着电就不睡"，哪怕系统涓流暂停充电。
     */
    public static boolean isCharging(Context context) {
        try {
            Context app = context.getApplicationContext();
            Intent intent = app.registerReceiver(
                    null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (intent == null) {
                return false;
            }
            int status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            int plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            return plugged != 0
                    || status == BatteryManager.BATTERY_STATUS_CHARGING
                    || status == BatteryManager.BATTERY_STATUS_FULL;
        } catch (Throwable t) {
            return false;
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 收到熄屏广播时记录起点（已有则不覆盖，避免反复刷新计时） */
    public static void markScreenOff(Context context) {
        SharedPreferences sp = prefs(context);
        if (sp.getLong(KEY_SCREEN_OFF_AT, 0L) == 0L) {
            sp.edit().putLong(KEY_SCREEN_OFF_AT, System.currentTimeMillis()).apply();
        }
    }

    /** 亮屏/解锁时清掉起点 */
    public static void markScreenOn(Context context) {
        prefs(context).edit().remove(KEY_SCREEN_OFF_AT).apply();
    }

    /** 已经熄屏多久（毫秒）；亮屏或无记录时返回 0 */
    public static long screenOffElapsedMs(Context context) {
        long at = prefs(context).getLong(KEY_SCREEN_OFF_AT, 0L);
        if (at <= 0L) {
            return 0L;
        }
        long elapsed = System.currentTimeMillis() - at;
        return elapsed > 0L ? elapsed : 0L;
    }

    public static Decision evaluate(Context context) {
        Context app = context.getApplicationContext();
        PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);

        if (!hasNetwork(app)) {
            return new Decision(KIND_STOP, 0L, "no network");
        }

        boolean charging = isCharging(app);

        if (pm != null) {
            boolean interactive = pm.isInteractive();
            if (!interactive
                    && MonitorPrefs.isScreenIdleTierEnabled(app)
                    && screenOffElapsedMs(app) >= SCREEN_IDLE_AFTER_MS) {
                long minutes = screenOffElapsedMs(app) / 60_000L;
                if (charging) {
                    // 充电豁免：Doze 的进入条件之一就是未充电，插电过夜可以稳定值守
                    return new Decision(KIND_ALLOW, 0L, "charging, screen off " + minutes + "min");
                }
                return new Decision(KIND_STOP, 0L, "screen off " + minutes + "min");
            }
            if (MonitorPrefs.isPowerSaveTierEnabled(app)
                    && (pm.isPowerSaveMode() || pm.isDeviceIdleMode())) {
                return new Decision(KIND_STOP, 0L,
                        pm.isPowerSaveMode() ? "power save mode" : "device idle");
            }
        }

        int percent = batteryPercent(app);
        if (!charging && MonitorPrefs.isLowBatteryTierEnabled(app)) {
            if (percent <= CRITICAL_BATTERY_PERCENT) {
                return new Decision(KIND_STOP, 0L, "battery " + percent + "%");
            }
            if (percent <= LOW_BATTERY_PERCENT) {
                return new Decision(KIND_SLOW, SLOW_INTERVAL_MS, "battery " + percent + "%");
            }
        }

        return new Decision(KIND_ALLOW, 0L, charging ? "charging" : "active");
    }

    /** 当前电量百分比（每次现读 sticky 快照，不缓存） */
    public static int batteryPercent(Context context) {
        Context app = context.getApplicationContext();
        try {
            Intent battery = app.registerReceiver(
                    null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (battery == null) {
                return 100;
            }
            int level = battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = battery.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            if (level < 0 || scale <= 0) {
                return 100;
            }
            return Math.round(level * 100f / scale);
        } catch (Throwable t) {
            return 100;
        }
    }

    private static boolean hasNetwork(Context app) {
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) {
                return false;
            }
            Network network = cm.getActiveNetwork();
            if (network == null) {
                return false;
            }
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            return caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
        } catch (Throwable t) {
            return false;
        }
    }
}
