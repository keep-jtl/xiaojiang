import './style.css';
import {
  initDb, getHoldings, addHolding, updateNav, updateHolding, clearHolding, deleteHolding,
  getFundFavorites, getFavoriteCodeSet, addFundFavorite, removeFundFavorite, updateFundFavoriteQuote,
  updateFundFavoriteBaseline,
  getMeta, setMeta, nowStr, todayStr, setNewsState, saveNewsCache, getNewsCache, getNewsById,
  getInvestPlans, getInvestRecords, setInvestPlanStatus, deleteInvestPlan
} from './db.js';
import { getFundList, searchFunds, fetchLatestNav, fetchBaselineNav } from './fundApi.js';
import { buildReport } from './portfolioAnalysis.js';
import { fetchFundDetail } from './fundDetail.js';
import { fetchBrowseQuotes } from './fundBrowse.js';
import { RANK_TYPES, RANK_PERIODS, fetchRank } from './fundRank.js';
import { tracksFromHoldings, buildTrackPeers } from './fundTrack.js';
import { analyzeTrend, buildSignals, normalizeSeries } from './fundDetailStats.js';
import { fetchIndexQuotes, formatIndexPrice, formatIndexPct, marketOptions } from './marketApi.js';
import { fetchNews, formatNewsTime } from './newsApi.js';
import { buildReaderContent } from './newsReader.js';
import { translateBlocks } from './translation.js';
import {
  lockEnabledSync, showLockNow, ensureUnlocked, hasPin, runSetup, runChange, runDisable
} from './lockscreen.js';
import {
  getAlertRules, addAlertRule, setAlertRuleEnabled, deleteAlertRule, updateAlertRule, getAlertEvents,
  ruleText, ruleObjectText, evaluateRules, persistTrigger
} from './alerts.js';
import {
  notificationStatus, requestNotificationPermission, showLocalNotification
} from './notifications.js';
import {
  loadMonitorState, setMonitorBoolean, setMonitorNumber,
  loadEnvironment, openMonitorSettings, startMonitorNow, checkNewsNow,
  loadNewsStatus, setOverseasMode, consumeLaunchNews, addNewsDeepLinkListener
} from './monitorSettings.js';
import { DISCOVERY_THEMES, DISCOVERY_CATEGORIES, themeById } from './discoveryThemes.js';
import { fetchBoardQuotes, formatBoardPct, formatBoardPrice } from './discoveryApi.js';
import { initBookkeeping, openBookkeeping, openBkImport, openBkPanel, setBkPanelTab, setBkNavigator } from './bookkeeping.js';
import {
  parseScaled, roundDiv, costCents, marketValueCents, todayProfitCents,
  formatMoney, formatNav, formatShares, formatCostPrice, formatPctScaled, formatRatioPct
} from './money.js';
import { runDueInvestPlans, createInvestPlan, saveInvestPlanEdits, frequencyLabel } from './fundInvest.js';

const $ = (id) => document.getElementById(id);
const S = {
  holdings: [],
  closed: [],
  favorites: [],
  favoriteCodes: new Set(),
  favoriteRefreshAt: null,
  lastRefresh: null,
  fundList: null,
  selected: null,
  selectedNav: null,
  searchSeq: 0,
  busy: false,
  banner: '',
  market: null,
  marketAt: 0,
  view: 'home',
  analysisFrom: 'home',
  fundDetailHolding: null,
  fundDetailMode: 'simple',
  fundDetailSeries: [],
  fdChartRange: 'm3',
  editing: null,
  news: [],
  newsAt: null,
  newsError: '',
  newsFilter: 'all',
  newsLoading: false,
  newsFromCache: false,
  newsDetailItem: null,
  newsDetailContent: null,
  newsDetailZh: [],
  newsDetailMode: 'zh',
  newsDetailTranslating: false,
  rules: [],
  events: [],
  alertChecking: false,
  ruleCurrent: null,
  discoveryCategory: 'all',
  discoveryQuotes: null,
  discoveryAt: null,
  discoveryError: '',
  discoveryLoading: false,
  discoveryFrom: 'discovery',
  detailTheme: null,
  monitorState: null,
  monitorEnv: null,
  notify: { supported: false, granted: false, text: '读取中…' },
  investPlans: [],
  investEditing: null,
  investLockHolding: null,
  investFreq: 'daily'
};
let toastTimer = null;
let ruleCurrentSeq = 0;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function setBanner(text) {
  S.banner = text || '';
  const el = $('banner');
  el.textContent = S.banner;
  el.hidden = !S.banner;
}

function trendClass(value) {
  if (value == null || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

function summary() {
  // 口径对齐 GPT《收口及双端交付决定》：完整组合口径只在全部持仓有净值时成立。
  let totalCost = 0;
  const valued = [];
  const missing = [];
  for (const h of S.holdings) {
    totalCost += h.cost_cents || 0;
    if (h.nav_scaled != null) {
      const mv = marketValueCents(h.shares_scaled, h.nav_scaled);
      const profit = mv - (h.cost_cents || 0);
      const today = h.prev_nav_scaled != null
        ? todayProfitCents(h.shares_scaled, h.nav_scaled, h.prev_nav_scaled) : null;
      valued.push({ mv, profit, today });
    } else {
      missing.push(h);
    }
  }
  const complete = S.holdings.length > 0 && missing.length === 0;
  const knownValue = valued.length ? valued.reduce((a, x) => a + x.mv, 0) : null;
  const knownProfit = valued.length ? valued.reduce((a, x) => a + x.profit, 0) : null;
  const todayParts = valued.filter((x) => x.today != null);
  const knownToday = todayParts.length
    ? todayParts.reduce((a, x) => a + x.today, 0) : null;
  return {
    count: S.holdings.length,
    cost: totalCost,
    complete,
    valuedCount: valued.length,
    missingCount: missing.length,
    // 完整组合口径（仅 complete 时给值）
    total: complete ? knownValue : null,
    profit: complete ? knownProfit : null,
    today: complete ? knownToday : null,
    todayPct: complete && knownToday != null && (knownValue - knownToday) > 0
      ? formatPctScaled(roundDiv(knownToday * 1000000, knownValue - knownToday), true)
      : null,
    // 已估值部分口径（部分缺失时克制展示）
    knownValue,
    knownProfit,
    knownToday
  };
}

// 首页 + 我的基金页共用的三态渲染（label/金额/收益/底部提示）。
// opts 可覆盖各元素完整 id（我的基金页 id 命名与首页不同）。
function renderSummaryCard(prefix, sum, opts) {
  opts = opts || {};
  const labelEl = $(opts.labelId || (prefix + 'Label'));
  const tagEl = $(opts.tagId || (prefix + 'Tag'));
  const totalEl = $(opts.totalId || (prefix + 'Total'));
  const profitEl = $(opts.profitId || (prefix + 'Profit'));
  const todayEl = $(opts.todayId || (prefix + 'Today'));
  const countEl = $(opts.countId || (prefix + 'Count'));
  const footEl = $(opts.footId || (prefix + 'Foot'));

  // 标题口径：基金页是“完整组合”，首页走独立的今日快照，两者不再共用同一文案。
  if (sum.count && !sum.complete && sum.knownValue != null) {
    labelEl.textContent = (prefix === 'funds' ? '资产总览 · 已估值（' : '已估值持仓市值（') +
      sum.valuedCount + '/' + sum.count + ' 只）';
    tagEl.hidden = false;
  } else {
    labelEl.textContent = prefix === 'funds' ? '资产总览 · 完整组合' : '我的总资产';
    tagEl.hidden = true;
  }

  // 主金额：完整 → 完整总市值；部分缺失 → 已估值部分；全无 → —
  const main = sum.complete ? sum.total : sum.knownValue;
  totalEl.textContent = main == null ? '—' : formatMoney(main);

  // 今日盈亏：完整 → 完整合计；部分缺失 → 已估值部分（标注）；全无 → —
  if (sum.complete && sum.today != null) {
    todayEl.textContent = formatMoney(sum.today, true);
  } else if (!sum.complete && sum.knownToday != null) {
    todayEl.textContent = formatMoney(sum.knownToday, true) + '（已估值部分）';
  } else {
    todayEl.textContent = '—';
  }

  // 累计收益：完整口径；部分缺失时一律 —
  profitEl.textContent = sum.complete && sum.profit != null
    ? formatMoney(sum.profit, true) : '—';
  countEl.textContent = String(sum.count);

  // 底部提示
  if (!sum.count) {
    footEl.textContent = '还没有持仓';
  } else if (!sum.complete && sum.knownValue != null) {
    footEl.textContent = sum.missingCount +
      ' 只缺少有效净值，数字不是完整组合总市值。';
  } else {
    footEl.textContent = S.lastRefresh
      ? '最近刷新 ' + S.lastRefresh + (sum.todayPct ? ' · 今日 ' + sum.todayPct : '')
      : '尚未刷新净值';
  }
}

function renderHomeSummary(sum) {
  // 首页只做“今日快照”：不做完整资产卡，避免和「基金」页重复。
  const labelEl = $('homeLabel');
  const tagEl = $('homeTag');
  const totalEl = $('homeTotal');
  const todayEl = $('homeToday');
  const countEl = $('homeCount');
  const footEl = $('homeFoot');
  if (!totalEl) return;

  if (sum.count && !sum.complete && sum.knownValue != null) {
    labelEl.textContent = '已估值持仓（' + sum.valuedCount + '/' + sum.count + ' 只）';
    tagEl.hidden = false;
  } else {
    labelEl.textContent = '今日概览';
    tagEl.hidden = true;
  }
  const main = sum.complete ? sum.total : sum.knownValue;
  totalEl.textContent = main == null ? '—' : formatMoney(main);

  if (sum.complete && sum.today != null) {
    todayEl.textContent = formatMoney(sum.today, true);
  } else if (!sum.complete && sum.knownToday != null) {
    todayEl.textContent = formatMoney(sum.knownToday, true) + '（部分）';
  } else {
    todayEl.textContent = '—';
  }
  countEl.textContent = String(sum.count);
  if (!sum.count) {
    footEl.textContent = '还没有持仓；先在「基金」页添加。';
  } else if (!sum.complete && sum.knownValue != null) {
    footEl.textContent = sum.missingCount + ' 只缺少有效净值，这里只显示已估值部分。';
  } else {
    footEl.textContent = '最近刷新 ' + (S.lastRefresh || '—') +
      ' · 完整成本与收益在「基金」页';
  }
}

function renderHomeNews() {
  const box = $('homeNews');
  if (!box) return;
  const hint = $('homeNewsAt');
  if (hint) hint.textContent = S.newsAt ? fullNewsTime(S.newsAt) : '—';
  const items = (S.news || []).filter((x) => !Number(x.is_ignored)).slice(0, 3);
  if (!items.length) {
    box.innerHTML = '<div class="home-feed-empty">首页只放最新 3 条；<br>' +
      '打开「事件」页查看全部市场事件。' +
      '<div><button class="btn btn-small" id="homeNewsOpen">打开市场事件 ›</button></div></div>';
    return;
  }
  box.innerHTML = items.map((item) => {
    const title = item.title_zh || item.title;
    const meta = [item.source_name || '市场快讯', shortNewsTime(item.published_at)].filter(Boolean).join(' · ');
    return '<button class="home-feed-row" data-url="' + esc(item.url || '') + '">' +
      '<b>' + esc(title) + '</b><small>' + esc(meta) +
      (item.title_zh ? ' · 已译' : '') + '</small></button>';
  }).join('');
}

function renderHomeAlerts() {
  const box = $('homeAlerts');
  if (!box) return;
  const enabled = (S.rules || []).filter((r) => Number(r.enabled));
  const recent = (S.events || [])[0];
  if (!enabled.length && !recent) {
    box.innerHTML = '<div class="home-feed-empty">还没有启用的盯盘规则。' +
      '<div><button class="btn btn-small" id="homeAlertOpen">去设置提醒 ›</button></div></div>';
    return;
  }
  const lines = [];
  if (enabled.length) {
    lines.push('<div class="home-alert-line"><b>' + enabled.length + ' 条规则运行中</b>' +
      '<small>前台每分钟检查</small></div>');
  }
  if (recent) {
    lines.push('<div class="home-alert-line"><b>' + esc(recent.title || '最近触发') + '</b>' +
      '<small>' + esc(shortNewsTime(recent.triggered_at)) + '</small></div>');
  } else {
    lines.push('<div class="home-alert-line"><b>暂无触发</b><small>命中后会记录在这里</small></div>');
  }
  box.innerHTML = lines.join('');
}

function fmtQuoteTime(v) {
  const s = String(v || '').trim();
  if (/^\d{14}$/.test(s)) {
    return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) + ' ' + s.slice(8, 10) + ':' + s.slice(10, 12);
  }
  if (/^\d{4}\/\d{2}\/\d{2}/.test(s)) return s.replace(/\//g, '-').slice(0, 16);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 16);
  return s;
}

function renderMarket() {
  const box = $('homeMarket');
  if (!box) return;
  if (!S.market || !S.market.items) {
    box.innerHTML = '<div class="empty"><b>行情暂不可用</b>数据源暂时没有返回真实行情，页面不会用示例数字代替。' +
      '<div style="margin-top:8px;"><button class="btn btn-small" id="marketRetry">重试行情</button></div></div>';
    $('homeMarketHint').textContent = '暂不可用';
    return;
  }
  const rows = S.market.items.map((q) => {
    const pct = q.pct == null ? '—' : formatIndexPct(q.pct);
    const cls = q.pct == null ? 'flat' : (q.pct >= 0 ? 'up' : 'down');
    return '<div class="mkt-row">' +
      '<div class="n">' + esc(q.name) + '</div>' +
      '<div class="v"><b class="num">' + formatIndexPrice(q.price) + '</b>' +
      '<small class="num ' + cls + '">' + pct + '</small></div></div>';
  }).join('');
  box.innerHTML = rows;
  const t = S.market.items.map((x) => fmtQuoteTime(x.time)).filter(Boolean).sort().pop();
  $('homeMarketHint').textContent = t ? '行情时间 ' + t : '真实行情';
}

async function loadMarket(force = false) {
  if (!force && S.market && Date.now() - S.marketAt < 60 * 1000) {
    renderMarket();
    return S.market;
  }
  $('homeMarketHint').textContent = '读取中…';
  $('homeMarket').innerHTML = '<div class="loading">正在获取真实行情…</div>';
  try {
    S.market = await fetchIndexQuotes();
    S.marketAt = Date.now();
    renderMarket();
    return S.market;
  } catch (err) {
    console.warn('market quotes failed', err);
    S.market = null;
    S.marketAt = 0;
    renderMarket();
    return null;
  }
}

/* ===== 市场事件（手机端 v2） ===== */
function shortNewsTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function fullNewsTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' +
    p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function newsLevelClass(item) {
  const v = Number(item.importance);
  if (v >= 0.99) return 'lv-critical';
  if (v >= 0.85) return 'lv-important';
  return 'lv-normal';
}

function newsCardHtml(item) {
  const isRead = Number(item.is_read);
  const titleZh = String(item.title_zh || '').trim();
  const title = titleZh || item.title;
  const cls = isRead ? 'news-card read' : 'news-card unread';
  const act = isRead ? 'unread' : 'read';
  const actLabel = isRead ? '标未读' : '标已读';
  return '<article class="' + cls + '" data-id="' + esc(item.id) + '">' +
    '<div class="news-main">' +
      (isRead ? '' : '<span class="news-dot" aria-hidden="true"></span>') +
      '<div class="news-title">' + esc(title) + '</div>' +
    '</div>' +
    '<div class="news-meta">' +
      '<span class="news-level ' + newsLevelClass(item) + '">' + newsLevelText(item) + '</span>' +
      '<span class="news-time">' + esc(fullNewsTime(item.published_at)) + '</span>' +
      '<button type="button" class="news-toggle" data-news-act="' + act + '">' + actLabel + '</button>' +
    '</div>' +
    '</article>';
}

// 市场事件状态行：前台抓取状态 + 后台拉取状态（原生上报）
function newsStatusLine() {
  const base = S.newsError
    ? (S.newsFromCache ? '国内快讯 · 显示缓存' : '国内快讯 · 抓取失败')
    : (S.newsFromCache ? '国内快讯 · 缓存' : '国内快讯 · 已更新');
  const st = S.newsNative;
  if (!st) return base;
  if (Number(st.failStreak) >= 3) return base + ' · ⚠ 后台可能被限制';
  if (!st.lastSuccess) return base + ' · 后台尚未成功拉取';
  const mins = Math.max(0, Math.round((Number(st.now || Date.now()) - Number(st.lastSuccess)) / 60000));
  let line = base + ' · 后台 ' + (mins < 1 ? '刚刚' : mins + ' 分钟前') + ' 拉到';
  if (st.overseasReady) line += ' · 海外源就绪';
  return line;
}

async function refreshNewsNative() {
  const st = await loadNewsStatus();
  if (!st) return;
  S.newsNative = st;
  const badge = $('newsStatus');
  if (badge) badge.textContent = newsStatusLine();
  const cell = $('msNewsStatus');
  if (cell) {
    if (!st.lastSuccess) {
      cell.textContent = '尚未成功拉取';
    } else {
      const mins = Math.max(0, Math.round((Number(st.now || Date.now()) - Number(st.lastSuccess)) / 60000));
      cell.textContent = (mins < 1 ? '刚刚' : mins + ' 分钟前') + (st.overseasReady ? ' · 海外源就绪' : ' · 仅国内源');
    }
  }
  const seg = $('msOverseasMode');
  if (seg) {
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.mode) === Number(st.overseasMode));
    });
  }
}

function renderNews() {
  const list = $('newsList');
  if (!list) return;
  const filter = S.newsFilter;
  const all = S.news || [];
  const shown = all.filter((item) => {
    if (filter === 'related') return Number(item.related);
    if (filter === 'discover') return !Number(item.related);
    if (filter === 'fav') return Number(item.is_favorite);
    return true;
  });
  $('newsCount').textContent = String(all.length);
  $('newsRelated').textContent = String(all.filter((x) => Number(x.related)).length);
  $('newsAt').textContent = S.newsAt ? fullNewsTime(S.newsAt) : '—';
  $('newsStatus').textContent = newsStatusLine();
  const fetchCard = $('newsFetchCard');
  if (S.newsError) {
    fetchCard.hidden = false;
    $('newsFetchText').textContent = S.newsError + (S.newsFromCache
      ? '；下面保留最近一次真实抓取的内容，不展示示例新闻。'
      : '；当前没有可用缓存。');
  } else {
    fetchCard.hidden = true;
  }
  if (!shown.length) {
    list.innerHTML = '<div class="news-empty"><b>当前没有可展示的事件</b>' +
      (S.newsLoading ? '正在读取市场事件…' : (all.length
        ? '这个筛选下还没有内容，换个筛选试试。'
        : '华尔街见闻快讯最近 14 天没有取到内容；可点“重新抓取”，不会用假新闻填充。')) + '</div>';
    renderHomeNews();
    return;
  }
  list.innerHTML = shown.map(newsCardHtml).join('');
  renderHomeNews();
}

async function loadNews(force = false, at = null) {
  if (S.newsLoading) return;
  const cycleAt = at || nowStr();
  S.newsLoading = true;
  if (!S.news.length) {
    try {
      const cache = await getNewsCache(40);
      if (cache.length) {
        S.news = cache.map((x) => ({
          ...x,
          related: x.relation === 'macro' ? 1 : 0,
          source_name: x.source_name || '市场快讯'
        }));
        S.newsFromCache = true;
        S.newsAt = at || cache[0].fetched_at || cache[0].published_at;
        renderNews();
      }
    } catch (err) {
      console.warn('news cache read failed', err);
    }
  }
  renderNews();
  try {
    const result = await fetchNews(S.holdings);
    S.news = result.items;
    S.newsFromCache = false;
    S.newsAt = at || result.at || cycleAt;
    S.newsError = '';
    await saveNewsCache(result.items);
    await setMeta('news_fetched_at', S.newsAt);
    renderNews();
  } catch (err) {
    S.newsError = '国内快讯抓取失败：' + (err?.message || '网络不可用');
    S.newsFromCache = S.news.length > 0;
    if (!S.newsAt) S.newsAt = at || cycleAt;
    renderNews();
  } finally {
    S.newsLoading = false;
    refreshNewsNative();
  }
}

