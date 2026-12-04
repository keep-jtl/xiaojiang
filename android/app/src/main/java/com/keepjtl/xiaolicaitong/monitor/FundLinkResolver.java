package com.keepjtl.xiaolicaitong.monitor;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Log;

import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 市场事件与本机基金的关联解析（只读）。
 * 数据源：holdings（持仓中）+ fund_favorites（自选），按代码去重。
 * 匹配方式：6 位代码精确包含；或去掉基金公司前缀与通用后缀后的核心关键词包含。
 * 无关联时不标注，避免每条新闻都硬挂基金。
 */
public final class FundLinkResolver {

    public static final class FundRef {
        public final String code;
        public final String name;
        public final List<String> keywords;

        FundRef(String code, String name, List<String> keywords) {
            this.code = code;
            this.name = name;
            this.keywords = keywords;
        }
    }

    private static final String TAG = "XltcFundLink";

    /** 基金公司前缀，匹配时按数组顺序遍历（长名写在前面）。 */
    private static final String[] COMPANIES = {
            "华泰柏瑞", "光大保德信", "上投摩根", "交银施罗德", "工银瑞信", "前海开源",
            "国投瑞银", "信达澳亚", "浦银安盛", "景顺长城", "兴证全球", "农银汇理",
            "民生加银", "创金合信", "路博迈", "贝莱德", "易方达", "嘉实", "华夏",
            "南方", "广发", "博时", "招商", "富国", "汇添富", "建信", "国泰",
            "鹏华", "中欧", "平安", "大成", "永赢", "天弘", "华安", "长城",
            "万家", "摩根", "安联", "德明信", "霸菱", "安盛", "银华", "工银",
            "交银", "中银", "诺安", "华商", "长盛", "融通", "银河", "宝盈",
            "泰信", "东吴", "泰康", "睿远", "蜂巢", "恒越", "达诚", "英大",
            "中加", "信澳", "财通", "东方"
    };

    /** 通用后缀，循环剥除。 */
    private static final String[] TAILS = {
            "证券投资基金", "灵活配置", "量化选股", "投资基金", "发起式", "增强型",
            "指数型", "混合型", "指数", "联接", "基金", "混合", "股票", "债券",
            "主题", "量化", "增强", "型"
    };

    private FundLinkResolver() {
    }

    public static List<FundRef> loadFunds(Context context) {
        List<FundRef> out = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        File dbFile = context.getDatabasePath("xiaolicaitongSQLite.db");
        if (dbFile == null || !dbFile.exists()) {
            return out;
        }
        SQLiteDatabase db = null;
        try {
            db = SQLiteDatabase.openDatabase(dbFile.getPath(), null,
                    SQLiteDatabase.OPEN_READONLY);
            collect(db, "SELECT fund_code, name FROM holdings WHERE status='holding'",
                    seen, out);
            collect(db, "SELECT fund_code, name FROM fund_favorites", seen, out);
        } catch (Exception e) {
            Log.w(TAG, "load funds failed: " + e.getMessage());
        } finally {
            if (db != null) {
                try {
                    db.close();
                } catch (Exception ignore) {
                    // 关闭失败不影响主流程
                }
            }
        }
        return out;
    }

    private static void collect(SQLiteDatabase db, String sql, Set<String> seen,
                                List<FundRef> out) {
        Cursor c = null;
        try {
            c = db.rawQuery(sql, null);
            while (c.moveToNext()) {
                String code = c.getString(0);
                String name = c.getString(1);
                if (code == null || seen.contains(code)) {
                    continue;
                }
                seen.add(code);
                out.add(new FundRef(code, name == null ? "" : name,
                        buildKeywords(name)));
            }
        } finally {
            if (c != null) {
                c.close();
            }
        }
    }

    public static List<FundRef> match(String text, List<FundRef> funds) {
        List<FundRef> hits = new ArrayList<>();
        if (text == null || text.isEmpty() || funds == null || funds.isEmpty()) {
            return hits;
        }
        String t = text.toLowerCase(Locale.US);
        for (FundRef f : funds) {
            if (t.contains(f.code.toLowerCase(Locale.US))) {
                hits.add(f);
                continue;
            }
            for (String k : f.keywords) {
                if (!k.isEmpty() && t.contains(k)) {
                    hits.add(f);
                    break;
                }
            }
        }
        return hits;
    }

    public static String labelLine(List<FundRef> hits) {
        StringBuilder sb = new StringBuilder("关联基金：");
        for (int i = 0; i < hits.size(); i++) {
            if (i > 0) {
                sb.append("、");
            }
            FundRef f = hits.get(i);
            sb.append(f.name).append("（").append(f.code).append("）");
        }
        return sb.toString();
    }

    static List<String> buildKeywords(String rawName) {
        Set<String> keys = new LinkedHashSet<>();
        if (rawName == null) {
            return new ArrayList<>(keys);
        }

        String t = rawName;
        // 去掉括号内容（QDII、份额说明等）
        t = t.replaceAll("（[^（）]*）", "").replaceAll("\\([^()]*\\)", "");
        // 去掉 ETF/LOF 标记
        t = t.replaceAll("(?i)ETF|LOF", "");
        // 去掉末尾份额字母 A–E
        t = t.replaceAll("(?i)[A-E]$", "");
        // 循环剥除通用后缀
        boolean changed = true;
        while (changed) {
            changed = false;
            for (String g : TAILS) {
                if (t.endsWith(g)) {
                    t = t.substring(0, t.length() - g.length());
                    changed = true;
                }
            }
        }
        // 剥除公司前缀
        for (String c : COMPANIES) {
            if (t.startsWith(c)) {
                t = t.substring(c.length());
                break;
            }
        }
        t = t.trim();
        if (isCoreUsable(t)) {
            keys.add(t.toLowerCase(Locale.US));
        }
        // 「海外数字经济」这类，再补一个去掉「海外」的短词，提高命中率
        if (t.startsWith("海外") && t.length() > 4) {
            String tail = t.substring(2);
            if (isCoreUsable(tail)) {
                keys.add(tail.toLowerCase(Locale.US));
            }
        }
        return new ArrayList<>(keys);
    }

    private static boolean isCoreUsable(String t) {
        if (t == null || t.isEmpty()) {
            return false;
        }
        boolean hasHan = false;
        for (int i = 0; i < t.length(); i++) {
            if (Character.UnicodeScript.of(t.charAt(i)) == Character.UnicodeScript.HAN) {
                hasHan = true;
                break;
            }
        }
        // 含中文的核心词至少 3 个字，纯拉丁/数字至少 4 个字符，避免「成长」「精选」误伤
        return hasHan ? t.length() >= 3 : t.length() >= 4;
    }
}
