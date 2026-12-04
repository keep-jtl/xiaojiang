package com.keepjtl.xiaolicaitong.monitor;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 盯盘服务的用户设置。全部存在独立 SharedPreferences，体量仅几百字节。
 */
public final class MonitorPrefs {

    public static final String PREFS_NAME = "xltc_monitor";

    public static final String KEY_MASTER = "master_enabled";
    public static final String KEY_BASE_INTERVAL = "base_interval_min";
    public static final String KEY_POWER_SAVE_TIER = "tier_power_save";
    public static final String KEY_SCREEN_IDLE_TIER = "tier_screen_idle";
    public static final String KEY_LOW_BATTERY_TIER = "tier_low_battery";

    public static final int SLOW_INTERVAL_MIN = 15;
    public static final int FAST_INTERVAL_MIN = 1;

    private MonitorPrefs() {
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** 盯盘总开关，默认开启 */
    public static boolean isMasterEnabled(Context context) {
        return prefs(context).getBoolean(KEY_MASTER, true);
    }

    /** 活跃档基础间隔（分钟），默认 5 */
    public static int getBaseIntervalMin(Context context) {
        return prefs(context).getInt(KEY_BASE_INTERVAL, 5);
    }

    /** 省电模式 / Doze 下自动降频，默认开启 */
    public static boolean isPowerSaveTierEnabled(Context context) {
        return prefs(context).getBoolean(KEY_POWER_SAVE_TIER, true);
    }

    /** 息屏满 15 分钟自动降频，默认开启 */
    public static boolean isScreenIdleTierEnabled(Context context) {
        return prefs(context).getBoolean(KEY_SCREEN_IDLE_TIER, true);
    }

    /** 低电量自动降频，默认开启 */
    public static boolean isLowBatteryTierEnabled(Context context) {
        return prefs(context).getBoolean(KEY_LOW_BATTERY_TIER, true);
    }
}