async function toggleNewsState(id, patch) {
  try {
    await setNewsState(id, patch);
    const item = S.news.find((x) => x.id === id);
    if (item) {
      if (Object.prototype.hasOwnProperty.call(patch, 'is_read')) item.is_read = patch.is_read ? 1 : 0;
      if (Object.prototype.hasOwnProperty.call(patch, 'is_favorite')) item.is_favorite = patch.is_favorite ? 1 : 0;
    }
    renderNews();
  } catch (err) {
    toast('本地保存失败：' + (err?.message || '数据库不可用'));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForNewsLoaded(maxMs = 12000) {
  const start = Date.now();
  while (S.newsLoading && Date.now() - start < maxMs) {
    await sleep(200);
  }
}

function newsCacheRowToItem(row) {
  return { ...row, related: row.relation === 'macro' ? 1 : 0, source_name: row.source_name || '市场快讯' };
}

function findNewsInMemory(id) {
  return (S.news || []).find((x) => x.id === id) || null;
}

// 通知自带标题/正文：列表和本地缓存都没有这条时，用它还原同一条的阅读页，
// 而不是把用户丢在事件列表里（列表只保留最近 36 条）。
function newsItemFromPayload(payload) {
  const title = String(payload.title || '').trim();
  if (!title) return null;
  const ts = Number(payload.ts) || Date.now();
  return {
    id: payload.id || ('push:' + ts),
    source: 'push',
    source_name: String(payload.source || '市场快讯'),
    title,
    summary: String(payload.content || '').trim(),
    url: '',
    published_at: new Date(ts).toISOString(),
    published_ts: Math.floor(ts / 1000),
    importance: Number(payload.level) >= 3 ? 0.99 : 0.85,
    category: String(payload.category || '市场事件'),
    related: 0
  };
}

async function resolveNewsDeepLinkItem(payload) {
  const id = String(payload.id || '').trim();
  if (!id) return newsItemFromPayload(payload);
  let item = findNewsInMemory(id);
  if (!item) {
    await waitForNewsLoaded();
    item = findNewsInMemory(id);
  }
  if (!item) {
    // 刚启动还没抓到，或这条比当前列表更早；强制刷新再找一次
    await loadNews(true);
    item = findNewsInMemory(id);
  }
  if (!item) {
    try {
      const row = await getNewsById(id);
      if (row) item = newsCacheRowToItem(row);
    } catch (err) {
      console.warn('news deep link cache missed', err);
    }
  }
  return item || newsItemFromPayload(payload);
}

async function handleNewsDeepLink(payload) {
  if (!payload || payload.target !== 'news') return;
  S.newsFilter = 'all';
  const item = await resolveNewsDeepLinkItem(payload);
  // 先把底页落在事件列表，再进详情：左上角「‹ 事件」和返回键都有明确落点
  switchView('news');
  renderNews();
  if (!item) {
    toast('这条消息已超出本地保留范围，已打开市场事件页');
    return;
  }
  await openNewsDetail(item);
}

/* ===== 事件原文：App 内阅读 + 长文译文 ===== */
function newsLevelText(item) {
  return Number(item.importance) >= 0.99 ? '很重要'
    : (Number(item.importance) >= 0.85 ? '重要' : '一般');
}

function ndBlockHtml(block, extra) {
  const text = esc(block.text);
  if (block.type === 'h') return '<h3 class="nd-h ' + extra + '">' + text + '</h3>';
  if (block.type === 'li') return '<p class="nd-li ' + extra + '">• ' + text + '</p>';
  return '<p class="nd-p ' + extra + '">' + text + '</p>';
}

function ndMetaHtml(item, content) {
  const sourceLabel = content.source === 'web' ? '网页原文' : '快讯正文';
  return '<div class="nd-meta">' +
    '<span class="source">' + esc(item.source_name || '市场快讯') + '</span>' +
    '<span>' + esc(item.category || '市场事件') + '</span>' +
    '<span>' + newsLevelText(item) + '</span>' +
    '<span>' + esc(formatNewsTime(item.published_at)) + '</span>' +
    '<span>' + sourceLabel + '</span></div>';
}

function updateNewsDetailButtons() {
  const item = S.newsDetailItem;
  if (!item) return;
  $('newsDetailFav').textContent = Number(item.is_favorite) ? '★ 已收藏' : '☆ 收藏';
  const url = S.newsDetailContent?.url || item.url;
  $('newsDetailBrowser').hidden = !url;
  const src = $('newsDetailSource');
  if (src) src.textContent = S.newsDetailContent?.source === 'web' ? '网页原文' : '快讯正文';
}

function renderNewsDetail() {
  const body = $('newsDetailBody');
  const item = S.newsDetailItem;
  if (!body || !item) return;
  const content = S.newsDetailContent;
  if (!content) {
    body.innerHTML = '<div class="loading">正在读取原文…</div>';
    return;
  }
  const mode = S.newsDetailMode;
  const modes = $('newsDetailModes');
  modes.hidden = !content.english;
  modes.querySelectorAll('.nd-mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.ndMode === mode);
  });

  let html = '<div class="nd-head"><h2 class="nd-title">' + esc(content.title || item.title) + '</h2>' +
    ndMetaHtml(item, content) + '</div>';

  if (!content.english) {
    html += '<div class="nd-flow">' + content.blocks.map((b) => ndBlockHtml(b, '')).join('') + '</div>';
  } else if (mode === 'en') {
    html += '<div class="nd-flow">' + content.blocks.map((b) => ndBlockHtml(b, 'is-en')).join('') + '</div>';
  } else if (mode === 'zh') {
    if (S.newsDetailTranslating) {
      html += '<div class="nd-progress" id="ndProgress">正在翻译…</div>';
      html += '<div class="nd-flow">' + content.blocks.map((b) => ndBlockHtml(b, 'is-en')).join('') + '</div>';
    } else {
      const zh = S.newsDetailZh;
      html += '<div class="nd-flow">' + content.blocks.map((b, i) =>
        ndBlockHtml(zh[i] ? { type: b.type, text: zh[i] } : b, zh[i] ? 'is-zh' : 'is-en')).join('') + '</div>';
    }
  } else {
    const zh = S.newsDetailZh;
    const translating = S.newsDetailTranslating;
    html += '<div class="nd-flow">' + content.blocks.map((b, i) => {
      const en = ndBlockHtml(b, 'is-en');
      const z = zh[i]
        ? ndBlockHtml({ type: b.type, text: zh[i] }, 'is-zh')
        : (translating ? '<p class="nd-p is-zh nd-pending">翻译中…</p>' : '');
      return '<div class="nd-pair">' + en + z + '</div>';
    }).join('') + '</div>';
  }

  if (content.error) {
    html += '<p class="nd-note">网页抓取未成功（' + esc(content.error) + '），以下为快讯正文。</p>';
  }
  body.innerHTML = html;
  updateNewsDetailButtons();
}

async function openNewsDetail(item) {
  if (!item) return;
  S.newsDetailItem = item;
  S.newsDetailContent = null;
  S.newsDetailZh = [];
  S.newsDetailMode = 'zh';
  S.newsDetailTranslating = false;
  if (!Number(item.is_read)) await toggleNewsState(item.id, { is_read: true });
  switchView('newsDetail');
  renderNewsDetail();
  const content = await buildReaderContent(item);
  S.newsDetailContent = content;
  renderNewsDetail();
  if (content.english && content.blocks.length) {
    S.newsDetailTranslating = true;
    renderNewsDetail();
    const zh = await translateBlocks(content.blocks, (done, total) => {
      const p = $('ndProgress');
      if (p) p.textContent = '正在翻译 ' + done + '/' + total + ' 段…';
    });
    S.newsDetailZh = zh.map((z) => z || '');
    S.newsDetailTranslating = false;
    if (S.newsDetailItem === item) renderNewsDetail();
  }
}

/* ===== 盯盘提醒（手机端 v2） ===== */
/* ===== 盯盘规则对象：搜索式选择（全市场基金 + 全部指数，不限持仓/自选） ===== */
let ruleObjectSel = null;   // {type, code, name}
let rulePickTimer = null;
let rulePickSeq = 0;

function rulePickRow(x) {
  const tag = x.type === 'index' ? '指数' : '基金';
  const active = ruleObjectSel &&
    ruleObjectSel.type === x.type && ruleObjectSel.code === x.code;
  return '<button type="button" class="rpr-row' + (active ? ' active' : '') +
    '" data-pick-type="' + esc(x.type) + '" data-pick-code="' + esc(x.code) +
    '" data-pick-name="' + esc(x.name) + '">' +
    '<span class="rpr-tag">' + tag + '</span><span class="rpr-name">' + esc(x.name) +
    '</span><span class="rpr-code">' + esc(x.code) + '</span></button>';
}

function renderRulePicked() {
  const box = $('rulePicked');
  if (!ruleObjectSel) {
    box.innerHTML = '<span class="rule-picked-empty">尚未选择，请在下方搜索</span>';
    return;
  }
  const tag = ruleObjectSel.type === 'index' ? '指数' : '基金';
  box.innerHTML = '<span class="rule-picked-tag">' + tag + '</span>' +
    '<b>' + esc(ruleObjectSel.name) + '</b><small>' + esc(ruleObjectSel.code) + '</small>' +
    '<button type="button" class="rule-picked-clear" id="rulePickClear">更换</button>';
}

function renderDefaultRuleResults() {
  const box = $('rulePickResults');
  const indices = marketOptions().map((x) => ({ type: 'index', code: x.code, name: x.name }));
  const quick = [];
  for (const h of S.holdings || []) {
    if (h.status === 'holding') quick.push({ type: 'fund', code: h.fund_code, name: h.name });
  }
  for (const f of S.favorites || []) {
    if (!quick.some((q) => q.code === f.fund_code)) {
      quick.push({ type: 'fund', code: f.fund_code, name: f.name });
    }
  }
  box.innerHTML =
    '<div class="rpr-group">全部指数</div>' + indices.map(rulePickRow).join('') +
    '<div class="rpr-group">我的持仓 / 自选（快捷）</div>' +
    (quick.length ? quick.slice(0, 10).map(rulePickRow).join('')
      : '<div class="search-hint">暂无持仓或自选，直接在上方搜索全市场基金。</div>');
}

function onRulePickInput() {
  const kw = $('rulePickInput').value.trim();
  if (rulePickTimer) {
    clearTimeout(rulePickTimer);
    rulePickTimer = null;
  }
  if (!kw) {
    renderDefaultRuleResults();
    return;
  }
  $('rulePickResults').innerHTML = '<div class="loading">正在搜索…</div>';
  rulePickTimer = setTimeout(() => doRulePick(kw), 250);
}

async function doRulePick(kw) {
  const seq = ++rulePickSeq;
  const box = $('rulePickResults');
  const k = kw.toLowerCase();
  const idxHits = marketOptions()
    .filter((x) => x.name.toLowerCase().includes(k) || x.code.toLowerCase().includes(k))
    .map((x) => ({ type: 'index', code: x.code, name: x.name }));

  let fundHits = [];
  try {
    const list = await getFundList();
    if (seq !== rulePickSeq) return;
    fundHits = searchFunds(list, kw, 15)
      .map((f) => ({ type: 'fund', code: f.code, name: f.name }));
  } catch (err) {
    if (seq !== rulePickSeq) return;
    box.innerHTML = '<div class="search-hint">基金名单读取失败：' +
      esc((err && err.message) || '网络异常') + '，指数仍可直接选择。</div>';
    return;
  }

  if (!idxHits.length && !fundHits.length) {
    box.innerHTML = '<div class="search-hint">没有找到匹配「' + esc(kw) +
      '」的对象，换个关键词试试。</div>';
    return;
  }
  box.innerHTML =
    (idxHits.length ? '<div class="rpr-group">匹配指数</div>' +
      idxHits.map(rulePickRow).join('') : '') +
    (fundHits.length ? '<div class="rpr-group">匹配基金（全市场）</div>' +
      fundHits.map(rulePickRow).join('') : '');
}

function pickRuleObjectFromRow(row) {
  ruleObjectSel = {
    type: row.dataset.pickType,
    code: row.dataset.pickCode,
    name: row.dataset.pickName
  };
  renderRulePicked();
  for (const r of $('rulePickResults').querySelectorAll('.rpr-row')) {
    r.classList.toggle('active', r === row);
  }
  loadRuleCurrent(false);
}

function renderAlertRules() {
  const box = $('alertRules');
  if (!box) return;
  const rules = S.rules || [];
  $('ruleCount').textContent = rules.length ? '共 ' + rules.length + ' 条' : '';
  $('alertRuleCount').textContent = String(rules.filter((r) => Number(r.enabled)).length);
  $('alertTriggerCount').textContent = String((S.events || []).length);
  if (!rules.length) {
    box.innerHTML = '<div class="empty"><b>还没有盯盘规则</b>点上方「＋ 新建提醒」，选择指数或我的基金，设置涨跌幅/价格条件。</div>';
    return;
  }
  box.innerHTML = rules.map((rule) => {
    const enabled = Number(rule.enabled);
    return '<div class="alert-rule ' + (enabled ? '' : 'disabled') + '" data-id="' + rule.id + '">' +
      '<div class="top"><div class="obj">' + esc(ruleObjectText(rule)) +
        '<small>' + esc(rule.note || '本地规则') + '</small></div>' +
        '<button class="switch ' + (enabled ? 'on' : '') + '" data-act="toggle">' +
          (enabled ? '已启用' : '已暂停') + '</button></div>' +
      '<div class="cond">' + esc(ruleText(rule)) + '</div>' +
      '<div class="meta">' + (Number(rule.last_state) ? '上次已触发：' : '等待触发 · ') +
        esc(rule.last_triggered_at || '尚未触发') + ' · ' +
        esc(rule.valid_type === 'once' ? '触发一次后关闭' : '条件消失后可再触发') + '</div>' +
      '<div class="ops"><button class="btn btn-small" data-act="edit">编辑规则</button>' +
        '<button class="btn btn-small btn-danger" data-act="delete">删除规则</button></div>' +
    '</div>';
  }).join('');
}

function renderAlertHistory() {
  const box = $('alertHistory');
  if (!box) return;
  if (!S.events || !S.events.length) {
    box.innerHTML = '<div class="empty">还没有触发记录。规则命中后会写入本机历史，并尝试发送 Android 系统通知。</div>';
    return;
  }
  box.innerHTML = S.events.map((e) => '<div class="history-item">' +
    '<b>' + esc(e.title) + '</b>' +
    '<div>' + esc(e.body) + '</div>' +
    '<small><span class="val">' + esc(e.trigger_value || '') + '</span> · ' + esc(e.triggered_at) + '</small>' +
  '</div>').join('');
}

function renderNotifyState() {
  const n = S.notify || {};
  $('alertNotifyState').textContent = n.supported ? (n.granted ? '已开启' : '未开启') : '不可用';
  $('meNotifyState').textContent = n.text || '读取中…';
  $('meAlertState').textContent = '已接入 · ' + (S.rules || []).filter((r) => Number(r.enabled)).length + ' 条规则';
  $('alertStatus').textContent = (S.rules || []).length + ' 条规则 · ' + (n.granted ? '系统通知已开启' : '系统通知未开启');
  const notice = $('alertNotice');
  if (notice && n.supported === false) {
    notice.hidden = false;
    notice.textContent = '当前运行环境没有 Android 本地通知桥接；规则和触发历史仍会保存在本机，但不会弹出系统通知。安装 APK 后可开启。';
  } else if (notice && !n.granted) {
    notice.hidden = false;
    notice.textContent = '系统通知权限尚未开启：规则会正常检查和记录，但需要点「开启系统通知」授权后才会弹出 Android 通知。';
  } else if (notice) {
    notice.hidden = true;
  }
}

async function loadAlerts() {
  try {
    const [rules, events, notify] = await Promise.all([
      getAlertRules(), getAlertEvents(50), notificationStatus()
    ]);
    S.rules = rules;
    S.events = events;
    S.notify = notify;
    renderAlertRules();
    renderAlertHistory();
    renderNotifyState();
    renderHomeAlerts();
  } catch (err) {
    console.warn('alerts load failed', err);
    $('alertRules').innerHTML = '<div class="empty"><b>提醒数据读取失败</b>' +
      esc(err?.message || '本地数据库不可用') + '</div>';
  }
}

async function checkAlerts(manual = false) {
  if (S.alertChecking) return;
  S.alertChecking = true;
  try {
    if (!S.market) await loadMarket(true);
    const result = evaluateRules(S.rules, S.market, S.holdings);
    let sent = 0;
    for (const trigger of result.triggers) {
      const now = nowStr();
      const texts = await persistTrigger(trigger.rule, trigger.display, now);
      const event = {
        rule_id: trigger.rule.id, title: texts.title, body: texts.body,
        trigger_value: trigger.display, triggered_at: now
      };
      S.events.unshift(event);
      const note = await showLocalNotification(texts.title, texts.body);
      if (note.ok) sent++;
      toast('盯盘提醒：' + trigger.rule.obj_name + ' ' + trigger.display);
    }
    if (result.triggers.length) await loadAlerts();
    if (manual) {
      const notice = $('alertNotice');
      notice.hidden = false;
      if (result.triggers.length) {
        notice.textContent = '本次检查触发 ' + result.triggers.length + ' 条规则；' +
          (sent ? '已发送 ' + sent + ' 条 Android 系统通知。' : '系统通知未成功发送，但触发历史已保存。');
      } else {
        notice.textContent = '本次检查没有规则命中。检查依据：' +
          (S.market ? '实时指数行情 + 本机基金净值' : '本机基金净值（指数行情暂不可用）') + '。';
      }
    }
  } catch (err) {
    console.warn('alert check failed', err);
    if (manual) {
      const notice = $('alertNotice');
      notice.hidden = false;
      notice.textContent = '检查失败：' + (err?.message || '本地数据或行情不可用');
    }
  } finally {
    S.alertChecking = false;
  }
}

function updateRuleValueLabel() {
  const type = $('ruleCondType').value;
  const isFund = ruleObjectSel && ruleObjectSel.type === 'fund';
  $('ruleValueLabel').textContent = type === 'pct'
    ? '触发值（%），例如 2 表示日涨跌幅达到 2%'
    : (isFund ? '触发净值（元/份），例如 1.2345' : '触发价格（点），例如 3000');
  $('ruleValue').placeholder = type === 'pct' ? '例如 2' : (isFund ? '例如 1.2345' : '例如 3000');
  $('ruleValue').step = type === 'pct' ? '0.01' : (isFund ? '0.0001' : '0.01');
}

function ruleSelection() {
  return {
    type: ruleObjectSel ? ruleObjectSel.type : '',
    code: ruleObjectSel ? ruleObjectSel.code : '',
    name: ruleObjectSel ? ruleObjectSel.name : '',
    condType: $('ruleCondType').value
  };
}

function setRuleCurrentDisplay(label, value, meta, fillValue, source) {
  const box = $('currentValueBox');
  if (!box) return;
  box.hidden = false;
  $('currentValueLabel').textContent = label;
  $('currentValueText').textContent = value;
  $('currentValueMeta').textContent = meta || source || '';
  S.ruleCurrent = fillValue == null ? null : { value: String(fillValue), source: source || '' };
  $('useCurrentValueBtn').disabled = fillValue == null;
  $('refreshCurrentValueBtn').disabled = false;
}

async function loadRuleCurrent(force = false) {
  const sel = ruleSelection();
  const box = $('currentValueBox');
  if (!box) return;
  if (!['index', 'fund'].includes(sel.type) || !sel.code) {
    box.hidden = true;
    S.ruleCurrent = null;
    return;
  }

  const seq = ++ruleCurrentSeq;
  box.hidden = false;
  $('currentValueLabel').textContent = sel.condType === 'pct'
    ? '当前日涨跌幅'
    : (sel.type === 'fund' ? '当前净值' : '当前价格');
  $('currentValueText').textContent = '读取中…';
  $('currentValueMeta').textContent = force ? '正在刷新实时数据…' : '正在获取最新数据…';
  $('useCurrentValueBtn').disabled = true;
  $('refreshCurrentValueBtn').disabled = true;

  try {
    if (sel.type === 'fund') {
      let latest = null;
      let cached = (S.holdings || []).find((h) => h.fund_code === sel.code) || null;
      try {
        latest = await fetchLatestNav(sel.code);
      } catch (_) {
        latest = null;
      }
      if (seq !== ruleCurrentSeq) return;

      if (latest) {
        cached = { ...(cached || {}), ...latest };
      }
      if (!cached || cached.nav_scaled == null) {
        throw new Error('暂未获取到该基金净值');
      }

      const navText = formatNav(cached.nav_scaled);
      const pctText = cached.daily_pct_scaled == null
        ? '' : ' · 日涨跌 ' + formatPctScaled(cached.daily_pct_scaled);
      if (sel.condType === 'pct') {
        if (cached.daily_pct_scaled == null) {
          setRuleCurrentDisplay('当前日涨跌幅', '—', '数据源暂未返回日涨跌幅', null, latest ? '实时接口' : '本机缓存');
        } else {
          const pct = cached.daily_pct_scaled / 10000;
          setRuleCurrentDisplay('当前日涨跌幅', formatPctScaled(cached.daily_pct_scaled),
            (latest ? '实时接口' : '本机缓存') + (cached.nav_date ? ' · 净值日期 ' + cached.nav_date : ''),
            pct.toFixed(2), latest ? '实时接口' : '本机缓存');
        }
      } else {
        setRuleCurrentDisplay('当前净值', navText,
          (latest ? '实时接口' : '本机缓存') + (cached.nav_date ? ' · 净值日期 ' + cached.nav_date : '') + pctText,
          (cached.nav_scaled / 10000).toFixed(4), latest ? '实时接口' : '本机缓存');
      }
    } else {
      let market = S.market;
      if (!market || force || !market.items) market = await loadMarket(true);
      if (seq !== ruleCurrentSeq) return;
      const q = (market?.items || []).find((x) => x.code === sel.code);
      if (!q || q.price == null) throw new Error('暂未获取到该指数行情');
      if (sel.condType === 'pct') {
        if (q.pct == null) {
          setRuleCurrentDisplay('当前日涨跌幅', '—', '行情源暂未返回涨跌幅', null, '实时行情');
        } else {
          setRuleCurrentDisplay('当前日涨跌幅', formatPctScaled(q.pct * 10000),
            '实时行情' + (q.time ? ' · ' + fmtQuoteTime(q.time) : ''),
            Number(q.pct).toFixed(2), '实时行情');
        }
      } else {
        setRuleCurrentDisplay('当前价格', formatIndexPrice(q.price),
          '实时行情' + (q.time ? ' · ' + fmtQuoteTime(q.time) : ''),
          Number(q.price).toFixed(2), '实时行情');
      }
    }
  } catch (err) {
    if (seq !== ruleCurrentSeq) return;
    console.warn('读取当前提醒值失败', err);
    $('currentValueText').textContent = '—';
    $('currentValueMeta').textContent = '当前值暂不可用，请检查网络后点「刷新」';
    S.ruleCurrent = null;
    $('useCurrentValueBtn').disabled = true;
    $('refreshCurrentValueBtn').disabled = false;
  }
}

let editingRuleId = null;

function openRuleModal() {
  editingRuleId = null;
  ruleObjectSel = null;
  $('rulePickInput').value = '';
  $('ruleValue').value = '';
  $('ruleNote').value = '';
  $('ruleCondType').value = 'pct';
  $('ruleDirection').value = 'up';
  $('ruleValid').value = 'until_trigger';
  $('ruleModalTitle').textContent = '新建盯盘提醒';
  $('saveRuleBtn').textContent = '保存提醒';
  renderRulePicked();
  renderDefaultRuleResults();
  updateRuleValueLabel();
  $('ruleModal').hidden = false;
  ruleCurrentSeq += 1;
  $('currentValueBox').hidden = true;
  setTimeout(() => $('rulePickInput').focus(), 120);
}

function openEditRule(rule) {
  if (!rule) return;
  editingRuleId = Number(rule.id);
  ruleObjectSel = {
    type: rule.obj_type,
    code: rule.obj_code,
    name: rule.obj_name
  };
  $('rulePickInput').value = '';
  $('ruleCondType').value = rule.cond_type;
  $('ruleDirection').value = rule.direction;
  $('ruleValid').value = rule.valid_type || 'until_trigger';
  $('ruleNote').value = rule.note || '';
  $('ruleValue').value = rule.cond_value;
  $('ruleModalTitle').textContent = '编辑盯盘提醒';
  $('saveRuleBtn').textContent = '保存修改';
  renderRulePicked();
  renderDefaultRuleResults();
  updateRuleValueLabel();
  $('ruleModal').hidden = false;
  loadRuleCurrent();
}

function closeRuleModal() { $('ruleModal').hidden = true; editingRuleId = null; }

async function saveRule() {
  const sel = ruleSelection();
  const type = sel.type;
  const code = sel.code;
  const name = sel.name;
  const condType = $('ruleCondType').value;
  const direction = $('ruleDirection').value;
  const value = Number($('ruleValue').value);
  if (!code || !name || !['index', 'fund'].includes(type)) {
    toast('请搜索并选择提醒对象');
    return;
  }
  if (!Number.isFinite(value) || value <= 0) {
    toast('请填写大于 0 的触发值');
    return;
  }
  if (condType === 'pct' && value > 100) {
    toast('日涨跌幅触发值不能超过 100%');
    return;
  }
  const ruleData = {
    obj_type: type,
    obj_code: code,
    obj_name: name,
    market_type: type === 'index' ? 'index' : 'fund',
    cond_type: condType,
    cond_value: String(value),
    direction,
    valid_type: $('ruleValid').value,
    note: $('ruleNote').value.trim()
  };
  try {
    if (editingRuleId != null) {
      await updateAlertRule(editingRuleId, ruleData);
      closeRuleModal();
      await loadAlerts();
      toast('规则修改已保存');
      checkAlerts(false);
    } else {
      await addAlertRule(ruleData);
      closeRuleModal();
      await loadAlerts();
      toast('提醒已保存到本机');
      checkAlerts(false);
    }
  } catch (err) {
    toast('保存失败：' + (err?.message || '数据库不可用'));
  }
}

async function toggleRule(id) {
  const rule = (S.rules || []).find((r) => Number(r.id) === Number(id));
  if (!rule) return;
  try {
    await setAlertRuleEnabled(rule.id, !Number(rule.enabled));
    await loadAlerts();
  } catch (err) { toast('更新失败：' + (err?.message || '数据库不可用')); }
}

async function deleteRule(id) {
  if (!confirm('删除这条盯盘规则？本机触发历史会保留。')) return;
  await deleteAlertRule(id);
  await loadAlerts();
  toast('已删除规则');
}

async function enableNotifications() {
  const r = await requestNotificationPermission();
  S.notify = r;
  renderNotifyState();
  toast(r.text || (r.granted ? '通知权限已开启' : '通知权限未开启'));
}

const systemDarkMq = window.matchMedia('(prefers-color-scheme: dark)');
function isDarkActive() {
  if (S.theme === 'dark') return true;
  if (S.theme === 'light') return false;
  return systemDarkMq.matches;
}
function syncDarkClass() {
  document.body.classList.toggle('is-dark', isDarkActive());
}

function applyTheme(choice) {
  S.theme = choice || 'system';
  if (S.theme === 'system') {
    document.body.removeAttribute('data-theme');
    $('themeLabel').textContent = '跟随系统';
  } else {
    document.body.dataset.theme = S.theme;
    $('themeLabel').textContent = S.theme === 'dark' ? '深色' : '浅色';
  }
  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    b.classList.toggle('btn-primary', b.dataset.themeChoice === S.theme);
  });
  syncDarkClass();
}

async function setTheme(choice) {
  applyTheme(choice);
  await setMeta('ui_theme', S.theme);
}


/* ===== 市场发现（独立 View） ===== */
function boardForTheme(theme) {
  return (S.discoveryQuotes?.items || []).find((x) => x.code === theme.boardCode) || null;
}

function matchThemeFunds(theme, limit = 4) {
  const list = S.fundList || [];
  const seen = new Set();
  const hits = [];
  for (const f of list) {
    if (!f || !f.code || !f.name) continue;
    if (f.fund_type !== '指数型-股票') continue;
    if (/[C]$/.test(f.name)) continue; // 同组优先展示 A 类，避免重复
    let score = 0;
    for (const kw of (theme.fundKeywords || [])) {
      if (f.name.includes(kw)) score++;
    }
    if (!score) continue;
    const key = f.name.replace(/[ACDE]$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ code: f.code, name: f.name, score });
  }
  hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  return hits.slice(0, limit);
}

