import {
  listBkAccounts, addBkAccount, updateBkAccount, setBkAccountStatus, deleteBkAccount,
  listBkCategories, addBkCategory, updateBkCategory, deleteBkCategory,
  listBkTransactions, addBkTransaction, updateBkTransaction, deleteBkTransaction,
  listBkBudgets, upsertBkBudget, deleteBkBudget,
  listBkGoals, addBkGoal, updateBkGoal, deleteBkGoal,
  listBkDeposits, addBkDeposit, ensureBkSavingAccount,
  listBkEnvelopes, addBkEnvelope, updateBkEnvelope, deleteBkEnvelope,
  listBkAllocs, replaceBkAllocs
} from './db.js';
import { formatMoney, parseScaled, roundDiv } from './money.js';
import {
  currentMonth, monthLabel, shiftMonth, daysInMonth, filterTransactions, summarizeMonth,
  categoryBreakdown, dailyBreakdown, accountBalances, budgetProgress,
  envelopeBalances, splitEnvelopes
} from './bookkeepingStats.js';
import { readBillFile, guessCategoryId, dedupeKey, parseBill } from './bkImport.js';
import { ICON_ENTRY, entryIcon, envIcon } from './bkIcons.js';

const $ = (id) => document.getElementById(id);

const CAT_EMOJI = {
  餐饮: '🍜', 交通: '🚌', 购物: '🛍', 日用: '🧴', 娱乐: '🎮', 学习: '📚',
  医疗: '💊', 通讯: '📱', 房租: '🏠', 人情: '🎁', 其他: '🏷',
  生活费: '💰', 兼职: '🧾', 奖学金: '🏅', 红包: '🧧', 投资收益: '📈'
};

const SAVING_TAG = '__saving__';

const state = {
  loaded: false,
  tab: 'flow',
  month: currentMonth(),
  accounts: [],
  categories: [],
  transactions: [],
  budgets: [],
  goals: [],
  deposits: [],
  envelopes: [],
  allocs: [],
  filters: { type: 'all', accountId: 'all', categoryId: 'all', search: '' },
  txType: 'expense',
  editingTx: null,
  editingAccount: null,
  editingCategory: null,
  editingGoal: null,
  editingEnvelope: null,
  calDay: null,
  hideAmounts: false,
  import: { platform: '', fileName: '', rows: [], error: '' }
};
let bound = false;
let toastTimer = null;
let savingAccountId = null;
let catAutoTouched = false;
let openPanelNav = null; // 由 main.js 注入：切到二级页

