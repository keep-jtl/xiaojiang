package com.keepjtl.xiaolicaitong.monitor;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 盯盘服务的 Capacitor 桥接：设置读写、环境检测、系统设置跳转、立即启动。
 * 直接操作 MonitorPrefs 的同一份 SharedPreferences，无第三方依赖。
 */
@CapacitorPlugin(name = "XltcMonitor")
public class XltcMonitorPlugin extends Plugin {

    /** 通知点击带来的待处理跳转；冷启动时前端通过 consumeLaunchNews 取走。 */
    private static volatile String pendingNewsJson;
    private static XltcMonitorPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @PluginMethod
    public void getState(PluginCall call) {
        SharedPreferences sp = prefs();
        JSObject ret = new JSObject();
        ret.put("master", sp.getBoolean(MonitorPrefs.KEY_MASTER, true));
        ret.put("interval", sp.getInt(MonitorPrefs.KEY_BASE_INTERVAL, 5));
        ret.put("powerTier", sp.getBoolean(MonitorPrefs.KEY_POWER_SAVE_TIER, true));
        ret.put("screenTier", sp.getBoolean(MonitorPrefs.KEY_SCREEN_IDLE_TIER, true));
        ret.put("batteryTier", sp.getBoolean(MonitorPrefs.KEY_LOW_BATTERY_TIER, true));
        call.resolve(ret);
    }

    @PluginMethod
    public void setBoolean(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("missing key");
            return;
        }
        boolean value = Boolean.TRUE.equals(call.getBoolean("value", false));
        prefs().edit().putBoolean(key, value).apply();
        call.resolve();
    }

    @PluginMethod
    public void setNumber(PluginCall call) {
        String key = call.getString("key");
        Integer value = call.getInt("value");
        if (key == null || value == null) {
            call.reject("missing key or value");
            return;
        }
        prefs().edit().putInt(key, value).apply();
        call.resolve();
    }

    @PluginMethod
    public void getEnvironment(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        ret.put("notificationsEnabled",
                NotificationManagerCompat.from(context).areNotificationsEnabled());
        ret.put("batteryOptimizationExempt", isBatteryExempt(context));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager alarmManager =
                    (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            ret.put("exactAlarm", alarmManager.canScheduleExactAlarms());
        } else {
            ret.put("exactAlarm", true);
        }
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("packageName", context.getPackageName());
        call.resolve(ret);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        String kind = call.getString("kind", "app");
        Intent intent = settingsIntent(getContext(), kind);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("cannot open settings");
        }
    }

    @PluginMethod
    public void startNow(PluginCall call) {
        Intent service = new Intent(getContext(), XltcMonitorService.class);
        service.putExtra(XltcMonitorService.EXTRA_MODE, XltcMonitorService.MODE_WINDOW);
        ContextCompat.startForegroundService(getContext(), service);
        call.resolve();
    }

    /** 手动立即拉取一次；返回是否真的发了请求，以及当前状态快照 */
    @PluginMethod
    public void checkNews(PluginCall call) {
        boolean ran = NewsPushManager.pollNow(getContext());
        JSObject ret = new JSObject();
        ret.put("ran", ran);
        putNewsStatus(ret);
        call.resolve(ret);
    }

    /** 市场事件后台状态：上次成功时间、连续失败次数、海外源三态 */
    @PluginMethod
    public void getNewsStatus(PluginCall call) {
        JSObject ret = new JSObject();
        putNewsStatus(ret);
        call.resolve(ret);
    }

    /** 海外源三态：0=自动 1=强制开 2=关闭 */
    @PluginMethod
    public void setOverseasMode(PluginCall call) {
        Integer mode = call.getInt("mode");
        if (mode == null) {
            call.reject("missing mode");
            return;
        }
        getContext().getSharedPreferences(NewsPushManager.PREFS, Context.MODE_PRIVATE)
                .edit().putInt("overseas_mode", mode).apply();
        call.resolve();
    }

    /** 冷启动/恢复时取一次通知点击的跳转目标，取完即清，避免下次打开又被带走。 */
    @PluginMethod
    public void consumeLaunchNews(PluginCall call) {
        JSObject ret = new JSObject();
        String json = pendingNewsJson;
        if (json != null) {
            try {
                ret.put("payload", new JSObject(json));
            } catch (Exception e) {
                call.reject("invalid launch news");
                return;
            }
        }
        pendingNewsJson = null;
        call.resolve(ret);
    }

    /** MainActivity 收到通知点击 Intent 后调用；App 已在前台时直接发事件。 */
    public static void setPendingNews(String json) {
        pendingNewsJson = json;
        if (json != null && activeInstance != null) {
            try {
                activeInstance.notifyListeners("newsDeepLink", new JSObject(json));
            } catch (Exception ignore) {
                // 前端还没注册监听也没关系，pendingNewsJson 保留，consumeLaunchNews 会取走
            }
        }
    }

    private void putNewsStatus(JSObject ret) {
        try {
            org.json.JSONObject obj = new org.json.JSONObject(
                    NewsPushManager.statusJson(getContext()));
            ret.put("lastAttempt", obj.optLong("lastAttempt"));
            ret.put("lastSuccess", obj.optLong("lastSuccess"));
            ret.put("lastFetch", obj.optLong("lastFetch"));
            ret.put("failStreak", obj.optInt("failStreak"));
            ret.put("overseasMode", obj.optInt("overseasMode"));
            ret.put("overseasReady", obj.optBoolean("overseasReady"));
            ret.put("baseline", obj.optBoolean("baseline"));
            ret.put("now", obj.optLong("now"));
        } catch (Exception e) {
            ret.put("failStreak", 0);
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(
                MonitorPrefs.PREFS_NAME, Context.MODE_PRIVATE);
    }

    private boolean isBatteryExempt(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        PowerManager powerManager =
                (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        return powerManager.isIgnoringBatteryOptimizations(context.getPackageName());
    }

    private Intent settingsIntent(Context context, String kind) {
        switch (kind) {
            case "notifications":
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
                    return intent;
                }
                return appDetails(context);
            case "battery":
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    return new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                }
                return appDetails(context);
            case "batteryWhitelist":
                // 直接弹「允许后台不受限制」系统对话框；个人自用不涉及商店政策
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Intent intent = new Intent(
                            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + context.getPackageName()));
                    return intent;
                }
                return appDetails(context);
            case "exactAlarm":
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                    intent.setData(Uri.parse("package:" + context.getPackageName()));
                    return intent;
                }
                return appDetails(context);
            case "autostart":
                Intent autostart = autostartIntent();
                return autostart != null ? autostart : appDetails(context);
            case "app":
            default:
                return appDetails(context);
        }
    }

    private Intent appDetails(Context context) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + context.getPackageName()));
        return intent;
    }

    private Intent autostartIntent() {
        String[] actions = {
                "miui.intent.action.OP_AUTO_START",
                "com.coloros.safecenter.permission.startup.StartupAppListActivity",
                "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
                "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"
        };
        for (String action : actions) {
            Intent intent = new Intent(action);
            if (getContext().getPackageManager().resolveActivity(intent, 0) != null) {
                return intent;
            }
        }
        return null;
    }
}
