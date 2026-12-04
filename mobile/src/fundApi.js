// Android 直接访问公开基金接口；CapacitorHttp 使用原生网络，绕过 WebView CORS。
import { CapacitorHttp } from '@capacitor/core';
import { getMeta, setMeta } from './db.js';
import { parseScaled } from './money.js';

const FUND_LIST_URL = 'https://fund.eastmoney.com/js/fundcode_search.js';
const NAV_URL = 'https://api.fund.eastmoney.com/f10/lsjz';
const FUND_LIST_KEY = 'fund_list_json';
const FUND_LIST_AT = 'fund_list_at';
const LIST_TTL = 24 * 60 * 60 * 1000;

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
  'Accept': 'application/json,text/javascript,*/*'
};

async function httpGet(url, responseType = 'text', extraHeaders = {}) {
  const res = await CapacitorHttp.get({
    url,
    headers: { ...HEADERS, ...extraHeaders },
    responseType
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('数据源返回 HTTP ' + res.status);
  }
  return res.data;
}

async function loadFundListFromNetwork() {
  const text = await httpGet(FUND_LIST_URL, 'text', { Referer: 'https://fund.eastmoney.com/' });
  const body = String(text).replace(/^﻿/, '').trim()
    .replace(/^var\s+r\s*=\s*/, '').replace(/;\s*$/, '');
  const rows = JSON.parse(body);
  return rows.map((r) => ({
    code: String(r[0]),
    name: String(r[2]),
    fund_type: String(r[3] || '')
  }));
}

export async function getFundList() {
  const cached = await getMeta(FUND_LIST_KEY);
  const at = Number(await getMeta(FUND_LIST_AT) || 0);
  if (cached && Date.now() - at < LIST_TTL) {
    try { return JSON.parse(cached); } catch (_) { /* 重新下载 */ }
  }
  try {
    const list = await loadFundListFromNetwork();
    await setMeta(FUND_LIST_KEY, JSON.stringify(list));
    await setMeta(FUND_LIST_AT, String(Date.now()));
    return list;
  } catch (err) {
    if (cached) {
      try { return JSON.parse(cached); } catch (_) { /* ignore */ }
    }
    throw err;
  }
}

export { searchFunds } from './fundSearch.js';export async function fetchLatestNav(code) {
  const url = NAV_URL + '?fundCode=' + encodeURIComponent(code) +
    '&pageIndex=1&pageSize=2';
  let data = await httpGet(url, 'json', { Referer: 'https://fundf10.eastmoney.com/' });
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { throw new Error('净值数据格式异常'); }
  }
  const list = data && data.Data && data.Data.LSJZList;
  if (!Array.isArray(list) || !list.length) throw new Error('数据源暂未返回该基金净值');
  const latest = list[0];
  const prev = list[1] || null;
  const navScaled = parseScaled(latest.DWJZ, 4);
  if (!Number.isFinite(navScaled)) throw new Error('净值数值异常');
  const prevNavScaled = prev ? parseScaled(prev.DWJZ, 4) : null;
  const dailyPctScaled = latest.JZZZL == null || latest.JZZZL === ''
    ? null : parseScaled(latest.JZZZL, 4);
  return {
    nav_date: String(latest.FSRQ || '').slice(0, 10),
    nav_scaled: navScaled,
    prev_nav_scaled: Number.isFinite(prevNavScaled) ? prevNavScaled : null,
    daily_pct_scaled: Number.isFinite(dailyPctScaled) ? dailyPctScaled : null
  };
}

/**
 * 取「加入自选当天」的净值基线（老数据回填用）。
 * lsjz 按日期倒序返回；优先取加入日当天或之前最近一条（加入时实际能看到的净值），
 * 没有则取窗口内最早一条，保证基线总能落下来。
 */
export async function fetchBaselineNav(code, addDate) {
  const add = String(addDate || '').slice(0, 10);
  const start = shiftDate(add, -12);
  const end = shiftDate(add, 4);
  const url = NAV_URL + '?fundCode=' + encodeURIComponent(code) +
    '&pageIndex=1&pageSize=20&startDate=' + encodeURIComponent(start) +
    '&endDate=' + encodeURIComponent(end);
  let data = await httpGet(url, 'json', { Referer: 'https://fundf10.eastmoney.com/' });
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { throw new Error('净值数据格式异常'); }
  }
  const list = data && data.Data && data.Data.LSJZList;
  if (!Array.isArray(list) || !list.length) throw new Error('历史净值暂不可用');
  let pick = null;
  for (const row of list) {
    const d = String(row.FSRQ || '').slice(0, 10);
    if (d <= add && (pick == null || d > pick.FSRQ.slice(0, 10))) pick = row;
  }
  if (pick == null) pick = list[list.length - 1];
  const navScaled = parseScaled(pick.DWJZ, 4);
  if (!Number.isFinite(navScaled)) throw new Error('基线净值数值异常');
  return { nav_scaled: navScaled, nav_date: String(pick.FSRQ || '').slice(0, 10) };
}

function shiftDate(dateStr, deltaDays) {
  const d = new Date(dateStr + 'T00:00:00');
  if (Number.isNaN(d.getTime())) throw new Error('日期范围格式异常');
  d.setDate(d.getDate() + deltaDays);
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/**
 * 拉取某基金一段日期内的历史单位净值（定投补算用）。
 * 天天基金 lsjz 按日期倒序分页返回；这里翻页取全区间，再按日期正序（旧→新）返回。
 * @param {string} code 基金代码
 * @param {string} startDate YYYY-MM-DD
 * @param {string} endDate YYYY-MM-DD
 * @returns {Promise<Array<{nav_date:string, nav_scaled:number}>>}
 */
export async function fetchNavRange(code, startDate, endDate) {
  const pageSize = 100;
  const maxPages = 10; // 安全上限：最多 1000 个交易日，足够覆盖任何补算区间
  let pageIndex = 1;
  const out = [];
  while (pageIndex <= maxPages) {
    const url = NAV_URL + '?fundCode=' + encodeURIComponent(code) +
      '&pageIndex=' + pageIndex + '&pageSize=' + pageSize +
      '&startDate=' + encodeURIComponent(startDate) +
      '&endDate=' + encodeURIComponent(endDate);
    let data = await httpGet(url, 'json', { Referer: 'https://fundf10.eastmoney.com/' });
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (_) { throw new Error('净值数据格式异常'); }
    }
    const list = data && data.Data && data.Data.LSJZList;
    if (!Array.isArray(list) || !list.length) break;
    for (const row of list) {
      const navScaled = parseScaled(row.DWJZ, 4);
      if (Number.isFinite(navScaled)) {
        out.push({ nav_date: String(row.FSRQ || '').slice(0, 10), nav_scaled: navScaled });
      }
    }
    const totalCount = Number((data.Data && data.Data.TotalCount) || 0);
    if (list.length < pageSize || (totalCount && out.length >= totalCount)) break;
    pageIndex += 1;
  }
  // 接口倒序，统一翻成日期正序
  out.sort((a, b) => (a.nav_date < b.nav_date ? -1 : a.nav_date > b.nav_date ? 1 : 0));
  return out;
}
