package com.keepjtl.xiaolicaitong.monitor;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;

/**
 * 亮灭屏广播：只负责两件事。
 * 1. 熄屏时记下起点，供 NewsPowerGate 判断「是否已熄屏满 15 分钟」；
 * 2. 亮屏/解锁时，如果刚经历了长时间熄屏，立刻补拉一次市场事件（用户打开手机就把消息补齐）。
 *
 * 不做常驻、不做轮询；网络请求放到 goAsync 的后台线程，避免主线程联网。
 */
public class ScreenStateReceiver extends BroadcastReceiver {

    private static final String TAG = "XltcNewsPush";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (action == null) {
            return;
        }
        final Context app = context.getApplicationContext();

        if (Intent.ACTION_SCREEN_OFF.equals(action)) {
            NewsPowerGate.markScreenOff(app);
            return;
        }

        if (!Intent.ACTION_SCREEN_ON.equals(action)
                && !Intent.ACTION_USER_PRESENT.equals(action)) {
            return;
        }

        final boolean longOff =
                NewsPowerGate.screenOffElapsedMs(app) >= NewsPowerGate.SCREEN_IDLE_AFTER_MS;
        NewsPowerGate.markScreenOn(app);
        if (!longOff) {
            // 短暂熄屏：交给正常的 15 分钟周期任务，不额外联网
            return;
        }

        final PendingResult pending = goAsync();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    // 熄屏期间被跳过，亮屏后强制补一次，不看 10 分钟节流；
                    // 补拉只发一条摘要，不逐条弹（评审建议，避免刷屏）。
                    NewsPushManager.pollNowCatchUp(app);
                    Log.i(TAG, "catch-up after screen on");
                } catch (Throwable t) {
                    Log.w(TAG, "screen-on catch-up failed: " + t.getMessage());
                } finally {
                    pending.finish();
                }
            }
        }, "xltc-news-screen-on").start();
    }
}
