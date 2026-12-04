import {
  listRunDates, computeNextRunDate, matchNav, calcSharesScaled, isRunDay
} from './mobile/src/fundInvest.js';

let pass = 0, fail = 0;
function assert(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

// 每日：12-01 到 12-10 共 10 天
const daily = listRunDates({ frequency: 'daily' }, '2026-12-01', '2026-12-10');
assert('daily 10 days', daily.length === 10);
assert('daily first', daily[0] === '2026-12-01');

// 每周一：2026-12 月的周一（基准 2026-12-03 为周四）
const weekly = listRunDates({ frequency: 'weekly', day_of_week: 1 }, '2026-12-01', '2026-12-31');
assert('weekly Mondays', JSON.stringify(weekly) ===
  JSON.stringify(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']));

// 每月 31 号：有 31 天的月份落 31，其余落当月最后一天（2026 非闰年，2 月 28 天）
assert('Jan 31', isRunDay(new Date(2026, 0, 31), { frequency: 'monthly', day_of_month: 31 }));
assert('Feb 31 -> 28', isRunDay(new Date(2026, 1, 28), { frequency: 'monthly', day_of_month: 31 }));
assert('Feb 27 not run', !isRunDay(new Date(2026, 1, 27), { frequency: 'monthly', day_of_month: 31 }));
assert('Apr 31 -> 30', isRunDay(new Date(2026, 3, 30), { frequency: 'monthly', day_of_month: 31 }));

// 下一个周一
assert('next Monday', computeNextRunDate({ frequency: 'weekly', day_of_week: 1 }, '2026-12-03') === '2026-12-07');

// 净值匹配：精确日 / 周末回退到之前最近交易日 / 早于第一条为 null
const navs = [
  { nav_date: '2026-12-03', nav_scaled: 15000 },
  { nav_date: '2026-12-04', nav_scaled: 15100 },
  { nav_date: '2026-12-07', nav_scaled: 15200 }
];
assert('match exact', matchNav(navs, '2026-12-04').nav_scaled === 15100);
assert('match weekend fallback', matchNav(navs, '2026-12-06').nav_scaled === 15100);
assert('match before first null', matchNav(navs, '2026-12-01') === null);

// 10 元（1000 分）净值 1.5（15000）→ 6.6667 份（66667），且与手动加仓公式一致
const sh = calcSharesScaled(1000, 15000);
assert('shares 10yuan nav1.5', sh === 66667);
assert('matches manual formula', sh === Math.round(10 * 100000000 / 15000));

console.log(`pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