export function setBkNavigator(fn) {
  openPanelNav = fn;
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function money(cents, withSign = false) {
  if (state.hideAmounts) return withSign ? '••••' : '¥••••';
  return formatMoney(cents, withSign);
}

function plainAmount(cents, withSign = false) {
  if (state.hideAmounts) return withSign ? '••••' : '••••';
  const n = Math.round(cents || 0);
  const sign = n < 0 ? '-' : (withSign && n > 0 ? '+' : '');
  const abs = Math.abs(n);
  return sign + (abs / 100).toFixed(2);
}

function bkToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function accountMap() {
  return new Map(state.accounts.map((a) => [a.id, a]));
}

function categoryMap() {
  return new Map(state.categories.map((c) => [c.id, c]));
}

function typeLabel(type) {
  return {
    cash: '现金', bank: '储蓄卡', ewallet: '电子钱包', credit: '信用账户', other: '其他'
  }[type] || '其他';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function nowLocalInput() {
  const d = new Date();
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${date}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function nowStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function todayStr() {
  return nowStr().slice(0, 10);
}

function txAtToInput(txAt) {
  return String(txAt || '').slice(0, 16).replace(' ', 'T');
}

function inputToTxAt(value) {
  if (!value) return '';
  return `${value.replace('T', ' ')}:00`;
}

function centsToYuan(cents) {
  return (Math.round(cents) / 100).toFixed(2);
}

function parseMoneyInput(value) {
  const scaled = parseScaled(value);
  if (Number.isNaN(scaled)) return 0;
  return roundDiv(scaled, 100);
}

function fillAccountSelect(select, selectedId = '', includeAll = false, skipSaving = false) {
  let html = includeAll ? '<option value="all">全部账户</option>' : '';
  for (const account of state.accounts) {
    if (account.status !== 'active') continue;
    if (skipSaving && account.note === SAVING_TAG) continue;
    html += `<option value="${account.id}" ${String(account.id) === String(selectedId) ? 'selected' : ''}>${esc(account.name)}</option>`;
  }
  select.innerHTML = html;
}

function fillCategorySelect(select, kind = '', selectedId = '', includeAll = false) {
  let html = includeAll ? '<option value="all">全部分类</option>' : '';
  const list = kind ? state.categories.filter((c) => c.kind === kind) : state.categories;
  for (const category of list) {
    html += `<option value="${category.id}" ${String(category.id) === String(selectedId) ? 'selected' : ''}>${esc(category.name)}</option>`;
  }
  select.innerHTML = html;
}

async function loadBudgets() {
  state.budgets = await listBkBudgets(state.month);
}

async function refreshData() {
  const [accounts, categories, transactions, goals, deposits, envelopes, allocs] = await Promise.all([
    listBkAccounts(true), listBkCategories(), listBkTransactions(),
    listBkGoals(), listBkDeposits(), listBkEnvelopes(true), listBkAllocs()
  ]);
  state.accounts = accounts;
  state.categories = categories;
  state.transactions = transactions;
  state.goals = goals;
  state.deposits = deposits;
  state.envelopes = envelopes;
  state.allocs = allocs;
  savingAccountId = accounts.find((a) => a.note === SAVING_TAG)?.id || null;
  await loadBudgets();
  state.loaded = true;
  renderAll();
}

export async function openBookkeeping() {
  if (!state.loaded) await refreshData();
  else renderAll();
}

/* ---------------- 计算 ---------------- */
function daysLeftInMonth(month) {
  const today = new Date();
  if (currentMonth() !== month) return 0;
  const last = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  return Math.max(0, last - today.getDate() + 1);
}

function monthDaysLeftText(month) {
  const left = daysLeftInMonth(month);
  if (!left) return `${Number(String(month).slice(5))} 月已结束`;
  return `${Number(String(month).slice(5))} 月还有 ${left} 天`;
}

function goalSums() {
  const map = new Map();
  for (const d of state.deposits) {
    const id = d.goal_id == null ? 0 : d.goal_id;
    map.set(id, (map.get(id) || 0) + d.amount_cents);
  }
  return map;
}

function savingTotals() {
  const sums = goalSums();
  let saved = 0;
  let target = 0;
  for (const goal of state.goals) {
    saved += sums.get(goal.id) || 0;
    target += goal.target_cents || 0;
  }
  return { saved, target, sums };
}

function etaText(goal, savedCents) {
  const weekly = goal.weekly_cents || 0;
  if (!weekly || !goal.target_cents) return '';
  const remain = Math.max(0, goal.target_cents - savedCents);
  if (!remain) return '已达成';
  const weeks = Math.ceil(remain / weekly);
  const d = new Date();
  d.setDate(d.getDate() + weeks * 7);
  return `预计 ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} 达成`;
}

/* ---------------- 渲染 ---------------- */
const PANEL_TITLES = {
  flow: ['流水', '按日查看 · 可改可删'],
  calendar: ['日历', '颜色越深花得越多'],
  budget: ['预算', '月预算与分类预算'],
  saving: ['存钱', '目标与存入记录'],
  more: ['更多', '账户 · 分类 · 导入'],
  search: ['翻旧账', '搜备注、金额、分类'],
  envelopes: ['钱钱账户', '收入分流 · 金鹅不杀']
};

function renderAll() {
  $('bkMonthTitle').textContent = monthLabel(state.month);
  renderHero();
  renderHomeRecent();
  renderPanel();
}

// 二级页：由主页入口按钮进入，标题随 state.tab 变化
function renderPanel() {
  const box = $('bkContent');
  if (!box) return;
  const meta = PANEL_TITLES[state.tab] || PANEL_TITLES.flow;
  const title = $('bkPanelTitle');
  if (title) title.textContent = meta[0];
  const sub = $('bkPanelSub');
  if (sub) sub.textContent = meta[1];
  if (state.tab === 'calendar') renderCalendar();
  else if (state.tab === 'budget') renderBudget();
  else if (state.tab === 'saving') renderSaving();
  else if (state.tab === 'more') renderMore();
  else if (state.tab === 'search') renderSearchPanel();
  else if (state.tab === 'envelopes') renderEnvelopes();
  else renderFlow();
}

export function setBkPanelTab(tab) {
  state.tab = tab;
  if (tab === 'search') {
    searchState.q = '';
    searchState.categoryId = '';
  }
}

export function openBkPanel() {
  renderPanel();
}

// 主页只放最近几笔预览，完整流水在「流水」二级页
function renderHomeRecent() {
  const el = $('bkHomeRecent');
  if (!el) return;
  const list = state.transactions
    .filter((t) => String(t.tx_at).slice(0, 7) === state.month)
    .slice(0, 5);
  const head = `<div class="bk-sec-head"><h3>最近流水</h3>
    <button class="btn btn-small btn-ghost" data-act="openFlow">全部 ›</button></div>`;
  if (!list.length) {
    el.innerHTML = `${head}<div class="bk-hint">本月还没记账，点上面「＋ 记一笔」开始。</div>`;
    return;
  }
  el.innerHTML = `${head}${list.map((tx) => {
    const cmap = categoryMap();
    const amap = accountMap();
    const cat = cmap.get(tx.category_id);
    const acc = amap.get(tx.account_id);
    const color = tx.tx_type === 'transfer' ? '#9aa3ad' : (cat ? cat.color : '#9aa3ad');
    const title = tx.note || (cat ? cat.name : (tx.tx_type === 'transfer' ? '转账' : '未分类'));
    const sub = [cat ? cat.name : '', acc ? acc.name : '', tx.tx_at.slice(5, 16)].filter(Boolean).join(' · ');
    const sign = tx.tx_type === 'expense' ? '-' : (tx.tx_type === 'income' ? '+' : '');
    const cls = tx.tx_type === 'expense' ? 'exp' : (tx.tx_type === 'income' ? 'inc' : 'mid');
    return `<button class="bk-line bk-recent-line" data-act="editTx" data-id="${tx.id}">
      <i class="bk-dot" style="background:${color}"></i>
      <span class="bk-line-info"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
      <b class="${cls}">${sign}${plainAmount(tx.amount_cents)}</b>
    </button>`;
  }).join('')}`;
}

function renderHero() {
  const p = budgetProgress(state.budgets, state.transactions, state.month);
  const month = summarizeMonth(state.transactions, state.month);
  const left = daysLeftInMonth(state.month);
  const hasBudget = p.totalBudget > 0;
  const remain = Math.max(0, p.totalBudget - p.totalSpent);
  const perDay = hasBudget ? Math.max(0, Math.round(remain / Math.max(1, left))) : 0;
  const pct = hasBudget ? Math.min(100, Math.round(p.totalPct)) : 0;

  $('bkHero').innerHTML = `
    <div class="bk-hero-top">
      <div class="bk-hero-left">
        <small>${hasBudget ? '今天还能花' : '本月已花'}</small>
        <div class="bk-hero-amount">${hasBudget ? money(perDay) : money(month.expenseCents)}</div>
      </div>
      <div class="bk-ring" style="--pct:${pct}">
        <i><b>${hasBudget ? `${pct}%` : '—'}</b><em>${hasBudget ? '预算已用' : '未设预算'}</em></i>
      </div>
    </div>
    <div class="bk-hero-mid">${hasBudget
      ? `本月剩 ${money(remain)} / 预算 ${money(p.totalBudget)}`
      : '还没有月初预算，去「预算」里设一个'}</div>
    <div class="bk-hero-foot">${monthDaysLeftText(state.month)} · 已花 ${money(month.expenseCents)}</div>
  `;
}

function calendarCells(month, compact) {
  const total = daysInMonth(month);
  const y = Number(String(month).slice(0, 4));
  const m = Number(String(month).slice(5));
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const daily = dailyBreakdown(state.transactions, month);
  const today = todayStr();
  let html = '';
  for (let i = 0; i < offset; i += 1) html += '<div class="bk-cell bk-empty"></div>';
  for (let day = 1; day <= total; day += 1) {
    const cents = daily[day - 1] ? daily[day - 1].expenseCents : 0;
    const lv = cents === 0 ? 0 : cents < 3000 ? 1 : cents < 8000 ? 2 : cents < 15000 ? 3 : 4;
    const isToday = `${month}-${pad2(day)}` === today;
    const active = state.calDay === day ? ' focus' : '';
    html += `<div class="bk-cell lv${lv}${isToday ? ' today' : ''}${active}" data-cal-day="${day}">
      <b>${day}</b>${cents ? `<small>${state.hideAmounts ? '••' : `¥${Math.round(cents / 100)}`}</small>` : ''}
    </div>`;
  }
  return html;
}

function txLineHtml(tx) {
  const amap = accountMap();
  const cmap = categoryMap();
  const account = amap.get(tx.account_id);
  const category = cmap.get(tx.category_id);
  const color = tx.tx_type === 'transfer' ? '#9aa3ad' : (category ? category.color : '#9aa3ad');
  let title;
  let amount;
  if (tx.tx_type === 'transfer') {
    title = '转账';
    amount = `<b class="mid">${plainAmount(tx.amount_cents)}</b>`;
  } else {
    title = category ? category.name : '未分类';
    const sign = tx.tx_type === 'expense' ? '-' : '+';
    amount = `<b class="${tx.tx_type === 'expense' ? 'exp' : 'inc'}">${sign}${plainAmount(tx.amount_cents)}</b>`;
  }
  const sub = [account ? account.name : '未知账户', tx.tx_at.slice(11, 16), tx.note].filter(Boolean).join(' · ');
  return `
    <div class="bk-line" data-id="${tx.id}">
      <i class="bk-dot" style="background:${color}"></i>
      <div class="bk-line-info"><b>${esc(title)}</b><small>${esc(sub)}</small></div>
      ${amount}
      <div class="bk-row-ops">
        <button class="btn btn-small" data-act="editTx">改</button>
        <button class="btn btn-small btn-danger" data-act="delTx">删</button>
      </div>
    </div>
  `;
}

function renderFlow() {
  const month = summarizeMonth(state.transactions, state.month);
  const rows = state.transactions.filter((t) => String(t.tx_at).slice(0, 7) === state.month);
  const groups = new Map();
  rows.forEach((tx) => {
    const day = tx.tx_at.slice(0, 10);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(tx);
  });

  $('bkContent').innerHTML = `
    <div class="card bk-flow-sum">
      <div class="bk-sec-head"><h3>${monthLabel(state.month)}</h3><span>${rows.length} 笔</span></div>
      <div class="bk-sum-row">
        <span>支出<b class="exp">${money(month.expenseCents)}</b></span>
        <span>收入<b class="inc">${money(month.incomeCents)}</b></span>
        <span>结余<b>${money(month.netCents, true)}</b></span>
      </div>
    </div>
    ${rows.length ? [...groups.entries()].map(([day, list]) => `
      <div class="card">
        <div class="bk-sgroup-head"><span>${day.slice(5)}</span><em>支出 ${money(list.filter((t) => t.tx_type === 'expense').reduce((s, t) => s + t.amount_cents, 0))}</em></div>
        ${list.map(txLineHtml).join('')}
      </div>`).join('') : '<div class="card"><div class="bk-hint">本月还没有流水，回首页点「＋ 记一笔」开始。</div></div>'}
  `;
}

function renderCalendar() {
  const rows = filterTransactions(state.transactions, { ...state.filters, month: state.month });
  const dayRows = state.calDay
    ? rows.filter((tx) => Number(tx.tx_at.slice(8, 10)) === state.calDay)
    : [];
  $('bkContent').innerHTML = `
    <div class="card bk-calcard">
      <div class="bk-sec-head"><h3>${monthLabel(state.month)}</h3><span>点日期看当天</span></div>
      <div class="bk-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
      <div class="bk-grid big">${calendarCells(state.month, false)}</div>
      ${state.calDay ? `<button class="btn btn-small bk-clear-day" data-act="clearDay">看整月</button>` : ''}
    </div>
    ${state.calDay ? `
    <div class="card">
      <div class="bk-sec-head"><h3>${Number(state.month.slice(5))} 月 ${state.calDay} 日</h3><span>${dayRows.length} 笔</span></div>
      ${dayRows.length ? dayRows.map(txLineHtml).join('') : '<div class="bk-hint">这一天没有记录。</div>'}
    </div>` : '<div class="bk-hint">点上面的日期，看这一天的流水。</div>'}
  `;
}

function renderBudget() {
  const progress = budgetProgress(state.budgets, state.transactions, state.month);
  const categoryItems = progress.items.filter((i) => i.categoryId != null);
  const expense = categoryBreakdown(state.transactions, state.month, 'expense');
  const daily = dailyBreakdown(state.transactions, state.month);
  const maxDaily = Math.max(1, ...daily.map((d) => Math.max(d.expenseCents, d.incomeCents)));
  $('bkContent').innerHTML = `
    <div class="card bk-budget-total">
      <div class="card-title">本月总预算
        <button class="btn btn-small btn-primary" id="bkSetTotalBudget">设置</button>
      </div>
      <b>${money(progress.totalSpent)} / ${money(progress.totalBudget)}</b>
      <div class="bk-progress"><span class="${progress.totalOver ? 'over' : ''}" style="width:${Math.min(100, progress.totalPct)}%"></span></div>
      <p>${progress.totalOver ? `已超支 ${money(progress.totalSpent - progress.totalBudget)}` : `剩余 ${money(progress.totalRemaining)}`}</p>
    </div>
    <div class="card">
      <div class="card-title">分类预算
        <button class="btn btn-small" id="bkAddCategoryBudget">新增/调整</button>
      </div>
      ${categoryItems.length ? categoryItems.map(budgetItemHtml).join('') : '<div class="bk-hint">还没有分类预算。</div>'}
    </div>
    <div class="card">
      <div class="bk-sec-head"><h3>钱花在哪</h3><span>${monthLabel(state.month)}</span></div>
      ${expense.length ? expense.map((r) => {
        const c = categoryMap().get(r.categoryId) || { name: '未分类', color: '#94a3b8' };
        return `<div class="bk-bar">
          <div class="bk-bar-head"><b><i style="background:${c.color}"></i>${esc(c.name)}</b><span>${money(r.cents)} · ${r.pct}%</span></div>
          <div class="bk-progress"><span style="width:${r.pct}%;background:${c.color}"></span></div>
        </div>`;
      }).join('') : '<div class="bk-hint">本月暂无支出。</div>'}
    </div>
    <div class="card">
      <div class="bk-sec-head"><h3>每日收支</h3><span>${monthLabel(state.month)}</span></div>
      <div class="bk-daily">${daily.map((d) => {
        const value = Math.max(d.expenseCents, d.incomeCents);
        const h = value ? Math.max(2, Math.round((value / maxDaily) * 100)) : 0;
        const cls = d.expenseCents > d.incomeCents ? 'up-bg' : 'down-bg';
        return `<div class="bk-daily-col" title="${d.label}">${value ? `<span class="${cls}" style="height:${h}%"></span>` : ''}<small>${d.day}</small></div>`;
      }).join('')}</div>
    </div>

  `;
}

function renderSaving() {
  const { saved, target, sums } = savingTotals();
  const pct = target ? Math.min(100, Math.round((saved / target) * 100)) : 0;
  const perDayLeft = budgetProgress(state.budgets, state.transactions, state.month);
  const left = daysLeftInMonth(state.month);
  const monthly = summarizeMonth(state.transactions, state.month);
  const pocket = perDayLeft.totalBudget > 0
    ? Math.max(0, Math.round((perDayLeft.totalBudget - perDayLeft.totalSpent) / Math.max(1, left)))
    : 0;
  const firstGoal = state.goals[0];
  const deposits = state.deposits.slice(0, 6);
  const goalMap = new Map(state.goals.map((g) => [g.id, g]));

  $('bkContent').innerHTML = `
    <div class="bk-save-hero">
      <small>已经存下</small>
      <b>${money(saved)}</b>
      <div class="bk-save-hero-mid">目标 ${money(target)} · 还差 ${money(Math.max(0, target - saved))}</div>
      <div class="bk-save-hero-bar"><i style="width:${pct}%"></i></div>
      <div class="bk-save-hero-foot"><span>完成 ${pct}%</span><span>${state.goals.length ? (saved >= target && target ? '目标已达成' : '按每周计划推进') : '还没有目标'}</span></div>
    </div>

    <div class="bk-sec-head between"><h3>存钱目标</h3><button class="btn btn-small" data-act="newGoal">＋ 新建目标</button></div>

    ${state.goals.length ? state.goals.map((g) => {
      const savedCents = sums.get(g.id) || 0;
      const gp = g.target_cents ? Math.min(100, Math.round((savedCents / g.target_cents) * 100)) : 0;
      return `
      <div class="bk-goal" data-id="${g.id}">
        <div class="bk-goal-top">
          <span class="bk-goal-emoji" style="background:${g.color}1a">${esc(g.emoji || '🎯')}</span>
          <div class="bk-goal-name"><b>${esc(g.name)}</b><small>目标 ${money(g.target_cents)}${g.weekly_cents ? ` · 每周存 ${money(g.weekly_cents)}` : ''}</small></div>
          <b class="bk-goal-pct">${gp}%</b>
        </div>
        <div class="bk-goal-bar"><i style="width:${gp}%;background:${g.color || '#2f6fed'}"></i></div>
        <div class="bk-goal-foot"><span>已存 ${money(savedCents)}</span><span>${etaText(g, savedCents)}</span></div>
        <div class="bk-row-ops">
          <button class="btn btn-small btn-primary" data-act="payGoal">存一笔</button>
          <button class="btn btn-small" data-act="editGoal">编辑</button>
          <button class="btn btn-small btn-danger" data-act="delGoal">删除</button>
        </div>
      </div>`;
    }).join('') : '<div class="card"><div class="bk-hint">还没有存钱目标。新建一个「换显示器」或「回家路费」，每周存一点。</div></div>'}

    <div class="bk-pocket">
      <div class="bk-pocket-icon">🪙</div>
      <div class="bk-pocket-text"><b>今天还能花 ${money(pocket)}</b><small>${state.hideAmounts ? '' : `${monthDaysLeftText(state.month)} · 本月已花 ${money(monthly.expenseCents)}`}</small></div>
      <button class="btn btn-small btn-primary" data-act="payPocket" ${firstGoal && pocket > 0 ? '' : 'disabled'}>存起来</button>
    </div>

    <div class="card">
      <div class="bk-sec-head"><h3>52 周存钱</h3><span>已存 ${Math.min(52, state.deposits.length)} / 52 次</span></div>
      <div class="bk-52">${Array.from({ length: 52 }, (_, i) => {
        const done = i < state.deposits.length;
        const now = i === state.deposits.length;
        return `<i class="${done ? 'done' : ''}${now ? ' now' : ''}"></i>`;
      }).join('')}</div>
      <div class="bk-52-foot"><span>每次存 ${money(state.goals.reduce((a, g) => a + (g.weekly_cents || 0), 0))}</span><span>累计 ${money(saved)}</span></div>
    </div>

    <div class="card">
      <div class="bk-sec-head"><h3>最近存入</h3><span>${state.deposits.length} 次</span></div>
      ${deposits.length ? deposits.map((d) => {
        const g = goalMap.get(d.goal_id);
        return `<div class="bk-dep"><span>${d.saved_at.slice(5, 10).replace('-', '-')} · ${esc(g ? g.name : '未指定目标')}${d.method === 'pocket' ? ' · 零钱' : ''}</span><b>+${plainAmount(d.amount_cents)}</b></div>`;
      }).join('') : '<div class="bk-hint">还没有存入记录。</div>'}
    </div>

    <div class="bk-note">
      <b>存钱不是支出</b>
      <span>存入的钱会从账户转到「存钱」账户，不计入本月支出；在资产里能一起看到。</span>
    </div>
  `;
}

function renderMore() {
  const balances = accountBalances(state.accounts, state.transactions);
  const total = Array.from(balances.values()).reduce((a, b) => a + b, 0);

  $('bkContent').innerHTML = `
    <div class="card">
      <div class="bk-sec-head"><h3>账单导入</h3><span>本机解析 · 不上传</span></div>
      <button class="bk-importbar" id="bkImportEntry">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 4v10"/><path d="M8 7l4-3 4 3"/><path d="M5 14.5v3.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3.5"/></svg>
        <span>导入微信 / 支付宝账单</span>
        <em>CSV ›</em>
      </button>
      <div class="bk-hint">在手机里导出 CSV，选中文件即可导入；按「时间 + 金额 + 商户」自动去重。</div>
    </div>

    <div class="card">
      <div class="bk-sec-head"><h3>账户</h3><span>共 ${money(total)}</span></div>
      ${state.accounts.map((a) => `
        <div class="bk-accrow" data-id="${a.id}">
          <div class="bk-accinfo"><b>${esc(a.name)}</b><small>${typeLabel(a.type)}${a.status === 'archived' ? ' · 已归档' : ''}</small></div>
          <b>${money(balances.get(a.id))}</b>
          <div class="bk-row-ops">
            <button class="btn btn-small" data-act="editAccount">改</button>
            <button class="btn btn-small btn-danger" data-act="deleteAccount">删</button>
          </div>
        </div>`).join('')}
      <button class="btn btn-small bk-more-add" id="bkAddAccount">＋ 新增账户</button>
    </div>

    <div class="card">
      <div class="bk-sec-head"><h3>分类管理</h3><span>${state.categories.length} 个</span></div>
      <div class="bk-catgrid">
        ${state.categories.map((c) => `
          <span class="bk-catpill" data-id="${c.id}" style="border-color:${c.color}33">
            <i style="background:${c.color}"></i>${esc(c.name)}
            <button class="bk-catdel" data-act="deleteCategory">×</button>
          </span>`).join('')}
      </div>
      <button class="btn btn-small bk-more-add" id="bkAddCategory">＋ 新增分类</button>
    </div>

  `;
}

/* ---------------- 钱钱账户 ---------------- */
// 入口图标：每个入口一种主色，底色是同色 11% 的浅块
const ENTRY_TINTS = {
  search: ['#2f6fed', 'rgba(47,111,237,.11)'],
  calendar: ['#0ea5e9', 'rgba(14,165,233,.12)'],
  budget: ['#e08a1e', 'rgba(224,138,30,.13)'],
  saving: ['#1f9d5b', 'rgba(31,157,91,.12)'],
  more: ['#7d8798', 'rgba(125,135,152,.13)'],
  envelopes: ['#c08a1e', 'rgba(192,138,30,.14)']
};

function paintEntryIcons() {
  const buttons = document.querySelectorAll('#bkEntries [data-bk-entry]');
  buttons.forEach((btn) => {
    const key = btn.dataset.bkEntry;
    const host = btn.querySelector('.bk-ico');
    const tint = ENTRY_TINTS[key];
    if (!host || !tint || !ICON_ENTRY[key]) return;
    host.style.setProperty('--ico', tint[0]);
    host.style.setProperty('--ico-bg', tint[1]);
    host.innerHTML = entryIcon(key, 20);
  });
}

function envKindLabel(kind) {
  return {
    goose: '金鹅 · 只存不花',
    dream: '梦想 · 目标储蓄',
    daily: '日常 · 开销备用'
  }[kind] || '储蓄';
}

function renderEnvelopes() {
  const balances = envelopeBalances(state.envelopes, state.allocs);
  const total = Array.from(balances.values()).reduce((a, b) => a + b, 0);
  const recent = state.allocs.slice(-8).reverse();
  const envMap = new Map(state.envelopes.map((e) => [e.id, e]));
  const txMap = new Map(state.transactions.map((t) => [t.id, t]));

  $('bkContent').innerHTML = `
    <div class="card bk-env-intro">
      <b>收入到账，先分账户再花</b>
      <p>《小狗钱钱》的做法：每笔收入按用途放进不同账户，钱不混在一个池子里。<b>金鹅</b>只存不花、让它下蛋，<b>梦想</b>存中长期目标，<b>日常</b>留作开销。</p>
      <div class="bk-env-total"><small>已分流累计</small><b>${money(total)}</b></div>
    </div>

    <div class="bk-sec-head between"><h3>我的钱钱账户</h3><button class="btn btn-small" data-act="newEnvelope">＋ 新建账户</button></div>

    ${state.envelopes.map((e) => {
      const bal = balances.get(e.id) || 0;
      const pct = e.target_cents ? Math.min(100, Math.round((bal / e.target_cents) * 100)) : 0;
      return `<div class="bk-envcard" data-id="${e.id}">
        <div class="bk-env-top">
          <span class="bk-env-ico" style="background:${e.color}1a;color:${e.color}">${envIcon(e.kind, 21)}</span>
          <div class="bk-env-name"><b>${esc(e.name)}</b><small>${envKindLabel(e.kind)}${e.target_cents ? ` · 目标 ${money(e.target_cents)}` : ''}</small></div>
          <b class="bk-env-bal">${money(bal)}</b>
        </div>
        ${e.target_cents ? `<div class="bk-progress"><span style="width:${pct}%;background:${e.color}"></span></div>` : ''}
        <div class="bk-row-ops">
          <button class="btn btn-small" data-act="editEnvelope">编辑</button>
          <button class="btn btn-small btn-danger" data-act="delEnvelope">删除</button>
        </div>
      </div>`;
    }).join('')}

    <div class="card">
      <div class="bk-sec-head"><h3>最近分配</h3><span>${state.allocs.length} 笔</span></div>
      ${recent.length ? recent.map((a) => {
        const env = envMap.get(a.envelope_id);
        const tx = txMap.get(a.tx_id);
        return `<div class="bk-alloc-line">
          <span class="bk-alloc-main">${env ? `<i class="bk-alloc-ico" style="color:${env.color}">${envIcon(env.kind, 16)}</i>` : ''}<span class="bk-alloc-txt">${esc(env ? env.name : '已删账户')}<small>${tx ? tx.tx_at.slice(5, 16) : ''}</small></span></span>
          <b>+${plainAmount(a.amount_cents)}</b>
        </div>`;
      }).join('') : '<div class="bk-hint">还没有分配记录。记一笔收入时，在「拆分到钱钱账户」里分配。</div>'}
    </div>

    <div class="bk-note">
      <b>钱钱账户是「用途分区」，不是新的钱</b>
      <span>分配的是同一笔收入的去向，不会和现金、银行卡重复计算；原始收入流水仍完整保留。</span>
    </div>
  `;
}

function openEnvelopeModal(env = null) {
  state.editingEnvelope = env;
  $('bkEnvelopeTitle').textContent = env ? '编辑钱钱账户' : '新增钱钱账户';
  $('bkEnvName').value = env ? env.name : '';
  $('bkEnvKind').value = env ? env.kind : 'dream';
  $('bkEnvColor').value = env ? env.color : '#2f6fed';
  $('bkEnvTarget').value = env ? centsToYuan(env.target_cents) : '';
  $('bkEnvelopeModal').hidden = false;
}

async function saveEnvelope() {
  const name = $('bkEnvName').value.trim();
  if (!name) return bkToast('请输入账户名称');
  const payload = {
    name,
    kind: $('bkEnvKind').value,
    emoji: '',
    color: $('bkEnvColor').value,
    target_cents: Math.abs(parseMoneyInput($('bkEnvTarget').value))
  };
  if (state.editingEnvelope) await updateBkEnvelope(state.editingEnvelope.id, payload);
  else await addBkEnvelope(payload);
  $('bkEnvelopeModal').hidden = true;
  await refreshData();
  bkToast('钱钱账户已保存');
}

function budgetItemHtml(item) {
  const category = categoryMap().get(item.categoryId) || { name: '未分类', color: '#94a3b8' };
  return `
    <div class="bk-budget-item" data-id="${item.id}">
      <div class="bk-bar-head">
        <b><i style="background:${category.color}"></i>${esc(category.name)}</b>
        <span>${money(item.spentCents)} / ${money(item.amountCents)}</span>
      </div>
      <div class="bk-progress"><span class="${item.over ? 'over' : ''}" style="width:${Math.min(100, item.pct)}%;background:${category.color}"></span></div>
      <div class="bk-row-ops">
        <button class="btn btn-small" data-act="editBudget">调整</button>
        <button class="btn btn-small btn-danger" data-act="deleteBudget">删除</button>
      </div>
    </div>
  `;
}

/* ---------------- 导入页 ---------------- */
export function openBkImport() {
  renderImportPage();
}

function importStats() {
  let auto = 0;
  let pending = 0;
  let dup = 0;
  for (const row of state.import.rows) {
    if (row.dup) dup += 1;
    else if (row.categoryId) auto += 1;
    else pending += 1;
  }
  return { auto, pending, dup };
}

function renderImportPage() {
  const imp = state.import;
  const stats = importStats();
  const newRows = imp.rows.filter((r) => !r.dup && !r.skipped);
  const preview = imp.rows.slice(0, 4);
  const cmap = categoryMap();

  $('bkImportBody').innerHTML = `
    <div class="card bk-import-hint">
      <b>只支持微信、支付宝官方账单</b>
      <span>在对应 App 里导出 CSV 文件，小财通在本机解析、不上传、不联网。</span>
      <em>已自动跳过重复记录</em>
    </div>

    <div class="card bk-platform wx">
      <div class="bk-picon">微</div>
      <div class="bk-ptext"><b>微信支付账单</b><small>微信 → 我 → 服务 → 钱包 → 账单 → 下载账单</small></div>
      <label class="bk-pick" for="bkFileWx">选择文件</label>
      <input type="file" id="bkFileWx" accept=".csv,text/csv" hidden>
    </div>

    <div class="card bk-platform ali">
      <div class="bk-picon">支</div>
      <div class="bk-ptext"><b>支付宝账单</b><small>支付宝 → 账单 → 开具交易流水证明 → 导出 CSV</small></div>
      <label class="bk-pick" for="bkFileAli">选择文件</label>
      <input type="file" id="bkFileAli" accept=".csv,text/csv" hidden>
    </div>

    ${imp.error ? `<div class="card bk-import-error">${esc(imp.error)}</div>` : ''}

    ${imp.rows.length ? `
      <div class="card">
        <div class="bk-sec-head"><h3>${imp.platform === 'wechat' ? '微信' : '支付宝'}账单 · 识别结果</h3><span>${imp.fileName}</span></div>
        <div class="bk-impstats">
          <div><b class="inc">${stats.auto}</b><small>已自动分类</small></div>
          <div><b class="warn">${stats.pending}</b><small>待确认</small></div>
          <div><b class="muted">${stats.dup}</b><small>重复已跳过</small></div>
        </div>
        ${preview.map((r) => `
          <div class="bk-line">
            <i class="bk-dot" style="background:${(r.dup || r.skipped) ? '#cbd2da' : (r.categoryId ? (cmap.get(r.categoryId)?.color || '#9aa3ad') : '#e6a23c')}"></i>
            <div class="bk-line-info"><b>${esc(r.merchant)}</b><small>${r.time.slice(5, 16)} · ${esc(r.pay || '账单')}</small></div>
            <span class="bk-imp-tag ${(r.dup || r.skipped) ? 'dup' : (r.categoryId ? 'auto' : 'need')}">${r.dup ? '重复跳过' : (r.skipped ? '不计收支' : (r.categoryId ? esc(cmap.get(r.categoryId)?.name || '') : '待选分类'))}</span>
            <b class="${r.skipped ? 'mid' : (r.direction === 'income' ? 'inc' : 'exp')}">${r.direction === 'income' ? '+' : '-'}${plainAmount(r.amountCents)}</b>
          </div>`).join('')}
        ${imp.rows.length > 4 ? `<div class="bk-hint">还有 ${imp.rows.length - 4} 笔，确认后一起导入。</div>` : ''}
      </div>

      <div class="card">
        <div class="bk-sec-head"><h3>导入后会自动做三件事</h3></div>
        <div class="bk-arow"><span>🏷</span><div><b>按商户自动分类</b><small>「麦当劳」→ 餐饮，「滴滴」→ 交通，常用商户会记住你的选择</small></div></div>
        <div class="bk-arow"><span>🧹</span><div><b>自动去重</b><small>时间、金额、商户都相同的记录只保留一笔，重复导入不会翻倍</small></div></div>
        <div class="bk-arow"><span>📊</span><div><b>并入本月报表</b><small>导入后直接进日历、分类占比和预算，不用再手工整理</small></div></div>
      </div>

      <div class="bk-import-bottom">
        <button class="btn btn-primary bk-import-confirm" id="bkConfirmImport" ${newRows.length ? '' : 'disabled'}>确认导入 ${newRows.length} 笔</button>
        <div class="bk-import-note">导入后仍可逐笔修改分类、账户和备注 · 原始文件不会被保存</div>
      </div>
    ` : `
      <div class="card">
        <div class="bk-sec-head"><h3>导入后会自动做三件事</h3></div>
        <div class="bk-arow"><span>🏷</span><div><b>按商户自动分类</b><small>「麦当劳」→ 餐饮，「滴滴」→ 交通，常用商户会记住你的选择</small></div></div>
        <div class="bk-arow"><span>🧹</span><div><b>自动去重</b><small>时间、金额、商户都相同的记录只保留一笔，重复导入不会翻倍</small></div></div>
        <div class="bk-arow"><span>📊</span><div><b>并入本月报表</b><small>导入后直接进日历、分类占比和预算，不用再手工整理</small></div></div>
      </div>
    `}
  `;
}

async function handleImportFile(file) {
  if (!file) return;
  try {
    const parsed = await readBillFile(file);
    if (parsed.error) {
      state.import = { platform: '', fileName: '', rows: [], error: parsed.error };
      renderImportPage();
      return;
    }
    const existing = new Set(state.transactions.map((tx) => (
      `${tx.tx_at.slice(0, 16)}|${tx.amount_cents}|${String(tx.note || '').split(' · ')[0]}`
    )));
    const seen = new Set();
    const rows = parsed.rows.map((row) => {
      const key = dedupeKey(row);
      const dup = existing.has(key) || seen.has(key);
      seen.add(key);
      const categoryId = row.skipped ? null : guessCategoryId(row.merchant, row.item, state.categories, row.direction);
      return { ...row, key, dup, categoryId };
    });
    state.import = {
      platform: parsed.platform,
      fileName: parsed.fileName || file.name || '',
      rows,
      error: ''
    };
    renderImportPage();
    bkToast(`识别 ${rows.length} 笔，其中 ${rows.filter((r) => !r.dup && !r.skipped).length} 笔可导入`);
  } catch (err) {
    state.import = { platform: '', fileName: '', rows: [], error: err.message || '文件读取失败' };
    renderImportPage();
  }
}

async function confirmImport() {
  const imp = state.import;
  const rows = imp.rows.filter((r) => !r.dup && !r.skipped);
  if (!rows.length) return bkToast('没有可导入的记录');
  const amap = accountMap();
  const preferredName = imp.platform === 'wechat' ? '微信钱包' : '支付宝';
  const fallback = amap.get(state.accounts.find((a) => a.name === preferredName)?.id)
    || amap.get(state.accounts[0].id);
  const accountId = state.accounts.find((a) => a.name === preferredName)?.id
    || state.accounts.find((a) => a.type === 'cash')?.id
    || state.accounts[0].id;

  let count = 0;
  for (const row of rows) {
    await addBkTransaction({
      tx_type: row.direction === 'income' ? 'income' : 'expense',
      amount_cents: row.amountCents,
      account_id: accountId,
      to_account_id: null,
      category_id: row.categoryId || null,
      tx_at: row.time,
      note: row.item ? `${row.merchant} · ${row.item}` : row.merchant,
      tags: '导入',
      status: 'cleared'
    });
    count += 1;
  }
  state.import = { platform: '', fileName: '', rows: [], error: '' };
  await refreshData();
  bkToast(`已导入 ${count} 笔`);
  const back = $('bkImportBack');
  if (back) back.click();
}

/* ---------------- 事件 ---------------- */
export function initBookkeeping() {
  if (bound) return;
  bound = true;
  paintEntryIcons();

  $('bkPrevMonth').addEventListener('click', async () => {
    state.month = shiftMonth(state.month, -1);
    state.calDay = null;
    await loadBudgets();
    renderAll();
  });
  $('bkNextMonth').addEventListener('click', async () => {
    state.month = shiftMonth(state.month, 1);
    state.calDay = null;
    await loadBudgets();
    renderAll();
  });
  $('bkAddTx').addEventListener('click', () => openTxModal());
  $('bkRefresh')?.addEventListener('click', async () => {
    await refreshData();
    bkToast('已刷新');
  });
  $('bkEye').addEventListener('click', () => {
    state.hideAmounts = !state.hideAmounts;
    $('bkEye').classList.toggle('off', state.hideAmounts);
    renderAll();
  });
  // 导入入口的视图切换在 main.js 里绑定（避免与 switchView 循环依赖）
  // 翻旧账页（二级页内动态渲染）的 chip 与结果行
  $('bkContent').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-search-cat]');
    if (chip) {
      searchState.categoryId = chip.dataset.searchCat;
      renderSearchChips();
      renderSearchResults();
      return;
    }
    const row = e.target.closest('[data-search-tx]');
    if (!row) return;
    const tx = state.transactions.find((t) => String(t.id) === row.dataset.searchTx);
    if (tx) openTxModal(tx);
  });
  $('bkNote').addEventListener('input', autoGuessCategory);
  $('bkCategory').addEventListener('change', () => {
    if (state.txType === 'transfer') return;
    catAutoTouched = true;
    const name = $('bkCategory').selectedOptions[0]?.textContent || '';
    showCatHint(name ? `手动选择 · ${name}` : '');
  });

  $('bkContent').addEventListener('input', (e) => {
    if (e.target.id === 'bkSearchInput') {
      searchState.q = e.target.value;
      renderSearchResults();
      return;
    }
    if (e.target.id === 'bkSearch') {
      state.filters.search = e.target.value;
      renderAll();
    }
  });
  $('bkContent').addEventListener('change', (e) => {
    if (e.target.id === 'bkFilterType') state.filters.type = e.target.value;
    if (e.target.id === 'bkFilterAccount') state.filters.accountId = e.target.value;
    if (e.target.id === 'bkFilterCategory') state.filters.categoryId = e.target.value;
    renderAll();
  });

  $('bkImportBody').addEventListener('change', (e) => {
    if (e.target.id === 'bkFileWx' || e.target.id === 'bkFileAli') {
      handleImportFile(e.target.files && e.target.files[0]);
      e.target.value = '';
    }
  });
  $('bkImportBody').addEventListener('click', (e) => {
    if (e.target.id === 'bkConfirmImport') confirmImport();
  });

  $('bkTypeSwitch').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tx-type]');
    if (!btn) return;
    state.txType = btn.dataset.txType;
    catAutoTouched = false;
    updateTypeUI();
    autoGuessCategory();
  });
  $('bkSaveTx').addEventListener('click', saveTx);
  $('bkSaveAccount').addEventListener('click', saveAccount);
  $('bkSaveCategory').addEventListener('click', saveCategory);
  $('bkSaveBudget').addEventListener('click', saveBudget);
  $('bkSaveGoal').addEventListener('click', saveGoal);
  $('bkSaveDeposit').addEventListener('click', saveDeposit);
  $('bkSaveEnvelope').addEventListener('click', saveEnvelope);
  $('bkAllocAuto').addEventListener('click', () => {
    const total = Math.abs(parseMoneyInput($('bkAmount').value));
    if (!total) return bkToast('先填收入金额');
    renderAllocRows(splitEnvelopes(total, state.envelopes));
  });
  $('bkAllocClear').addEventListener('click', () => renderAllocRows(null));
  $('bkAllocRows').addEventListener('input', updateAllocSum);
  $('bkAmount').addEventListener('input', () => {
    if (state.txType === 'income') updateAllocSum();
  });

  document.addEventListener('click', async (e) => {
    const closeBtn = e.target.closest('[data-bk-close]');
    if (closeBtn) {
      $(closeBtn.dataset.bkClose).hidden = true;
      return;
    }
    const mask = e.target.closest('.modal-mask');
    if (mask && mask.id.startsWith('bk') && e.target === mask) {
      mask.hidden = true;
      return;
    }
    if (e.target.closest('#bkTypeSwitch')) return;
    if (e.target.id === 'bkSetTotalBudget') { openBudgetModal(null); return; }
    if (e.target.id === 'bkAddCategoryBudget') {
      openBudgetModal(state.categories.find((c) => c.kind === 'expense')?.id || null);
      return;
    }
    if (e.target.id === 'bkAddAccount') { openAccountModal(); return; }
    if (e.target.id === 'bkAddCategory') { openCategoryModal(); return; }

    const calCell = e.target.closest('[data-cal-day]');
    if (calCell && e.target.closest('#bkContent')) {
      state.calDay = state.calDay === Number(calCell.dataset.calDay)
        ? null : Number(calCell.dataset.calDay);
      if (state.tab === 'flow') state.tab = 'calendar';
      renderAll();
      return;
    }

    const btn = e.target.closest('button[data-act]');
    const act = btn ? btn.dataset.act : '';
    const row = btn ? btn.closest('[data-id]') : null;
    const id = row ? Number(row.dataset.id) : 0;
    if (act === 'goSaving') { if (openPanelNav) { openPanelNav('saving'); return; } state.tab = 'saving'; renderAll(); return; }
    if (act === 'newEnvelope') { openEnvelopeModal(); return; }
    if (act === 'openFlow') { if (openPanelNav) { openPanelNav('flow'); return; } state.tab = 'flow'; renderAll(); return; }
    if (act === 'clearDay') { state.calDay = null; renderAll(); return; }
    if (act === 'newGoal') { openGoalModal(); return; }
    if (act === 'payGoal') { openDepositModal(id); return; }
    if (act === 'payPocket') {
      const pocket = Math.max(0, Math.round((budgetProgress(state.budgets, state.transactions, state.month).totalBudget
        - budgetProgress(state.budgets, state.transactions, state.month).totalSpent) / Math.max(1, daysLeftInMonth(state.month))));
      openDepositModal(state.goals[0] ? state.goals[0].id : null, pocket, 'pocket');
      return;
    }
    if (!btn || !act) return;

    try {
      if (act === 'editTx') openTxModal(state.transactions.find((x) => x.id === id));
      if (act === 'delTx') {
        await deleteBkTransaction(id);
        await refreshData();
        bkToast('流水已删除');
      }
      if (act === 'editAccount') openAccountModal(state.accounts.find((x) => x.id === id));
      if (act === 'deleteAccount') {
        await deleteBkAccount(id);
        await refreshData();
        bkToast('账户已删除');
      }
      if (act === 'editCategory') openCategoryModal(state.categories.find((x) => x.id === id));
      if (act === 'deleteCategory') {
        await deleteBkCategory(id);
        await refreshData();
        bkToast('分类已删除');
      }
      if (act === 'editBudget') {
        const budget = state.budgets.find((x) => x.id === id);
        openBudgetModal(budget && budget.category_id != null ? budget.category_id : null);
      }
      if (act === 'deleteBudget') {
        await deleteBkBudget(id);
        await loadBudgets();
        renderAll();
        bkToast('预算已删除');
      }
      if (act === 'editGoal') openGoalModal(state.goals.find((g) => g.id === id));
      if (act === 'delGoal') {
        await deleteBkGoal(id);
        await refreshData();
        bkToast('目标已删除，存入记录保留');
      }
      if (act === 'editEnvelope') openEnvelopeModal(state.envelopes.find((x) => x.id === id));
      if (act === 'delEnvelope') {
        await deleteBkEnvelope(id);
        await refreshData();
        bkToast('账户及其分配记录已删除');
      }
    } catch (err) {
      bkToast(err.message || '操作失败');
    }
  });
}

