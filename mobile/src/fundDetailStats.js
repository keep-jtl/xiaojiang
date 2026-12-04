// 单只基金「持仓分析」纯计算模块：基于历史单位净值序列，无网络、不写库、无副作用。
// 这里的指标不涉及账户金额，仅用于分析展示，百分比保留 2 位小数；净值保留 4 位。

function round2(n) {
  return Math.round(n * 100) / 100;
}
function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// 输入 Data_netWorthTrend：[{ x: 毫秒时间戳, y: 单位净值, equityReturn: 当日收益率% }]
// 输出按时间升序、剔除无效净值的干净序列。
export function normalizeSeries(trend) {
  return (Array.isArray(trend) ? trend : [])
    .filter((p) => p && Number.isFinite(p.y) && p.y > 0 && Number.isFinite(p.x))
    .map((p) => ({ t: p.x, nav: p.y, ret: Number.isFinite(p.equityReturn) ? p.equityReturn : null }))
    .sort((a, b) => a.t - b.t);
}

// 自然日窗口收益：以最新净值为终点，取窗口起点之前最近的一个已公布净值做基准。
function windowReturn(series, days) {
  if (series.length < 2) return null;
  const end = series[series.length - 1];
  const target = end.t - days * 86400000;
  let base = series[0];
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i].t <= target) {
      base = series[i];
      break;
    }
  }
  if (!base.nav) return null;
  return round2((end.nav / base.nav - 1) * 100);
}

// 历史最大回撤：从每个累计高点到之后低点的最大跌幅（百分比，负值）。
function maxDrawdown(series) {
  let peak = series[0].nav;
  let peakT = series[0].t;
  let curPeakT = series[0].t;
  let mdd = 0;
  let troughT = series[0].t;
  for (const p of series) {
    if (p.nav > peak) {
      peak = p.nav;
      curPeakT = p.t;
    }
    const dd = peak ? p.nav / peak - 1 : 0;
    if (dd < mdd) {
      mdd = dd;
      peakT = curPeakT;
      troughT = p.t;
    }
  }
  return { pct: round2(mdd * 100), peakT, troughT };
}

// 年化波动率：最近 n 个相邻净值日收益的样本标准差 × 根号 242（年有效交易日）。
function annualVol(series, n) {
  const start = Math.max(1, series.length - n);
  const rets = [];
  for (let i = start; i < series.length; i += 1) {
    const prev = series[i - 1].nav;
    if (prev) rets.push(series[i].nav / prev - 1);
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return round2(Math.sqrt(variance) * Math.sqrt(242) * 100);
}

// 移动平均线：最近 n 个净值的均值，并给出当前净值在均线上/下方及偏离百分比。
function movingAverage(series, n) {
  if (series.length < n) return null;
  const slice = series.slice(-n);
  const value = slice.reduce((a, b) => a + b.nav, 0) / slice.length;
  const cur = series[series.length - 1].nav;
  return {
    n,
    value: round4(value),
    above: cur >= value,
    gapPct: round2((cur / value - 1) * 100)
  };
}

// 连跌：当前连续下跌净值点数，以及全历史最长连跌。
function downStreak(series) {
  let current = 0;
  for (let i = series.length - 1; i > 0; i -= 1) {
    if (series[i].nav < series[i - 1].nav) current += 1;
    else break;
  }
  let longest = 0;
  let run = 0;
  for (let i = 1; i < series.length; i += 1) {
    if (series[i].nav < series[i - 1].nav) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  return { current, longest };
}

// 趋势分析总入口：返回结构化指标，供渲染层直接取用。
export function analyzeTrend(trend) {
  const series = normalizeSeries(trend);
  if (!series.length) return { supported: false, points: 0 };
  const latest = series[series.length - 1];
  return {
    supported: true,
    points: series.length,
    latest: { nav: round4(latest.nav), t: latest.t },
    returns: {
      w1: windowReturn(series, 7),
      m1: windowReturn(series, 30),
      m3: windowReturn(series, 90),
      m6: windowReturn(series, 180),
      y1: windowReturn(series, 365),
      y3: windowReturn(series, 1095)
    },
    maxDrawdown: maxDrawdown(series),
    vol20: annualVol(series, 20),
    vol60: annualVol(series, 60),
    ma20: movingAverage(series, 20),
    ma60: movingAverage(series, 60),
    ma250: movingAverage(series, 250),
    streak: downStreak(series)
  };
}

// 客观信号：把可可靠计算/读取的事实转成「方向 + 陈述」，不输出任何买卖建议。
// ext 为外部基本面数据，缺失字段对应信号自动跳过。
export function buildSignals(analysis, ext = {}) {
  const signals = [];
  const push = (tone, text) => signals.push({ tone, text });
  const r = analysis.returns || {};

  if (r.m1 != null) push(r.m1 >= 0 ? 'pos' : 'neg', `近 1 月收益 ${fmtSigned(r.m1)}%`);
  if (r.y1 != null) push(r.y1 >= 0 ? 'pos' : 'neg', `近 1 年收益 ${fmtSigned(r.y1)}%`);
  if (analysis.maxDrawdown && analysis.maxDrawdown.pct <= -20) {
    push('neg', `历史最大回撤 ${analysis.maxDrawdown.pct}%`);
  }
  if (analysis.ma250) {
    push(analysis.ma250.above ? 'pos' : 'neg',
      `净值在 250 日均线${analysis.ma250.above ? '上方' : '下方'}（${fmtSigned(analysis.ma250.gapPct)}%）`);
  } else if (analysis.ma60) {
    push(analysis.ma60.above ? 'pos' : 'neg',
      `净值在 60 日均线${analysis.ma60.above ? '上方' : '下方'}（${fmtSigned(analysis.ma60.gapPct)}%）`);
  }
  if (analysis.streak && analysis.streak.current >= 3) {
    push('neg', `当前已连续下跌 ${analysis.streak.current} 个净值日`);
  }
  // 东方财富 Data_rateInSimilarPersent 实测口径 = (1 - 名次/总数) × 100，即「领先比例」：
  // 数字越大越靠前（越好），越小越靠后（越差），与常规百分位直觉相反，已用多只基金交叉验证。
  if (Number.isFinite(ext.similarPercent)) {
    if (ext.similarPercent >= 75) push('pos', `同类排名靠前（领先比例 ${round2(ext.similarPercent)}%）`);
    else if (ext.similarPercent <= 25) push('neg', `同类排名靠后（领先比例 ${round2(ext.similarPercent)}%）`);
    else push('neutral', `同类排名居中（领先比例 ${round2(ext.similarPercent)}%）`);
  }
  if (Number.isFinite(ext.perfScore)) {
    push(ext.perfScore >= 80 ? 'pos' : (ext.perfScore < 60 ? 'neg' : 'neutral'),
      `基金业绩评价综合分 ${round2(ext.perfScore)} / 100`);
  }
  if (Number.isFinite(ext.managerScore)) {
    push(ext.managerScore >= 80 ? 'pos' : (ext.managerScore < 60 ? 'neg' : 'neutral'),
      `基金经理能力综合分 ${round2(ext.managerScore)} / 100`);
  }
  if (Number.isFinite(ext.scaleMom)) {
    push(ext.scaleMom <= -10 ? 'neg' : (ext.scaleMom >= 10 ? 'pos' : 'neutral'),
      `最新一期规模环比 ${fmtSigned(ext.scaleMom)}%`);
  }
  return signals;
}

function fmtSigned(n) {
  return n > 0 ? '+' + n : String(n);
}
