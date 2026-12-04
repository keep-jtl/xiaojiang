package com.keepjtl.xiaolicaitong.monitor;

/** 一条待展示的盯盘通知（交给 NotificationHelper）。 */
public class AlertEvent {

    public final long ruleId;
    public final String eventId;
    public final String title;
    public final String body;
    public final String fundCode;

    public AlertEvent(long ruleId, String eventId, String title,
                      String body, String fundCode) {
        this.ruleId = ruleId;
        this.eventId = eventId;
        this.title = title;
        this.body = body;
        this.fundCode = fundCode;
    }
}
