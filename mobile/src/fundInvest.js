// 基金定投：定期定额计划 + 打开 App 时静默补算。
// 不接真实交易，只在本地按「每期扣款日或之前最近的真实净值」折算份额并累加持仓。
import {
  getInvestPlans, getInvestRecords, addInvestRecord, updateInvestPlan,
  addInvestPlan, addInvestToHolding
} from './db.js';
import { fetchNavRange } from './fundApi.js';
import { roundDiv } from './money.js';

/* ==================== 纯函数（可独立 node 测试） ==================== */

function parseLocalDate(s) {
  const parts = String(s).split('-').map(Number);
  return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
}

function toLocalDateStr(dt) {
  const p = (x) => String(x).padStart(2, '0');
  return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate());
}

function addDays(dt, n) {
  const d = new Date(dt.getTime());
  d.setDate(d.getDate() + n);
  return d;
}

function shiftDateStr(dateStr, n) {
  return toLocalDateStr(addDays(parseLocalDate(dateStr), n));
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

// 某一天是否为该计划的应执行日
function isRunDay(dt, plan) {
  if (plan.frequency === 'daily') return true;
  if (plan.frequency === 'weekly') return dt.getDay() === Number(plan.day_of_week);
  // monthly：指定日大于当月天数时落在当月最后一天（31 号在小月/2 月自动顺延）
  const target = Math.min(Number(plan.day_of_month) || 1,
    daysInMonth(dt.getFullYear(), dt.getMonth()));
  return dt.getDate() === target;
}

// 列出 [fromStr, toStr] 之间全部应执行日（正序）
function listRunDates(plan, fromStr, toStr) {
  const out = [];
  let cur = parseLocalDate(fromStr);
  const end = parseLocalDate(toStr);
  let guard = 0;
  while (cur.getTime() <= end.getTime() && guard < 2000) {
    if (isRunDay(cur, plan)) out.push(toLocalDateStr(cur));
    cur = addDays(cur, 1);
    guard += 1;
  }
  return out;
}

// 严格晚于 afterStr 的第一个应执行日
function computeNextRunDate(plan, afterStr) {
  let cur = addDays(parseLocalDate(afterStr), 1);
  let guard = 0;
  while (guard < 2000) {
    if (isRunDay(cur, plan)) return toLocalDateStr(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return null;
}

// 第一个不早于 start_date 的应执行日（创建计划时定首次执行日）
function initialNextRunDate(plan) {
  const start = parseLocalDate(plan.start_date);
  if (isRunDay(start, plan)) return plan.start_date;
  let cur = addDays(start, 1);
  let guard = 0;
  while (guard < 2000) {
    if (isRunDay(cur, plan)) return toLocalDateStr(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return plan.start_date;
}

// 在正序净值数组里取 nav_date <= runDateStr 的最后一条（扣款日/之前最近交易日）
function matchNav(navList, runDateStr) {
  let pick = null;
  for (const nav of navList) {
    if (nav.nav_date <= runDateStr) pick = nav;
    else break;
  }
  return pick;
}

// 单期买入份额（×10000）：金额（分）× 1e6 / 净值（×10000）
function calcSharesScaled(amountCents, navScaled) {
  return roundDiv(Math.round(amountCents) * 1000000, navScaled);
}

const WEEK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function frequencyLabel(plan) {
  if (plan.frequency === 'daily') return '每日';
  if (plan.frequency === 'weekly') return '每周' + WEEK_NAMES[Number(plan.day_of_week)];
  return '每月' + Number(plan.day_of_month) + '号';
}

// 编辑保存后决定下次执行日：有待补算就保留原起点，否则按新规则从今天之后重算
function decideNextOnEdit(existingPlan, merged, today) {
  if (existingPlan.next_run_date && existingPlan.next_run_date <= today) {
    return existingPlan.next_run_date;
  }
  if (merged.start_date > today) return initialNextRunDate(merged);
  return computeNextRunDate(merged, today);
}

/* ==================== 主流程：打开 App 静默补算 ==================== */

async function runDueInvestPlans(today) {
  const todayStr = today || toLocalDateStr(new Date());
  const plans = await getInvestPlans();
  const summary = { plansRun: 0, periods: 0, amountCents: 0, failed: [] };

  for (const plan of plans) {
    if (plan.status !== 'active') continue;
    if (!plan.next_run_date || plan.next_run_date > todayStr) continue;

    // 已执行日期（幂等），过滤掉补算时可能已写过的期
    const doneDates = new Set((await getInvestRecords(plan.id)).map((r) => r.run_date));
    const runDates = listRunDates(plan, plan.next_run_date, todayStr)
      .filter((d) => !doneDates.has(d));
    if (!runDates.length) {
      const next = computeNextRunDate(plan, todayStr);
      await updateInvestPlan(plan.id, buildPatch(plan, next));
      continue;
    }

    // 一次拉取区间净值（起点前推 7 天，确保首个扣款日之前有净值可匹配）
    let navList;
    try {
      navList = await fetchNavRange(plan.fund_code, shiftDateStr(runDates[0], -7), todayStr);
    } catch (err) {
      summary.failed.push({ plan: plan.id, reason: err && err.message ? err.message : '净值拉取失败' });
      continue;
    }
    if (!navList || !navList.length) {
      summary.failed.push({ plan: plan.id, reason: '暂无可用历史净值' });
      continue;
    }

    const newRecs = [];
    let addCents = 0;
    let addShares = 0;
    for (const d of runDates) {
      const nav = matchNav(navList, d);
      if (!nav) continue; // 该日之前还没有净值，留待下次
      const shares = calcSharesScaled(plan.amount_cents, nav.nav_scaled);
      if (!(shares > 0)) continue;
      newRecs.push({
        plan_id: plan.id, holding_id: plan.holding_id, fund_code: plan.fund_code,
        run_date: d, nav_date: nav.nav_date, amount_cents: plan.amount_cents,
        nav_scaled: nav.nav_scaled, shares_scaled: shares
      });
      addCents += plan.amount_cents;
      addShares += shares;
    }

    if (!newRecs.length) {
      summary.failed.push({ plan: plan.id, reason: '区间内未匹配到有效净值' });
      continue;
    }

    for (const rec of newRecs) await addInvestRecord(rec);
    await addInvestToHolding(plan.holding_id, addCents, addShares);

    const next = computeNextRunDate(plan, todayStr);
    await updateInvestPlan(plan.id, buildPatch(plan, next));

    summary.plansRun += 1;
    summary.periods += newRecs.length;
    summary.amountCents += addCents;
  }

  return summary;
}

function buildPatch(plan, nextRunDate) {
  return {
    amount_cents: plan.amount_cents,
    frequency: plan.frequency,
    day_of_week: plan.day_of_week,
    day_of_month: plan.day_of_month,
    start_date: plan.start_date,
    next_run_date: nextRunDate
  };
}

/* ==================== 供 UI 调用的封装 ==================== */

async function createInvestPlan(input) {
  const plan = {
    holding_id: input.holding_id,
    fund_code: String(input.fund_code),
    name: input.name,
    amount_cents: Math.round(input.amount_cents),
    frequency: input.frequency,
    day_of_week: input.day_of_week == null ? null : Number(input.day_of_week),
    day_of_month: input.day_of_month == null ? null : Number(input.day_of_month),
    start_date: input.start_date
  };
  plan.next_run_date = initialNextRunDate(plan);
  const id = await addInvestPlan(plan);
  return { id, next_run_date: plan.next_run_date };
}

async function saveInvestPlanEdits(existingPlan, input, today) {
  const todayStr = today || toLocalDateStr(new Date());
  const merged = {
    amount_cents: Math.round(input.amount_cents),
    frequency: input.frequency,
    day_of_week: input.day_of_week == null ? null : Number(input.day_of_week),
    day_of_month: input.day_of_month == null ? null : Number(input.day_of_month),
    start_date: input.start_date
  };
  const next = decideNextOnEdit(existingPlan, merged, todayStr);
  await updateInvestPlan(existingPlan.id, {
    amount_cents: merged.amount_cents,
    frequency: merged.frequency,
    day_of_week: merged.day_of_week,
    day_of_month: merged.day_of_month,
    start_date: merged.start_date,
    next_run_date: next
  });
  return next;
}

export {
  runDueInvestPlans,
  createInvestPlan,
  saveInvestPlanEdits,
  frequencyLabel,
  // 纯函数导出，便于自动化测试
  isRunDay, listRunDates, computeNextRunDate, initialNextRunDate,
  matchNav, calcSharesScaled, toLocalDateStr, parseLocalDate
};
