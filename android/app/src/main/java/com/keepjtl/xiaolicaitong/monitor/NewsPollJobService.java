package com.keepjtl.xiaolicaitong.monitor;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

/**
 * 市场事件全天轮询任务。
 *
 * 市场事件与「盯盘规则」是两件事：盯盘规则只在交易时段有意义，可以跟着前台服务走；
 * 但市场消息是 24 小时的（尤其晚间美股、隔夜宏观数据），不能依赖只活到 15:05 的服务。
 * 因此单独用 JobScheduler 每 15 分钟拉一次，全天覆盖，不常驻进程、不额外耗电。
 */
public class NewsPollJobService extends JobService {

    private static final String TAG = "XltcNewsPush";

    private Thread worker;

    @Override
    public boolean onStartJob(final JobParameters params) {
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                boolean ran = false;
                try {
                    // 走 pollIfDue：内含省电闸门（熄屏满 15 分钟 / 省电模式 / 低电量 / 无网）与 10 分钟节流
                    ran = NewsPushManager.pollIfDue(getApplicationContext());
                } catch (Throwable t) {
                    Log.w(TAG, "news job failed: " + t.getMessage());
                } finally {
                    jobFinished(params, false);
                    Log.i(TAG, "job done ran=" + ran);
                }
            }
        }, "xltc-news-job");
        worker.start();
        // 返回 true：任务在后台线程继续，结束后由自己调用 jobFinished
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        // 系统要求中止（例如网络被移除）：不申请立刻重排，等下一个周期即可
        return false;
    }
}