function discoveryTimeText(at) {
  if (!at) return '—';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function renderDiscoveryFilters() {
  const box = $('discoveryFilters');
  if (!box) return;
  const validIds = new Set(DISCOVERY_CATEGORIES.map((x) => x.id));
  if (!validIds.has(S.discoveryCategory)) S.discoveryCategory = 'all'; // 兼容旧版本留下的分类 id
  box.innerHTML = DISCOVERY_CATEGORIES.map((c) =>
    '<button class="chip' + (c.id === S.discoveryCategory ? ' active' : '') +
    '" data-category="' + esc(c.id) + '">' + esc(c.name) + '</button>').join('');
}

function renderDiscovery() {
  const list = $('discoveryList');
  if (!list) return;
  renderDiscoveryFilters();
  const themes = DISCOVERY_THEMES.filter((x) => S.discoveryCategory === 'all' || x.category === S.discoveryCategory);
  const meta = $('discoveryMeta');
  if (meta) {
    meta.innerHTML = '<span>' + themes.length + ' 个细分赛道</span><span>' +
      (S.discoveryAt ? '板块行情 ' + discoveryTimeText(S.discoveryAt) : '行情读取中') + '</span>';
  }
  if (!themes.length) {
    list.innerHTML = '<div class="empty">没有匹配的赛道。</div>';
    return;
  }
  list.innerHTML = themes.map((theme) => {
    const q = boardForTheme(theme);
    const pctClass = q && q.pct != null ? (q.pct > 0 ? 'up' : (q.pct < 0 ? 'down' : 'flat')) : 'flat';
    return '<button class="discovery-card" data-theme="' + esc(theme.id) + '">' +
      '<div class="discovery-card-head"><div class="discovery-card-title">' +
        '<b>' + esc(theme.name) + '</b><small>' + esc(theme.tag) + '</small></div>' +
        '<div class="discovery-quote"><b class="num ' + pctClass + '">' +
          (q ? formatBoardPct(q.pct) : '—') + '</b><small>' +
          (q ? '板块 ' + formatBoardPrice(q.price) : '行情待接入') + '</small></div></div>' +
      '<p class="discovery-card-brief">' + esc(theme.brief) + '</p>' +
      '<div class="discovery-card-foot"><span class="tag">' + esc(theme.tag) + '</span>' +
        (q && q.up != null ? '<span>上涨 ' + q.up + ' · 下跌 ' + (q.down ?? '—') + '</span>' : '') +
        '<span>看逻辑 ›</span></div></button>';
  }).join('');
}

async function loadDiscovery(force = false) {
  if (S.discoveryLoading) return;
  if (!force && S.discoveryQuotes) {
    renderDiscovery();
    return;
  }
  S.discoveryLoading = true;
  S.discoveryError = '';
  renderDiscovery();
  const codes = DISCOVERY_THEMES.map((x) => x.boardCode);
  const quoteTask = fetchBoardQuotes(codes).then((r) => r).catch((err) => {
    console.warn('读取板块行情失败', err);
    S.discoveryError = '板块行情暂不可用，请检查网络后刷新';
    return null;
  });
  const fundTask = (S.fundList ? Promise.resolve(S.fundList) : getFundList().then((list) => {
    S.fundList = list;
    return list;
  }).catch(() => null));
  const quotes = await quoteTask;
  S.discoveryQuotes = quotes;
  S.discoveryAt = quotes?.at || null;
  S.discoveryLoading = false;
  renderDiscovery();
  fundTask.then(() => {
    if (S.view === 'discoveryDetail') renderDiscoveryDetail();
  }).catch(() => {});
  if (S.discoveryError && $('discoveryMeta')) {
    $('discoveryMeta').innerHTML = '<span>' + DISCOVERY_THEMES.length + ' 个细分赛道</span><span>' +
      esc(S.discoveryError) + '</span>';
  }
}

function newsForTheme(theme) {
  const words = [theme.name, ...(theme.fundKeywords || [])];
  return (S.news || []).filter((item) => {
    const text = String((item.title_zh || item.title || '') + ' ' +
      (item.summary_zh || item.summary || ''));
    return words.some((word) => word && text.includes(word));
  }).slice(0, 3);
}

function renderDiscoveryDetail() {
  const theme = S.detailTheme;
  const body = $('discoveryDetailBody');
  if (!body || !theme) return;
  const q = boardForTheme(theme);
  const pctClass = q && q.pct != null ? (q.pct > 0 ? 'up' : (q.pct < 0 ? 'down' : 'flat')) : 'flat';
  const funds = matchThemeFunds(theme);
  const events = newsForTheme(theme);
  $('discoveryDetailTitle').textContent = theme.name;
  $('discoveryDetailTag').textContent = theme.tag;
  body.innerHTML =
    '<div class="card discovery-detail-card">' +
      '<div class="discovery-card-head"><div class="discovery-card-title"><b>' + esc(theme.name) +
        '</b><small>' + esc(theme.tag) + ' · ' + esc(theme.boardCode) + '</small></div>' +
        '<div class="discovery-quote"><b class="num ' + pctClass + '">' +
          (q ? formatBoardPct(q.pct) : '—') + '</b><small>板块 ' +
          (q ? formatBoardPrice(q.price) : '—') + '</small></div></div>' +
      '<p class="discovery-card-brief">' + esc(theme.brief) + '</p>' +
    '</div>' +
    '<div class="card discovery-detail-card"><h3>赛道逻辑</h3><p>' + esc(theme.thesis) + '</p></div>' +
    '<div class="card discovery-detail-card"><h3>观察信号</h3><ul class="discovery-watch">' +
      (theme.watch || []).map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div>' +
    '<div class="card discovery-detail-card"><h3>相关基金（非推荐）</h3>' +
      (funds.length ? funds.map((f) =>
        '<button class="discovery-fund-row" data-fund-code="' + esc(f.code) + '">' +
          '<div class="discovery-fund-main"><b>' + esc(f.name) + '</b><small>' + esc(f.code) +
          ' · 指数型基金</small></div><span class="go">查看 ›</span></button>').join('')
        : '<p>暂未在真实基金名单中匹配到对应指数基金，可去基金页按关键词继续搜索。</p>') +
      '<p class="card-note">按基金名称匹配，只作研究线索；不代表纯赛道敞口，也不构成买入建议。</p></div>' +
    '<div class="card discovery-detail-card"><h3>近期公开事件</h3>' +
      (events.length ? events.map((e) =>
        '<div class="discovery-event"><b>' + esc(e.title_zh || e.title || '') + '</b><small>' +
          esc(formatNewsTime(e.published_at || e.published || e.created_at || '')) + '</small></div>').join('')
        : '<p>事件页暂未匹配到本赛道的公开消息。可以继续观察上面的产业信号，不要用单条消息替代研究。</p>') +
    '</div>' +
    '<div class="discovery-risk"><b>风险提示：</b>' + esc(theme.risk) +
      '<br>本页只做信息整理，不预测涨跌、不推荐具体基金。</div>';
}

async function openDiscoveryDetail(id) {
  const theme = themeById(id);
  if (!theme) return;
  S.detailTheme = theme;
  S.discoveryFrom = 'discovery';
  switchView('discoveryDetail');
  if (!S.discoveryQuotes) await loadDiscovery();
  if (!S.fundList) {
    try { S.fundList = await getFundList(); } catch (_) { /* 允许无基金名单 */ }
  }
  renderDiscoveryDetail();
}

function syncTopbarHeight() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  document.documentElement.style.setProperty('--topbar-h', bar.offsetHeight + 'px');
}

function switchView(name) {
  S.view = name;
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.dataset.view === name);
  });
  document.querySelectorAll('.tab').forEach((b) => {
    const tabName = b.dataset.tab;
    b.classList.toggle('active', tabName === name ||
      (tabName === 'funds' && (name === 'alerts' || name === 'fundDetail' || name === 'monitor' || name === 'browse' || name === 'rank')) ||
      (tabName === 'bookkeeping' && (name === 'bkImport' || name === 'bkPanel')) ||
      (tabName === 'news' && (name === 'discovery' || name === 'discoveryDetail' || name === 'newsDetail')));
  });
  window.scrollTo(0, 0);
  syncTopbarHeight();
  if (name === 'home') loadMarket();
  if (name === 'discovery') {
    if (!S.discoveryQuotes && !S.discoveryLoading) loadDiscovery();
    else renderDiscovery();
  }
  if (name === 'discoveryDetail') renderDiscoveryDetail();
  if (name === 'news') {
    // 切换 Tab 只读本次启动已抓取的事件，避免把“最近刷新”改成更晚的时间。
    if (!S.news.length && !S.newsLoading) loadNews(false, S.lastRefresh || S.newsAt);
    else renderNews();
  }
  if (name === 'alerts') loadAlerts().then(() => checkAlerts(false));
  if (name === 'monitor') openMonitor();
  if (name === 'browse') openBrowse();
  if (name === 'rank') {
    const opt = pendingRankOpt;
    pendingRankOpt = null;
    openRank(opt);
  }
  if (name === 'bookkeeping') openBookkeeping();
  if (name === 'bkPanel') openBkPanel();
  if (name === 'bkImport') openBkImport();
  if (name === 'me') loadAlerts();
}

/* ===== 组合体检（独立 View，方案 A） ===== */
async function openAnalysis(from) {
  S.analysisFrom = from || S.view;
  renderAnalysis(buildReport(S.holdings));
  switchView('analysis');

  const rows = (S.holdings || []).filter((h) => h.status === 'holding');
  const detailBox = $('analysisDetail');
  if (!rows.length || !detailBox) return;

  // 并行拉取每只基金的详细数据（含小白科普）；单只失败诚实占位，不影响其余基金与组合报告。
  const results = await Promise.all(rows.map(async (h) => {
    try {
      const detail = await fetchFundDetail(h.fund_code);
      return { h, ok: true, html: (await fundSections(h, detail, true)).join('') };
    } catch (err) {
      return { h, ok: false, err };
    }
  }));

  // 用户可能已离开本页，容器不在则放弃填充。
  const box = $('analysisDetail');
  if (!box) return;
  box.innerHTML = '<div class="pa-detail-head"><h3>每只基金详细解读（小白科普版）</h3>' +
    '<p class="pa-sub">下面是每只基金的完整分析，含大白话解释与决策框架；数据与上方组合报告一致，仅呈现客观信息，不构成买卖建议。</p></div>' +
    results.map((r) => {
      const wrap = '<div class="pa-fund-detail"><div class="pa-fund-title">' +
        esc(r.h.name) + ' <small>' + esc(r.h.fund_code) + '</small></div>';
      if (!r.ok) {
        return wrap + '<p class="muted">该基金详细数据读取失败：' +
          esc((r.err && r.err.message) || '网络异常') +
          '，可返回后重新进入组合体检再试；组合层面数据不受影响。</p></div>';
      }
      return wrap + r.html + '</div>';
    }).join('');
}

function backAnalysis() {
  switchView(S.analysisFrom || 'home');
}

/* ===== 单只基金「持仓分析」（独立 View，r5.1） ===== */
function fdRound2(n) {
  return Math.round(n * 100) / 100;
}

function updateDetailFavButton() {
  const h = S.fundDetailHolding;
  const btn = $('fundDetailFavBtn');
  if (!h || !btn) return;
  const on = S.favoriteCodes.has(String(h.fund_code));
  btn.dataset.act = on ? 'removeFav' : 'addFav';
  btn.textContent = on ? '已自选' : '加自选';
}

async function openFundDetail(h) {
  S.fundDetailHolding = h;
  S.fundDetailMode = 'simple';
  currentFdTab = 'overview';
  applyFdTab('overview');
  $('view-fundDetail').classList.remove('mode-full');
  $('fundDetailTitle').textContent = h.name;
  $('fundDetailBody').innerHTML = '<div class="loading">正在读取分析数据…</div>';
  switchView('fundDetail');
  try {
    const detail = await fetchFundDetail(h.fund_code);
    await renderFundDetail(h, detail);
  } catch (err) {
    $('fundDetailBody').innerHTML =
      '<div class="empty"><p>分析数据读取失败</p><p class="muted">' + esc(err.message || '网络异常') +
      '</p><button class="btn" data-act="fdRetry">重试</button></div>';
  }
}

async function renderFundDetail(h, detail) {
  const pz = detail.pz || {};
  const position = detail.position || {};
  const analysis = analyzeTrend(pz.Data_netWorthTrend);
  const series = normalizeSeries(pz.Data_netWorthTrend);
  S.fundDetailSeries = series;
  const stocks = Array.isArray(position.fundStocks) ? position.fundStocks : [];
  const bonds = Array.isArray(position.fundboods) ? position.fundboods
    : (Array.isArray(position.fundBonds) ? position.fundBonds : []);
  const manager = Array.isArray(pz.Data_currentFundManager) ? pz.Data_currentFundManager[0] : null;
  const perf = pz.Data_performanceEvaluation || null;
  const persent = Array.isArray(pz.Data_rateInSimilarPersent) ? pz.Data_rateInSimilarPersent : [];
  const ext = {
    similarPercent: persent.length ? persent[persent.length - 1][1] : null,
    perfScore: perf ? Number(perf.avr) : null,
    managerScore: manager && manager.power ? Number(manager.power.avr) : null,
    scaleMom: pz.Data_fluctuationScale && pz.Data_fluctuationScale.series
      && pz.Data_fluctuationScale.series.length
      ? parseFloat(pz.Data_fluctuationScale.series[pz.Data_fluctuationScale.series.length - 1].mom)
      : null
  };
  const signals = analysis.supported ? buildSignals(analysis, ext) : [];
  const extras = series.length ? fdExtras(series) : null;
  const rank = fdRankInfo(pz);

  const overview = [
    fdHeroCard(h, analysis, ext),
    fdChartCard(),
    signalSection(signals, false),
    decisionSection(h, analysis, ext, false)
  ].join('');

  const perfHtml = [
    fdPerfCard(analysis, extras),
    fdRankCard(rank, ext),
    fdRiskCard(analysis, extras)
  ].join('');

  const holdHtml = [
    h.is_watch ? '' : holdingSection(h, false),
    fdStockCard(stocks, bonds, position),
    managerSection(manager, false)
  ].join('');

  const moreHtml = [
    fdProfileCard(h, pz, rank),
    fdHolderCard(pz),
    fdFlowCard(pz),
    await newsSection(h, stocks, false),
    disclaimerSection()
  ].join('');

  $('fundDetailBody').innerHTML =
    '<div class="fd-group" data-fd-group="overview">' + overview + '</div>' +
    '<div class="fd-group" data-fd-group="perf">' + perfHtml + '</div>' +
    '<div class="fd-group" data-fd-group="hold">' + holdHtml + '</div>' +
    '<div class="fd-group" data-fd-group="archive">' + moreHtml + '</div>';
  updateDetailFavButton();
  applyFdTab(currentFdTab);
}

/* ================= 基金详情：支付宝式组件 ================= */
const FD_RANGES = [
  ['m1', '近1月', 30],
  ['m3', '近3月', 90],
  ['m6', '近6月', 180],
  ['y1', '近1年', 365],
  ['y3', '近3年', 1095]
];

function fdPctText(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
}

function fdNavText(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return v.toFixed(4);
}

function fdDateText(t) {
  if (!t || !Number.isFinite(t)) return '—';
  const d = new Date(t);
  const p = (n) => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/* 由完整净值序列派生：今年表现、历史高点、当前回撤、近一年区间位置、三年年化 */
function fdExtras(series) {
  const last = series[series.length - 1];
  let peak = series[0];
  for (const p of series) if (p.nav > peak.nav) peak = p;
  const curDd = peak.nav ? (last.nav / peak.nav - 1) * 100 : null;

  const year = new Date(last.t).getFullYear();
  const jan1 = new Date(year, 0, 1).getTime();
  let base = null;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i].t < jan1) { base = series[i]; break; }
  }
  const ytdSinceList = base == null;
  if (base == null) base = series[0];
  const ytd = base.nav ? (last.nav / base.nav - 1) * 100 : null;

  const y1Cut = last.t - 365 * 86400000;
  const yr = series.filter((p) => p.t >= y1Cut);
  const high52 = yr.length ? Math.max(...yr.map((p) => p.nav)) : null;
  const low52 = yr.length ? Math.min(...yr.map((p) => p.nav)) : null;
  const pos52 = (high52 != null && low52 != null && high52 !== low52)
    ? (last.nav - low52) / (high52 - low52) * 100 : null;

  const t3 = last.t - 1095 * 86400000;
  let b3 = null;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i].t <= t3) { b3 = series[i]; break; }
  }
  const ann3 = (b3 && b3.nav && last.t > b3.t)
    ? (Math.pow(last.nav / b3.nav, (365.25 * 86400000) / (last.t - b3.t)) - 1) * 100
    : null;

  return {
    peakNav: peak.nav, peakDate: peak.t, curDd, ytd, ytdSinceList,
    high52, low52, pos52, ann3, firstDate: series[0].t
  };
}

/* 同类排名：Data_rateInSimilarType 每条是 {x:日期, y:名次, sc:同类总数} */
function fdRankInfo(pz) {
  const arr = Array.isArray(pz.Data_rateInSimilarType) ? pz.Data_rateInSimilarType : [];
  if (!arr.length) return null;
  const last = arr[arr.length - 1];
  const rank = Number(last.y);
  const total = Number(last.sc);
  if (!Number.isFinite(rank) || !Number.isFinite(total) || !total) return null;
  const cut = last.x - 30 * 86400000;
  const recent = arr.filter((p) => p.x >= cut)
    .map((p) => Number(p.y)).filter((v) => Number.isFinite(v));
  return {
    rank, total,
    best: recent.length ? Math.min(...recent) : null,
    worst: recent.length ? Math.max(...recent) : null,
    lead: (1 - rank / total) * 100,
    date: last.x
  };
}

/* 净值走势图：以区间首个净值为虚线基准，涨红跌绿，面积填充 */
function fdChartSvg(series, days) {
  if (!series || series.length < 2) return '<div class="fd-chart-empty">暂无净值历史</div>';
  const last = series[series.length - 1];
  const cutoff = last.t - days * 86400000;
  let pts = series.filter((p) => p.t >= cutoff);
  if (pts.length < 8) pts = series.slice(-Math.min(40, series.length));
  if (pts.length < 2) return '<div class="fd-chart-empty">区间内净值点太少</div>';

  const W = 340, H = 132, pl = 8, pr = 8, ptop = 12, pbot = 14;
  const ys = pts.map((p) => p.nav);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const range = (max - min) || Math.max(0.0001, max * 0.003);
  const low = min - range * 0.10;
  const span = (max + range * 0.10) - low;
  const sx = (W - pl - pr) / (pts.length - 1);
  const yOf = (v) => ptop + (H - ptop - pbot) * (1 - (v - low) / span);
  const xy = pts.map((p, i) => [pl + i * sx, yOf(p.nav)]);
  const line = xy.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ');
  const area = line + ' ' + (pl + (pts.length - 1) * sx).toFixed(1) + ',' + (H - pbot) +
    ' ' + pl + ',' + (H - pbot);
  const rising = ys[ys.length - 1] >= ys[0];
  const stroke = rising ? '#d84a4a' : '#2e9e63';
  const fill = rising ? 'rgba(216,74,74,0.10)' : 'rgba(46,158,99,0.10)';
  const baseY = yOf(pts[0].nav).toFixed(1);
  const end = xy[xy.length - 1];
  return '<svg class="fd-chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
    '<line x1="' + pl + '" y1="' + baseY + '" x2="' + (W - pr) + '" y2="' + baseY +
      '" stroke="#c9cfda" stroke-dasharray="4 4" stroke-width="1"/>' +
    '<polygon points="' + area + '" fill="' + fill + '"/>' +
    '<polyline points="' + line + '" fill="none" stroke="' + stroke +
      '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="' + end[0].toFixed(1) + '" cy="' + end[1].toFixed(1) +
      '" r="2.8" fill="' + stroke + '"/>' +
  '</svg>';
}

function fdChartBoxHtml(rangeKey) {
  const def = FD_RANGES.find((r) => r[0] === rangeKey) || FD_RANGES[2];
  const days = def[2];
  const series = S.fundDetailSeries || [];
  if (!series.length) return '<div class="fd-chart-empty">暂无净值历史</div>';
  const last = series[series.length - 1];
  const cutoff = last.t - days * 86400000;
  let pts = series.filter((p) => p.t >= cutoff);
  if (pts.length < 8) pts = series.slice(-Math.min(40, series.length));
  const start = pts[0];
  const end = pts[pts.length - 1];
  const ret = start.nav ? (end.nav / start.nav - 1) * 100 : null;
  const hi = Math.max(...pts.map((p) => p.nav));
  const lo = Math.min(...pts.map((p) => p.nav));
  return fdChartSvg(series, days) +
    '<div class="fd-chart-axis"><span>' + fdDateText(start.t) + '</span>' +
      '<span>' + fdDateText(end.t) + '</span></div>' +
    '<div class="fd-chart-stats">' +
      '<div><span>区间涨跌</span><b class="' + (ret == null ? 'flat' : trendClass(ret)) + '">' +
        fdPctText(ret) + '</b></div>' +
      '<div><span>区间最高</span><b>' + fdNavText(hi) + '</b></div>' +
      '<div><span>区间最低</span><b>' + fdNavText(lo) + '</b></div>' +
    '</div>';
}

function fdChartCard() {
  const range = S.fdChartRange || 'm3';
  return '<div class="fd-card fd-chartcard">' +
    '<div class="fd-chart-head"><h3>净值走势</h3><div class="fd-ranges">' +
      FD_RANGES.map(([k, label]) => '<button type="button" data-fd-range="' + k + '"' +
        (k === range ? ' class="active"' : '') + '>' + label + '</button>').join('') +
    '</div></div>' +
    '<div id="fdChartBox">' + fdChartBoxHtml(range) + '</div>' +
    '<p class="fd-note">曲线按公开历史单位净值绘制，虚线为区间起点净值；仅为历史数据，不代表未来。</p>' +
  '</div>';
}

/* 切换走势区间：只重绘图与统计，不重建整页 */
function renderFdChart(rangeKey) {
  const box = $('fdChartBox');
  if (!box) return;
  S.fdChartRange = rangeKey;
  box.innerHTML = fdChartBoxHtml(rangeKey);
  for (const b of $('fundDetailBody').querySelectorAll('[data-fd-range]')) {
    b.classList.toggle('active', b.dataset.fdRange === rangeKey);
  }
}

/* 头部行情卡：净值大字 + 日涨跌 + 阶段涨幅四宫格（持仓再叠加市值/收益） */
function fdHeroCard(h, a, ext) {
  const r = a.supported ? (a.returns || {}) : {};
  const nav = h.nav_scaled == null ? '—' : formatNav(h.nav_scaled);
  const pct = formatPctScaled(h.daily_pct_scaled);
  const cls = trendClass(h.daily_pct_scaled);
  const tag = h.is_watch
    ? '<span class="fd-h-tag watch">自选观察 · 未持有</span>'
    : '<span class="fd-h-tag hold">持仓中</span>';
  let holdStrip = '';
  if (!h.is_watch) {
    const mv = h.nav_scaled == null ? null : marketValueCents(h.shares_scaled, h.nav_scaled);
    const profit = mv == null ? null : mv - (h.cost_cents || 0);
    holdStrip = '<div class="fd-h-hold">' +
      '<div><span>持有市值</span><b>' + (mv == null ? '—' : formatMoney(mv)) + '</b></div>' +
      '<div><span>持有收益</span><b class="' + trendClass(profit) + '">' +
        (profit == null ? '—' : formatMoney(profit, true)) + '</b></div>' +
      '<div><span>收益率</span><b class="' + trendClass(profit) + '">' +
        formatRatioPct(profit, h.cost_cents) + '</b></div></div>';
  }
  const grid = [['近1月', r.m1], ['近3月', r.m3], ['近1年', r.y1], ['近3年', r.y3]]
    .map(([k, v]) => '<div class="fd-hg-item"><span>' + k + '</span><b class="' +
      (v == null ? 'flat' : trendClass(v)) + '">' + fdPctText(v) + '</b></div>').join('');
  return '<div class="fd-card fd-hero">' +
    '<div class="fd-h-top">' + tag +
      '<span class="fd-h-type">' + esc(h.fund_type || '基金') + ' · ' + esc(h.fund_code) + '</span>' +
    '</div>' +
    '<div class="fd-h-main"><div class="fd-h-nav"><small>最新净值</small><b>' + nav + '</b></div>' +
      '<div class="fd-h-pct ' + cls + '"><b>' + pct + '</b><small>日涨跌幅</small></div></div>' +
    '<div class="fd-h-meta">净值日期 ' + esc(h.nav_date || '—') + ' · 盘中估值 ' +
      (h.gsz_scaled == null ? '暂无公开估值' : formatNav(h.gsz_scaled) + ' ' +
        formatPctScaled(h.gsz_pct_scaled)) + '</div>' +
    holdStrip +
    '<div class="fd-h-grid">' + grid + '</div>' +
    '<p class="fd-note">没有稳定公开盘中估值时，只显示最新正式净值，不拿旧数据冒充实时行情。</p>' +
  '</div>';
}

