package com.keepjtl.xiaolicaitong.monitor;

/**
 * alert_rules 表的只读映射。字段口径与 Web 端完全一致。
 */
public class RuleInfo {

    public final long id;
    public final String objType;       // fund / index
    public final String objCode;       // 指数：sh000300 等；基金：六位代码
    public final String objName;
    public final String condType;      // pct / line
    public final double condValue;
    public final String direction;     // up / down
    public final String validType;     // once / until_trigger / ongoing / range
    public final String validUntil;    // yyyy-MM-dd，可能为空
    public final boolean lastState;

    public RuleInfo(long id, String objType, String objCode, String objName,
                    String condType, double condValue, String direction,
                    String validType, String validUntil, boolean lastState) {
        this.id = id;
        this.objType = objType;
        this.objCode = objCode;
        this.objName = objName;
        this.condType = condType;
        this.condValue = condValue;
        this.direction = direction;
        this.validType = validType;
        this.validUntil = validUntil;
        this.lastState = lastState;
    }
}