/* ---------------- 翻旧账：搜索 + 分类筛选 ---------------- */
const searchState = { q: '', categoryId: '' };

function renderSearchPanel() {
  const box = $('bkContent');
  if (!box) return;
  if (!box.querySelector('#bkSearchInput')) {
    box.innerHTML = `
      <div class="card bk-search-card">
        <input id="bkSearchInput" type="search" placeholder="搜备注、金额、分类、账户" autocomplete="off">
        <div class="bk-search-chips" id="bkSearchChips"></div>
        <div class="bk-search-meta" id="bkSearchMeta"></div>
      </div>
      <div class="bk-search-results" id="bkSearchResults"></div>`;
  }
  const input = $('bkSearchInput');
  if (input) input.value = searchState.q;
  renderSearchChips();
  renderSearchResults();
}

function renderSearchChips() {
  const el = $('bkSearchChips');
  if (!el) return;
  const chips = [{ id: '', name: '全部分类', color: '' }].concat(state.categories);
  el.innerHTML = chips.map((c) => {
    const active = String(searchState.categoryId) === String(c.id) ? ' active' : '';
    const dot = c.color ? `<i class="bk-dot" style="background:${c.color}"></i>` : '';
    return `<button class="bk-schip${active}" data-search-cat="${c.id}">${dot}${esc(c.name)}</button>`;
  }).join('');
}