/* 业绩：阶段涨跌 + 今年表现 + 三年年化 */
function fdPerfCard(a, extras) {
  if (!a.supported) {
    return '<div class="fd-card"><h3>业绩表现</h3><p class="muted">暂无足够历史净值数据。</p></div>';
  }
  const r = a.returns || {};
  const items = [
    ['近1周', r.w1], ['近1月', r.m1], ['近3月', r.m3],
    ['近6月', r.m6], ['近1年', r.y1], ['近3年', r.y3],
    [extras && extras.ytdSinceList ? '成立以来' : '今年以来', extras ? extras.ytd : null],
    ['近3年年化', extras ? extras.ann3 : null]
  ];
  return '<div class="fd-card"><h3>业绩表现</h3>' +
    '<div class="fd-perf">' + items.map(([k, v]) => {
      const c = v == null ? 'flat' : trendClass(v);
      return '<div class="fd-perf-item"><span>' + k + '</span><b class="' + c + '">' +
        fdPctText(v) + '</b><i class="fd-perf-bar ' + c + '" style="width:' +
        Math.min(100, Math.abs(Number(v) || 0) * 2).toFixed(0) + '%"></i></div>';
    }).join('') + '</div>' +
    '<p class="fd-note">区间收益以公开历史净值计算；成立不足的区间按实际已有数据折算。</p>' +
  '</div>';
}

/* 同类排名：名次 / 总数 + 同类位置条 */
function fdRankCard(rank, ext) {
  if (!rank) {
    return '<div class="fd-card"><h3>同类排名</h3><p class="muted">数据源暂未提供同类排名。</p></div>';
  }
  const posPct = Math.max(0, Math.min(100, (rank.rank / rank.total) * 100));
  return '<div class="fd-card"><h3>同类排名</h3>' +
    '<div class="fd-rank-top"><b>第 ' + rank.rank + ' 名</b>' +
      '<span>同类共 ' + rank.total + ' 只 · ' + fdDateText(rank.date) + '</span></div>' +
    '<div class="fd-rank-track"><i style="left:' + posPct.toFixed(1) + '%"></i></div>' +
    '<div class="fd-rank-scale"><span>第1名</span><span>末尾</span></div>' +
    fdRows([
      ['跑赢同类的比例', rank.lead.toFixed(2) + '%（越高越靠前）'],
      ['近1月最好名次', rank.best == null ? '—' : '第 ' + rank.best + ' 名'],
      ['近1月最差名次', rank.worst == null ? '—' : '第 ' + rank.worst + ' 名'],
      ['业绩评价综合分', Number.isFinite(ext && ext.perfScore) ? ext.perfScore.toFixed(1) + ' / 100' : '—']
    ]) +
  '</div>';
}

/* 风险：回撤、波动、连跌、均线、历史高点与区间位置 */
function fdRiskCard(a, extras) {
  if (!a.supported) return '';
  const mdd = a.maxDrawdown || null;
  const maText2 = (ma) => (ma == null ? '数据不足'
    : (ma.above ? '在上方 ' : '在下方 ') + (ma.gapPct > 0 ? '+' : '') + ma.gapPct + '%');
  const rows = [
    ['历史最大回撤', mdd ? mdd.pct + '%（' + fdDateText(mdd.peakT) + ' → ' + fdDateText(mdd.troughT) + '）' : '—'],
    ['历史最高净值', extras ? fdNavText(extras.peakNav) + '（' + fdDateText(extras.peakDate) + '）' : '—'],
    ['当前较高点回撤', extras ? fdPctText(extras.curDd) : '—'],
    ['近20日年化波动', a.vol20 == null ? '—' : a.vol20 + '%'],
    ['近60日年化波动', a.vol60 == null ? '—' : a.vol60 + '%'],
    ['当前连跌 / 历史最长', a.streak.current + ' / ' + a.streak.longest + ' 个净值日'],
    ['20日均线', maText2(a.ma20)],
    ['60日均线', maText2(a.ma60)],
    ['250日均线（年线）', maText2(a.ma250)]
  ];
  const pos52 = extras && extras.pos52 != null
    ? '<div class="fd-range52"><div class="fd-range52-head"><span>近一年区间位置</span><b>' +
      extras.pos52.toFixed(0) + '%</b></div><div class="fd-range52-track"><i style="left:' +
      Math.max(0, Math.min(100, extras.pos52)).toFixed(1) + '%"></i></div>' +
      '<div class="fd-range52-scale"><span>最低 ' + fdNavText(extras.low52) +
      '</span><span>最高 ' + fdNavText(extras.high52) + '</span></div></div>'
    : '';
  return '<div class="fd-card"><h3>回撤与风险</h3>' + pos52 + fdRows(rows) +
    '<p class="fd-note">以上均基于历史净值计算，只描述过去，不预测未来。</p></div>';
}

/* 持仓：行业分布条 + 前十大重仓（含占净值条）+ 债券 */
function fdStockCard(stocks, bonds, etf) {
  let html = '<div class="fd-card"><h3>前十大重仓股</h3>';
  if (!stocks.length) {
    html += '<p class="muted">该基金暂未披露股票重仓。';
    if (etf && etf.ETFCODE) {
      html += '它是 ETF 联接基金，股票仓位集中在目标 ETF「' + esc(etf.ETFSHORTNAME || '') +
        '（' + esc(etf.ETFCODE) + '）」，个股明细请看该 ETF 的持仓。';
    }
    html += '</p>';
  } else {
    const indMap = {};
    let top10Sum = 0;
    stocks.forEach((s) => {
      const ind = s.INDEXNAME || '其他';
      const w = parseFloat(s.JZBL || 0) || 0;
      indMap[ind] = (indMap[ind] || 0) + w;
      top10Sum += w;
    });
    const indSorted = Object.entries(indMap).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxInd = indSorted.length ? indSorted[0][1] : 1;
    const maxW = Math.max.apply(null, stocks.map((s) => parseFloat(s.JZBL || 0) || 0));
    const barW = (w) => Math.max(2, Math.min(100, maxW ? (w / maxW) * 100 : 0)).toFixed(1);
    html += '<div class="fd-sub-head"><b>行业分布</b><span>前十大合计占净值 ' +
      top10Sum.toFixed(2) + '%</span></div>' +
      '<div class="fd-indbars">' + indSorted.map(([ind, w]) =>
        '<div class="fd-indbar"><span>' + esc(ind) + '</span><div class="fd-bar"><i style="width:' +
        Math.max(2, (w / maxInd) * 100).toFixed(1) + '%"></i></div><b>' + w.toFixed(2) + '%</b></div>').join('') +
      '</div>' +
      '<div class="fd-sub-head"><b>明细</b><span>季报披露，有滞后</span></div>' +
      '<div class="fd-holdlist">' + stocks.map((s, i) => {
        const w = parseFloat(s.JZBL || 0) || 0;
        const chg = s.PCTNVCHGTYPE || '';
        const chgVal = s.PCTNVCHG ? ' ' + s.PCTNVCHG + '%' : '';
        return '<div class="fd-holdrow"><span class="fd-hr-no">' + (i + 1) + '</span>' +
          '<div class="fd-hr-main"><b>' + esc(s.GPJC) + '</b><small>' + esc(s.GPDM || '') +
          ' · ' + esc(s.INDEXNAME || '—') + '</small>' +
          '<div class="fd-bar"><i style="width:' + barW(w) + '%"></i></div></div>' +
          '<div class="fd-hr-val"><b>' + w.toFixed(2) + '%</b><small class="' +
          (/增|加/.test(chg) ? 'up' : (/减|降/.test(chg) ? 'down' : 'flat')) + '">' +
          esc(chg ? chg + chgVal : '—') + '</small></div></div>';
      }).join('') + '</div>';
  }
  if (bonds.length) {
    html += '<div class="fd-sub-head"><b>债券持仓</b><span>前 ' + Math.min(10, bonds.length) + ' 只</span></div>' +
      '<div class="fd-holdlist">' + bonds.slice(0, 10).map((b) => {
        const nm = b.ZQMC || b.BONDJC || b.NAME || '—';
        const cd = b.ZQDM || b.BONDCODE || b.CODE || '';
        const w = b.ZJZBL || b.JZBL || b.PCTNV || '';
        return '<div class="fd-holdrow"><div class="fd-hr-main"><b>' + esc(nm) +
          '</b><small>' + esc(cd) + '</small></div><div class="fd-hr-val"><b>' +
          esc(w === '' ? '—' : w + '%') + '</b></div></div>';
      }).join('') + '</div>';
  }
  return html + '<p class="fd-note">重仓数据来自定期报告，不代表当前实时持仓。</p></div>';
}

/* 档案：类型、规模、数据起点、费率、起购、股票仓位、同类排名 */
function fdProfileCard(h, pz, rank) {
  const rows = [
    ['基金代码', esc(h.fund_code)],
    ['基金类型', esc(h.fund_type || '—')],
    ['最新规模', '—']
  ];
  const scale = pz.Data_fluctuationScale;
  if (scale && Array.isArray(scale.series) && scale.series.length) {
    const last = scale.series[scale.series.length - 1];
    rows[2][1] = fdRound2(Number(last.y)).toFixed(2) + ' 亿元（环比 ' + esc(last.mom) + '）';
  }
  const series = S.fundDetailSeries || [];
  if (series.length) rows.push(['净值数据起点', fdDateText(series[0].t)]);
  if (rank) rows.push(['同类排名', '第 ' + rank.rank + ' / ' + rank.total + ' 名']);
  const rate = parseFloat(pz.fund_Rate);
  const srcRate = parseFloat(pz.fund_sourceRate);
  if (Number.isFinite(rate)) {
    rows.push(['申购费率', rate.toFixed(2) + '%' +
      (Number.isFinite(srcRate) ? '（原 ' + srcRate.toFixed(2) + '%）' : '')]);
  }
  const minsg = parseFloat(pz.fund_minsg);
  if (Number.isFinite(minsg)) rows.push(['起购金额', minsg + ' 元']);
  const pos = Array.isArray(pz.Data_fundSharesPositions) ? pz.Data_fundSharesPositions : [];
  if (pos.length) {
    const lastPos = pos[pos.length - 1];
    const v = Array.isArray(lastPos) ? Number(lastPos[1]) : Number(lastPos.y);
    if (Number.isFinite(v)) rows.push(['最新股票仓位', v.toFixed(2) + '%']);
  }
  return '<div class="fd-card"><h3>基金档案</h3>' + fdRows(rows) +
    '<p class="fd-note">费率与起购金额取自公开页面，实际以销售平台为准。</p></div>';
}

/* 持有人结构 + 资产配置 */
function fdHolderCard(pz) {
  const holder = pz.Data_holderStructure;
  const alloc = pz.Data_assetAllocation;
  let html = '<div class="fd-card"><h3>持有人与资产配置</h3>';
  if (alloc && Array.isArray(alloc.series) && Array.isArray(alloc.categories)
      && alloc.categories.length) {
    const idx = alloc.categories.length - 1;
    html += '<div class="fd-sub-head"><b>资产配置</b><span>' + esc(alloc.categories[idx]) + '</span></div>' +
      '<div class="fd-indbars">' + alloc.series.filter((s) => s.name !== '净资产')
        .map((s) => {
          const v = Number(s.data[idx]) || 0;
          return '<div class="fd-indbar"><span>' + esc(s.name) + '</span><div class="fd-bar">' +
            '<i style="width:' + Math.min(100, v).toFixed(1) + '%"></i></div><b>' + v.toFixed(2) + '%</b></div>';
        }).join('') + '</div>';
  }
  if (holder && Array.isArray(holder.series) && Array.isArray(holder.categories)
      && holder.categories.length) {
    const idx = holder.categories.length - 1;
    html += '<div class="fd-sub-head"><b>持有人结构</b><span>' + esc(holder.categories[idx]) + '</span></div>' +
      '<div class="fd-indbars">' + holder.series.map((s) => {
        const v = Number(s.data[idx]) || 0;
        return '<div class="fd-indbar"><span>' + esc(s.name) + '</span><div class="fd-bar">' +
          '<i style="width:' + Math.min(100, v).toFixed(1) + '%"></i></div><b>' + v.toFixed(2) + '%</b></div>';
      }).join('') + '</div>';
  }
  if (html === '<div class="fd-card"><h3>持有人与资产配置</h3>') {
    return '<div class="fd-card"><h3>持有人与资产配置</h3><p class="muted">数据源暂未提供。</p></div>';
  }
  return html + '<p class="fd-note">季度披露数据，存在滞后。</p></div>';
}

/* 份额变化：最近四期申购 / 赎回 / 总份额（亿份） */
function fdFlowCard(pz) {
  const d = pz.Data_buySedemption;
  if (!d || !Array.isArray(d.series) || !Array.isArray(d.categories) || !d.categories.length) {
    return '';
  }
  const idxs = [];
  for (let i = Math.max(0, d.categories.length - 4); i < d.categories.length; i += 1) idxs.push(i);
  const pick = (name) => {
    const s = d.series.find((x) => x.name === name);
    return s && Array.isArray(s.data) ? s.data : [];
  };
  const buy = pick('期间申购');
  const sell = pick('期间赎回');
  const total = pick('总份额');
  const fmt = (arr, i) => {
    const v = Number(arr[i]);
    return Number.isFinite(v) ? v.toFixed(2) : '—';
  };
  return '<div class="fd-card"><h3>份额变化</h3>' +
    '<div class="fd-flowtable">' +
      '<div class="fd-ft-row fd-ft-head"><span>报告期</span><span>申购</span><span>赎回</span><span>总份额</span></div>' +
      idxs.reverse().map((i) => '<div class="fd-ft-row"><span>' + esc(d.categories[i]) +
        '</span><span class="up">' + fmt(buy, i) + '</span><span class="down">' + fmt(sell, i) +
        '</span><span>' + fmt(total, i) + '</span></div>').join('') +
    '</div><p class="fd-note">单位亿份；申购多说明资金在进，赎回多说明资金在撤。</p></div>';
}

/* 详情页标签切换：只显示当前分组，顶部标签高亮 */
let currentFdTab = 'overview';

function applyFdTab(tab) {
  currentFdTab = tab || 'overview';
  for (const g of $('fundDetailBody').querySelectorAll('.fd-group')) {
    g.hidden = g.dataset.fdGroup !== currentFdTab;
  }
  for (const t of $('fundDetailTabs').querySelectorAll('.fd-tab')) {
    t.classList.toggle('active', t.dataset.fdTab === currentFdTab);
  }
}

// 单只基金的 section 数据准备 + 渲染。
// detailed=false（单只「持仓分析」页）：只摆客观数据，不输出大白话科普、用途标签与决策框架；
// detailed=true（「组合体检」里的详细解读）：在数据之外给出小白科普、用途标签与完整决策框架。
async function fundSections(h, detail, detailed) {
  const pz = detail.pz || {};
  const position = detail.position || {};
  const analysis = analyzeTrend(pz.Data_netWorthTrend);
  const stocks = Array.isArray(position.fundStocks) ? position.fundStocks : [];
  const bonds = Array.isArray(position.fundboods) ? position.fundboods
    : (Array.isArray(position.fundBonds) ? position.fundBonds : []);
  const manager = Array.isArray(pz.Data_currentFundManager) ? pz.Data_currentFundManager[0] : null;
  const perf = pz.Data_performanceEvaluation || null;
  const assetAlloc = pz.Data_assetAllocation || null;
  const scale = pz.Data_fluctuationScale || null;
  const holder = pz.Data_holderStructure || null;
  const persent = Array.isArray(pz.Data_rateInSimilarPersent) ? pz.Data_rateInSimilarPersent : [];
  const similarPercent = persent.length ? persent[persent.length - 1][1] : null;
  const scaleMom = scale && scale.series && scale.series.length
    ? parseFloat(scale.series[scale.series.length - 1].mom) : null;
  const ext = {
    similarPercent,
    perfScore: perf ? Number(perf.avr) : null,
    managerScore: manager && manager.power ? Number(manager.power.avr) : null,
    scaleMom
  };
  const signals = analysis.supported ? buildSignals(analysis, ext) : [];

  // 每个板块包一层 fd-group，由顶部标签切换显隐，避免整页一直往下滚。
  const grouped = [
    ['overview', holdingSection(h, detailed)],
    ['overview', signalSection(signals, detailed)],
    ['perf', periodSection(analysis, detailed)],
    ['perf', riskSection(pz.Data_netWorthTrend, analysis, detailed)],
    ['hold', stocksSection(stocks, bonds, detailed)],
    ['hold', managerSection(manager, detailed)],
    ['more', basicSection(h, scale, assetAlloc, holder, similarPercent, detailed)],
    ['more', await newsSection(h, stocks, detailed)],
    ['overview', decisionSection(h, analysis, ext, detailed)],
    ['more', disclaimerSection()]
  ];
  if (!detailed) return grouped.map(([, html]) => html);
  return grouped.map(([group, html]) =>
    '<div class="fd-group" data-fd-group="' + group + '">' + html + '</div>');
}

// 核心决策模块：买 / 卖 / 拿 三个动作各自的「在赌什么 + 成立条件 + 反证 + 代价」，外加三步自测。
// 仍不替用户下结论，而是把每个动作成立需要的数据条件摆清楚，让用户对照自己的情况对号入座。
function decisionSection(h, analysis, ext, detailed) {
  ext = ext || {};
  if (h.is_watch) {
    const r = analysis.returns || {};
    const mdd = analysis.maxDrawdown || null;
    const maText = (ma) => (ma == null ? '数据不足'
      : '在' + ma.n + '日均线' + (ma.above ? '上方' : '下方') + ' ' + (ma.gapPct > 0 ? '+' : '') + ma.gapPct + '%');
    const retText = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v + '%');
    return '<div class="fd-card fd-decision-simple"><h3>关注参考数据（客观）</h3>' +
      '<div class="fd-ds-group"><b>阶段表现</b><ul>' +
        '<li>近1月 ' + retText(r.m1) + '、近3月 ' + retText(r.m3) + '</li>' +
        '<li>近1年 ' + retText(r.y1) + '</li>' +
        '<li>' + (Number.isFinite(ext.similarPercent)
          ? '同类领先比例 ' + fdRound2(ext.similarPercent) + '%（数字越小越靠后）' : '同类排名数据不足') + '</li></ul></div>' +
      '<div class="fd-ds-group"><b>风险与位置</b><ul>' +
        '<li>' + (mdd ? '历史最大回撤 ' + mdd.pct + '%' : '最大回撤数据不足') + '</li>' +
        '<li>' + (analysis.vol60 != null ? '近60日年化波动 ' + analysis.vol60 + '%' : '波动数据不足') + '</li>' +
        '<li>短期位置：' + maText(analysis.ma20) + '</li></ul></div>' +
      '<p class="fd-note">这只是自选观察，没有买入成本，所以不算回本价、浮盈浮亏和补仓摊薄。</p></div>';
  }
  const costNavScaled = h.shares_scaled ? roundDiv(h.cost_cents * 1000000, h.shares_scaled) : null;
  const needPct = (costNavScaled != null && h.nav_scaled)
    ? fdRound2((costNavScaled / h.nav_scaled - 1) * 100) : null;
  const r = analysis.returns || {};
  const mdd = analysis.maxDrawdown || null;
  const maText = (ma) => (ma == null ? '数据不足'
    : '在' + ma.n + '日均线' + (ma.above ? '上方' : '下方') + ' ' + (ma.gapPct > 0 ? '+' : '') + ma.gapPct + '%');
  const mv = h.nav_scaled == null ? null : marketValueCents(h.shares_scaled, h.nav_scaled);
  const profit = mv == null ? null : mv - (h.cost_cents || 0);
  const pctOfCost = (h.cost_cents && profit != null) ? fdRound2(profit / h.cost_cents * 100) : null;
  const retText = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v + '%');

  const needLine = needPct == null ? '回本：—'
    : (needPct > 0 ? '回本需涨 +' + needPct + '%'
      : '已在成本上方 +' + Math.abs(needPct) + '%，无需回本');
  const mddLine = mdd ? '历史最大回撤 ' + mdd.pct + '%' : '最大回撤数据不足';
  const volLine = analysis.vol60 != null ? '近60日年化波动 ' + analysis.vol60 + '%' : '波动数据不足';
  const profitLine = profit == null ? '当前 —'
    : (profit >= 0 ? '浮盈 ' + formatMoney(profit, true) + '（+' + pctOfCost + '%）'
      : '浮亏 ' + formatMoney(profit) + '（' + pctOfCost + '%）');
  const rankLine = Number.isFinite(ext.similarPercent)
    ? '同类领先比例 ' + fdRound2(ext.similarPercent) + '%（数字越小越靠后）'
    : '同类排名数据不足';

  // 简洁版（单只「持仓分析」页）：只摆三个动作对应的真实数据，不做框架科普。
  if (!detailed) {
    return '<div class="fd-card fd-decision-simple"><h3>决策参考数据（客观）</h3>' +
      '<div class="fd-ds-group"><b>持有 / 回本</b><ul>' +
        '<li>' + needLine + '</li><li>' + mddLine + '</li><li>' + volLine + '</li></ul></div>' +
      '<div class="fd-ds-group"><b>补仓 / 位置</b><ul>' +
        '<li>短期位置：' + maText(analysis.ma20) + '</li>' +
        '<li>中期位置：' + maText(analysis.ma60) + '</li>' +
        '<li>' + mddLine + '，对照现在回撤水平</li></ul></div>' +
      '<div class="fd-ds-group"><b>卖出 / 现状</b><ul>' +
        '<li>' + profitLine + '</li>' +
        '<li>近1月 ' + retText(r.m1) + '、近3月 ' + retText(r.m3) + '</li>' +
        '<li>' + rankLine + '</li></ul></div></div>';
  }

  return '<div class="fd-card fd-decision"><h3>我到底该怎么选？三个动作对照</h3>' +
    '<div class="fd-decision-intro">上面的客观数据都看完了，到这里对号入座。每个动作都写清「在赌什么、什么条件成立、什么是反证、代价是什么」，并配上你这只基金的真实数据；最终选哪个由你自己判断，App 不替你下结论。</div>' +
    '<div class="fd-actions">' +
    // 拿着不动
    '<div class="fd-action"><div class="fd-act-name">拿着不动</div>' +
      '<p class="fd-act-logic">在赌：赛道长期逻辑没坏，熬过周期等它回来</p>' +
      '<div class="fd-ok"><b>这些成立才说得通</b><ul>' +
        '<li>重仓的还是行业龙头，长期需求没被证伪</li>' +
        '<li>这笔钱 1–3 年不用，能扛住上蹿下跳</li>' +
        '<li>经理没换、投资风格没漂移</li></ul></div>' +
      '<div class="fd-warn"><b>出现这些就别硬扛</b><ul>' +
        '<li>行业订单/业绩连续暴雷、需求明确收缩</li>' +
        '<li>规模逼近清盘线、经理突然更换</li></ul></div>' +
      '<div class="fd-data"><b>对应你的真实数据</b><ul>' +
        '<li>' + (needPct == null ? '回本：—' : (needPct > 0 ? '回本需涨 +' + needPct + '%'
          : '已在成本上方 +' + Math.abs(needPct) + '%，无需回本')) + '</li>' +
        '<li>' + (mdd ? '历史最大回撤 ' + mdd.pct + '%，要扛得住这种跌' : '最大回撤数据不足') + '</li>' +
        '<li>' + (analysis.vol60 != null ? '近60日年化波动 ' + analysis.vol60 + '%' : '波动数据不足') + '</li>' +
      '</ul></div></div>' +
    // 补仓 / 买入
    '<div class="fd-action"><div class="fd-act-name">补仓 / 买入</div>' +
      '<p class="fd-act-logic">在赌：现在是相对低位，便宜多攒份额，反弹时更快回本</p>' +
      '<div class="fd-ok"><b>必须同时满足</b><ul>' +
        '<li>基金本身没坏（逻辑、经理、规模都健康），这是前提</li>' +
        '<li>当前在相对低位（净值在均线下方、回撤已较深）</li>' +
        '<li>用的是闲钱、短期不用，且分批而不是一把梭</li></ul></div>' +
      '<div class="fd-warn"><b>这些情况别补</b><ul>' +
        '<li>基本面在恶化还补＝往漏水的船里加水</li>' +
        '<li>用生活费、急用钱补，或想一次抄到底</li></ul></div>' +
      '<div class="fd-data"><b>对应你的真实数据</b><ul>' +
        '<li>短期位置：' + maText(analysis.ma20) + '</li>' +
        '<li>中期位置：' + maText(analysis.ma60) + '</li>' +
        '<li>' + (mdd ? '历史最大回撤 ' + mdd.pct + '%，对照现在回撤处于什么水平' : '回撤数据不足') + '</li>' +
        '<li>补多少能把成本降到多少，用上面的「补仓摊薄测算」</li>' +
      '</ul></div></div>' +
    // 卖出
    '<div class="fd-action"><div class="fd-act-name">卖出</div>' +
      '<p class="fd-act-logic">在赌：认错止损，不再承担这条赛道的高波动</p>' +
      '<div class="fd-ok"><b>这些成立才说得通</b><ul>' +
        '<li>判断赛道景气见顶/逻辑松动，或自己确实扛不住、影响生活</li>' +
        '<li>有更确定的去处，而不是卖了又乱追</li>' +
        '<li>愿意把这笔浮亏当学费认下来</li></ul></div>' +
      '<div class="fd-warn"><b>这种情况不必恐慌卖</b><ul>' +
        '<li>只是短期情绪杀、公司和逻辑都没变</li>' +
        '<li>纯粹因为害怕，在最低点割肉</li></ul></div>' +
      '<div class="fd-data"><b>对应你的真实数据</b><ul>' +
        '<li>当前' + (profit == null ? '—' : (profit >= 0
          ? '浮盈 ' + formatMoney(profit, true) + '（+' + pctOfCost + '%）'
          : '浮亏 ' + formatMoney(profit) + '（' + pctOfCost + '%）')) + '</li>' +
        '<li>近1月 ' + retText(r.m1) + '、近3月 ' + retText(r.m3) + '（看是不是在急跌）</li>' +
        '<li>' + (Number.isFinite(ext.similarPercent)
          ? '同类领先比例 ' + fdRound2(ext.similarPercent) + '%（数字越小越靠后）'
          : '同类排名数据不足') + '</li>' +
      '</ul></div></div>' +
  '</div>' +
  '<div class="fd-selftest"><h4>三步自测（按顺序回答，答案会指向一个动作）</h4><ol>' +
    '<li><b>底层赛道你还信不信？</b> 不信 → 倾向<span class="down">卖出</span>；信 → 看第 2 问</li>' +
    '<li><b>这笔钱 1–3 年用不用、扛不扛得住波动？</b> 要用/扛不住 → 倾向<span class="down">卖出</span>；不用/扛得住 → 看第 3 问</li>' +
    '<li><b>现在有没有闲钱、且处于相对低位？</b> 有 → 可考虑<span class="up">分批补仓</span>；没有 → <b>拿着不动</b></li>' +
  '</ol></div>' +
  '<p class="fd-pop"><b>大白话：</b>三个动作没有标准答案，只有「适不适合你」。先过「基金坏没坏」这一关，再谈买和拿；卖出应是判断后的决定，不是恐慌下的反应。拿着和补仓都建立在「底层逻辑没坏」上，这个前提一旦崩了，前两个动作都不成立。</p>' +
  '</div>';
}

