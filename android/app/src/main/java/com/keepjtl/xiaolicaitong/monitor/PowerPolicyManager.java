package com.keepjtl.xiaolicaitong.monitor;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.PowerManager;

/**
 * 系统状态识别与分级省电。
 * 全部状态由系统广播/回调驱动，本类不做任何轮询，平时零开销。
 */
public class PowerPolicyManager {

    public static final int TIER_ACTIVE = 0;
    public static final int TIER_SCREEN_IDLE = 1;
    public static final int TIER_POWER_SAVE = 2;
    public static final int TIER_LOW_BATTERY = 3;
    public static final int TIER_CRITICAL = 4;
    public static final int TIER_NO_NETWORK = 5;

    public static final int LOW_BATTERY_PERCENT = 15;
    public static final int CRITICAL_BATTERY_PERCENT = 5;

    private static final long SCREEN_IDLE_AFTER_MS = 15L * 60L * 1000L;
    private static final long MINUTE_MS = 60_000L;

    private final Context appContext;
    private final PowerManager powerManager;
    private final ConnectivityManager connectivityManager;

    private long screenOffAt = 0L;
    private boolean networkUp = true;

    public PowerPolicyManager(Context context) {
        appContext = context.getApplicationContext();
        powerManager = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
        connectivityManager = (ConnectivityManager) appContext.getSystemService(Context.CONNECTIVITY_SERVICE);
        networkUp = checkNetwork();
    }

    public boolean isInteractive() {
        return powerManager.isInteractive();
    }

    public boolean isPowerSaveMode() {
        return powerManager.isPowerSaveMode();
    }

    public boolean isDeviceIdle() {
        return powerManager.isDeviceIdleMode();
    }

    /** 读取当前电量百分比，失败时返回 100（不触发降频） */
    public int batteryPercent() {
        Intent battery = appContext.registerReceiver(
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
    }

    private boolean checkNetwork() {
        if (connectivityManager == null) {
            return false;
        }
        Network network = connectivityManager.getActiveNetwork();
        if (network == null) {
            return false;
        }
        NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(network);
        return caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
    }

    /** 由服务的亮灭屏广播调用 */
    public void markScreenState(boolean interactive) {
        if (interactive) {
            screenOffAt = 0L;
        } else if (screenOffAt == 0L) {
            screenOffAt = System.currentTimeMillis();
        }
    }

    public boolean isScreenIdle() {
        return !isInteractive()
                && screenOffAt > 0
                && System.currentTimeMillis() - screenOffAt >= SCREEN_IDLE_AFTER_MS;
    }

    /** 由 NetworkCallback 调用 */
    public void setNetworkUp(boolean up) {
        networkUp = up;
    }

    public boolean hasNetwork() {
        return networkUp && checkNetwork();
    }

    public int currentTier() {
        if (!hasNetwork()) {
            return TIER_NO_NETWORK;
        }
        if (MonitorPrefs.isLowBatteryTierEnabled(appContext)) {
            int battery = batteryPercent();
            if (battery <= CRITICAL_BATTERY_PERCENT) {
                return TIER_CRITICAL;
            }
            if (battery <= LOW_BATTERY_PERCENT) {
                return TIER_LOW_BATTERY;
            }
        }
        if (MonitorPrefs.isPowerSaveTierEnabled(appContext)
                && (isPowerSaveMode() || isDeviceIdle())) {
            return TIER_POWER_SAVE;
        }
        if (MonitorPrefs.isScreenIdleTierEnabled(appContext) && isScreenIdle()) {
            return TIER_SCREEN_IDLE;
        }
        return TIER_ACTIVE;
    }

    /**
     * 计算下一轮等待时长。
     *
     * @param nearThreshold 是否有规则临近阈值（仅活跃档允许加密到 1 分钟）
     */
    public long currentIntervalMillis(boolean nearThreshold) {
        switch (currentTier()) {
            case TIER_NO_NETWORK:
                return MINUTE_MS;
            case TIER_CRITICAL:
                return 60L * MINUTE_MS;
            case TIER_LOW_BATTERY:
            case TIER_POWER_SAVE:
            case TIER_SCREEN_IDLE:
                return MonitorPrefs.SLOW_INTERVAL_MIN * MINUTE_MS;
            case TIER_ACTIVE:
            default:
                if (nearThreshold) {
                    return MonitorPrefs.FAST_INTERVAL_MIN * MINUTE_MS;
                }
                return MonitorPrefs.getBaseIntervalMin(appContext) * MINUTE_MS;
        }
    }
}
