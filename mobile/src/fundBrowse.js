// 浏览基金数据层：批量拉取基金的盘中估值与最新净值。
// CapacitorHttp 走原生网络，绕过 WebView CORS；与原生 monitor、fundApi 同一公开接口口径。
import { CapacitorHttp } from '@capacitor/core';

const BROWSE_URL = 'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
  'Accept': 'application/json,text/javascript,*/*'
};

function numOrNull(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 一次请求返回多只基金的行情。
 * @param {string[]} codes 基金代码列表
 * @returns {Promise<Map<string, object>>} code -> 行情对象
 */
export async function fetchBrowseQuotes(codes) {
  const uniq = [...new Set((codes || []).map(String))].filter(Boolean);
  if (!uniq.length) return new Map();

  const url = BROWSE_URL +
    '?pageIndex=1&pageSize=' + uniq.length +
    '&plat=Android&appType=ttjj&product=EFund&Version=1&deviceid=xltc' +
    '&Fcodes=' + encodeURIComponent(uniq.join(','));

  const res = await CapacitorHttp.get({ url, headers: HEADERS, responseType: 'json' });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('数据源返回 HTTP ' + res.status);
  }
  let data = res.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (_) {
      throw new Error('行情数据格式异常');
    }
  }

  const map = new Map();
  const rows = (data && data.Datas) || [];
  for (const r of rows) {
    map.set(String(r.FCODE), {
      code: String(r.FCODE),
      name: r.SHORTNAME || '',
      nav_date: r.PDATE || '',
      nav: numOrNull(r.NAV),
      acc_nav: numOrNull(r.ACCNAV),
      nav_pct: numOrNull(r.NAVCHGRT),
      gsz: numOrNull(r.GSZ),
      gsz_pct: numOrNull(r.GSZZL),
      gz_time: r.GZTIME || ''
    });
  }
  return map;
}