function searchMatches() {
  const q = searchState.q.trim().toLowerCase();
  const catId = searchState.categoryId;
  const cmap = categoryMap();
  const amap = accountMap();
  return state.transactions.filter((tx) => {
    if (catId && String(tx.category_id || '') !== String(catId)) return false;
    if (!q) return true;
    const cat = cmap.get(tx.category_id);
    const acc = amap.get(tx.account_id);
    const hay = [
      tx.note, tx.tags, cat ? cat.name : '', acc ? acc.name : '',
      centsToYuan(tx.amount_cents), tx.tx_at.slice(0, 10), tx.tx_at.slice(0, 7)
    ].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });
}

function searchRowHtml(tx) {
  const cat = categoryMap().get(tx.category_id);
  const acc = accountMap().get(tx.account_id);
  const isTransfer = tx.tx_type === 'transfer';
  const title = tx.note || (cat ? cat.name : (isTransfer ? '转账' : '未分类'));
  const sub = [cat ? cat.name : '', acc ? acc.name : '', tx.tx_at.slice(5, 16)].filter(Boolean).join(' · ');
  const color = isTransfer ? '#9aa3ad' : (cat ? cat.color : '#9aa3ad');
  const sign = tx.tx_type === 'expense' ? '-' : (tx.tx_type === 'income' ? '+' : '');
  const cls = tx.tx_type === 'expense' ? 'exp' : (tx.tx_type === 'income' ? 'inc' : 'mid');
  return `<button class="bk-srow" data-search-tx="${tx.id}">
    <i class="bk-dot" style="background:${color}"></i>
    <span class="bk-srow-info"><b>${esc(title)}</b><small>${esc(sub)}</small></span>
    <b class="${cls}">${sign}${plainAmount(tx.amount_cents)}</b>
  </button>`;
}