function fdRows(pairs) {
  return '<div class="fd-rows">' + pairs.map(([k, v]) =>
    '<div class="fd-row"><span>' + esc(k) + '</span><b>' + v + '</b></div>').join('') + '</div>';
}

// 数据模块的「决策用途」小标签：点明这组数据用来支撑拿 / 买 / 卖里的哪个判断。
function useTag(text) {
  return '<div class="fd-use">' + text + '</div>';
}

// 1. 我的持仓
function holdingSection(h, detailed) {
  if (h.is_watch) {
    return '<div class="fd-card fd-holding">' +
      '<h3>自选状态</h3><div class="fd-big flat">未持有</div>' +
      '<div class="fd-big-sub">只展示公开行情，不计算持仓盈亏</div>' +
      fdRows([
        ['最新净值', h.nav_scaled == null ? '—' : formatNav(h.nav_scaled)],
        ['净值日期', h.nav_date || '—'],
        ['日涨跌幅', formatPctScaled(h.daily_pct_scaled)],
        ['盘中估值', h.gsz_scaled == null ? '暂无公开估值' : formatNav(h.gsz_scaled) + ' ' + formatPctScaled(h.gsz_pct_scaled)],
        ['估值时间', h.gz_time || '—']
      ]) +
      '<p class="fd-note">没有稳定公开盘中估值时，只显示最新正式净值，不拿旧数据冒充实时行情。</p></div>';
  }
  const mv = h.nav_scaled == null ? null : marketValueCents(h.shares_scaled, h.nav_scaled);
  const profit = mv == null ? null : mv - (h.cost_cents || 0);
  const costNavScaled = h.shares_scaled ? roundDiv(h.cost_cents * 1000000, h.shares_scaled) : null;
  const needPct = (costNavScaled != null && h.nav_scaled)
    ? fdRound2((costNavScaled / h.nav_scaled - 1) * 100) : null;
  return '<div class="fd-card fd-holding">' +
    '<div class="fd-big ' + trendClass(profit) + '">' +
      (profit == null ? '—' : formatMoney(profit, true)) + '</div>' +
    '<div class="fd-big-sub">累计浮盈/浮亏 · 收益率 ' + formatRatioPct(profit, h.cost_cents) + '</div>' +
    fdRows([
      ['成本价（元/份）', '¥' + formatCostPrice(h.cost_cents, h.shares_scaled)],
      ['当前净值', h.nav_scaled == null ? '—' : formatNav(h.nav_scaled)],
      ['持有份额', formatShares(h.shares_scaled)],
      ['当前市值', mv == null ? '—' : formatMoney(mv)],
      ['投入成本', formatMoney(h.cost_cents)],
      ['回到成本价', needPct == null ? '—' : (needPct > 0 ? '需涨 +' + needPct + '%' : '已在成本上方 +' + Math.abs(needPct) + '%')]
    ]) +
    '<div class="fd-avgcalc"><h4>补仓摊薄测算（按当前净值估算，不写账本）</h4>' +
      '<input type="number" inputmode="decimal" class="avg-add-input" data-code="' + esc(h.fund_code) + '" placeholder="输入拟补仓金额（元）" />' +
      '<div class="avg-add-result muted">输入金额后显示新成本价</div></div>' +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>只要没卖出，这个亏就是「账面浮亏」，不是真亏掉的钱。注意回撤不对称——跌 30% 后要涨 42% 才回本，跌得越深回本越难。补仓摊薄是用更便宜的净值多买份额、把平均成本价拉低，但它只改成本价，基金本身好不好不会因此改变。</p>' : '') +
  '</div>';
}

// 2. 客观信号
function signalSection(signals, detailed) {
  if (!signals.length) {
    return '<div class="fd-card"><h3>客观信号</h3><p class="muted">暂无足够历史数据生成信号。</p></div>';
  }
  return '<div class="fd-card"><h3>客观信号（事实方向，非买卖建议）</h3>' +
    '<div class="fd-signals">' + signals.map((s) =>
      '<span class="fd-sig fd-sig-' + s.tone + '"><i></i>' + esc(s.text) + '</span>').join('') + '</div>' +
    '<p class="fd-note">以上为数据事实的方向归纳，不构成买卖建议。</p>' +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>绿色「偏负面」是说这个数据值得警惕，不是叫你卖；红色「偏正面」也不是叫你买。它把零散数据整理成一眼能看的方向，最终怎么理解、怎么操作还是你自己定。</p>' : '') +
  '</div>';
}

// 3. 阶段涨跌
function periodSection(a, detailed) {
  if (!a.supported) return '';
  const items = [
    ['近 1 周', a.returns.w1], ['近 1 月', a.returns.m1], ['近 3 月', a.returns.m3],
    ['近 6 月', a.returns.m6], ['近 1 年', a.returns.y1], ['近 3 年', a.returns.y3]
  ];
  return '<div class="fd-card"><h3>阶段涨跌</h3>' +
    (detailed ? useTag('用来判断：趋势在走强还是走弱，影响你「拿着」还是「卖出」') : '') +
    '<div class="fd-period">' +
    items.map(([k, v]) => '<div class="fd-pitem"><span>' + k + '</span><b class="' +
      (v == null ? 'flat' : trendClass(v)) + '">' +
      (v == null ? '—' : (v > 0 ? '+' : '') + v + '%') + '</b></div>').join('') +
    '</div>' +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>这是基金在不同时间段的成绩单。别只看一个时间段：短期多是市场情绪，长期才看得出真本事。成立不足的区间会按实际成立来算，所以几个长区间数字可能一样。</p>' : '') +
  '</div>';
}

// 4. 历史走势与风险
function riskSection(trend, a, detailed) {
  if (!a.supported) return '';
  const rows = [
    ['历史最大回撤', a.maxDrawdown.pct + '%'],
    ['近 20 日年化波动率', a.vol20 == null ? '—' : a.vol20 + '%'],
    ['近 60 日年化波动率', a.vol60 == null ? '—' : a.vol60 + '%'],
    ['当前连跌 / 历史最长连跌', a.streak.current + ' / ' + a.streak.longest + ' 个净值日'],
    ['20 日均线', maText(a.ma20)],
    ['60 日均线', maText(a.ma60)],
    ['250 日均线（年线）', maText(a.ma250)]
  ];
  return '<div class="fd-card"><h3>历史走势与风险</h3>' +
    (detailed ? useTag('用来判断：回撤和波动你扛不扛得住（拿还是卖）；均线位置帮你判断「补仓」时点') : '') +
    sparklineHtml(trend) + fdRows(rows) +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>最大回撤是历史上从最高点到最低点最惨跌多少，用来衡量你能不能扛住那种心慌；波动率越大，净值越上蹿下跳、越刺激；均线像一条「平均成本线」，净值在它下方说明短期偏弱。这些都只讲历史，不代表未来。</p>' : '') +
  '</div>';
}
function maText(ma) {
  if (!ma) return '—';
  return (ma.above ? '在上方 ' : '在下方 ') + (ma.gapPct > 0 ? '+' : '') + ma.gapPct + '%';
}
function sparklineHtml(trend) {
  const raw = (Array.isArray(trend) ? trend : [])
    .filter((p) => p && Number.isFinite(p.y)).slice(-120);
  if (raw.length < 5) return '';
  const W = 320, H = 90, pad = 4;
  const ys = raw.map((p) => p.y);
  const min = Math.min(...ys), max = Math.max(...ys);
  const range = max - min || 1;
  const stepX = (W - pad * 2) / (raw.length - 1);
  const points = raw.map((p, i) => {
    const x = pad + i * stepX;
    const y = pad + (H - pad * 2) * (1 - (p.y - min) / range);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  const up = ys[ys.length - 1] >= ys[0];
  return '<svg class="fd-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
    '<polyline points="' + points + '" fill="none" stroke="' +
      (up ? 'var(--up, #16a34a)' : 'var(--down, #dc2626)') + '" stroke-width="1.6"/></svg>';
}

// 5. 前十大重仓股
function stocksSection(stocks, bonds, detailed) {
  let html = '<div class="fd-card"><h3>前十大重仓股（季报披露）</h3>' +
    (detailed ? useTag('用来判断：基金底层坏没坏——这是「拿着 / 补仓」的前提；赛道逻辑一旦崩了，就倾向「卖出」') : '');
  if (!stocks.length) {
    html += '<p class="muted">暂未披露股票重仓，可能为债券型/货币型基金或数据缺失。</p>';
  } else {
    const indMap = {};
    stocks.forEach((s) => {
      const ind = s.INDEXNAME || '其他';
      indMap[ind] = (indMap[ind] || 0) + parseFloat(s.JZBL || 0);
    });
    html += '<div class="fd-ind">' + Object.entries(indMap).map(([ind, p]) =>
      '<span class="fd-indchip">' + esc(ind) + ' ' + fdRound2(p).toFixed(2) + '%</span>').join('') + '</div>';
    html += '<div class="fd-table"><table><thead><tr><th>#</th><th>股票</th><th>行业</th>' +
      '<th>占净值</th><th>变动</th></tr></thead><tbody>' +
      stocks.map((s, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(s.GPJC) +
        '<span class="fd-code">' + esc(s.GPDM) + '</span></td><td>' + esc(s.INDEXNAME || '—') +
        '</td><td>' + esc(s.JZBL) + '%</td><td>' + esc(s.PCTNVCHGTYPE || '—') + '</td></tr>').join('') +
      '</tbody></table></div>';
  }
  if (bonds.length) {
    html += '<h4>债券持仓</h4><div class="fd-table"><table><tbody>' +
      bonds.slice(0, 10).map((b) => '<tr><td>' + esc(b.BONDJC || b.NAME || '—') +
        '</td><td>' + esc(b.JZBL || b.PCTNV || '—') + '%</td></tr>').join('') +
      '</tbody></table></div>';
  }
  html += '<p class="fd-note">重仓数据来自定期报告，存在披露滞后，不代表当前实时持仓。</p>' +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>重仓股就是基金拿你的钱主要买了哪些公司。前十大占比越高，押注越集中——押对了涨得猛，押错了也跌得狠。上面的行业汇总能一眼看出它到底赌哪条赛道。季报几个月才出一次，所以有滞后。</p>' : '') +
  '</div>';
  return html;
}

// 6. 基金经理
function managerSection(m, detailed) {
  if (!m) return '<div class="fd-card"><h3>基金经理表现</h3><p class="muted">暂无经理数据。</p></div>';
  let html = '<div class="fd-card"><h3>基金经理表现</h3>' +
    (detailed ? useTag('用来判断：经理换人、能力下滑或风格漂移，是「别硬扛、考虑卖出」的重要信号') : '') +
    '<div class="fd-mgr-head"><b>' + esc(m.name) + '</b>' +
      (m.star ? '<span class="fd-star">' + esc(m.star) + '</span>' : '') + '</div>' +
    fdRows([
      ['从业年限', esc(m.workTime || '—')],
      ['在管规模 / 基金数', esc(m.fundSize || '—')]
    ]);
  if (m.power && Array.isArray(m.power.categories)) {
    html += '<div class="fd-ability">' + m.power.categories.map((cat, i) => {
      const v = Number(m.power.data[i] || 0);
      return '<div class="fd-ab"><span>' + esc(cat) + '</span><div class="fd-bar"><i style="width:' +
        Math.max(0, Math.min(100, v)) + '%"></i></div><b>' + v.toFixed(1) + '</b></div>';
    }).join('') + '</div>';
  }
  return html +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>星级和分数是参考，不是圣旨。经验值高=见过的牛熊多；收益率=长期帮不帮人赚钱；抗风险=跌的时候护不护得住你；稳定性和择时则看发挥稳不稳、买卖时点踩得准不准。上面的在管基金数和各项分数都是这只经理的真实数据，管太多只时也可留意精力是否分散，强弱你自己对照判断。</p>' : '') +
  '</div>';
}

// 7. 基金基本面
function basicSection(h, scale, assetAlloc, holder, similarPercent, detailed) {
  const rows = [['基金类型', esc(h.fund_type || '—')]];
  if (scale && scale.series && scale.series.length) {
    const last = scale.series[scale.series.length - 1];
    rows.push(['最新规模', fdRound2(last.y).toFixed(2) + ' 亿元（环比 ' + esc(last.mom) + '）']);
  }
  if (assetAlloc && Array.isArray(assetAlloc.series)) {
    const idx = assetAlloc.categories.length - 1;
    assetAlloc.series.forEach((s) => {
      if (s.name && s.name !== '净资产') rows.push([s.name, (s.data[idx] ?? '—') + '%']);
    });
  }
  if (similarPercent != null) rows.push(['同类排名领先比例', similarPercent + '%（越大越靠前）']);
  if (holder && Array.isArray(holder.series)) {
    const idx = holder.categories.length - 1;
    holder.series.forEach((s) => rows.push([s.name, (s.data[idx] ?? '—') + '%']));
  }
  return '<div class="fd-card"><h3>基金基本面</h3>' +
    (detailed ? useTag('用来判断：规模逼近清盘线、同类排名长期靠后是风险信号；仓位高低决定涨跌的刺激程度') : '') +
    fdRows(rows) +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>规模太小（比如低于 5000 万）有清盘风险，太大又转身慢；股票仓位越高，进攻性越强、跌起来也越狠；同类排名领先比例越高，说明在同类里越靠前。新基金成立时间短，很多数据还没披露，属于正常现象。</p>' : '') +
  '</div>';
}

// 8. 相关市场动态（本地缓存匹配）
async function newsSection(h, stocks, detailed) {
  const keywords = buildKeywords(h, stocks);
  let all = [];
  try {
    all = await getNewsCache(200);
  } catch (_) {
    all = [];
  }
  const matched = all.filter((n) => {
    const text = (n.title_zh || n.title || '') + ' ' + (n.summary_zh || n.summary || '');
    return keywords.some((k) => k && text.includes(k));
  }).slice(0, 6);
  let html = '<div class="fd-card"><h3>相关市场动态</h3>' +
    (detailed ? useTag('用来判断：搞懂涨跌的真实原因，验证「拿着」所依赖的逻辑还在不在') : '');
  if (!matched.length) {
    html += '<p class="muted">本地暂未匹配到与该基金类型 / 重仓行业强相关的市场事件，可到「市场事件」查看全量。</p>';
  } else {
    html += '<div class="fd-news">' + matched.map((n) =>
      '<div class="fd-newsitem" data-url="' + esc(n.url || '') + '"><span>' +
        esc(n.title_zh || n.title) + '</span><small>' + esc(n.published_at || '') + ' · ' +
        esc(n.source_name || n.source || '') + '</small></div>').join('') + '</div>';
  }
  return html +
    (detailed ? '<p class="fd-pop"><b>大白话：</b>看新闻是为了搞懂「基金为什么涨/跌」。重点看跟你重仓行业相关的消息，具体盯哪几个行业，就看前面重仓股上方那几个行业标签。别被标题吓到，要看消息是不是真的影响这些公司赚钱。</p>' : '') +
  '</div>';
}
function buildKeywords(h, stocks) {
  const set = new Set();
  const type = h.fund_type || '';
  if (type.includes('消费')) ['消费', '白酒', '食品', '饮料'].forEach((x) => set.add(x));
  if (type.includes('医')) ['医药', '医疗', '创新药', '生物'].forEach((x) => set.add(x));
  if (type.includes('科技') || type.includes('信息'))
    ['科技', '半导体', '芯片', '信息', '软件'].forEach((x) => set.add(x));
  if (type.includes('债')) ['债券', '利率', '债市'].forEach((x) => set.add(x));
  stocks.forEach((s) => {
    const ind = s.INDEXNAME || '';
    if (ind) {
      set.add(ind);
      if (ind.length >= 4) {
        set.add(ind.slice(0, 2));
        set.add(ind.slice(2));
      }
    }
  });
  return Array.from(set);
}

// 9. 免责声明
function disclaimerSection() {
  return '<div class="fd-card fd-disclaimer"><h3>数据与免责说明</h3>' +
    '<p>本页数据来自东方财富公开接口；重仓等定期报告数据存在披露滞后，阶段收益、回撤、波动等指标基于历史净值计算。</p>' +
    '<p>本页仅呈现客观数据与事实信号，<b>不构成任何买卖建议</b>，是否继续持有、补仓或卖出由你自行判断，决策后果自担。</p></div>';
}

// 补仓摊薄即时估算（仅展示，不写库）
function updateAvgCalc(h, input, out) {
  if (!input || !out) return;
  const addYuan = parseFloat(input.value);
  if (!Number.isFinite(addYuan) || addYuan <= 0 || h.nav_scaled == null) {
    out.classList.add('muted');
    out.textContent = '输入金额后显示新成本价';
    return;
  }
  const nav = h.nav_scaled / 10000;
  const oldShares = h.shares_scaled / 10000;
  const oldCost = h.cost_cents / 100;
  const newShares = addYuan / nav;
  const newCost = (oldCost + addYuan) / (oldShares + newShares);
  out.classList.remove('muted');
  out.innerHTML = '预计新增份额 <b>' + newShares.toFixed(2) + '</b> 份，补仓后新成本价 <b>¥' +
    newCost.toFixed(4) + '</b>/份';
}

function pctWidth(pctScaled) {
  if (pctScaled == null) return 0;
  return Math.max(0, Math.min(100, pctScaled / 10000));
}

function riskCardHtml(r) {
  return '<div class="pa-risk">' +
    '<h3>' + esc(r.title) + '<span class="rstatus">' + esc(r.status) + '</span></h3>' +
    '<p>' + esc(r.intro) + '</p>' +
    '<h4>' + esc(r.history_title) + '</h4>' +
    '<p>' + esc(r.history_intro) + '</p>' +
    '<ul>' + r.missing_metrics.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
    '<div class="full"><b>' + esc(r.full_title) + '</b><br>' + esc(r.full_note) + '</div>' +
    '</div>';
}

function renderAnalysis(report) {
  const box = $('analysisBody');
  if (report.empty) {
    box.innerHTML = '<div class="empty"><b>还没有可分析的持仓</b>' + esc(report.message) + '</div>' +
      riskCardHtml(report.recent_risk);
    return;
  }
  const s = report.summary;

  // 数据日前置说明（客观陈述：截止日期 + 距今天数；不冒充最新、不发明「过期」阈值）
  let banner;
  if (!s.nav_dates || s.nav_dates.length === 0) {
    banner = '数据截至 —（本机暂无已公布净值，下方市值与收益暂无法计算）。';
  } else if (s.data_age_days == null) {
    banner = '数据截至 ' + esc(s.data_as_of) + '。';
  } else if (s.data_age_days <= 0) {
    banner = '数据截至 ' + esc(s.data_as_of) + '（当日净值）。';
  } else {
    banner = '数据截至 ' + esc(s.data_as_of) + '（距今 ' + s.data_age_days +
      ' 天）。下方指标基于已保存的净值，未包含此后可能已公布的净值。';
  }
  if (s.nav_dates && s.nav_dates.length && !s.nav_date_uniform) {
    banner += ' 各基金按最新已公布净值计算，明细处标注各自日期。';
  }
  if (s.complete === false && s.known_note) {
    banner += ' ' + esc(s.known_note);
  }

  let html = '<div class="pa-banner">' + banner + '</div>' +
    '<div class="pa-kpi">' +
    '<div class="cell wide"><div class="l">总市值（' + s.fund_count + ' 只）</div>' +
      '<div class="v num">' + formatMoney(s.total_value_cents) + '</div></div>' +
    '<div class="cell"><div class="l">累计盈亏</div>' +
      '<div class="v num ' + trendClass(s.total_profit_cents) + '">' + formatMoney(s.total_profit_cents, true) + '</div></div>' +
    '<div class="cell"><div class="l">累计收益率</div>' +
      '<div class="v num ' + trendClass(s.total_profit_cents) + '">' + formatPctScaled(s.total_profit_pct_scaled) + '</div></div>' +
    '<div class="cell"><div class="l">最大持仓占比</div>' +
      '<div class="v num">' + formatPctScaled(s.largest_holding_weight_pct_scaled, false) + '</div></div>' +
    '<div class="cell"><div class="l">前三大集中度</div>' +
      '<div class="v num">' + formatPctScaled(s.top3_concentration_pct_scaled, false) + '</div></div>' +
    '</div>';

  // 部分持仓缺净值：给「已知部分小计」并明确它不是完整组合
  if (s.complete === false && s.known_value_cents != null) {
    html += '<div class="card"><p class="pa-sub" style="margin:0;">已取得净值的 ' +
      s.valued_count + ' 只合计 ' + formatMoney(s.known_value_cents) +
      '（已知部分小计，不是完整组合总资产）；' + s.missing_nav_count +
      ' 只暂无净值：' + esc((s.missing_nav_codes || []).join('、')) +
      '。完整组合总市值与收益率暂不可确定。</p></div>';
  }

  // 持仓结构
  html += '<div class="card"><div class="card-title">持仓结构</div>' +
    '<p class="pa-sub" style="margin:0 0 6px;">看看资金主要分布在哪些基金中。</p>' +
    report.holdings_structure.map((m) => {
      if (!m.has_nav) {
        return '<div class="pa-line"><div class="t"><b>' + esc(m.name) + '</b><small>' + esc(m.code) + '</small></div>' +
          '<div class="vv"><b class="flat">尚未获取净值</b></div></div>';
      }
      return '<div class="pa-line"><div class="t"><b>' + esc(m.name) + '</b><small>' + esc(m.code) +
        (m.fund_type ? ' · ' + esc(m.fund_type) : '') + '</small></div>' +
        '<div class="vv"><b class="num">' + formatMoney(m.value_cents) + '</b>' +
        '<small>' + formatPctScaled(m.weight_pct_scaled, false) + ' · 盈亏 ' +
        '<span class="' + trendClass(m.profit_cents) + '">' + formatPctScaled(m.profit_pct_scaled) + '</span>' +
        ' · ' + esc(m.latest_nav_date) + '</small></div></div>';
    }).join('') + '</div>';

  // 风险集中（权重条）
  const c = report.concentration;
  html += '<div class="card"><div class="card-title">风险集中<span class="hint">前三大 ' +
    formatPctScaled(c.top3_concentration_pct_scaled, false) + '</span></div>' +
    '<p class="pa-sub" style="margin:0 0 6px;">了解组合是否过度集中在少数几只基金。</p>' +
    (c.items.length
      ? c.items.map((m) => '<div style="margin-top:10px;"><div class="pa-line" style="padding:0 0 4px;border:0;">' +
        '<div class="t"><b>' + esc(m.name) + '</b></div>' +
        '<div class="vv"><b>' + formatPctScaled(m.weight_pct_scaled, false) + '</b></div></div>' +
        '<div class="pa-bar"><i style="width:' + pctWidth(m.weight_pct_scaled) + '%"></i></div></div>').join('')
      : '') +
    '<p class="pa-sub">' + esc(c.note) + '</p></div>';

  // 风格重复（诚实占位）
  html += '<div class="card"><div class="card-title">风格重复<span class="pa-badge">数据不足</span></div>' +
    '<p class="pa-sub" style="margin:0;">' + esc(report.style_overlap.message) + '</p></div>';

  // 影响最大
  const latest = report.impact.latest;
  const cumulative = report.impact.cumulative;
  html += '<div class="card"><div class="card-title">影响最大</div>' +
    '<p class="pa-sub" style="margin:0 0 6px;">找出对当前持仓盈亏影响最大的基金。</p>' +
    '<div class="card-title" style="font-weight:400;font-size:12px;margin:0 0 4px;">最新净值变动 · ' + esc(latest.label) + '</div>' +
    (latest.items.length === 0
      ? '<p class="pa-sub">本机暂无已公布净值，暂无可展示的净值变动数据。</p>'
      : latest.complete === false
        ? '<p class="pa-sub">部分基金缺少有效净值，不合并为「组合合计」；已取得部分合计 ' +
          formatMoney(latest.known_total_cents, true) + '（仅供参考）。</p>'
        : latest.total_cents !== null
          ? '<div class="pa-line" style="padding-top:4px;"><div class="t"><b>组合合计</b></div>' +
            '<div class="vv"><b class="num ' + trendClass(latest.total_cents) + '">' + formatMoney(latest.total_cents, true) + '</b></div></div>'
          : '<p class="pa-sub">各基金最新净值日期不统一（含 QDII），不合并为「今日收益」，逐只显示对应日期。</p>') +
    latest.items.map((m) => '<div class="pa-line"><div class="t"><b>' + esc(m.name) + '</b><small>' + esc(m.nav_date) + '</small></div>' +
      '<div class="vv"><b class="num ' + trendClass(m.contribution_cents) + '">' + formatMoney(m.contribution_cents, true) + '</b></div></div>').join('') +
    '<div class="card-title" style="font-weight:400;font-size:12px;margin:12px 0 4px;">累计浮盈亏</div>' +
    cumulative.items.map((m) => '<div class="pa-line"><div class="t"><b>' + esc(m.name) + '</b></div>' +
      '<div class="vv"><b class="num ' + trendClass(m.profit_cents) + '">' + formatMoney(m.profit_cents, true) + '</b>' +
      '<small>' + formatPctScaled(m.profit_pct_scaled) + '</small></div></div>').join('') +
    (cumulative.complete === false
      ? '<p class="pa-sub">部分基金缺少有效净值，上方为已取得净值部分的单只盈亏，暂不给出完整组合累计盈亏。</p>'
      : '') + '</div>';

  // 近期风险（能力说明，不计算）
  html += riskCardHtml(report.recent_risk);

  // 值得关注（客观数据，不评级）
  const o = report.watchlist.objective;
  html += '<div class="card"><div class="card-title">值得关注<span class="hint">客观数据 · 不评级</span></div>' +
    '<p class="pa-sub" style="margin:0 0 6px;">汇总当前组合中值得进一步查看的客观信息。</p>' +
    '<div class="pa-line"><div class="t"><b>最大单只持仓占比</b></div><div class="vv"><b>' + formatPctScaled(o.max_single_weight_pct_scaled, false) + '</b></div></div>' +
    '<div class="pa-line"><div class="t"><b>前三大集中度</b></div><div class="vv"><b>' + formatPctScaled(o.top3_concentration_pct_scaled, false) + '</b></div></div>' +
    '<div class="pa-line"><div class="t"><b>最新净值日期</b></div><div class="vv"><b>' + esc(o.latest_nav_dates.join('、') || '—') + '</b></div></div>' +
    '<p class="pa-sub">' + esc(report.watchlist.note) + '</p></div>';

  box.innerHTML = html +
    '<div id="analysisDetail"><div class="loading">正在读取每只基金的详细分析（小白科普版）…</div></div>';
}

function render() {
  const sum = summary();
  // 我的基金页资产卡：与首页同口径三态渲染（元素 id 单独映射）
  renderSummaryCard('funds', sum, {
    totalId: 'totalValue', profitId: 'totalProfit', todayId: 'todayProfit',
    countId: 'holdingCount', footId: 'summaryFoot'
  });

  $('lastRefresh').textContent = S.lastRefresh
    ? '最近刷新 ' + S.lastRefresh
    : '尚未刷新净值';
  $('listCount').textContent = sum.count ? '共 ' + sum.count + ' 只' : '';

  const box = $('holdings');
  if (!S.holdings.length) {
    box.innerHTML = '<div class="empty"><b>还没有基金</b>点上方「＋ 添加基金」，搜索真实基金并填写成本价、份额。</div>';
  } else {
    box.innerHTML = S.holdings.map(holdingHtml).join('');
  }

  const closed = S.closed || [];
  $('closedSection').hidden = !closed.length;
  $('closedCount').textContent = closed.length ? '共 ' + closed.length + ' 只' : '';
  $('closedList').innerHTML = closed.map(closedHtml).join('');
  renderHomeSummary(sum);
  renderHomeNews();
  renderHomeAlerts();
  setBanner(S.banner);
}

function holdingHtml(h) {
  const mv = h.nav_scaled == null ? null : marketValueCents(h.shares_scaled, h.nav_scaled);
  const profit = mv == null ? null : mv - (h.cost_cents || 0);
  const today = h.nav_scaled == null ? null : todayProfitCents(h.shares_scaled, h.nav_scaled, h.prev_nav_scaled);
  const pct = formatRatioPct(profit, h.cost_cents);
  const navLine = h.nav_scaled == null
    ? '尚未获取净值，请点「刷新数据」'
    : '净值 ' + formatNav(h.nav_scaled) + ' · ' + esc(h.nav_date || '') +
      (h.daily_pct_scaled == null ? '' : ' · ' + formatPctScaled(h.daily_pct_scaled));
  return '' +
    '<div class="holding" data-id="' + h.id + '">' +
      '<div class="top"><div><div class="name">' + esc(h.name) + '</div>' +
        '<div class="code">' + esc(h.fund_code) + (h.fund_type ? ' · ' + esc(h.fund_type) : '') + '</div></div>' +
        '<span class="tag">' + esc(h.tag === 'heavy' ? '重仓' : '持仓') + '</span></div>' +
      '<div class="metrics">' +
        '<div class="metric"><div class="l">市值</div><div class="v num">' + (mv == null ? '—' : formatMoney(mv)) + '</div></div>' +
        '<div class="metric"><div class="l">累计收益</div><div class="v num ' + trendClass(profit) + '">' +
          (profit == null ? '—' : formatMoney(profit, true)) + '</div></div>' +
        '<div class="metric"><div class="l">今日盈亏</div><div class="v num ' + trendClass(today) + '">' +
          (today == null ? '—' : formatMoney(today, true)) + '</div></div>' +
        '<div class="metric"><div class="l">投入成本</div><div class="v num">' +
          formatMoney(h.cost_cents) + '</div></div>' +
        '<div class="metric"><div class="l">成本价（元/份）</div><div class="v num">' +
          '¥' + formatCostPrice(h.cost_cents, h.shares_scaled) + '</div></div>' +
        '<div class="metric"><div class="l">份额</div><div class="v num">' +
          formatShares(h.shares_scaled) + '</div></div>' +
      '</div>' +
      '<div class="sub">' + navLine + ' · 收益率 ' + pct + '</div>' +
      '<div class="ops"><button class="btn btn-small" data-act="analyze">分析</button>' +
        '<button class="btn btn-small" data-act="edit">编辑</button>' +
        '<button class="btn btn-small" data-act="invest">' +
          (planForHolding(h.id) ? '定投中' : '定投') + '</button>' +
        '<button class="btn btn-small" data-act="refresh">刷新</button>' +
        '<button class="btn btn-small btn-danger" data-act="clear">清仓</button>' +
        '<button class="btn btn-small btn-ghost" data-act="delete">删除</button></div>' +
    '</div>';
}

function closedHtml(h) {
  const profit = h.profit_cents == null ? null : h.profit_cents;
  return '' +
    '<div class="holding" data-id="' + h.id + '">' +
      '<div class="top"><div><div class="name">' + esc(h.name) + '</div>' +
        '<div class="code">' + esc(h.fund_code) + ' · ' + esc(h.closed_at || '') + '</div></div>' +
        '<span class="tag">已清仓</span></div>' +
      '<div class="metrics">' +
        '<div class="metric"><div class="l">投入成本</div><div class="v num">' + formatMoney(h.cost_cents) + '</div></div>' +
        '<div class="metric"><div class="l">卖出金额</div><div class="v num">' + formatMoney(h.sell_cents) + '</div></div>' +
        '<div class="metric"><div class="l">最终收益</div><div class="v num ' + trendClass(profit) + '">' +
          (profit == null ? '—' : formatMoney(profit, true)) + '</div></div>' +
      '</div>' +
      '<div class="ops"><button class="btn btn-small btn-ghost" data-act="delete">删除记录</button></div>' +
    '</div>';
}

function scaledQuote(q) {
  q = q || {};
  const toScaled = (v) => (v == null || v === '' ? null : parseScaled(String(v), 4));
  return {
    nav_date: q.nav_date || '',
    nav_scaled: toScaled(q.nav),
    prev_nav_scaled: null,
    daily_pct_scaled: toScaled(q.nav_pct),
    gsz_scaled: toScaled(q.gsz),
    gsz_pct_scaled: toScaled(q.gsz_pct),
    gz_time: q.gz_time || '',
    fetched_at: nowStr()
  };
}

function fundRefFromQuote(code, name, fundType, q) {
  const sq = scaledQuote(q);
  return {
    fund_code: String(code),
    name: name || (q && q.name) || String(code),
    fund_type: fundType || (q && q.fund_type) || '',
    cost_cents: 0,
    shares_scaled: 0,
    // 加入自选时冻结当时净值作为「添加后收益」基线，后续行情刷新不改它。
    base_nav_scaled: sq.nav_scaled,
    base_nav_date: sq.nav_date,
    ...sq,
    is_watch: true
  };
}

function setFundPanel(panel) {
  const showFav = panel === 'favorite';
  $('holdingPanel').hidden = showFav;
  $('favoritePanel').hidden = !showFav;
  $('fundsSummary').hidden = showFav;
  $('fundsAnalysisBtn').hidden = showFav;
  $('fundsAlertsBtn').hidden = showFav;
  $('holdingToolbar').hidden = showFav;
  $('holdingListTitle').hidden = showFav;
  $('holdings').hidden = showFav;
  $('closedSection').hidden = showFav || !(S.closed || []).length;
  document.querySelectorAll('#fundPanelTabs .segment').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fundPanel === panel);
  });
}

