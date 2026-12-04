package com.keepjtl.xiaolicaitong.monitor;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * 直读 @capacitor-community/sqlite 的数据库文件（databases/xiaolicaitongSQLite.db），
 * 不新增同步通道；每轮短暂打开、用完即关，避免长期持锁。
 */
public class RuleRepository {

    private static final String DB_NAME = "xiaolicaitongSQLite.db";
    private static final String TABLE = "alert_rules";

    private final Context appContext;
    private final File dbFile;

    public RuleRepository(Context context) {
        appContext = context.getApplicationContext();
        dbFile = appContext.getDatabasePath(DB_NAME);
    }

    public List<RuleInfo> loadEnabledRules() {
        List<RuleInfo> rules = new ArrayList<>();
        if (dbFile == null || !dbFile.exists()) {
            return rules;
        }
        SQLiteDatabase db = SQLiteDatabase.openDatabase(
                dbFile.getAbsolutePath(), null, SQLiteDatabase.OPEN_READWRITE);
        try {
            String[] columns = {
                    "id", "obj_type", "obj_code", "obj_name", "cond_type",
                    "cond_value", "direction", "valid_type", "valid_until",
                    "last_state"
            };
            Cursor cursor = db.query(
                    false, TABLE, columns, "enabled=1", null,
                    null, null, "id ASC", null, null);
            try {
                while (cursor.moveToNext()) {
                    double condValue;
                    try {
                        condValue = Double.parseDouble(cursor.getString(5));
                    } catch (NumberFormatException e) {
                        continue;
                    }
                    String validUntil = cursor.getString(8);
                    if (validUntil != null && validUntil.isEmpty()) {
                        validUntil = null;
                    }
                    rules.add(new RuleInfo(
                            cursor.getLong(0),
                            cursor.getString(1),
                            cursor.getString(2),
                            cursor.getString(3),
                            cursor.getString(4),
                            condValue,
                            cursor.getString(6),
                            cursor.getString(7),
                            validUntil,
                            cursor.getInt(9) == 1));
                }
            } finally {
                cursor.close();
            }
        } finally {
            db.close();
        }
        return rules;
    }

    public void updateLastState(long ruleId, boolean state, String isoTime) {
        ContentValues values = new ContentValues();
        values.put("last_state", state ? 1 : 0);
        values.put("last_triggered_at", isoTime);
        write(values, ruleId);
    }

    public void setEnabled(long ruleId, int enabled) {
        ContentValues values = new ContentValues();
        values.put("enabled", enabled);
        write(values, ruleId);
    }

    private void write(ContentValues values, long ruleId) {
        if (dbFile == null || !dbFile.exists()) {
            return;
        }
        SQLiteDatabase db = SQLiteDatabase.openDatabase(
                dbFile.getAbsolutePath(), null, SQLiteDatabase.OPEN_READWRITE);
        try {
            db.update(TABLE, values, "id=?", new String[]{String.valueOf(ruleId)});
        } finally {
            db.close();
        }
    }
}
