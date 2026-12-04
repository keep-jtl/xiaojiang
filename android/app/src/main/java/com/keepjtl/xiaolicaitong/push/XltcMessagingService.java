package com.keepjtl.xiaolicaitong.push;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/**
 * FCM 原生接收层。
 * 关键点：App 被系统杀死时，Capacitor 的 JS 回调不会执行，所以展示通知必须在这里做。
 * payload 约定（全部放在 data 里，不依赖 notification 字段）：
 *   event_id / title / body / fund_code / event_type
 */
public class XltcMessagingService extends FirebaseMessagingService {

    private static final String TAG = "XltcFcm";
    public static final String PREFS = "xltc_push";
    public static final String KEY_TOKEN = "fcm_token";

    @Override
    public void onMessageReceived(RemoteMessage message) {
        String eventId = message.getData().get("event_id");
        String title = message.getData().get("title");
        String body = message.getData().get("body");
        String fundCode = message.getData().get("fund_code");

        // 兼容 notification payload 的情况（系统会自动展示，这里不重复展示）
        if (message.getNotification() != null) {
            if (title == null) {
                title = message.getNotification().getTitle();
            }
            if (body == null) {
                body = message.getNotification().getBody();
            }
        }

        if (title == null && body == null) {
            Log.w(TAG, "empty payload, event_id=" + eventId);
            return;
        }

        NotificationHelper.show(this, eventId, title, body, fundCode);
    }

    @Override
    public void onNewToken(String token) {
        Log.i(TAG, "new fcm token");
        storeToken(this, token);
    }

    public static void storeToken(Context context, String token) {
        if (token == null || token.isEmpty()) {
            return;
        }
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        sp.edit().putString(KEY_TOKEN, token).apply();
    }

    public static String readToken(Context context) {
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return sp.getString(KEY_TOKEN, "");
    }
}
