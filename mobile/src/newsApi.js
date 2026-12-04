// 手机端真实市场事件。
// 数据源分两层：国内源（华尔街见闻 JSON，无需梯子，始终拉取）+
// 海外源（美联储官方 RSS，开梯子时拉取；BLS 会拦截代理 IP，已停用）。
// 不把示例新闻写进代码；网络失败时返回错误，由页面展示已有缓存或明确提示。
import { CapacitorHttp } from '@capacitor/core';
import { translateNewsItems } from './translation.js';

const RSS_SOURCES = [
  {
    id: 'fed_rss',
    name: '美联储',
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    headers: { 'User-Agent': 'XiaoLiCaiTong/0.1 (Android personal app)' }
  }
  // BLS 的 RSS 对代理/VPN 出口 IP 一律 403，默认不接；美国数据由金十中文快讯覆盖。
];

const WALLSTREET = {
  id: 'wscn',
  name: '华尔街见闻',
  url: 'https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=20'
};

// 金十数据 7×24：同类行情 App 普遍采用的中文快讯源，覆盖全球宏观，自带「重要」标记。
const JIN10 = {
  id: 'jin10',
  name: '金十数据',
  url: 'https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1',
  headers: {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 16; 2211133C) AppleWebKit/537.36 '
      + '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    'x-app-id': 'bVBF4FyRTn5NJF5n',
    'x-version': '1.0.0'
  }
};

const MAX_ITEMS = 36;
const LOOKBACK_DAYS = 14;

