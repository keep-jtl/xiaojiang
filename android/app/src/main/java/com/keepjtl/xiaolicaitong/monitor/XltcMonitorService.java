package com.keepjtl.xiaolicaitong.monitor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import com.keepjtl.xiaolicaitong.push.NotificationHelper;

import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 本地盯盘前台服务：App 内唯一的常驻后台组件。
 * 单进程、单 HandlerThread；事件驱动，不做任何忙等与轮询之外的动作。
 */
public class XltcMonitorService extends Service {

    public static final String EXTRA_MODE = "mode";
    public static final String MODE_WINDOW = "window";
    public static final String MODE_EVENING = "evening";

    private static final int FOREGROUND_ID = 7701;
    private static final String STATUS_CHANNEL_ID = "xltc_monitor_status";
    private static final String STATUS_CHANNEL_NAME = "盯盘服务状态";

    private static final long SECOND_MS = 1_000L;
    private static final long MINUTE_MS = 60L * SECOND_MS;
    private static final String TAG = "XltcMonitor";

    private HandlerThread workerThread;
    private Handler worker;
    private PowerPolicyManager policy;
    private RuleRepository repository;
    private MarketDataSource dataSource;

    private BroadcastReceiver stateReceiver;
    private ConnectivityManager.NetworkCallback networkCallback;

    private String mode = MODE_WINDOW;
    private boolean destroyed = false;

    @Override
    public void onCreate() {
        super.onCreate();
        ensureStatusChannel();
        NotificationHelper.ensureChannel(this);

        policy = new PowerPolicyManager(this);
        repository = new RuleRepository(this);
        dataSource = new MarketDataSource();

        workerThread = new HandlerThread("xltc-monitor");
        workerThread.start();
        worker = new Handler(workerThread.getLooper());

        registerStateReceiver();
        registerNetworkCallback();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundCompat();
        mode = (intent != null && MODE_EVENING.equals(intent.getStringExtra(EXTRA_MODE)))
                ? MODE_EVENING : MODE_WINDOW;

        // 节假日不盯盘：避免 9:25–15:05 空转、也避免用昨日净值误判。
        // 表只内置 2026（上交所公告口径），2027 未公布前按工作日退化。
        if (!TradingCalendar.isTradingDayToday()) {
            Log.i(TAG, "non-trading day, skip monitor service");
            shutdown(false);
            return START_NOT_STICKY;
        }

        worker.removeCallbacksAndMessages(null);
        worker.post(this::poll);
        return START_STICKY;
    }

    // ------------------------------------------------------------------
    // 调度主循环

    private void poll() {
        if (destroyed) {
            return;
        }
        // 任何异常都不能打死 Looper：否则服务还在前台、却再也不检查，
        // 这是最不可见的失效模式，因此兜底重排下一轮。
        try {
            pollRound();
        } catch (Throwable t) {
            Log.e(TAG, "poll failed, retry in 1min", t);
            worker.postDelayed(this::poll, MINUTE_MS);
        }
    }

    private void pollRound() {
        if (!MonitorPrefs.isMasterEnabled(this)) {
            Log.i(TAG, "master disabled, stop service");
            shutdown(false);
            return;
        }

        if (MODE_EVENING.equals(mode)) {
            runCycle(true);
            NewsPushManager.pollNow(this);
            shutdown(false);
            return;
        }

        Calendar now = MarketClock.now();
        int minuteOfDay = now.get(Calendar.HOUR_OF_DAY) * 60
                + now.get(Calendar.MINUTE);
        Log.i(TAG, "poll minuteOfDay=" + minuteOfDay + " mode=" + mode);

        if (minuteOfDay >= 15 * 60 + 5) {
            shutdown(true);
            return;
        }

        if (minuteOfDay < 9 * 60 + 25) {
            scheduleNext(millisUntil(9, 25), false);
            return;
        }

        int tier = policy.currentTier();
        if (tier == PowerPolicyManager.TIER_NO_NETWORK) {
            // 断网时不发请求：一次失败的取数要白等十几秒超时，纯耗电。
            // 网络恢复的回调会立即补查一轮，这里只需要保持 60 秒醒来看看。
            scheduleNext(MINUTE_MS, true);
            return;
        }

        boolean nearThreshold = runCycle(false);
        NewsPushManager.pollIfDue(this);
        Log.i(TAG, "tier=" + policy.currentTier() + " near=" + nearThreshold);
        long delay;

        if (minuteOfDay >= 11 * 60 + 30 && minuteOfDay < 13 * 60) {
            delay = millisUntil(13, 0);
        } else {
            delay = policy.currentIntervalMillis(nearThreshold);
        }

        // 极低电量长睡眠也要保证 14:55 有一次收盘前检查
        long closeCheckDelay = millisUntil(14, 55);
        if (closeCheckDelay > 0 && delay > closeCheckDelay) {
            delay = closeCheckDelay;
        }
        scheduleNext(delay, true);
    }

    private void scheduleNext(long delayMs, boolean armHeartbeat) {
        worker.removeCallbacksAndMessages(null);
        worker.postDelayed(this::poll, Math.max(SECOND_MS, delayMs));
        if (armHeartbeat) {
            MonitorScheduler.scheduleHeartbeat(this);
        }
    }

