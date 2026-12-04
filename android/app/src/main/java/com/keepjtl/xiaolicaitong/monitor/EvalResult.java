package com.keepjtl.xiaolicaitong.monitor;

import java.util.ArrayList;
import java.util.List;

/** 一轮规则评估的产出：通知、状态回写、需停用的 once 规则、临近阈值标记。 */
public class EvalResult {

    public static final class StateUpdate {
        public final long ruleId;
        public final boolean state;

        StateUpdate(long ruleId, boolean state) {
            this.ruleId = ruleId;
            this.state = state;
        }
    }

    public final List<AlertEvent> events = new ArrayList<>();
    public final List<StateUpdate> stateUpdates = new ArrayList<>();
    public final List<Long> disableIds = new ArrayList<>();
    public boolean nearThreshold = false;
}
