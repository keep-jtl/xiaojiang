// 基金分类榜单数据层：天天基金 rankhandler，按大类 + 周期排序，返回多周期涨幅。
// CapacitorHttp 走原生网络并带 Referer，国内直连、无需代理。
import { CapacitorHttp } from '@capacitor/core';

const RANK_URL = 'https://fund.eastmoney.com/data/rankhandler.aspx';

// 大类（与用户能看懂的分类对齐）
export const RANK_TYPES = [
  { key: 'gp', label: '股票型' },
  { key: 'hh', label: '混合型' },
  { key: 'zq', label: '债券型' },
  { key: 'zs', label: '指数型' },
  { key: 'qdii', label: 'QDII' },
  { key: 'fof', label: 'FOF' }
];

// 周期：sc 为接口排序参数，idx 为 datas 字符串中该周期涨幅的位置
export const RANK_PERIODS = [
  { key: 'week', label: '近1周', sc: 'zzf', idx: 7 },
  { key: 'month', label: '近1月', sc: '1yzf', idx: 8 },
  { key: 'quarter', label: '近3月', sc: '3yzf', idx: 9 },
  { key: 'half', label: '近6月', sc: '6yzf', idx: 10 },
  { key: 'year', label: '近1年', sc: '1nzf', idx: 11 },
  { key: 'ytd', label: '今年来', sc: 'jnzf', idx: 14 },
  { key: 'since', label: '成立来', sc: 'lnzf', idx: 15 }
];

function pct(value) {
  if (value === '' || value == null || value === '--') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function iso(d) {
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function parseRow(line) {
  const f = line.split(',');
  return {
    code: f[0],
    name: f[1],
    nav_date: f[3] || '',
    nav: pct(f[4]),
    acc_nav: pct(f[5]),
    day_pct: pct(f[6]),
    week_pct: pct(f[7]),
    month_pct: pct(f[8]),
    quarter_pct: pct(f[9]),
    half_pct: pct(f[10]),
    year_pct: pct(f[11]),
    ytd_pct: pct(f[14]),
    since_pct: pct(f[15]),
    since_date: f[16] || ''
  };
}

/**
 * 拉取一页分类榜单。
 * @param {object} opt { type, period, order, page, size }
 * @returns {Promise<{rows: object[], total: number, pages: number}>}
 */
export async function fetchRank(opt) {
  const type = RANK_TYPES.some((t) => t.key === opt.type) ? opt.type : 'gp';
  const period = RANK_PERIODS.find((p) => p.key === opt.period) || RANK_PERIODS[1];
  const order = opt.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(opt.page) || 1);
  const size = Math.min(50, Math.max(10, Number(opt.size) || 20));

  const today = new Date();
  const start = new Date();
  start.setFullYear(today.getFullYear() - 3);

  const url = RANK_URL +
    '?op=ph&dt=kf&ft=' + type +
    '&rs=&gs=0&sc=' + period.sc + '&st=' + order +
    '&sd=' + iso(start) + '&ed=' + iso(today) +
    '&qdii=&tabSubtype=,,,,,&pi=' + page + '&pn=' + size + '&dx=1';

  const res = await CapacitorHttp.get({
    url,
    responseType: 'text',
    headers: {
      'Referer': 'https://fund.eastmoney.com/data/fundranking.html',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36'
    }
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('榜单接口返回 HTTP ' + res.status);
  }
  const text = String(res.data || '');

  const dataMatch = text.match(/datas:\[(.*?)\],allRecords/);
  const totalMatch = text.match(/allRecords:(\d+)/);
  const pagesMatch = text.match(/allPages:(\d+)/);

  const rows = [];
  if (dataMatch) {
    const lineMatches = dataMatch[1].match(/"(.*?)"/g) || [];
    for (const raw of lineMatches) {
      const line = raw.slice(1, -1);
      if (line) rows.push(parseRow(line));
    }
  }

  return {
    rows,
    total: totalMatch ? Number(totalMatch[1]) : rows.length,
    pages: pagesMatch ? Number(pagesMatch[1]) : 0
  };
}
