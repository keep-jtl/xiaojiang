package com.keepjtl.xiaolicaitong.monitor;

import java.util.Arrays;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Set;

/**
 * A 股交易日历（纯常量表，零联网、零依赖）。
 *
 * 数据来源：上交所《关于上海证券交易所 2026 年部分节假日休市安排的通知》
 * （上证公告〔2025〕45 号，2025-12-22 发布），沪深北三所口径一致。
 *
 * 用法：盯盘前台服务启动前先判一次，节假日直接不启动，避免 9:25–15:05 空转。
 * 局限：只内置 2026 年；2027 年官方安排未公布前，按「工作日 = 交易日」退化处理，
 * 不在代码里猜节假日（宁可多跑一天，也不漏掉开市日）。
 */
public final class TradingCalendar {

    /** 2026 年休市日（周末本就不开市，这里只列工作日里的休市） */
    private static final Set<String> HOLIDAYS_2026 = new HashSet<>(Arrays.asList(
            // 元旦：1/1–1/3
            "2026-01-01", "2026-01-02", "2026-01-03",
            // 春节：2/15–2/23
            "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19",
            "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
            // 清明：4/4–4/6
            "2026-04-04", "2026-04-05", "2026-04-06",
            // 劳动节：5/1–5/5
            "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",
            // 端午：6/19–6/21
            "2026-06-19", "2026-06-20", "2026-06-21",
            // 中秋：9/25–9/27
            "2026-09-25", "2026-09-26", "2026-09-27",
            // 国庆：10/1–10/7
            "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05",
            "2026-10-06", "2026-10-07"
    ));

    private TradingCalendar() {
    }

    public static boolean isTradingDay(Calendar day) {
        if (day == null) {
            return true;
        }
        int dow = day.get(Calendar.DAY_OF_WEEK);
        if (dow == Calendar.SATURDAY || dow == Calendar.SUNDAY) {
            return false;
        }
        return !HOLIDAYS_2026.contains(key(day));
    }

    public static boolean isTradingDayToday() {
        return isTradingDay(Calendar.getInstance());
    }

    private static String key(Calendar day) {
        int y = day.get(Calendar.YEAR);
        int m = day.get(Calendar.MONTH) + 1;
        int d = day.get(Calendar.DAY_OF_MONTH);
        return String.format(java.util.Locale.US, "%04d-%02d-%02d", y, m, d);
    }
}