function renderFavorites() {
  const n = S.favorites.length;
  $('favoriteCount').textContent = n ? '共 ' + n + ' 只' : '';
  $('favoriteCountBadge').textContent = String(n);
  $('favoriteLast').textContent = S.favoriteRefreshAt
    ? '最近刷新 ' + S.favoriteRefreshAt : '尚未刷新';
  const list = $('favoriteList');
  list.classList.toggle('is-empty', !n);
  if (!n) {
    list.classList.remove('managing');
    $('favoriteManageBtn').textContent = '管理';
    list.innerHTML = '<div class="empty">还没有自选基金，去浏览基金里点「加自选」。</div>';
    return;
  }
  list.innerHTML = S.favorites.map(favoriteHtml).join('');
}

/* 自选列表按支付宝式紧凑单行：左边名称/代码，右边净值与涨跌幅，整行点进详情 */
function favoriteHtml(f) {
  const nav = f.nav_scaled == null ? '—' : formatNav(f.nav_scaled);
  const pct = formatPctScaled(f.daily_pct_scaled);
  const pctCls = trendClass(f.daily_pct_scaled);
  const sub = esc(f.fund_code) + (f.fund_type ? ' · ' + esc(f.fund_type) : '') +
    (f.nav_date ? ' · 净值 ' + esc(f.nav_date) : ' · 净值日期待刷新');
  const days = daysSince(f.created_at);
  const sinceScaled = favoriteSincePct(f);
  const sinceText = sinceScaled == null ? '基线补全中' : formatPctScaled(sinceScaled);
  const sinceCls = sinceScaled == null ? 'flat' : trendClass(sinceScaled);
  const sinceLine = '<div class="fav-since"><span>添加后收益</span>' +
    '<span class="num ' + sinceCls + '">' + sinceText + '</span>' +
    (days == null ? '' : '<span class="fav-days">已添加 ' + days + ' 天</span>') + '</div>';
  return '<div class="fav-row" data-act="openFund" data-fund-code="' + esc(f.fund_code) +
    '" data-fund-name="' + esc(f.name) + '" data-fund-type="' + esc(f.fund_type || '') + '">' +
    '<div class="fav-main"><div class="fav-name">' + esc(f.name) + '</div>' +
      '<div class="fav-sub">' + sub + '</div>' + sinceLine + '</div>' +
    '<div class="fav-quote"><div class="fav-nav num">' + nav + '</div>' +
      '<div class="fav-pct num ' + pctCls + '">' + pct + '</div></div>' +
    '<div class="fav-arrow">›</div>' +
    '<button class="btn btn-small btn-ghost fav-del" type="button" data-act="removeFav">取消自选</button>' +
  '</div>';
}

/* 添加后收益（百分比缩放值 ×10000）：(当前净值-基线净值)/基线，整数运算避免浮点误差 */
function favoriteSincePct(f) {
  if (f.base_nav_scaled == null || f.nav_scaled == null || !f.base_nav_scaled) return null;
  return roundDiv((f.nav_scaled - f.base_nav_scaled) * 10000, f.base_nav_scaled);
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  const t = new Date(String(dateStr).replace(' ', 'T')).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

/* 老自选没有基线：按 created_at 拉历史净值回填，失败的保留 null 等下次再试 */
async function ensureFavoriteBaselines() {
  const pending = S.favorites.filter((f) => f.base_nav_scaled == null);
  for (const f of pending) {
    try {
      const base = await fetchBaselineNav(f.fund_code, f.created_at);
      await updateFundFavoriteBaseline(f.fund_code, base.nav_scaled, base.nav_date);
      f.base_nav_scaled = base.nav_scaled;
      f.base_nav_date = base.nav_date;
    } catch (err) {
      console.warn('baseline backfill failed ' + f.fund_code, err);
    }
  }
}

async function refreshFavorites(manual = false) {
  if (!S.favorites.length) {
    renderFavorites();
    return;
  }
  try {
    const codes = S.favorites.map((f) => f.fund_code);
    const quotes = await fetchBrowseQuotes(codes);
    for (const f of S.favorites) {
      const q = quotes.get(String(f.fund_code));
      if (q) {
        const sq = scaledQuote(q);
        Object.assign(f, sq);
        await updateFundFavoriteQuote(f.fund_code, sq);
      }
    }
    S.favoriteRefreshAt = nowStr();
    renderFavorites();
  } catch (err) {
    if (manual) toast('自选刷新失败：' + (err.message || '网络异常'));
    renderFavorites();
  }
}

function syncBrowseFavoriteButtons() {
  document.querySelectorAll('.browse-card button[data-act="addFav"], .browse-card button[data-act="removeFav"]')
    .forEach((btn) => {
      const card = btn.closest('[data-fund-code]');
      const on = card && S.favoriteCodes.has(String(card.dataset.fundCode));
      btn.dataset.act = on ? 'removeFav' : 'addFav';
      btn.textContent = on ? '已自选' : '加自选';
    });
}

async function toggleFavorite(card) {
  const code = String(card.dataset.fundCode);
  const name = card.dataset.fundName || code;
  const fundType = card.dataset.fundType || '';
  if (S.favoriteCodes.has(code)) {
    await removeFundFavorite(code);
    S.favorites = S.favorites.filter((f) => f.fund_code !== code);
    S.favoriteCodes.delete(code);
  } else {
    let q = null;
    try {
      const quotes = await fetchBrowseQuotes([code]);
      q = quotes.get(code) || null;
    } catch (err) {
      q = null;
    }
    const ref = fundRefFromQuote(code, name, fundType, q);
    await addFundFavorite(ref);
    await updateFundFavoriteQuote(code, ref);
    const idx = S.favorites.findIndex((f) => f.fund_code === code);
    if (idx >= 0) S.favorites[idx] = ref;
    else S.favorites.push(ref);
    S.favoriteCodes.add(code);
  }
  renderFavorites();
  syncBrowseFavoriteButtons();
  updateDetailFavButton();
}

async function openFundCard(card) {
  const code = String(card.dataset.fundCode);
  const name = card.dataset.fundName || code;
  const fundType = card.dataset.fundType || '';
  let q = null;
  try {
    const quotes = await fetchBrowseQuotes([code]);
    q = quotes.get(code) || null;
  } catch (err) {
    q = null;
  }
  openFundDetail(fundRefFromQuote(code, name, fundType, q));
}

async function loadAll() {
  const rows = await getHoldings();
  S.holdings = rows.filter((r) => r.status === 'holding');
  S.closed = rows.filter((r) => r.status === 'closed');
  S.investPlans = await getInvestPlans();
  S.lastRefresh = await getMeta('last_refresh_at');
  S.favorites = await getFundFavorites();
  S.favoriteCodes = await getFavoriteCodeSet();
  await ensureFavoriteBaselines();
  render();
  renderFavorites();
  refreshFavorites(false);
}

async function refreshAll(quiet = false, at = null) {
  if (S.busy) return;
  const cycleAt = at || nowStr();
  if (!S.holdings.length) {
    if (!quiet) toast('还没有持仓基金');
    return;
  }
  S.busy = true;
  const btn = $('refreshBtn');
  btn.disabled = true;
  btn.textContent = '刷新中…';
  setBanner('');
  let ok = 0, failed = 0;
  for (const h of S.holdings) {
    try {
      const nav = await fetchLatestNav(h.fund_code);
      await updateNav(h.id, nav);
      ok++;
    } catch (err) {
      failed++;
      console.warn('NAV refresh failed', h.fund_code, err);
    }
  }
  if (ok > 0) {
    await setMeta('last_refresh_at', cycleAt);
  }
  await loadAll();
  S.busy = false;
  btn.disabled = false;
  btn.textContent = '刷新数据';
  if (failed) {
    setBanner('已更新 ' + ok + ' 只，' + failed + ' 只失败；失败基金继续显示上次真实净值。数据源：天天基金公开接口。');
  } else if (!quiet) {
    toast('净值已更新');
  }
}

async function refreshOne(h) {
  try {
    const nav = await fetchLatestNav(h.fund_code);
    await updateNav(h.id, nav);
    await setMeta('last_refresh_at', nowStr());
    await loadAll();
    toast('已更新 ' + h.name);
  } catch (err) {
    setBanner('刷新失败：' + (err && err.message ? err.message : '数据源暂不可用') + '；保留上次真实净值。');
  }
}

function openAdd(prefill) {
  S.selected = null;
  S.selectedNav = null;
  S.searchSeq++;
  $('searchInput').value = '';
  $('searchResults').innerHTML = '<div class="search-hint">输入关键词后搜索全市场基金（首次约需下载 3MB 名单）。</div>';
  $('selectedBox').hidden = true;
  $('costInput').value = '';
  $('sharesInput').value = '';
  $('calcPreview').hidden = true;
  $('confirmAddBtn').disabled = true;
  $('addModal').hidden = false;
  if (typeof prefill === 'string' && prefill.trim()) {
    $('searchInput').value = prefill.trim();
    doSearch(prefill.trim());
  }
  setTimeout(() => $('searchInput').focus(), 120);
}

function closeAdd() {
  $('addModal').hidden = true;
  S.searchSeq++;
}

let searchTimer = null;
async function doSearch(keyword) {
  const q = String(keyword || '').trim();
  if (!q) {
    $('searchResults').innerHTML = '<div class="search-hint">输入基金代码或名称关键词。</div>';
    return;
  }
  const seq = ++S.searchSeq;
  $('searchResults').innerHTML = '<div class="search-hint">正在搜索全市场基金…（首次需下载名单，约 3MB）</div>';
  try {
    if (!S.fundList) S.fundList = await getFundList();
    if (seq !== S.searchSeq) return;
    const hits = searchFunds(S.fundList, q, 20);
    if (!hits.length) {
      $('searchResults').innerHTML = '<div class="search-hint">没有找到匹配的基金，换个代码或名称试试。</div>';
      return;
    }
    $('searchResults').innerHTML = hits.map((f) =>
      '<div class="search-item" data-code="' + esc(f.code) + '" data-name="' + esc(f.name) +
      '" data-type="' + esc(f.fund_type) + '"><div class="n">' + esc(f.name) + '</div>' +
      '<div class="d">' + esc(f.code) + (f.fund_type ? ' · ' + esc(f.fund_type) : '') + '</div></div>'
    ).join('');
  } catch (err) {
    if (seq !== S.searchSeq) return;
    $('searchResults').innerHTML = '<div class="search-hint">基金名单获取失败：' +
      esc(err && err.message ? err.message : '网络不可用') + '。请检查网络后重试。</div>';
  }
}

async function selectFund(item) {
  S.selected = item;
  S.selectedNav = null;
  $('selectedBox').hidden = false;
  $('calcPreview').hidden = true;
  $('confirmAddBtn').disabled = true;
  $('navPreview').className = 'preview-box';
  $('navPreview').textContent = '正在获取最新真实净值…';
  try {
    const nav = await fetchLatestNav(item.code);
    if (!S.selected || S.selected.code !== item.code) return;
    S.selectedNav = nav;
    $('navPreview').textContent = '最新净值 ' + formatNav(nav.nav_scaled) +
      '（' + nav.nav_date + '）' + (nav.daily_pct_scaled == null ? '' : ' · ' + formatPctScaled(nav.daily_pct_scaled));
  } catch (err) {
    if (!S.selected || S.selected.code !== item.code) return;
    $('navPreview').className = 'preview-box err';
    $('navPreview').textContent = '净值暂时获取失败：' + (err && err.message ? err.message : '数据源不可用') +
      '。仍可添加，添加后再刷新净值。';
  }
  updateCalc();
}

function updateCalc() {
  const costScaled = parseScaled($('costInput').value, 4);
  const sharesScaled = parseScaled($('sharesInput').value, 4);
  const valid = Number.isFinite(costScaled) && costScaled > 0 &&
    Number.isFinite(sharesScaled) && sharesScaled > 0;
  const box = $('calcPreview');
  if (!valid) {
    box.hidden = true;
    $('confirmAddBtn').disabled = true;
    return;
  }
  const cost = costCents(costScaled, sharesScaled);
  if (S.selectedNav) {
    const mv = marketValueCents(sharesScaled, S.selectedNav.nav_scaled);
    const profit = mv - cost;
    box.hidden = false;
    box.className = 'preview-box';
    box.textContent = '预计投入 ' + formatMoney(cost) + ' · 按最新净值预计市值 ' +
      formatMoney(mv) + ' · 收益 ' + formatMoney(profit, true) +
      '（' + formatRatioPct(profit, cost) + '）';
  } else {
    box.hidden = false;
    box.className = 'preview-box err';
    box.textContent = '已填写成本/份额；当前没有可用的最新净值，添加后请点「刷新净值」。';
  }
  $('confirmAddBtn').disabled = false;
}

async function confirmAdd() {
  if (!S.selected) return;
  const costScaled = parseScaled($('costInput').value, 4);
  const sharesScaled = parseScaled($('sharesInput').value, 4);
  if (!Number.isFinite(costScaled) || costScaled <= 0 ||
      !Number.isFinite(sharesScaled) || sharesScaled <= 0) {
    toast('请填写大于 0 的成本价和份额');
    return;
  }
  const cost = costCents(costScaled, sharesScaled);
  const nav = S.selectedNav;
  const id = await addHolding({
    fund_code: S.selected.code,
    name: S.selected.name,
    fund_type: S.selected.fund_type,
    cost_cents: cost,
    shares_scaled: sharesScaled,
    open_date: todayStr(),
    nav_date: nav ? nav.nav_date : null,
    nav_scaled: nav ? nav.nav_scaled : null,
    prev_nav_scaled: nav ? nav.prev_nav_scaled : null,
    daily_pct_scaled: nav ? nav.daily_pct_scaled : null,
    fetched_at: nav ? nowStr() : null
  });
  if (nav) await setMeta('last_refresh_at', nowStr());
  const selected = S.selected;
  closeAdd();
  await loadAll();
  toast('已添加 ' + selected.name);
  if (!nav) {
    try {
      const latest = await fetchLatestNav(selected.code);
      await updateNav(id, latest);
      await setMeta('last_refresh_at', nowStr());
      await loadAll();
    } catch (_) {
      setBanner('已添加，但最新净值暂时获取失败；稍后点「刷新净值」重试。');
    }
  }
}

async function clearOne(h) {
  if (h.nav_scaled == null) {
    toast('请先刷新净值再清仓');
    return;
  }
  const mv = marketValueCents(h.shares_scaled, h.nav_scaled);
  const profit = mv - (h.cost_cents || 0);
  if (!confirm('按最新净值 ' + formatNav(h.nav_scaled) + ' 清仓？\n卖出金额 ' +
    formatMoney(mv) + '，最终收益 ' + formatMoney(profit, true) + '。')) return;
  await clearHolding(h.id, mv, profit);
  await loadAll();
  toast('已清仓，记录已保留');
}

async function deleteOne(h) {
  if (!confirm('删除「' + h.name + '」这条本地记录？删除后无法恢复。')) return;
  await deleteHolding(h.id);
  await loadAll();
  toast('已删除');
}

/* ---------- 修改持仓：后来了加仓 / 减仓，让份额和成本跟上 ---------- */

function openEdit(h) {
  S.editing = h;
  $('editFundInfo').innerHTML =
    '<div class="edit-name">' + esc(h.name) + '<span class="edit-code">' + esc(h.fund_code) + '</span></div>' +
    '<div class="edit-cur">当前：成本价 ¥' + formatCostPrice(h.cost_cents, h.shares_scaled) +
      ' · 份额 ' + formatShares(h.shares_scaled) +
      ' · 成本 ' + formatMoney(h.cost_cents) +
      (h.nav_scaled == null ? ' · 净值未获取' : ' · 净值 ' + formatNav(h.nav_scaled)) + '</div>';
  $('editCostInput').value = formatCostPrice(h.cost_cents, h.shares_scaled) === '—'
    ? '' : formatCostPrice(h.cost_cents, h.shares_scaled);
  // number 输入框不接受千分位逗号，这里直接用纯数字回显
  $('editSharesInput').value = h.shares_scaled == null ? '' : (h.shares_scaled / 10000).toFixed(2);
  $('editAddAmount').value = '';
  $('editSellShares').value = '';
  $('editPreview').hidden = true;
  delete $('editCostInput').dataset.exactCost;
  $('confirmEditBtn').disabled = false;
  $('editModal').hidden = false;
}

function closeEdit() {
  $('editModal').hidden = true;
  S.editing = null;
}

/* ==================== 基金定投：直接挂在基金卡片上，单基金弹窗 ==================== */

function todayLocalStr() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// 某只在持基金是否已有定投计划（含暂停），用于卡片按钮文字
function planForHolding(holdingId) {
  return S.investPlans.find((p) => p.holding_id === holdingId) || null;
}

// 从基金卡片进入：查该基金的计划，有则编辑、无则新建
async function openInvestForHolding(h) {
  S.investPlans = await getInvestPlans();
  const plan = planForHolding(h.id);
  S.investEditing = plan;
  S.investLockHolding = h;

  $('investPlanTitle').textContent = plan ? '编辑定投计划' : '新建定投计划';
  $('investFundStaticName').textContent = h.name + '（' + h.fund_code + '）';

  $('investAmount').value = plan ? (plan.amount_cents / 100).toString() : '';
  $('investStart').value = plan ? plan.start_date : todayLocalStr();
  setInvestFreq(plan ? plan.frequency : 'daily');
  setInvestWeek(plan && plan.frequency === 'weekly' ? Number(plan.day_of_week) : 1);
  $('investDayOfMonth').value = plan && plan.day_of_month ? Number(plan.day_of_month) : 1;

  // 已有计划才显示暂停 / 流水 / 删除
  $('investPlanManage').hidden = !plan;
  if (plan) $('investToggleBtn').textContent = plan.status === 'active' ? '暂停' : '恢复';

  const box = $('investPlanPreview');
  box.hidden = true;
  box.className = 'preview-box';
  $('investPlanModal').hidden = false;
}

function closeInvestPlanModal() {
  $('investPlanModal').hidden = true;
  S.investEditing = null;
  S.investLockHolding = null;
}

function setInvestFreq(freq) {
  S.investFreq = freq;
  document.querySelectorAll('#investFreqSeg .segment').forEach((b) => {
    b.classList.toggle('active', b.dataset.freq === freq);
  });
  $('investWeekWrap').hidden = freq !== 'weekly';
  $('investMonthWrap').hidden = freq !== 'monthly';
}

function setInvestWeek(day) {
  document.querySelectorAll('#investWeekSeg .seg-chip').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.week) === Number(day));
  });
}