function renderSearchResults() {
  const metaEl = $('bkSearchMeta');
  const resEl = $('bkSearchResults');
  if (!metaEl || !resEl) return;
  const rows = searchMatches();
  const spent = rows.filter((t) => t.tx_type === 'expense').reduce((s, t) => s + t.amount_cents, 0);
  const gained = rows.filter((t) => t.tx_type === 'income').reduce((s, t) => s + t.amount_cents, 0);
  const cond = searchState.categoryId
    ? (state.categories.find((c) => String(c.id) === String(searchState.categoryId))?.name || '') : '全部分类';
  metaEl.innerHTML = `找到 <b>${rows.length}</b> 笔 · ${esc(cond)}` +
    (rows.length ? ` · 支出 ${money(spent)}${gained ? ` / 收入 ${money(gained)}` : ''}` : '');
  if (!rows.length) {
    resEl.innerHTML = '<div class="bk-hint">没有匹配的流水。换个词，或点「全部分类」看看。</div>';
    return;
  }
  const groups = new Map();
  rows.forEach((tx) => {
    const day = tx.tx_at.slice(0, 10);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(tx);
  });
  resEl.innerHTML = [...groups.entries()].map(([day, list]) => `
    <div class="bk-sgroup">
      <div class="bk-sgroup-head"><span>${day.slice(5)}</span><em>${money(list.filter((t) => t.tx_type === 'expense').reduce((s, t) => s + t.amount_cents, 0))}</em></div>
      ${list.map(searchRowHtml).join('')}
    </div>
  `).join('');
}