function stripHtml(text) {
  return String(text || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(text) {
  const d = new Date(String(text || '').trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

// ------------------------------------------------------------------
// 中文分级（口径与原生 NewsPushManager.classifyChinese 一致）

function containsAny(t, keys) {
  return keys.some((k) => t.includes(k.toLowerCase()));
}

function classifyChinese(text) {
  const t = String(text || '').toLowerCase();
  if (containsAny(t, ['央行', '人民银行', '降息', '降准', '加息', 'lpr', 'mlf',
    '逆回购', '公开市场', '货币政策', '准备金', '美联储', 'fed',
    '欧央行', '欧洲央行', '日本央行', '缩表', '购债', 'fomc'])) {
    return { category: '货币政策', importance: 1 };
  }
  if (containsAny(t, ['cpi', 'ppi', 'gdp', 'pmi', '社融', '就业', '失业',
    '非农', '进出口', '通胀', '物价', '工业增加值', '消费品零售', '经济数据'])) {
    return { category: '经济数据', importance: 0.9 };
  }
  if (containsAny(t, ['讲话', '表态', '发布会', '论坛', '行长', '主席',
    '部长', '纪要', '听证', '出席', '会见'])) {
    return { category: '官员讲话', importance: 0.7 };
  }
  if (containsAny(t, ['证监会', '银保监', '金融监管', '监管', '新规', '处罚',
    'ipo', '注册制', '退市', '立案', '罚款', '管理办法', '指导意见'])) {
    return { category: '监管政策', importance: 0.6 };
  }
  if (containsAny(t, ['美股', '纳指', '纳斯达克', '道指', '标普'])) {
    return { category: '美股动态', importance: 0.5 };
  }
  if (containsAny(t, ['a股', '沪指', '深成', '创业板', '科创板', '北证',
    '沪深', '上证', '深证', '北向'])) {
    return { category: 'A股动态', importance: 0.5 };
  }
  if (containsAny(t, ['股市', '收涨', '收跌', '指数', '板块', '个股',
    '成交', '涨停', '跌停', '资金', '恒生'])) {
    return { category: '市场动态', importance: 0.5 };
  }
  return { category: '财经快讯', importance: 0.4 };
}

// ------------------------------------------------------------------
// 国内源：华尔街见闻 JSON

async function fetchWallstreet() {
  const res = await CapacitorHttp.get({
    url: WALLSTREET.url,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 16; 2211133C) AppleWebKit/537.36 '
        + '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      Accept: 'application/json'
    },
    responseType: 'json',
    connectTimeout: 6000,
    readTimeout: 10000
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(WALLSTREET.name + ' 返回 HTTP ' + res.status);
  }
  let data = res.data;
  if (typeof data === 'string') data = JSON.parse(data);
  const nodes = (data && data.data && data.data.items) || [];
  const items = [];
  for (const node of nodes) {
    const id = node.id;
    let title = String(node.title || '').trim();
    const content = String(node.content_text || '').trim();
    const display = Number(node.display_time || 0);
    if (!id || !display) continue;
    if (!title) title = content.length > 30 ? content.slice(0, 30) + '…' : content;
    if (!title) continue;
    const meta = classifyChinese(title + ' ' + content);
    items.push({
      id: WALLSTREET.id + ':' + id,
      source: WALLSTREET.id,
      source_name: WALLSTREET.name,
      title,
      summary: content,
      url: String(node.uri || '').trim(),
      published_at: new Date(display * 1000).toISOString(),
      published_ts: display,
      importance: meta.importance,
      category: meta.category
    });
  }
  return items;
}

// ------------------------------------------------------------------
// 国内源 2：金十数据 7×24（重要标记来自对方编辑）

function bracketTitle(content) {
  const text = String(content || '');
  if (!text.startsWith('【')) return '';
  const close = text.indexOf('】');
  if (close <= 1 || close > 40) return '';
  return text.slice(1, close).trim();
}

async function fetchJin10() {
  const res = await CapacitorHttp.get({
    url: JIN10.url,
    headers: JIN10.headers,
    responseType: 'json',
    connectTimeout: 6000,
    readTimeout: 10000
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(JIN10.name + ' 返回 HTTP ' + res.status);
  }
  let data = res.data;
  if (typeof data === 'string') data = JSON.parse(data);
  const nodes = (data && data.data) || [];
  const items = [];
  for (const node of nodes) {
    const body = node.data || {};
    const id = String(node.id || '').trim();
    const content = String(body.content || '').trim();
    let title = String(body.title || '').trim() || bracketTitle(content);
    if (!title) title = content.length > 60 ? content.slice(0, 60) + '…' : content;
    const date = parseDate(node.time);
    if (!id || !title || !date) continue;
    const meta = classifyChinese(title + ' ' + content);
    let importance = meta.importance;
    let category = meta.category;
    if (Number(node.important) === 1 && importance < 0.9) {
      importance = 0.9;
      if (category === '财经快讯') category = '重要快讯';
    }
    items.push({
      id: JIN10.id + ':' + id,
      source: JIN10.id,
      source_name: JIN10.name,
      title,
      summary: content,
      url: String(body.source_link || '').trim(),
      published_at: date.toISOString(),
      published_ts: Math.floor(date.getTime() / 1000),
      importance,
      category
    });
  }
  return items;
}

// ------------------------------------------------------------------
// 海外源：RSS

function classifyRss(title, source) {
  const t = String(title || '').toLowerCase();
  if (source === 'fed_rss') {
    if (t.includes('enforcement')) return null;
    if (/(monetary policy|fomc|federal funds|interest rate|rate cut|rate hike|inflation|discount rate)/.test(t)) {
      return { category: '货币政策', importance: 1 };
    }
    if (/(speech|remarks|testimony)/.test(t)) return { category: '官员讲话', importance: 0.7 };
    if (/(supervision|regulatory|regulation|capital)/.test(t)) return { category: '监管政策', importance: 0.6 };
    return { category: '美联储动态', importance: 0.45 };
  }
  if (/(consumer price|producer price|employment|job|payroll|unemployment|cpi|ppi)/.test(t)) {
    return { category: '美国经济数据', importance: 0.9 };
  }
  return { category: '美国经济数据', importance: 0.55 };
}

async function fetchRss(source) {
  const res = await CapacitorHttp.get({
    url: source.url,
    headers: source.headers,
    responseType: 'text'
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(source.name + ' RSS 返回 HTTP ' + res.status);
  }
  const xml = String(res.data || '');
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    throw new Error(source.name + ' RSS 解析失败');
  }
  const nodes = Array.from(doc.getElementsByTagName('item'));
  const items = [];
  for (const node of nodes) {
    const title = stripHtml(node.getElementsByTagName('title')[0]?.textContent);
    const link = String(node.getElementsByTagName('link')[0]?.textContent || '').trim();
    const pub = String(node.getElementsByTagName('pubDate')[0]?.textContent || '').trim();
    const desc = stripHtml(node.getElementsByTagName('description')[0]?.textContent);
    if (!title || !link || !pub) continue;
    const date = parseDate(pub);
    if (!date) continue;
    const meta = classifyRss(title, source.id);
    if (!meta) continue;
    items.push({
      id: source.id + ':' + (link || title),
      source: source.id,
      source_name: source.name,
      title,
      summary: desc,
      url: link,
      published_at: date.toISOString(),
      published_ts: Math.floor(date.getTime() / 1000),
      importance: meta.importance,
      category: meta.category
    });
  }
  return items;
}

// holdings 只用来标注“与我的持仓相关 / 市场发现”，不伪造公司级新闻。
export function linkToHoldings(items, holdings) {
  const list = (holdings || []).filter((h) => h.status === 'holding');
  const hasQdii = list.some((h) => /QDII/i.test(String(h.fund_type || '')));
  for (const item of items) {
    const macro = item.source === 'wscn' || item.source === 'jin10'
      || item.source === 'fed_rss';
    item.relation = macro && list.length ? 'macro' : 'discover';
    item.related = macro && list.length > 0;
    item.relation_text = hasQdii
      ? '宏观环境 · 影响 QDII/全球风险偏好'
      : (list.length ? '宏观环境 · 影响你的组合所处市场' : '市场发现');
  }
  return items;
}

export async function fetchNews(holdings) {
  const cutoff = Date.now() - LOOKBACK_DAYS * 24 * 3600 * 1000;
  const errors = [];
  const notes = [];
  const tasks = [
    { name: WALLSTREET.name, run: fetchWallstreet, optional: false },
    { name: JIN10.name, run: fetchJin10, optional: true },
    ...RSS_SOURCES.map((s) => ({
      name: s.name,
      run: () => fetchRss(s),
      // 海外源本来就要梯子，无梯子拿不到属于预期，不算故障
      optional: true
    }))
  ];
  const results = await Promise.allSettled(tasks.map((t) => t.run()));
  const all = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      all.push(...r.value);
    } else {
      const msg = tasks[i].name + '：' + (r.reason?.message || '获取失败');
      if (tasks[i].optional) notes.push(msg);
      else errors.push(msg);
    }
  });
  const rawItems = linkToHoldings(all, holdings)
    .filter((x) => x.published_ts * 1000 >= cutoff)
    .sort((a, b) => b.published_ts - a.published_ts)
    .slice(0, MAX_ITEMS);
  if (!rawItems.length) {
    throw new Error(errors.length ? errors.join('；') : '暂无可展示的最新事件');
  }
  // 英文标题/摘要自动译为中文；中文内容跳过翻译，不阻断新闻列表。
  const items = await translateNewsItems(rawItems);
  return { items, errors, notes, at: new Date().toISOString() };
}

export function formatNewsTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
