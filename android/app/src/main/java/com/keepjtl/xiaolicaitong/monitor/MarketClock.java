package com.keepjtl.xiaolicaitong.monitor;

import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * A 股交易日的时间基准固定为东八区。
 * 手机时区可能是 GMT、或其他地区，若跟着系统时区判断"是否盘中"，
 * 时区不对时会整天不检查（已在模拟器 GMT 时区下复现），所以这里统一锁死 Asia/Shanghai。
 */
public final class MarketClock {

    public static final TimeZone ZONE = TimeZone.getTimeZone("Asia/Shanghai");
    public static final Locale LOCALE = Locale.US;

    private MarketClock() {
    }

    public static Calendar now() {
        return Calendar.getInstance(ZONE);
    }

    public static Date date() {
        return new Date();
    }

    /** yyyyMMdd 形式的当日 ID，用于通知去重 */
    public static String dayId() {
        java.text.SimpleDateFormat format =
                new java.text.SimpleDateFormat("yyyyMMdd", LOCALE);
        format.setTimeZone(ZONE);
        return format.format(date());
    }

    /** yyyy-MM-dd 形式的当日日期，用于规则有效期比较 */
    public static String todayIso() {
        java.text.SimpleDateFormat format =
                new java.text.SimpleDateFormat("yyyy-MM-dd", LOCALE);
        format.setTimeZone(ZONE);
        return format.format(date());
    }

    /** yyyy-MM-ddTHH:mm:ss 本地时间串，写入 last_triggered_at */
    public static String isoTime() {
        java.text.SimpleDateFormat format =
                new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", LOCALE);
        format.setTimeZone(ZONE);
        return format.format(date());
    }
}