/* ---------------- 弹窗 ---------------- */
function openTxModal(tx = null, presetCategoryId = null) {
  state.editingTx = tx;
  state.txType = tx ? tx.tx_type : 'expense';
  $('bkTxTitle').textContent = tx ? '编辑流水' : '记一笔';
  fillAccountSelect($('bkAccount'), tx ? tx.account_id : '', false, true);
  fillAccountSelect($('bkTargetAccount'), tx ? tx.to_account_id : '');
  fillCategorySelect($('bkCategory'), state.txType, tx ? tx.category_id : (presetCategoryId || ''));
  $('bkAmount').value = tx ? centsToYuan(tx.amount_cents) : '';
  $('bkTxAt').value = tx ? txAtToInput(tx.tx_at) : nowLocalInput();
  $('bkNote').value = tx ? tx.note || '' : '';
  $('bkTags').value = tx ? tx.tags || '' : '';
  catAutoTouched = !!tx;
  showCatHint('');
  if (tx && state.txType === 'income') {
    const prefill = new Map();
    for (const alloc of state.allocs.filter((a) => a.tx_id === tx.id)) {
      prefill.set(alloc.envelope_id, (prefill.get(alloc.envelope_id) || 0) + alloc.amount_cents);
    }
    renderAllocRows(prefill);
  } else {
    renderAllocRows(null);
  }
  updateTypeUI();
  $('bkTxModal').hidden = false;
}

