package com.keepjtl.xiaolicaitong.monitor;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 纯规则评估：阈值比较、进入/离开状态判定、事件 ID 与通知文案。
 * 不做任何 IO，便于与 Web 端口径对齐。
 */
public final class RuleEvaluator {

    private static final String TITLE = "小财通 · 盯盘提醒";
    private static final double PCT_NEAR_BAND = 0.3;

    private RuleEvaluator() {
    }

    public static EvalResult evaluate(
            List<RuleInfo> rules,
            Map<String, MarketDataSource.Quote> indexQuotes,
            Map<String, MarketDataSource.FundData> fundData,
            Date now) {

        SimpleDateFormat dayIdFormat =
                new SimpleDateFormat("yyyyMMdd", Locale.US);
        dayIdFormat.setTimeZone(MarketClock.ZONE);
        SimpleDateFormat isoFormat =
                new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        isoFormat.setTimeZone(MarketClock.ZONE);
        String dayId = dayIdFormat.format(now);
        String todayIso = isoFormat.format(now);

        EvalResult result = new EvalResult();

        for (RuleInfo rule : rules) {
            if (rule.validUntil != null && rule.validUntil.compareTo(todayIso) < 0) {
                continue;
            }

            Double actual = null;
            if ("index".equals(rule.objType)) {
                MarketDataSource.Quote quote = indexQuotes.get(rule.objCode);
                if (quote != null) {
                    actual = "pct".equals(rule.condType) ? quote.pct : quote.price;
                }
            } else {
                MarketDataSource.FundData fund = fundData.get(rule.objCode);
                if (fund != null) {
                    actual = "pct".equals(rule.condType) ? fund.pct : fund.nav;
                }
            }

            if (actual == null) {
                continue;
            }

            boolean hit = "up".equals(rule.direction)
                    ? actual >= rule.condValue
                    : actual <= rule.condValue;

            double distance = Math.abs(actual - rule.condValue);
            double nearBand = "pct".equals(rule.condType)
                    ? PCT_NEAR_BAND
                    : Math.max(0.0001, rule.condValue * 0.005);
            if (distance <= nearBand) {
                result.nearThreshold = true;
            }

            if (hit != rule.lastState) {
                result.stateUpdates.add(new EvalResult.StateUpdate(rule.id, hit));
            }

            if (hit && !rule.lastState) {
                String eventId = "rule_" + rule.id + "_" + dayId;
                String display = formatActual(rule, actual);
                String body = rule.objName
                        + ("fund".equals(rule.objType) ? "（基金）" : "（指数）")
                        + "：" + ruleText(rule) + "，当前 " + display;
                String fundCode = "fund".equals(rule.objType) ? rule.objCode : null;
                result.events.add(new AlertEvent(
                        rule.id, eventId, TITLE, body, fundCode));
                if ("once".equals(rule.validType)) {
                    result.disableIds.add(rule.id);
                }
            }
        }

        return result;
    }

    private static String ruleText(RuleInfo rule) {
        String cond = "pct".equals(rule.condType) ? "日涨跌幅" : "价格/净值";
        String direction = "up".equals(rule.direction) ? "达到或高于" : "达到或低于";
        String value = "pct".equals(rule.condType)
                ? rule.condValue + "%"
                : "¥" + rule.condValue;
        return cond + " " + direction + " " + value;
    }

    private static String formatActual(RuleInfo rule, double actual) {
        if ("pct".equals(rule.condType)) {
            return (actual > 0 ? "+" : "")
                    + String.format(Locale.US, "%.2f%%", actual);
        }
        if ("fund".equals(rule.objType)) {
            return "¥" + String.format(Locale.US, "%.4f", actual);
        }
        return "¥" + String.format(Locale.US, "%.2f", actual);
    }
}
