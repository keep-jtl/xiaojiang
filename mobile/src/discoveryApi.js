// 东方财富公开概念板块行情：一次请求批量取多个 BK 板块。
// 返回字段在该接口中按 100 倍缩放，这里统一还原成百分比/点位。
import { CapacitorHttp } from '@capacitor/core';

const BOARD_URL = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
  'Referer': 'https://quote.eastmoney.com/'
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchBoardQuotes(codes) {
  if (!codes || !codes.length) return { items: [], at: new Date().toISOString() };
  const secids = codes.map((code) => '90.' + code).join(',');
  const url = BOARD_URL + '?secids=' + encodeURIComponent(secids) +
    '&fields=f12,f14,f2,f3,f4,f8,f104,f105';
  const res = await CapacitorHttp.get({ url, headers: HEADERS, responseType: 'json' });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('板块行情源返回 HTTP ' + res.status);
  }
  let data = res.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (_) { throw new Error('板块行情格式异常'); }
  }
  const diff = data && data.data && Array.isArray(data.data.diff) ? data.data.diff : [];
  if (!diff.length) throw new Error('板块行情暂未返回数据');

  return {
    at: new Date().toISOString(),
    items: diff.map((row) => ({
      code: String(row.f12 || ''),
      name: String(row.f14 || ''),
      price: num(row.f2) == null ? null : num(row.f2) / 100,
      pct: num(row.f3) == null ? null : num(row.f3) / 100,
      turnover: num(row.f8) == null ? null : num(row.f8) / 100,
      up: num(row.f104),
      down: num(row.f105)
    })).filter((x) => x.code)
  };
}

export function formatBoardPct(pct) {
  if (pct == null || Number.isNaN(Number(pct))) return '—';
  const h = Math.round(Number(pct) * 100);
  if (h === 0) return '0.00%';
  return (h > 0 ? '+' : '-') + (Math.abs(h) / 100).toFixed(2) + '%';
}

export function formatBoardPrice(price) {
  if (price == null || Number.isNaN(Number(price))) return '—';
  return Number(price).toLocaleString('zh-CN', {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });
}