    /** 执行一轮取数与评估，返回是否有规则临近阈值 */
    private boolean runCycle(boolean evening) {
        List<RuleInfo> rules = repository.loadEnabledRules();
        Log.i(TAG, "cycle start rules=" + rules.size() + " evening=" + evening);
        if (rules.isEmpty()) {
            return false;
        }

        Set<String> indexCodes = new HashSet<>();
        Set<String> fundCodes = new HashSet<>();
        for (RuleInfo rule : rules) {
            if ("index".equals(rule.objType)) {
                indexCodes.add(rule.objCode);
            } else {
                fundCodes.add(rule.objCode);
            }
        }

        Map<String, MarketDataSource.Quote> indexQuotes = new java.util.HashMap<>();
        try {
            indexQuotes = dataSource.indexQuotes(indexCodes);
        } catch (IOException e) {
            Log.w(TAG, "index quotes failed: " + e.getMessage());
        }

        Map<String, MarketDataSource.FundData> fundData = new java.util.HashMap<>();
        if (evening) {
            for (String code : fundCodes) {
                try {
                    MarketDataSource.FundData data = dataSource.officialNav(code);
                    if (data != null) {
                        fundData.put(code, data);
                    }
                } catch (IOException e) {
                    Log.w(TAG, "fund nav " + code + " failed: " + e.getMessage());
                }
            }
        } else {
            try {
                fundData = dataSource.fundEstimates(fundCodes);
            } catch (IOException e) {
                Log.w(TAG, "fund estimates failed: " + e.getMessage());
            }
            if (fundData.isEmpty() && !fundCodes.isEmpty()) {
                Log.i(TAG, "no intraday fund estimate, skip fund rules this round");
            }
        }

        EvalResult result = RuleEvaluator.evaluate(
                rules, indexQuotes, fundData, MarketClock.date());
        Log.i(TAG, "cycle quotes idx=" + indexQuotes.size() + "/" + indexCodes.size()
                + " fund=" + fundData.size() + "/" + fundCodes.size()
                + " events=" + result.events.size()
                + " stateUpdates=" + result.stateUpdates.size());

        String isoTime = MarketClock.isoTime();
        for (EvalResult.StateUpdate update : result.stateUpdates) {
            repository.updateLastState(update.ruleId, update.state, isoTime);
        }
        for (Long ruleId : result.disableIds) {
            repository.setEnabled(ruleId, 0);
        }
        for (AlertEvent event : result.events) {
            Log.i(TAG, "alert hit " + event.eventId + " " + event.body);
            NotificationHelper.show(
                    this, event.eventId, event.title, event.body, event.fundCode);
        }
        return result.nearThreshold;
    }

    // ------------------------------------------------------------------
    // 状态监听（事件驱动，零额外开销）

    private void registerStateReceiver() {
        stateReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent.getAction();
                PowerManager powerManager =
                        (PowerManager) getSystemService(Context.POWER_SERVICE);
                policy.markScreenState(powerManager.isInteractive());

                if (Intent.ACTION_SCREEN_ON.equals(action)
                        || Intent.ACTION_USER_PRESENT.equals(action)) {
                    // 亮屏/解锁：立即补查一次，再恢复正常节奏
                    if (MODE_WINDOW.equals(mode)) {
                        worker.removeCallbacksAndMessages(null);
                        worker.post(XltcMonitorService.this::poll);
                    }
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        filter.addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED);
        filter.addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED);
        filter.addAction(Intent.ACTION_AIRPLANE_MODE_CHANGED);
        registerReceiver(stateReceiver, filter);
    }

    private void registerNetworkCallback() {
        ConnectivityManager connectivityManager =
                (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(android.net.Network network) {
                policy.setNetworkUp(true);
                if (MODE_WINDOW.equals(mode)) {
                    worker.removeCallbacksAndMessages(null);
                    worker.post(XltcMonitorService.this::poll);
                }
            }

            @Override
            public void onLost(android.net.Network network) {
                policy.setNetworkUp(false);
            }
        };
        NetworkRequest request = new NetworkRequest.Builder().build();
        connectivityManager.registerNetworkCallback(request, networkCallback);
    }

    // ------------------------------------------------------------------
    // 前台通知与生命周期

    private void ensureStatusChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(STATUS_CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                STATUS_CHANNEL_ID, STATUS_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_MIN);
        channel.setDescription("盯盘服务运行状态，静音常驻");
        channel.setShowBadge(false);
        channel.enableVibration(false);
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
    }

    private void startForegroundCompat() {
        Notification notification = new NotificationCompat.Builder(this, STATUS_CHANNEL_ID)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle("小财通盯盘运行中")
                .setContentText("交易时段自动盯盘，命中规则才会提醒")
                .setOngoing(true)
                .setAutoCancel(false)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(Notification.CATEGORY_SERVICE)
                .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // specialUse：无 dataSync 的每日时长上限，适合本地盯盘这类正当的长时运行场景
            startForeground(FOREGROUND_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(FOREGROUND_ID, notification);
        }
    }

    private long millisUntil(int hour, int minute) {
        Calendar target = MarketClock.now();
        target.set(Calendar.HOUR_OF_DAY, hour);
        target.set(Calendar.MINUTE, minute);
        target.set(Calendar.SECOND, 0);
        target.set(Calendar.MILLISECOND, 0);
        long delta = target.getTimeInMillis() - System.currentTimeMillis();
        return delta > 0 ? delta : 0L;
    }

    /**
     * @param endOfDay true 表示收盘停止，注册下一工作日闹钟
     */
    private void shutdown(boolean endOfDay) {
        MonitorScheduler.cancelHeartbeat(this);
        if (endOfDay) {
            MonitorScheduler.scheduleDaily(this);
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 划掉后台后用心跳闹钟在 15 分钟内拉起（仅交易时段有效）
        MonitorScheduler.scheduleHeartbeat(this);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        worker.removeCallbacksAndMessages(null);
        try {
            unregisterReceiver(stateReceiver);
        } catch (IllegalArgumentException e) {
            // 未注册时忽略
        }
        ConnectivityManager connectivityManager =
                (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        try {
            connectivityManager.unregisterNetworkCallback(networkCallback);
        } catch (IllegalArgumentException e) {
            // 未注册时忽略
        }
        workerThread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