/* 收入拆分：每个钱钱账户一行，金额可手填或一键按默认比例 */
function renderAllocRows(prefill = null) {
  const box = $('bkAllocRows');
  if (!box) return;
  const active = state.envelopes.filter((e) => e.status === 'active');
  box.innerHTML = active.map((e) => {
    const val = prefill && prefill.has(e.id) ? centsToYuan(prefill.get(e.id)) : '';
    return `<div class="bk-alloc-row">
      <span class="bk-alloc-name"><i class="bk-alloc-ico" style="color:${e.color}">${envIcon(e.kind, 15)}</i>${esc(e.name)}</span>
      <input type="number" inputmode="decimal" min="0" step="0.01" data-alloc-id="${e.id}" value="${val}" placeholder="0.00">
    </div>`;
  }).join('');
  updateAllocSum();
}

function readAllocInputs() {
  return [...$('bkAllocRows').querySelectorAll('input[data-alloc-id]')].map((input) => ({
    envelope_id: Number(input.dataset.allocId),
    amount_cents: Math.abs(parseMoneyInput(input.value))
  }));
}

function updateAllocSum() {
  const el = $('bkAllocSum');
  if (!el) return;
  const total = Math.abs(parseMoneyInput($('bkAmount').value));
  const assigned = readAllocInputs().reduce((s, r) => s + r.amount_cents, 0);
  const left = total - assigned;
  if (!total) {
    el.textContent = '先填金额，再拆分';
    el.className = 'bk-alloc-sum';
  } else if (left < 0) {
    el.textContent = `超出 ${formatMoney(-left)}，请调小`;
    el.className = 'bk-alloc-sum bad';
  } else if (left === 0) {
    el.textContent = `已全部分配 ${formatMoney(assigned)}`;
    el.className = 'bk-alloc-sum ok';
  } else {
    el.textContent = `已分配 ${formatMoney(assigned)} · 未分配 ${formatMoney(left)}`;
    el.className = 'bk-alloc-sum warn';
  }
}

function showCatHint(text, auto = false) {
  const el = $('bkCatHint');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('auto', !!auto);
}

// 记一笔时按备注自动归类；用户一旦手动改过分类就不再覆盖
function autoGuessCategory() {
  if (state.txType === 'transfer') return;
  const note = ($('bkNote').value || '').trim();
  if (!note) { showCatHint(''); return; }
  if (catAutoTouched) return;
  const guess = guessCategoryId(note, '', state.categories, state.txType);
  if (guess) {
    $('bkCategory').value = String(guess);
    const name = state.categories.find((c) => Number(c.id) === Number(guess))?.name || '';
    showCatHint(`按备注自动归到「${name}」，不对就下拉改`, true);
  } else {
    $('bkCategory').selectedIndex = 0;
    showCatHint('没认出来，手动选一个吧');
  }
}

function updateTypeUI() {
  document.querySelectorAll('#bkTypeSwitch button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.txType === state.txType);
  });
  const isTransfer = state.txType === 'transfer';
  $('bkTargetField').hidden = !isTransfer;
  $('bkCategoryField').hidden = isTransfer;
  $('bkAllocField').hidden = state.txType !== 'income';
  fillCategorySelect($('bkCategory'), state.txType, $('bkCategory').value);
}