function selectedInvestWeek() {
  const active = document.querySelector('#investWeekSeg .seg-chip.active');
  return active ? Number(active.dataset.week) : 1;
}

function investPreviewError(msg) {
  const box = $('investPlanPreview');
  box.className = 'preview-box err';
  box.textContent = msg;
  box.hidden = false;
}

// 读取并校验弹窗输入，不合法返回 null（同时给出错误提示）
function readInvestPlanInput() {
  const amountYuan = parseFloat($('investAmount').value);
  if (!Number.isFinite(amountYuan) || amountYuan <= 0) {
    investPreviewError('请填写大于 0 的每期金额');
    return null;
  }
  const startDate = $('investStart').value;
  if (!startDate) {
    investPreviewError('请选择开始日期');
    return null;
  }
  const freq = S.investFreq;
  let dayOfWeek = null;
  let dayOfMonth = null;
  if (freq === 'weekly') dayOfWeek = selectedInvestWeek();
  if (freq === 'monthly') {
    const dm = parseInt($('investDayOfMonth').value, 10);
    if (!Number.isFinite(dm) || dm < 1 || dm > 31) {
      investPreviewError('每月扣款日需在 1-31 之间');
      return null;
    }
    dayOfMonth = dm;
  }
  return {
    amount_cents: Math.round(amountYuan * 100),
    frequency: freq,
    day_of_week: dayOfWeek,
    day_of_month: dayOfMonth,
    start_date: startDate
  };
}

async function saveInvestPlan() {
  const input = readInvestPlanInput();
  if (!input) return;
  const h = S.investLockHolding;
  if (!h) {
    investPreviewError('请从具体基金卡片进入定投');
    return;
  }
  const btn = $('saveInvestPlanBtn');
  btn.disabled = true;
  try {
    if (S.investEditing) {
      await saveInvestPlanEdits(S.investEditing, input);
      toast('定投计划已更新');
    } else {
      await createInvestPlan({
        holding_id: h.id,
        fund_code: h.fund_code,
        name: h.name,
        amount_cents: input.amount_cents,
        frequency: input.frequency,
        day_of_week: input.day_of_week,
        day_of_month: input.day_of_month,
        start_date: input.start_date
      });
      toast('定投计划已创建');
    }
    closeInvestPlanModal();
  } catch (err) {
    investPreviewError((err && err.message) || '保存失败，请重试');
  } finally {
    btn.disabled = false;
  }
}

// 弹窗内：暂停 / 恢复
async function toggleCurrentPlan() {
  const plan = S.investEditing;
  if (!plan) return;
  const next = plan.status === 'active' ? 'paused' : 'active';
  await setInvestPlanStatus(plan.id, next);
  toast(next === 'paused' ? '已暂停，暂停期间不会补算' : '已恢复，打开 App 时会补算到期定投');
  closeInvestPlanModal();
}

// 弹窗内：删除计划（连同流水）
async function deleteCurrentPlan() {
  const plan = S.investEditing;
  if (!plan) return;
  if (!confirm('删除「' + plan.name + '」的定投计划？\n会同时删除其全部定投流水；' +
    '已经累加进持仓的份额不会自动回退。')) return;
  await deleteInvestPlan(plan.id);
  toast('定投计划已删除');
  closeInvestPlanModal();
}

// 弹窗内：查看该计划的扣款流水
async function openCurrentRecords() {
  const plan = S.investEditing;
  if (!plan) return;
  $('investRecordTitle').textContent = plan.name + ' · 定投流水';
  const box = $('investRecordList');
  box.innerHTML = '<div class="loading">正在读取流水…</div>';
  $('investRecordModal').hidden = false;
  const recs = await getInvestRecords(plan.id);
  if (!recs.length) {
    box.innerHTML = '<div class="empty">暂无扣款流水，到下次扣款并打开 App 后会自动补记。</div>';
    return;
  }
  box.innerHTML = recs.map((r) =>
    '<div class="invest-record"><div class="ir-top"><span class="ir-date">' + esc(r.run_date) + '</span>' +
    '<span class="ir-navdate">净值日 ' + esc(r.nav_date || '—') + '</span></div>' +
    '<div class="ir-grid">' +
      '<div><div class="l">金额</div><div class="v">' + formatMoney(r.amount_cents) + '</div></div>' +
      '<div><div class="l">净值</div><div class="v">' + (r.nav_scaled == null ? '—' : formatNav(r.nav_scaled)) + '</div></div>' +
      '<div><div class="l">份额</div><div class="v">' + formatShares(r.shares_scaled) + '</div></div>' +
    '</div></div>').join('');
}

function closeInvestRecords() {
  $('investRecordModal').hidden = true;
}

// 读输入框当前值，返回 { costScaled, sharesScaled }；不合法返回 null
function readEditInputs() {
  const costScaled = parseScaled($('editCostInput').value, 4);
  const sharesScaled = parseScaled($('editSharesInput').value, 4);
  if (!Number.isFinite(costScaled) || costScaled <= 0 ||
      !Number.isFinite(sharesScaled) || sharesScaled <= 0) return null;
  return { costScaled, sharesScaled };
}

function showEditPreview() {
  const v = readEditInputs();
  const box = $('editPreview');
  if (!v) {
    box.hidden = false;
    box.className = 'preview-box err';
    box.textContent = '请填写大于 0 的成本价和份额';
    $('confirmEditBtn').disabled = true;
    return;
  }
  const cost = costCents(v.costScaled, v.sharesScaled);
  box.hidden = false;
  box.className = 'preview-box';
  box.textContent = '修改后：投入成本 ' + formatMoney(cost) + ' · 成本价 ¥' + (v.costScaled / 10000).toFixed(4) +
    ' · 份额 ' + formatShares(v.sharesScaled);
  $('confirmEditBtn').disabled = false;
}

// 加仓：按该基金最新净值把金额换算成份额，成本累加
function applyAddAmount() {
  const h = S.editing;
  const amtYuan = parseFloat($('editAddAmount').value);
  if (!h || !Number.isFinite(amtYuan) || amtYuan <= 0) {
    toast('请填写大于 0 的加仓金额');
    return;
  }
  if (h.nav_scaled == null) {
    toast('还没拿到最新净值，请先回列表点「刷新」再算加仓');
    return;
  }
  const addCents = Math.round(amtYuan * 100);
  // nav_scaled = 净值×10000，shares_scaled = 份额×10000，故 份额×10000 = 金额×1e8 / nav_scaled
  const addSharesScaled = Math.round(amtYuan * 100000000 / h.nav_scaled);
  const newShares = h.shares_scaled + addSharesScaled;
  const newCost = (h.cost_cents || 0) + addCents;
  const newCostPriceScaled = Math.round(newCost * 1000000 / newShares);
  $('editCostInput').value = (newCostPriceScaled / 10000).toFixed(4);
  $('editSharesInput').value = (newShares / 10000).toFixed(2);
  $('editAddAmount').value = '';
  $('editCostInput').dataset.exactCost = String(newCost);
  showEditPreview();
  const box = $('editPreview');
  box.textContent = '已按净值 ' + formatNav(h.nav_scaled) + ' 加仓 ' + formatMoney(addCents) +
    '：新增约 ' + (addSharesScaled / 10000).toFixed(2) + ' 份，新成本 ' + formatMoney(newCost) +
    ' · 新成本价 ¥' + (newCostPriceScaled / 10000).toFixed(4);
}

// 减仓：按份额等比例扣减成本（成本价不变），份额减到 0 提示改用清仓
function applySellShares() {
  const h = S.editing;
  const sellYuan = parseFloat($('editSellShares').value);
  if (!h || !Number.isFinite(sellYuan) || sellYuan <= 0) {
    toast('请填写大于 0 的卖出份额');
    return;
  }
  const sellScaled = Math.round(sellYuan * 10000);
  if (sellScaled >= h.shares_scaled) {
    toast('卖出份额不小于全部持仓，请用列表里的「清仓」');
    return;
  }
  const newShares = h.shares_scaled - sellScaled;
  const newCost = Math.round((h.cost_cents || 0) * newShares / h.shares_scaled);
  const newCostPriceScaled = Math.round(newCost * 1000000 / newShares);
  $('editCostInput').value = (newCostPriceScaled / 10000).toFixed(4);
  $('editSharesInput').value = (newShares / 10000).toFixed(2);
  $('editSellShares').value = '';
  $('editCostInput').dataset.exactCost = String(newCost);
  showEditPreview();
  const box = $('editPreview');
  box.textContent = '已按卖出 ' + sellYuan.toFixed(2) + ' 份扣减：剩余 ' +
    (newShares / 10000).toFixed(2) + ' 份，分摊后成本 ' + formatMoney(newCost) +
    ' · 成本价 ¥' + (newCostPriceScaled / 10000).toFixed(4) + '（部分卖出成本价不变）';
}

async function confirmEdit() {
  const h = S.editing;
  if (!h) return;
  const v = readEditInputs();
  if (!v) {
    toast('请填写大于 0 的成本价和份额');
    return;
  }
  // 加仓/减仓算出的精确成本优先；用户手动改了成本价则按「成本价×份额」重算
  const exact = Number($('editCostInput').dataset.exactCost);
  const cost = Number.isFinite(exact) && exact > 0 ? Math.round(exact) : costCents(v.costScaled, v.sharesScaled);
  await updateHolding(h.id, { cost_cents: cost, shares_scaled: v.sharesScaled });
  closeEdit();
  await loadAll();
  toast('持仓已更新');
}

async function refreshEverything() {
  // 一次打开/手动刷新只使用同一个周期时间：
  // 净值检查、市场事件抓取、首页与事件页时间都写这一个值。
  const at = nowStr();
  S.newsAt = at;
  await refreshAll(true, at);
  // 静默补算到期定投：按每期扣款日真实净值累加份额，补算后重新加载持仓。
  await runDueInvestPlansSilently();
  await loadNews(true, at);
  await loadMarket(true);
  await setMeta('last_refresh_at', at);
  await setMeta('news_fetched_at', at);
  S.lastRefresh = at;
  render();
}

// 打开 App 时自动补算；不发本地通知，仅在确实补了期时给一个轻提示，失败只记录不打断启动
async function runDueInvestPlansSilently() {
  try {
    const summary = await runDueInvestPlans();
    if (summary.periods > 0) {
      await loadAll();
      toast('已自动补算 ' + summary.periods + ' 期定投，共 ' + formatMoney(summary.amountCents));
    }
    if (summary.failed && summary.failed.length) {
      console.warn('部分定投补算失败', summary.failed);
    }
  } catch (err) {
    console.warn('定投补算失败', err);
  }
}

// ==================== 盯盘服务设置页 ====================
async function openMonitor() {
  const [state, env] = await Promise.all([loadMonitorState(), loadEnvironment()]);
  S.monitorState = state;
  S.monitorEnv = env;
  renderMonitor();
  await refreshNewsNative();
}

function renderMonitor() {
  const st = S.monitorState;
  if (!st) {
    toast('原生服务桥接不可用，请重新安装最新版');
    return;
  }
  setSwitch('msMaster', st.master);
  setSwitch('msPowerTier', st.powerTier);
  setSwitch('msScreenTier', st.screenTier);
  setSwitch('msBatteryTier', st.batteryTier);
  document.querySelectorAll('#msInterval button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.interval) === st.interval);
  });
  renderEnv();
}

