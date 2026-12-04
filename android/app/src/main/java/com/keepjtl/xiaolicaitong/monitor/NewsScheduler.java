package com.keepjtl.xiaolicaitong.monitor;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.util.Log;

/**
 * 市场事件全天轮询的调度封装。
 * 用系统自带 JobScheduler（不引入 WorkManager，零新增依赖）：
 * 15 分钟一次、要求联网、setPersisted(true) 使任务在重启后继续有效。
 */
public final class NewsScheduler {

    private static final String TAG = "XltcNewsPush";
    private static final int JOB_ID = 9001;
    /** JobScheduler 周期任务的下限就是 15 分钟，取最小值以保证时效 */
    private static final long INTERVAL_MS = 15L * 60L * 1000L;

    private NewsScheduler() {
    }

    /** 幂等：已排过就不重复排，避免每次打开 App 把周期计时重置 */
    public static void ensure(Context context) {
        try {
            JobScheduler scheduler =
                    (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler == null) {
                return;
            }
            for (JobInfo info : scheduler.getAllPendingJobs()) {
                if (info.getId() == JOB_ID) {
                    return;
                }
            }
            JobInfo job = new JobInfo.Builder(
                    JOB_ID, new ComponentName(context, NewsPollJobService.class))
                    .setPeriodic(INTERVAL_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .build();
            int result = scheduler.schedule(job);
            Log.i(TAG, "news job scheduled result=" + result);
        } catch (Throwable t) {
            Log.w(TAG, "news job schedule failed: " + t.getMessage());
        }
    }
}
