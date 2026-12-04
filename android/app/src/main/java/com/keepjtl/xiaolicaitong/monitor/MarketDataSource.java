package com.keepjtl.xiaolicaitong.monitor;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 行情数据访问层：腾讯指数（批量）、天天基金盘中估值、晚间正式净值。
 * 全部为 App 已在用的公开源，国内直连；连接复用、超时收紧、失败由调用方跳过。
 */
public class MarketDataSource {

    public static final class Quote {
        public final double price;
        public final Double pct;

        Quote(double price, Double pct) {
            this.price = price;
            this.pct = pct;
        }
    }

    public static final class FundData {
        public final Double nav;
        public final Double pct;
        public final String date;

        FundData(Double nav, Double pct, String date) {
            this.nav = nav;
            this.pct = pct;
            this.date = date;
        }
    }

    private static final String USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
                    + "Chrome/120 Mobile Safari/537.36";
    private static final int CONNECT_TIMEOUT_MS = 5_000;
    private static final int READ_TIMEOUT_MS = 8_000;

    private static final Pattern QQ_LINE =
            Pattern.compile("v_([^=]+)=\"(.*)\";?");
    private static final Pattern JSON_OBJECT =
            Pattern.compile("\\{.*\\}");

    private static Double parseDouble(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        try {
            return Double.parseDouble(trimmed);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private String httpGet(String urlString, String referer) throws IOException {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlString);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestProperty("User-Agent", USER_AGENT);
            if (referer != null) {
                connection.setRequestProperty("Referer", referer);
            }
            connection.setInstanceFollowRedirects(true);

            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("HTTP " + code);
            }
            StringBuilder builder = new StringBuilder();
            try (InputStream input = connection.getInputStream();
                 BufferedReader reader = new BufferedReader(
                         new InputStreamReader(input, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    builder.append(line).append('\n');
                }
            }
            return builder.toString();
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    /** 批量拉取指数行情，key 为腾讯代码（sh000300 等），只解析 ASCII 数字字段 */
    public Map<String, Quote> indexQuotes(Set<String> codes) throws IOException {
        Map<String, Quote> result = new HashMap<>();
        if (codes == null || codes.isEmpty()) {
            return result;
        }
        String joined = android.text.TextUtils.join(",", codes);
        String body = httpGet("https://qt.gtimg.cn/q=" + joined,
                "https://finance.qq.com/");

        for (String line : body.split("\n")) {
            Matcher matcher = QQ_LINE.matcher(line);
            if (!matcher.find()) {
                continue;
            }
            String[] parts = matcher.group(2).split("~");
            if (parts.length < 33) {
                continue;
            }
            Double price = parseDouble(parts[3]);
            if (price == null) {
                continue;
            }
            Double pct = parseDouble(parts[32]);
            if (pct == null) {
                Double previous = parseDouble(parts[4]);
                if (previous != null && previous > 0) {
                    pct = (price - previous) / previous * 100.0;
                }
            }
            result.put(matcher.group(1), new Quote(price, pct));
        }
        return result;
    }

    /**
     * 基金盘中估值（一次批量拿全部规则涉及的基金）。
     * 天天基金的 fundgz JSONP 接口已 404 下线，改用移动端 FundMNFInfo 接口；
     * 该接口的 GSZ/GSZZL 在无盘中估值时为 null —— 此时直接跳过，
     * 绝不拿昨日净值冒充今日，避免误触发。
     */
    public Map<String, FundData> fundEstimates(Set<String> codes) throws IOException {
        Map<String, FundData> result = new HashMap<>();
        if (codes == null || codes.isEmpty()) {
            return result;
        }
        String joined = android.text.TextUtils.join(",", codes);
        String url = "https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo"
                + "?pageIndex=1&pageSize=50&plat=Android&appType=ttjj"
                + "&product=EFund&Version=1&deviceid=xltc&Fcodes=" + joined;
        String body = httpGet(url, null);
        try {
            JSONArray datas = new JSONObject(body).optJSONArray("Datas");
            if (datas == null) {
                return result;
            }
            for (int i = 0; i < datas.length(); i++) {
                JSONObject item = datas.optJSONObject(i);
                if (item == null) {
                    continue;
                }
                String code = item.optString("FCODE", "");
                Double gsz = parseDouble(item.optString("GSZ", ""));
                Double gszzl = parseDouble(item.optString("GSZZL", ""));
                if (code.isEmpty() || gsz == null || gszzl == null) {
                    continue;
                }
                result.put(code, new FundData(gsz, gszzl, item.optString("GZTIME", "")));
            }
        } catch (org.json.JSONException e) {
            throw new IOException("基金估值格式异常", e);
        }
        return result;
    }

    /** 晚间正式净值 */
    public FundData officialNav(String fundCode) throws IOException {
        String url = "https://api.fund.eastmoney.com/f10/lsjz?fundCode="
                + fundCode + "&pageIndex=1&pageSize=2";
        String body = httpGet(url, "https://fundf10.eastmoney.com/");
        try {
            JSONObject json = new JSONObject(body);
            JSONObject first = json.getJSONObject("Data")
                    .getJSONArray("LSJZList")
                    .getJSONObject(0);
            return new FundData(
                    parseDouble(first.optString("DWJZ", "")),
                    parseDouble(first.optString("JZZZL", "")),
                    first.optString("FSRQ", ""));
        } catch (org.json.JSONException e) {
            throw new IOException("净值数据格式异常", e);
        }
    }
}
