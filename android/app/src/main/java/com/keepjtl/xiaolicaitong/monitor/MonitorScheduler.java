package com.keepjtl.xiaolicaitong.monitor;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import java.util.Calendar;

/**
 * AlarmManager 调度封装：开盘、晚间、心跳三类闹钟。
 * 精确闹钟未授权时自动降级为非精确窗口闹钟，不报错、不硬依赖权限。
 */
public final class MonitorScheduler {

    public static final String ACTION_START_WINDOW =
            "com.keepjtl.xiaolicaitong.monitor.START_WINDOW";
    public static final String ACTION_HEARTBEAT =
            "com.keepjtl.xiaolicaitong.monitor.HEARTBEAT";
    public static final String ACTION_EVENING =
            "com.keepjtl.xiaolicaitong.monitor.EVENING";

    private static final int RC_START = 1001;
    private static final int RC_HEARTBEAT = 1002;
    private static final int RC_EVENING = 1003;

    private static final int START_HOUR = 9;
    private static final int START_MINUTE = 25;
    private static final int EVENING_HOUR = 20;
    private static final int EVENING_MINUTE = 30;
    private static final long FIVE_MINUTES_MS = 5L * 60L * 1000L;

    private MonitorScheduler() {
    }

    private static PendingIntent pendingIntent(Context context, String action, int requestCode) {
        Intent intent = new Intent(context, BootReceiver.class);
        intent.setAction(action);
        return PendingIntent.getBroadcast(
                context, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean canScheduleExact(AlarmManager alarmManager) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && alarmManager.canScheduleExactAlarms();
    }

    private static void setAlarm(Context context, AlarmManager alarmManager,
                                 long triggerAt, PendingIntent target) {
        if (canScheduleExact(alarmManager)) {
            alarmManager.setExactAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP, triggerAt, target);
        } else {
            alarmManager.setWindow(
                    AlarmManager.RTC_WAKEUP, triggerAt, FIVE_MINUTES_MS, target);
        }
    }

    /** 开机后与每日收盘后调用：注册下一工作日开盘闹钟与今晚/明晚的晚间检查闹钟 */
    public static void scheduleDaily(Context context) {
        AlarmManager alarmManager =
                (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        long startAt = nextWeekdayAt(START_HOUR, START_MINUTE);
        long eveningAt = nextAt(EVENING_HOUR, EVENING_MINUTE);
        setAlarm(context, alarmManager, startAt,
                pendingIntent(context, ACTION_START_WINDOW, RC_START));
        setAlarm(context, alarmManager, eveningAt,
                pendingIntent(context, ACTION_EVENING, RC_EVENING));
    }

    /** 盘中每轮调用：15 分钟后心跳，服务被杀时由它拉起 */
    public static void scheduleHeartbeat(Context context) {
        AlarmManager alarmManager =
                (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        long at = System.currentTimeMillis() + FIVE_MINUTES_MS * 3;
        setAlarm(context, alarmManager, at,
                pendingIntent(context, ACTION_HEARTBEAT, RC_HEARTBEAT));
    }

    public static void cancelHeartbeat(Context context) {
        AlarmManager alarmManager =
                (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        alarmManager.cancel(pendingIntent(context, ACTION_HEARTBEAT, RC_HEARTBEAT));
    }

    private static long nextAt(int hour, int minute) {
        Calendar calendar = MarketClock.now();
        calendar.set(Calendar.HOUR_OF_DAY, hour);
        calendar.set(Calendar.MINUTE, minute);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        if (calendar.getTimeInMillis() <= System.currentTimeMillis()) {
            calendar.add(Calendar.DATE, 1);
        }
        return calendar.getTimeInMillis();
    }

    private static long nextWeekdayAt(int hour, int minute) {
        Calendar calendar = MarketClock.now();
        calendar.set(Calendar.HOUR_OF_DAY, hour);
        calendar.set(Calendar.MINUTE, minute);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        if (calendar.getTimeInMillis() <= System.currentTimeMillis()) {
            calendar.add(Calendar.DATE, 1);
        }
        int dayOfWeek = calendar.get(Calendar.DAY_OF_WEEK);
        while (dayOfWeek == Calendar.SATURDAY || dayOfWeek == Calendar.SUNDAY) {
            calendar.add(Calendar.DATE, 1);
            dayOfWeek = calendar.get(Calendar.DAY_OF_WEEK);
        }
        return calendar.getTimeInMillis();
    }
}