async function saveTx() {
  const amountCents = Math.abs(parseMoneyInput($('bkAmount').value));
  if (!amountCents) return bkToast('请输入正确金额');
  const accountId = Number($('bkAccount').value);
  if (!accountId) return bkToast('请选择账户');
  const txAt = inputToTxAt($('bkTxAt').value);
  if (!txAt) return bkToast('请选择时间');

  const isTransfer = state.txType === 'transfer';
  const toAccountId = isTransfer ? Number($('bkTargetAccount').value) : null;
  if (isTransfer && (!toAccountId || toAccountId === accountId)) {
    return bkToast('请选择不同的转入账户');
  }
  const categoryId = isTransfer ? null : Number($('bkCategory').value);
  const isIncome = state.txType === 'income';
  const allocRows = isIncome ? readAllocInputs().filter((r) => r.amount_cents > 0) : [];
  const assignedCents = allocRows.reduce((s, r) => s + r.amount_cents, 0);
  if (assignedCents > amountCents) return bkToast('分配金额不能超过收入');

  const payload = {
    tx_type: state.txType,
    amount_cents: amountCents,
    account_id: accountId,
    to_account_id: toAccountId,
    category_id: categoryId,
    tx_at: txAt,
    note: $('bkNote').value.trim(),
    tags: $('bkTags').value.trim(),
    status: 'cleared'
  };
  let txId;
  if (state.editingTx) {
    await updateBkTransaction(state.editingTx.id, payload);
    txId = state.editingTx.id;
  } else {
    txId = await addBkTransaction(payload);
  }
  if (isIncome) await replaceBkAllocs(txId, allocRows);
  else if (state.editingTx) await replaceBkAllocs(state.editingTx.id, []);

  $('bkTxModal').hidden = true;
  await refreshData();
  if (isIncome && assignedCents && assignedCents < amountCents) {
    bkToast(`已保存，还有 ${formatMoney(amountCents - assignedCents)} 未分配`);
  } else {
    bkToast('流水已保存');
  }
}

function openAccountModal(account = null) {
  state.editingAccount = account;
  $('bkAccountTitle').textContent = account ? '编辑账户' : '新增账户';
  $('bkAccountName').value = account ? account.name : '';
  $('bkAccountType').value = account ? account.type : 'cash';
  $('bkAccountInitial').value = account ? centsToYuan(account.initial_cents) : '';
  $('bkAccountNote').value = account && account.note !== SAVING_TAG ? account.note || '' : '';
  $('bkAccountModal').hidden = false;
}

async function saveAccount() {
  const name = $('bkAccountName').value.trim();
  if (!name) return bkToast('请输入账户名称');
  const payload = {
    name,
    type: $('bkAccountType').value,
    initial_cents: parseMoneyInput($('bkAccountInitial').value),
    note: $('bkAccountNote').value.trim()
  };
  if (state.editingAccount) await updateBkAccount(state.editingAccount.id, payload);
  else await addBkAccount(payload);
  $('bkAccountModal').hidden = true;
  await refreshData();
  bkToast('账户已保存');
}

function openCategoryModal(category = null) {
  state.editingCategory = category;
  $('bkCategoryTitle').textContent = category ? '编辑分类' : '新增分类';
  $('bkCategoryName').value = category ? category.name : '';
  $('bkCategoryKind').value = category ? category.kind : 'expense';
  $('bkCategoryColor').value = category ? category.color : '#2f6fed';
  $('bkCategoryModal').hidden = false;
}

async function saveCategory() {
  const name = $('bkCategoryName').value.trim();
  if (!name) return bkToast('请输入分类名称');
  const payload = {
    name,
    kind: $('bkCategoryKind').value,
    color: $('bkCategoryColor').value
  };
  if (state.editingCategory) await updateBkCategory(state.editingCategory.id, payload);
  else await addBkCategory(payload);
  $('bkCategoryModal').hidden = true;
  await refreshData();
  bkToast('分类已保存');
}

function openBudgetModal(categoryId = null) {
  const select = $('bkBudgetCategory');
  select.innerHTML = '<option value="__total__">本月总预算</option>' +
    state.categories.filter((c) => c.kind === 'expense')
      .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  select.value = categoryId == null ? '__total__' : String(categoryId);
  const current = getSelectedBudget();
  $('bkBudgetAmount').value = current ? centsToYuan(current.amount_cents) : '';
  $('bkBudgetModal').hidden = false;
}

function getSelectedBudget() {
  const value = $('bkBudgetCategory').value;
  if (value === '__total__') return state.budgets.find((b) => b.category_id == null);
  const id = Number(value);
  return state.budgets.find((b) => b.category_id === id);
}

async function saveBudget() {
  const amount = Math.abs(parseMoneyInput($('bkBudgetAmount').value));
  if (!amount) return bkToast('请输入正确预算金额');
  const value = $('bkBudgetCategory').value;
  if (value === '__total__') await upsertBkBudget(state.month, null, amount);
  else await upsertBkBudget(state.month, Number(value), amount);
  $('bkBudgetModal').hidden = true;
  await loadBudgets();
  renderAll();
  bkToast('预算已保存');
}

function openGoalModal(goal = null) {
  state.editingGoal = goal;
  $('bkGoalTitle').textContent = goal ? '编辑存钱目标' : '新建存钱目标';
  $('bkGoalName').value = goal ? goal.name : '';
  $('bkGoalTarget').value = goal ? centsToYuan(goal.target_cents) : '';
  $('bkGoalWeekly').value = goal ? centsToYuan(goal.weekly_cents) : '';
  $('bkGoalEmoji').value = goal ? goal.emoji || '' : '🎯';
  $('bkGoalColor').value = goal ? goal.color || '#2f6fed' : '#2f6fed';
  $('bkGoalModal').hidden = false;
}

async function saveGoal() {
  const name = $('bkGoalName').value.trim();
  if (!name) return bkToast('请输入目标名称');
  const target = Math.abs(parseMoneyInput($('bkGoalTarget').value));
  if (!target) return bkToast('请输入目标金额');
  const payload = {
    name,
    emoji: $('bkGoalEmoji').value.trim(),
    target_cents: target,
    weekly_cents: Math.abs(parseMoneyInput($('bkGoalWeekly').value)),
    color: $('bkGoalColor').value
  };
  if (state.editingGoal) await updateBkGoal(state.editingGoal.id, payload);
  else await addBkGoal(payload);
  $('bkGoalModal').hidden = true;
  await refreshData();
  bkToast('目标已保存');
}

function openDepositModal(goalId = null, amountCents = 0, method = 'manual') {
  if (!state.goals.length) return bkToast('先新建一个存钱目标');
  const select = $('bkDepositGoal');
  select.innerHTML = state.goals.map((g) => (
    `<option value="${g.id}" ${String(g.id) === String(goalId) ? 'selected' : ''}>${esc(g.emoji || '🎯')} ${esc(g.name)}</option>`
  )).join('');
  $('bkDepositAmount').value = amountCents ? centsToYuan(amountCents) : '';
  fillAccountSelect($('bkDepositFrom'), '', false, true);
  $('bkDepositFrom').dataset.method = method;
  $('bkDepositNote').value = '';
  $('bkDepositModal').hidden = false;
}

async function saveDeposit() {
  const amount = Math.abs(parseMoneyInput($('bkDepositAmount').value));
  if (!amount) return bkToast('请输入存入金额');
  const goalId = Number($('bkDepositGoal').value);
  const fromId = Number($('bkDepositFrom').value);
  if (!fromId) return bkToast('请选择扣款账户');
  const savingId = await ensureBkSavingAccount();
  if (fromId === savingId) return bkToast('扣款账户不能是存钱账户');
  const savedAt = nowStr();
  const goal = state.goals.find((g) => g.id === goalId);
  const method = $('bkDepositFrom').dataset.method || 'manual';

  await addBkDeposit({
    goal_id: goalId,
    amount_cents: amount,
    method,
    saved_at: savedAt,
    note: $('bkDepositNote').value.trim()
  });
  await addBkTransaction({
    tx_type: 'transfer',
    amount_cents: amount,
    account_id: fromId,
    to_account_id: savingId,
    category_id: null,
    tx_at: savedAt,
    note: `存入 · ${goal ? goal.name : '存钱'}`,
    tags: '存钱',
    status: 'cleared'
  });
  $('bkDepositModal').hidden = true;
  await refreshData();
  bkToast(`已存入 ${formatMoney(amount)}`);
}
