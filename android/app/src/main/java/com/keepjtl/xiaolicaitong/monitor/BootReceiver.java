package com.keepjtl.xiaolicaitong.monitor;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import androidx.core.content.ContextCompat;

/**
 * 开机与闹钟的统一入口。
 * 仅在事件到达时短暂存活，不做任何常驻动作。
 */
public class BootReceiver extends BroadcastReceiver {

    private static final String ACTION_QUICKBOOT_POWERON =
            "android.intent.action.QUICKBOOT_POWERON";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (action == null) {
            return;
        }

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || ACTION_QUICKBOOT_POWERON.equals(action)) {
            MonitorScheduler.scheduleDaily(context);
            // 市场事件全天轮询：JobScheduler 的持久任务开机后继续有效
            NewsScheduler.ensure(context);
            return;
        }

        if (MonitorScheduler.ACTION_START_WINDOW.equals(action)
                || MonitorScheduler.ACTION_HEARTBEAT.equals(action)) {
            startMonitor(context, XltcMonitorService.MODE_WINDOW);
            return;
        }

        if (MonitorScheduler.ACTION_EVENING.equals(action)) {
            startMonitor(context, XltcMonitorService.MODE_EVENING);
        }
    }

    private void startMonitor(Context context, String mode) {
        if (!MonitorPrefs.isMasterEnabled(context)) {
            return;
        }
        Intent service = new Intent(context, XltcMonitorService.class);
        service.putExtra(XltcMonitorService.EXTRA_MODE, mode);
        ContextCompat.startForegroundService(context, service);
    }
}