function setSwitch(id, on) {
  const el = $(id);
  el.classList.toggle('on', !!on);
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

function renderEnv() {
  const env = S.monitorEnv;
  if (!env) return;
  envState('msEnvNotify', env.notificationsEnabled);
  envState('msEnvBattery', env.batteryOptimizationExempt);
  envState('msEnvAlarm', env.exactAlarm);
}

function envState(id, ok) {
  const el = $(id);
  el.textContent = ok ? '已开启' : '未开启';
  el.classList.toggle('ok', !!ok);
}

async function toggleMonitorSwitch(id, key) {
  const next = !$(id).classList.contains('on');
  await setMonitorBoolean(key, next);
  setSwitch(id, next);
}

async function pickInterval(btn) {
  const value = Number(btn.dataset.interval);
  await setMonitorNumber('base_interval_min', value);
  document.querySelectorAll('#msInterval button').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
}

async function runMonitorNow() {
  await startMonitorNow();
  toast('已启动一次盯盘检查');
}

async function runCheckNews() {
  toast('正在检查市场事件…');
  try {
    const res = await checkNewsNow();
    if (res && res.ran) {
      toast('已检查市场事件（国内源照常，海外源按代理状态）');
    } else {
      toast('本次没有发请求：可能被省电闸门或节流窗口拦下');
    }
    await refreshNewsNative();
  } catch (err) {
    toast('市场事件检查失败，请稍后再试');
  }
}

/* ===== 浏览基金（独立 View，全市场搜索 + 批量估值/净值） ===== */
let browseTimer = null;
let browseSeq = 0;
let browseLoaded = false;

function openBrowse() {
  // 首次进入加载板块首页，之后保留状态
  if (!browseLoaded) {
    browseLoaded = true;
    renderBrowseHome();
  }
}

function setBrowseMode(searching) {
  $('browseResults').hidden = !searching;
  $('browseHome').hidden = searching;
}

async function renderBrowseHome() {
  renderTypeGrid();
  loadHotRank();
  loadTrackSections();
}

function typeEmoji(key) {
  return { gp: '📈', hh: '🔀', zq: '🪙', zs: '📊', qdii: '🌍', fof: '🧺' }[key] || '•';
}

function renderTypeGrid() {
  $('typeGrid').innerHTML = RANK_TYPES.map((t) =>
    '<button class="type-cell" data-rank-type="' + t.key + '">' +
    '<span class="tc-emoji">' + typeEmoji(t.key) + '</span>' +
    '<span class="tc-label">' + t.label + '</span></button>').join('');
}

function rankPctHtml(p) {
  if (p == null) return '<span class="rank-pct flat">—</span>';
  const cls = p > 0 ? 'up' : (p < 0 ? 'down' : 'flat');
  const sign = p > 0 ? '+' : '';
  return '<span class="rank-pct ' + cls + '">' + sign + p.toFixed(2) + '%</span>';
}

// 首页强势榜：混合型近1月，取前5
const HOT = { type: 'hh', period: 'month' };

async function loadHotRank() {
  const box = $('hotRank');
  const periodDef = RANK_PERIODS.find((p) => p.key === HOT.period);
  $('hotPeriodLabel').textContent = periodDef ? periodDef.label : '';
  try {
    const r = await fetchRank({ type: HOT.type, period: HOT.period, order: 'desc', page: 1, size: 5 });
    box.innerHTML = r.rows.length
      ? r.rows.slice(0, 5).map((row, i) =>
          '<div class="hot-row" data-hot="1"><span class="hot-no">' + (i + 1) +
          '</span><span class="hot-name">' + esc(row.name) + '</span>' +
          rankPctHtml(row.month_pct) + '</div>').join('')
      : '<div class="search-hint">暂无数据</div>';
  } catch (err) {
    box.innerHTML = '<div class="search-hint">强势榜读取失败：' +
      esc((err && err.message) || '网络异常') + '</div>';
  }
}

async function loadTrackSections() {
  const wrap = $('trackWrap');
  const box = $('trackSections');
  try {
    const [holdings, fundList] = await Promise.all([getHoldings(), getFundList()]);
    const active = holdings.filter((h) => h.status === 'holding');
    const tracks = tracksFromHoldings(active);
    if (!tracks.length) {
      wrap.innerHTML = '<div class="card home-card"><div class="card-title">我的同赛道</div>' +
        '<div class="search-hint">添加持仓后，这里会按你的基金类型整理同赛道基金。</div></div>';
      return;
    }
    const heldCodes = new Set(active.map((h) => String(h.fund_code)));
    box.innerHTML = tracks.map((t) =>
      '<div class="track-block" data-track="' + t.key + '">' +
      '<div class="track-head"><b>' + t.emoji + ' ' + t.label + '</b>' +
      '<span class="meta track-loading">读取中…</span></div>' +
      '<div class="track-rows"></div></div>').join('');

    for (const t of tracks) {
      const block = box.querySelector('.track-block[data-track="' + t.key + '"]');
      buildTrackPeers(t.key, fundList, heldCodes).then((res) => {
        if (!block) return;
        block.querySelector('.track-loading').textContent =
          '同赛道 ' + res.total + ' 只 · 未持有 · 按当日涨跌幅';
        block.querySelector('.track-rows').innerHTML = res.rows.length
          ? res.rows.map((r) =>
              '<div class="hot-row"><span class="hot-name">' + esc(r.name) +
              '<small>' + esc(r.code) + '</small></span>' + rankPctHtml(r.nav_pct) + '</div>').join('')
          : '<div class="search-hint">暂无同赛道数据</div>';
      }).catch(() => {
        if (block) block.querySelector('.track-loading').textContent = '读取失败';
      });
    }
  } catch (err) {
    box.innerHTML = '<div class="search-hint">同赛道读取失败：' +
      esc((err && err.message) || '网络异常') + '</div>';
  }
}

function onBrowseInput() {
  const kw = $('browseInput').value.trim();
  if (browseTimer) {
    clearTimeout(browseTimer);
    browseTimer = null;
  }
  if (!kw) {
    setBrowseMode(false);
    return;
  }
  setBrowseMode(true);
  $('browseResults').innerHTML = '<div class="loading">正在搜索…</div>';
  browseTimer = setTimeout(() => doBrowse(kw), 300);
}

async function doBrowse(kw) {
  const seq = ++browseSeq;
  const box = $('browseResults');
  box.innerHTML = '<div class="loading">正在搜索全市场基金…</div>';

  let list;
  try {
    list = await getFundList();
  } catch (err) {
    if (seq === browseSeq) {
      box.innerHTML = '<div class="search-hint">基金名单读取失败：' +
        esc((err && err.message) || '网络异常') + '，检查网络后重试。</div>';
    }
    return;
  }
  if (seq !== browseSeq) return;

  const hits = searchFunds(list, kw, 30);
  if (!hits.length) {
    box.innerHTML = '<div class="search-hint">没有找到匹配「' + esc(kw) +
      '」的基金，换个关键词试试。</div>';
    return;
  }

  // 先渲染名单基础信息，行情接口失败时也有内容
  box.innerHTML = hits.map(browseBaseCard).join('');

  try {
    const quotes = await fetchBrowseQuotes(hits.map((f) => f.code));
    if (seq !== browseSeq) return;
    box.innerHTML = hits.map((f) => browseCard(f, quotes.get(f.code))).join('');
  } catch (err) {
    if (seq !== browseSeq) return;
    box.innerHTML = hits.map(browseBaseCard).join('') +
      '<div class="search-hint">估值/净值读取失败：' +
      esc((err && err.message) || '网络异常') + '，已显示名单基础信息。</div>';
  }
}

function fundOpenAttrs(f) {
  return ' data-act="openFund" data-fund-code="' + esc(f.code) +
    '" data-fund-name="' + esc(f.name) +
    '" data-fund-type="' + esc(f.fund_type || '') + '"';
}

function favoriteButton(code) {
  const on = S.favoriteCodes.has(String(code));
  return '<button class="btn btn-small" type="button" data-act="' +
    (on ? 'removeFav' : 'addFav') + '">' + (on ? '已自选' : '加自选') + '</button>';
}

function browseBaseCard(f) {
  return '<div class="browse-card"' + fundOpenAttrs(f) + '>' +
    '<div class="bc-head"><span class="bc-name">' + esc(f.name) +
    '</span><span class="bc-code">' + esc(f.code) + '</span></div>' +
    (f.fund_type ? '<span class="bc-type">' + esc(f.fund_type) + '</span>' : '') +
    '<div class="bc-note">行情读取中…</div>' +
    '<div class="bc-actions">' + favoriteButton(f.code) + '</div></div>';
}

function browsePct(p) {
  if (p == null) return '';
  const cls = p > 0 ? 'up' : (p < 0 ? 'down' : 'flat');
  const sign = p > 0 ? '+' : '';
  return '<span class="bc-pct ' + cls + '">' + sign + p.toFixed(2) + '%</span>';
}

function browseCard(f, q) {
  let html = '<div class="browse-card"' + fundOpenAttrs(f) + '>' +
    '<div class="bc-head"><span class="bc-name">' + esc(f.name) +
    '</span><span class="bc-code">' + esc(f.code) + '</span></div>';
  if (f.fund_type) html += '<span class="bc-type">' + esc(f.fund_type) + '</span>';

  if (!q) {
    html += '<div class="bc-note">暂无行情数据</div>' +
      '<div class="bc-actions">' + favoriteButton(f.code) + '</div></div>';
    return html;
  }

  // 盘中估值
  if (q.gsz != null) {
    html += '<div class="bc-row bc-est"><span>盘中估值' +
      (q.gz_time ? '<small>' + esc(q.gz_time) + '</small>' : '') +
      '</span><b>' + q.gsz.toFixed(4) + browsePct(q.gsz_pct) + '</b></div>';
  } else {
    html += '<div class="bc-row bc-est"><span>盘中估值</span>' +
      '<b class="bc-none">暂无盘中估值</b></div>';
  }

  // 最新正式净值
  if (q.nav != null) {
    html += '<div class="bc-row"><span>最新净值' +
      (q.nav_date ? '<small>' + esc(q.nav_date) + '</small>' : '') +
      '</span><b>' + q.nav.toFixed(4) + browsePct(q.nav_pct) + '</b></div>';
  }

  // 累计净值
  if (q.acc_nav != null) {
    html += '<div class="bc-row bc-sub"><span>累计净值</span>' +
      '<b>' + q.acc_nav.toFixed(4) + '</b></div>';
  }

  html += '<div class="bc-actions">' + favoriteButton(f.code) + '</div></div>';
  return html;
}

/* ===== 分类榜单（二级页） ===== */
const RANK_PCT_FIELD = {
  week: 'week_pct', month: 'month_pct', quarter: 'quarter_pct',
  half: 'half_pct', year: 'year_pct', ytd: 'ytd_pct', since: 'since_pct'
};

let pendingRankOpt = null;

function goRank(opt) {
  pendingRankOpt = opt || null;
  switchView('rank');
}

const rankState = {
  type: 'gp', period: 'month', order: 'desc',
  page: 1, rows: [], total: 0, loading: false, done: false
};

function openRank(opt) {
  if (opt) {
    if (opt.type && RANK_TYPES.some((t) => t.key === opt.type)) rankState.type = opt.type;
    if (opt.period && RANK_PERIODS.some((p) => p.key === opt.period)) rankState.period = opt.period;
  }
  resetRank();
  renderRank();
}

function resetRank() {
  rankState.page = 1;
  rankState.rows = [];
  rankState.done = false;
}

function renderRank() {
  $('rankTypeSeg').innerHTML = RANK_TYPES.map((t) =>
    '<button class="rs-btn' + (t.key === rankState.type ? ' active' : '') +
    '" data-rank-type="' + t.key + '">' + t.label + '</button>').join('');
  $('rankPeriodSeg').innerHTML = RANK_PERIODS.map((p) =>
    '<button class="rs-btn' + (p.key === rankState.period ? ' active' : '') +
    '" data-rank-period="' + p.key + '">' + p.label + '</button>').join('');

  const typeDef = RANK_TYPES.find((t) => t.key === rankState.type);
  const periodDef = RANK_PERIODS.find((p) => p.key === rankState.period);
  $('rankTitle').textContent = typeDef ? typeDef.label + '榜单' : '分类榜单';
  $('rankSub').textContent = periodDef ? '按' + periodDef.label + '涨幅排序' : '';
  $('rankOrderBtn').textContent = rankState.order === 'desc' ? '涨幅高→低' : '涨幅低→高';
  $('rankNote').textContent = '公开历史涨幅客观排序，不代表未来表现，不构成投资建议。';

  paintRankRows();
  if (!rankState.rows.length && !rankState.loading) loadRankPage();
}

function paintRankRows() {
  const list = $('rankList');
  list.innerHTML = rankState.rows.length
    ? rankState.rows.map((row, i) => rankRowHtml(row, i)).join('')
    : '<div class="loading">正在加载榜单…</div>';
  $('rankTotal').textContent = '共 ' + rankState.total + ' 只';
  $('rankMore').hidden = rankState.done || rankState.rows.length >= rankState.total;
}

function rankRowHtml(row, i) {
  const field = RANK_PCT_FIELD[rankState.period];
  const pval = field ? row[field] : null;
  const navText = row.nav == null ? '—' : row.nav.toFixed(4);
  const dayText = row.day_pct == null ? '—' : row.day_pct.toFixed(2) + '%';
  return '<div class="rank-card">' +
    '<span class="rank-no">' + (i + 1) + '</span>' +
    '<div class="rank-main"><b>' + esc(row.name) + '</b>' +
    '<small>' + esc(row.code) + ' · 净值 ' + navText + ' · 日 ' + dayText + '</small></div>' +
    rankPctHtml(pval) + '</div>';
}

async function loadRankPage() {
  if (rankState.loading || rankState.done) return;
  rankState.loading = true;
  try {
    const r = await fetchRank({
      type: rankState.type, period: rankState.period,
      order: rankState.order, page: rankState.page, size: 20
    });
    rankState.rows = rankState.rows.concat(r.rows);
    rankState.total = r.total;
    rankState.done = r.rows.length === 0 || rankState.rows.length >= r.total;
    if (!rankState.done) rankState.page += 1;
  } catch (err) {
    $('rankList').innerHTML = '<div class="search-hint">榜单读取失败：' +
      esc((err && err.message) || '网络异常') + '</div>';
  } finally {
    rankState.loading = false;
    paintRankRows();
  }
}

function toggleRankOrder() {
  rankState.order = rankState.order === 'desc' ? 'asc' : 'desc';
  resetRank();
  renderRank();
}

function bind() {
  $('refreshBtn').addEventListener('click', refreshEverything);
  $('homeRefreshBtn').addEventListener('click', refreshEverything);
  $('homeAddBtn').addEventListener('click', openAdd);
  $('homeFundsBtn').addEventListener('click', () => switchView('funds'));
  $('homeNewsAll').addEventListener('click', () => switchView('news'));
  $('homeAlertsMore').addEventListener('click', () => switchView('alerts'));
  $('homeNews').addEventListener('click', (e) => {
    const open = e.target.closest('[data-url], #homeNewsOpen');
    if (!open) return;
    if (open.id === 'homeNewsOpen' || !open.dataset.url) {
      switchView('news');
      return;
    }
    window.open(open.dataset.url, '_blank');
  });
  $('homeAlerts').addEventListener('click', (e) => {
    if (e.target.closest('#homeAlertOpen')) switchView('alerts');
  });
  $('fundsAnalysisBtn').addEventListener('click', () => openAnalysis('funds'));
  $('fundsAlertsBtn').addEventListener('click', () => switchView('alerts'));
  $('analysisBack').addEventListener('click', backAnalysis);
  $('fundDetailBack').addEventListener('click', () => switchView('funds'));
  $('fundDetailTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.fd-tab');
    if (!btn || btn.dataset.fdTab === currentFdTab) return;
    applyFdTab(btn.dataset.fdTab);
    $('view-fundDetail').scrollIntoView({ block: 'start' });
  });
  $('alertsBack').addEventListener('click', () => switchView('funds'));
  $('alertMonitorBtn').addEventListener('click', () => switchView('monitor'));
  $('monitorBack').addEventListener('click', () => switchView('alerts'));
  $('msMaster').addEventListener('click', () =>
    toggleMonitorSwitch('msMaster', 'master_enabled'));
  $('msPowerTier').addEventListener('click', () =>
    toggleMonitorSwitch('msPowerTier', 'tier_power_save'));
  $('msScreenTier').addEventListener('click', () =>
    toggleMonitorSwitch('msScreenTier', 'tier_screen_idle'));
  $('msBatteryTier').addEventListener('click', () =>
    toggleMonitorSwitch('msBatteryTier', 'tier_low_battery'));
  $('msInterval').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-interval]');
    if (btn) pickInterval(btn);
  });
  $('msStartNow').addEventListener('click', runMonitorNow);
  $('msCheckNews').addEventListener('click', runCheckNews);
  $('msOverseasMode').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    try {
      await setOverseasMode(Number(btn.dataset.mode));
      const seg = $('msOverseasMode');
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      toast(btn.dataset.mode === '2' ? '已关闭海外源，只保留国内快讯'
        : btn.dataset.mode === '1' ? '已强制开启海外源（需代理真正生效）'
          : '海外源恢复为自动检测');
    } catch (err) {
      toast('保存失败，请重试');
    }
  });
  $('msGuide').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-kind]');
    if (btn) openMonitorSettings(btn.dataset.kind);
  });
  $('browseBtn').addEventListener('click', () => switchView('browse'));
  $('browseBack').addEventListener('click', () => switchView('funds'));
  $('fundPanelTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.segment');
    if (btn) setFundPanel(btn.dataset.fundPanel);
  });
  $('favoriteRefreshBtn').addEventListener('click', () => refreshFavorites(true));
  $('favoriteBrowseBtn').addEventListener('click', () => switchView('browse'));
  $('favoriteManageBtn').addEventListener('click', () => {
    if (!S.favorites.length) return;
    const on = $('favoriteList').classList.toggle('managing');
    $('favoriteManageBtn').textContent = on ? '完成' : '管理';
  });
  $('fundDetailFavBtn').addEventListener('click', async () => {
    const h = S.fundDetailHolding;
    if (!h) return;
    await toggleFavorite({
      dataset: {
        fundCode: h.fund_code,
        fundName: h.name,
        fundType: h.fund_type || ''
      }
    });
  });
  document.addEventListener('click', async (e) => {
    const favBtn = e.target.closest(
      '.browse-card button[data-act="addFav"], .browse-card button[data-act="removeFav"], ' +
      '.holding button[data-act="removeFav"], .fav-row button[data-act="removeFav"]'
    );
    if (favBtn) {
      e.preventDefault();
      await toggleFavorite(favBtn.closest('[data-fund-code]'));
      return;
    }
    const fundCard = e.target.closest('[data-act="openFund"]');
    if (fundCard) {
      e.preventDefault();
      const host = fundCard.closest('[data-fund-code]') || fundCard;
      await openFundCard(host);
    }
  });
  $('browseInput').addEventListener('input', onBrowseInput);
  // 类型宫格 → 榜单
  $('typeGrid').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-rank-type]');
    if (cell) goRank({ type: cell.dataset.rankType, period: 'month' });
  });
  // 强势榜：完整榜单 / 点行进入
  $('hotMore').addEventListener('click', () => goRank({ type: HOT.type, period: HOT.period }));
  $('hotRank').addEventListener('click', (e) => {
    if (e.target.closest('.hot-row')) goRank({ type: HOT.type, period: HOT.period });
  });
  // 榜单页交互
  $('rankBack').addEventListener('click', () => switchView('browse'));
  $('rankTypeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rank-type]');
    if (btn) goRank({ type: btn.dataset.rankType });
  });
  $('rankPeriodSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-rank-period]');
    if (btn) goRank({ period: btn.dataset.rankPeriod });
  });
  $('rankOrderBtn').addEventListener('click', toggleRankOrder);
  $('rankMore').addEventListener('click', loadRankPage);
  $('bkImportBack').addEventListener('click', () => switchView('bookkeeping'));
  $('bkPanelBack').addEventListener('click', () => switchView('bookkeeping'));
  // 记账主页入口按钮 → 各自二级页
  $('bkEntries').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bk-entry]');
    if (!btn) return;
    setBkPanelTab(btn.dataset.bkEntry);
    switchView('bkPanel');
  });
  // 导入入口在「更多」二级页里动态渲染，用委托
  document.addEventListener('click', (e) => {
    if (e.target.closest('#bkImportEntry')) switchView('bkImport');
  });
  $('tabbar').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) switchView(tab.dataset.tab);
  });
  $('discoveryFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    S.discoveryCategory = chip.dataset.category || 'all';
    document.querySelectorAll('#discoveryFilters .chip').forEach((x) => {
      x.classList.toggle('active', x === chip);
    });
    renderDiscovery();
  });
  $('discoveryList').addEventListener('click', (e) => {
    const card = e.target.closest('.discovery-card');
    if (card) openDiscoveryDetail(card.dataset.theme);
  });
  $('discoveryBack').addEventListener('click', () => switchView(S.discoveryFrom || 'discovery'));
  $('discoveryPageBack').addEventListener('click', () => switchView('news'));
  $('discoveryDetailBody').addEventListener('click', (e) => {
    const fund = e.target.closest('[data-fund-code]');
    if (fund) openAdd(fund.dataset.fundCode);
  });
  $('newsFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip || chip.id === 'marketOpportunityBtn') return;
    S.newsFilter = chip.dataset.filter || 'all';
    document.querySelectorAll('#newsFilters .chip').forEach((x) => {
      x.classList.toggle('active', x === chip);
    });
    renderNews();
  });
  $('marketOpportunityBtn').addEventListener('click', () => switchView('discovery'));
  $('newsRetry').addEventListener('click', () => loadNews(true, S.lastRefresh || S.newsAt));
  $('newsList').addEventListener('click', async (e) => {
    const card = e.target.closest('.news-card');
    if (!card) return;
    const item = S.news.find((x) => x.id === card.dataset.id);
    if (!item) return;
    const toggleBtn = e.target.closest('[data-news-act]');
    if (toggleBtn) {
      e.stopPropagation();
      const markRead = toggleBtn.dataset.newsAct === 'read';
      await toggleNewsState(item.id, { is_read: markRead });
      return;
    }
    openNewsDetail(item);
  });
  $('newsDetailBack').addEventListener('click', () => switchView('news'));
  $('newsDetailModes').addEventListener('click', (e) => {
    const btn = e.target.closest('.nd-mode');
    if (!btn) return;
    S.newsDetailMode = btn.dataset.ndMode || 'zh';
    renderNewsDetail();
  });
  $('newsDetailFav').addEventListener('click', async () => {
    const item = S.newsDetailItem;
    if (!item) return;
    await toggleNewsState(item.id, { is_favorite: !Number(item.is_favorite) });
    renderNewsDetail();
  });
  $('newsDetailBrowser').addEventListener('click', () => {
    const url = S.newsDetailContent?.url || S.newsDetailItem?.url;
    if (url) window.open(url, '_blank');
  });
  $('lockSetupBtn').addEventListener('click', async () => {
    const on = await hasPin();
    const ok = on ? await runChange() : await runSetup();
    await refreshLockUi();
    if (ok) toast(on ? '密码已修改' : '应用锁已开启，下次打开需输入密码');
  });
  $('lockOffBtn').addEventListener('click', async () => {
    const ok = await runDisable();
    await refreshLockUi();
    if (ok) toast('应用锁已关闭');
  });
  document.addEventListener('xltc:lock-reset', () => {
    Promise.resolve(refreshLockUi()).catch(() => {});
    toast('应用锁已重置，可在「我的 → 应用锁」重新设置密码');
  });
  $('addAlertBtn').addEventListener('click', openRuleModal);
  $('checkAlertsBtn').addEventListener('click', () => checkAlerts(true));
  $('notifyPermissionBtn').addEventListener('click', enableNotifications);
  $('alertRules').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.alert-rule');
    if (!card) return;
    const id = Number(card.dataset.id);
    if (btn.dataset.act === 'toggle') await toggleRule(id);
    else if (btn.dataset.act === 'edit') {
      const rule = (S.rules || []).find((r) => Number(r.id) === id);
      openEditRule(rule);
    } else if (btn.dataset.act === 'delete') await deleteRule(id);
  });
  $('closeRuleBtn').addEventListener('click', closeRuleModal);
  $('cancelRuleBtn').addEventListener('click', closeRuleModal);
  $('ruleModal').addEventListener('click', (e) => { if (e.target === $('ruleModal')) closeRuleModal(); });
  $('saveRuleBtn').addEventListener('click', saveRule);
  $('rulePickInput').addEventListener('input', onRulePickInput);
  $('rulePickResults').addEventListener('click', (e) => {
    const row = e.target.closest('.rpr-row');
    if (row) pickRuleObjectFromRow(row);
  });
  $('rulePicked').addEventListener('click', (e) => {
    if (!e.target.closest('#rulePickClear')) return;
    ruleObjectSel = null;
    $('rulePickInput').value = '';
    renderRulePicked();
    renderDefaultRuleResults();
    updateRuleValueLabel();
    ruleCurrentSeq += 1;
    $('currentValueBox').hidden = true;
    $('rulePickInput').focus();
  });
  $('ruleCondType').addEventListener('change', () => {
    $('ruleValue').value = '';
    updateRuleValueLabel();
    loadRuleCurrent();
  });
  $('refreshCurrentValueBtn').addEventListener('click', () => loadRuleCurrent(true));
  $('useCurrentValueBtn').addEventListener('click', () => {
    if (!S.ruleCurrent) return;
    $('ruleValue').value = S.ruleCurrent.value;
    toast('已填入' + (S.ruleCurrent.source || '当前值'));
  });
  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    b.addEventListener('click', () => setTheme(b.dataset.themeChoice));
  });
  systemDarkMq.addEventListener('change', syncDarkClass);
  $('meBookkeepingBtn').addEventListener('click', () => switchView('bookkeeping'));
  $('aboutEntryBtn').addEventListener('click', () => switchView('about'));
  $('aboutBack').addEventListener('click', () => switchView('me'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.rules.length) checkAlerts(false);
  });
  $('homeMarket').addEventListener('click', (e) => {
    if (e.target.closest('#marketRetry')) loadMarket(true);
  });
  $('addBtn').addEventListener('click', openAdd);
  $('closeAddBtn').addEventListener('click', closeAdd);
  $('cancelAddBtn').addEventListener('click', closeAdd);
  $('addModal').addEventListener('click', (e) => { if (e.target === $('addModal')) closeAdd(); });

  $('searchInput').addEventListener('input', function () {
    clearTimeout(searchTimer);
    const value = this.value;
    searchTimer = setTimeout(() => doSearch(value), 350);
  });
  $('searchResults').addEventListener('click', (e) => {
    const item = e.target.closest('.search-item');
    if (!item) return;
    document.querySelectorAll('.search-item').forEach((x) => x.classList.toggle('selected', x === item));
    selectFund({ code: item.dataset.code, name: item.dataset.name, fund_type: item.dataset.type });
  });
  $('costInput').addEventListener('input', updateCalc);
  $('sharesInput').addEventListener('input', updateCalc);
  $('confirmAddBtn').addEventListener('click', confirmAdd);

  // 修改持仓弹窗
  $('closeEditBtn').addEventListener('click', closeEdit);
  $('cancelEditBtn').addEventListener('click', closeEdit);
  $('editModal').addEventListener('click', (e) => { if (e.target === $('editModal')) closeEdit(); });
  $('editCostInput').addEventListener('input', function () {
    delete this.dataset.exactCost; // 手动改了成本价，就不再复用加仓算出的精确成本
    showEditPreview();
  });
  $('editSharesInput').addEventListener('input', showEditPreview);
  $('applyAddBtn').addEventListener('click', applyAddAmount);
  $('applySellBtn').addEventListener('click', applySellShares);
  $('confirmEditBtn').addEventListener('click', confirmEdit);

  // ===== 基金定投（入口在持仓卡片，弹窗针对单只基金） =====
  // 持仓修改弹窗里的定投入口
  $('editInvestBtn').addEventListener('click', async () => {
    const h = S.editing;
    if (!h) return;
    closeEdit();
    await openInvestForHolding(h);
  });

  $('closeInvestPlanBtn').addEventListener('click', closeInvestPlanModal);
  $('cancelInvestPlanBtn').addEventListener('click', closeInvestPlanModal);
  $('investPlanModal').addEventListener('click', (e) => {
    if (e.target === $('investPlanModal')) closeInvestPlanModal();
  });
  $('investFreqSeg').addEventListener('click', (e) => {
    const b = e.target.closest('.segment');
    if (b) setInvestFreq(b.dataset.freq);
  });
  $('investWeekSeg').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-chip');
    if (b) setInvestWeek(Number(b.dataset.week));
  });
  $('saveInvestPlanBtn').addEventListener('click', saveInvestPlan);
  $('investToggleBtn').addEventListener('click', toggleCurrentPlan);
  $('investDeleteBtn').addEventListener('click', deleteCurrentPlan);
  $('investRecordsBtn').addEventListener('click', openCurrentRecords);

  $('closeInvestRecordBtn').addEventListener('click', closeInvestRecords);
  $('investRecordModal').addEventListener('click', (e) => {
    if (e.target === $('investRecordModal')) closeInvestRecords();
  });

  $('holdings').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.holding');
    if (!card) return;
    const id = Number(card.dataset.id);
    const h = S.holdings.find((x) => x.id === id);
    if (!h) return;
    if (btn.dataset.act === 'analyze') openFundDetail(h);
    else if (btn.dataset.act === 'edit') openEdit(h);
    else if (btn.dataset.act === 'invest') await openInvestForHolding(h);
    else if (btn.dataset.act === 'refresh') await refreshOne(h);
    else if (btn.dataset.act === 'clear') await clearOne(h);
    else if (btn.dataset.act === 'delete') await deleteOne(h);
  });
  $('closedList').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act="delete"]');
    if (!btn) return;
    const card = btn.closest('.holding');
    const h = (S.closed || []).find((x) => x.id === Number(card && card.dataset.id));
    if (h) await deleteOne(h);
  });

  // 持仓分析：重试 / 新闻点击 / 净值走势区间（body 容器静态存在，内部元素动态渲染，用委托）
  $('fundDetailBody').addEventListener('click', (e) => {
    const rangeBtn = e.target.closest('[data-fd-range]');
    if (rangeBtn) {
      renderFdChart(rangeBtn.dataset.fdRange);
      return;
    }
    const retry = e.target.closest('[data-act="fdRetry"]');
    if (retry) {
      openFundDetail(S.fundDetailHolding);
      return;
    }
    const newsItem = e.target.closest('.fd-newsitem');
    if (newsItem && newsItem.dataset.url) window.open(newsItem.dataset.url, '_blank');
  });
  // 补仓输入框动态生成（单只页与组合体检都可能出现），用 document 级 input 委托
  document.addEventListener('input', (e) => {
    const input = e.target.closest('.avg-add-input');
    if (!input) return;
    const h = (S.holdings || []).find((x) =>
      x.fund_code === input.dataset.code && x.status === 'holding');
    if (!h) return;
    const wrap = input.closest('.fd-avgcalc');
    const out = wrap ? wrap.querySelector('.avg-add-result') : null;
    updateAvgCalc(h, input, out);
  });
}

// 版本展示：构建时由 vite 注入，唯一来源 android/version.properties；debug 渠道额外标注
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-unknown';
const APP_CHANNEL = typeof __APP_CHANNEL__ !== 'undefined' ? __APP_CHANNEL__ : '';
const IS_DEV_BUILD = APP_CHANNEL === 'development-debug';

function applyVersionLabels() {
  const full = IS_DEV_BUILD ? APP_VERSION + '-' + APP_CHANNEL : APP_VERSION;
  const short = full.replace(/^0\.1\.0-preview-/, '');
  const top = $('topVersionBadge');
  if (top) top.textContent = 'PREVIEW ' + short;
  const about = $('aboutVersion');
  if (about) about.textContent = full;
  const badge = $('devBadge');
  if (badge) badge.hidden = !IS_DEV_BUILD;
  const note = $('devNote');
  if (note) note.hidden = !IS_DEV_BUILD;
}

async function refreshLockUi() {
  const on = await hasPin();
  const state = $('lockStateText');
  if (state) state.textContent = on ? '已开启' : '未开启';
  const setup = $('lockSetupBtn');
  if (setup) setup.textContent = on ? '修改密码' : '设置密码';
  const off = $('lockOffBtn');
  if (off) off.hidden = !on;
}

async function init() {
  applyVersionLabels();
  bind();
  initBookkeeping();
  setBkNavigator((tab) => {
    setBkPanelTab(tab);
    switchView('bkPanel');
  });
  try {
    // 开了密码锁就先盖上界面，避免首页内容在数据库初始化期间闪出来。
    if (lockEnabledSync()) showLockNow();
    await initDb();
    setFundPanel('holding');
    const savedTheme = await getMeta('ui_theme');
    applyTheme(savedTheme || 'system');
    if (lockEnabledSync()) await ensureUnlocked();
    refreshLockUi().catch(() => {});
    await loadAll();
    await loadAlerts();
    switchView('home');
    // 数据库就绪后再挂通知点击监听：冷启动阶段进阅读页要写已读状态，早挂会打到空库。
    addNewsDeepLinkListener((payload) => {
      Promise.resolve(handleNewsDeepLink(payload))
        .catch(() => {})
        .finally(() => consumeLaunchNews());
    });
    const launchNews = await consumeLaunchNews();
    if (launchNews && launchNews.payload) {
      await handleNewsDeepLink(launchNews.payload);
    }
    // 每次打开软件（进程启动）都刷新一次：净值 + 市场事件 + 行情同步走同一周期，
    // 首页和事件页显示同一个“最近刷新”时间。
    setTimeout(() => refreshEverything(), 350);
    setInterval(() => {
      if (document.visibilityState === 'visible' && S.rules.length) checkAlerts(false);
    }, 60 * 1000);
  } catch (err) {
    console.error(err);
    // 数据库起不来时别把人挡在锁屏外面：先放行，再报错。
    document.documentElement.classList.remove('boot-locked');
    const lock = $('lockScreen');
    if (lock) lock.hidden = true;
    $('holdings').innerHTML = '<div class="empty"><b>本地数据库初始化失败</b>' +
      esc(err && err.message ? err.message : '请重新打开应用') + '</div>';
    setBanner('本地 SQLite 初始化失败，数据未保存；请重开应用或检查安装包。');
  }
}

init();

window.addEventListener('resize', syncTopbarHeight);
window.addEventListener('orientationchange', syncTopbarHeight);
