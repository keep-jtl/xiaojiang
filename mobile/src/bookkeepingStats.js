// 记账模块纯计算：金额单位统一为“分”，不在 UI 中拼账。

export function currentMonth(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function monthLabel(month) {
  const [y, m] = String(month).split('-');
  return `${y}年${Number(m)}月`;
}

export function shiftMonth(month, delta) {
  const [y, m] = String(month).split('-').map(Number);
  return currentMonth(new Date(y, m - 1 + delta, 1));
}

export function daysInMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

export function filterTransactions(txs, filters = {}) {
  const q = String(filters.search || '').trim().toLowerCase();
  return (txs || []).filter((tx) => {
    if (filters.month && tx.tx_at.slice(0, 7) !== filters.month) return false;
    if (filters.type && filters.type !== 'all' && tx.tx_type !== filters.type) return false;
    if (filters.accountId && filters.accountId !== 'all'
      && tx.account_id !== Number(filters.accountId)
      && tx.to_account_id !== Number(filters.accountId)) return false;
    if (filters.categoryId && filters.categoryId !== 'all'
      && tx.category_id !== Number(filters.categoryId)) return false;
    if (q) {
      const text = `${tx.note || ''} ${tx.tags || ''}`.toLowerCase();
      if (!text.includes(q)) return false;
    }
    return true;
  });
}

export function summarizeMonth(txs, month) {
  let incomeCents = 0;
  let expenseCents = 0;
  let transferCents = 0;
  for (const tx of (txs || [])) {
    if (tx.tx_at.slice(0, 7) !== month) continue;
    if (tx.tx_type === 'income') incomeCents += tx.amount_cents;
    if (tx.tx_type === 'expense') expenseCents += tx.amount_cents;
    if (tx.tx_type === 'transfer') transferCents += tx.amount_cents;
  }
  return {
    incomeCents,
    expenseCents,
    transferCents,
    netCents: incomeCents - expenseCents
  };
}

export function categoryBreakdown(txs, month, kind = 'expense') {
  const map = new Map();
  for (const tx of (txs || [])) {
    if (tx.tx_at.slice(0, 7) !== month || tx.tx_type !== kind) continue;
    const id = tx.category_id || 0;
    map.set(id, (map.get(id) || 0) + tx.amount_cents);
  }
  const total = Array.from(map.values()).reduce((a, b) => a + b, 0);
  return Array.from(map.entries())
    .map(([categoryId, cents]) => ({
      categoryId: Number(categoryId),
      cents,
      pct: total ? Math.round((cents / total) * 1000) / 10 : 0
    }))
    .sort((a, b) => b.cents - a.cents);
}

export function dailyBreakdown(txs, month) {
  const total = daysInMonth(month);
  const rows = Array.from({ length: total }, (_, i) => ({
    day: i + 1,
    label: `${i + 1}日`,
    expenseCents: 0,
    incomeCents: 0
  }));
  for (const tx of (txs || [])) {
    if (tx.tx_at.slice(0, 7) !== month) continue;
    const day = Number(tx.tx_at.slice(8, 10)) - 1;
    if (day < 0 || day >= rows.length) continue;
    if (tx.tx_type === 'expense') rows[day].expenseCents += tx.amount_cents;
    if (tx.tx_type === 'income') rows[day].incomeCents += tx.amount_cents;
  }
  return rows;
}

export function accountBalances(accounts, txs) {
  const balance = new Map();
  for (const account of (accounts || [])) {
    balance.set(account.id, account.initial_cents || 0);
  }
  for (const tx of (txs || [])) {
    if (tx.tx_type === 'expense' && balance.has(tx.account_id)) {
      balance.set(tx.account_id, balance.get(tx.account_id) - tx.amount_cents);
    }
    if (tx.tx_type === 'income' && balance.has(tx.account_id)) {
      balance.set(tx.account_id, balance.get(tx.account_id) + tx.amount_cents);
    }
    if (tx.tx_type === 'transfer') {
      if (balance.has(tx.account_id)) {
        balance.set(tx.account_id, balance.get(tx.account_id) - tx.amount_cents);
      }
      if (tx.to_account_id && balance.has(tx.to_account_id)) {
        balance.set(tx.to_account_id, balance.get(tx.to_account_id) + tx.amount_cents);
      }
    }
  }
  return balance;
}

export function budgetProgress(budgets, txs, month) {
  const spentByCategory = new Map();
  let totalSpent = 0;
  for (const tx of (txs || [])) {
    if (tx.tx_at.slice(0, 7) !== month || tx.tx_type !== 'expense') continue;
    const id = tx.category_id || 0;
    spentByCategory.set(id, (spentByCategory.get(id) || 0) + tx.amount_cents);
    totalSpent += tx.amount_cents;
  }

  const totalBudgetRow = (budgets || []).find((b) => b.category_id == null);
  const totalBudget = totalBudgetRow ? totalBudgetRow.amount_cents : 0;
  const items = (budgets || []).map((b) => {
    const key = b.category_id == null ? 0 : b.category_id;
    const spent = b.category_id == null ? totalSpent : (spentByCategory.get(key) || 0);
    return {
      id: b.id,
      categoryId: b.category_id,
      amountCents: b.amount_cents,
      spentCents: spent,
      remainingCents: b.amount_cents - spent,
      pct: b.amount_cents ? Math.min(999, Math.round((spent / b.amount_cents) * 1000) / 10) : 0,
      over: spent > b.amount_cents
    };
  });

  return {
    totalBudget,
    totalSpent,
    totalRemaining: totalBudget - totalSpent,
    totalPct: totalBudget ? Math.min(999, Math.round((totalSpent / totalBudget) * 1000) / 10) : 0,
    totalOver: totalSpent > totalBudget,
    items
  };
}

/* ---------- r6.5 钱钱账户 ---------- */
export function envelopeBalances(envelopes, allocs) {
  const balance = new Map();
  for (const env of (envelopes || [])) balance.set(env.id, 0);
  for (const alloc of (allocs || [])) {
    if (!balance.has(alloc.envelope_id)) balance.set(alloc.envelope_id, 0);
    balance.set(alloc.envelope_id, balance.get(alloc.envelope_id) + alloc.amount_cents);
  }
  return balance;
}

// 《小狗钱钱》默认分流：金鹅 50%（只存不花）、梦想 40%、日常 10%。
export const ENVELOPE_KIND_RATIO = { goose: 0.5, dream: 0.4, daily: 0.1 };

// 先按大类切，再在同类账户间平分；全程用最大余数法，保证合计精确等于总额、一分不差。
export function splitEnvelopes(totalCents, envelopes) {
  const list = (envelopes || []).filter((e) => e.status === 'active');
  const result = new Map(list.map((e) => [e.id, 0]));
  if (!list.length || totalCents <= 0) return result;

  const byKind = new Map();
  for (const env of list) {
    if (!byKind.has(env.kind)) byKind.set(env.kind, []);
    byKind.get(env.kind).push(env);
  }

  const kindShares = new Map();
  const kindRemainders = [];
  let kindAssigned = 0;
  for (const kind of byKind.keys()) {
    const exact = totalCents * (ENVELOPE_KIND_RATIO[kind] || 0);
    const floor = Math.floor(exact);
    kindShares.set(kind, floor);
    kindAssigned += floor;
    kindRemainders.push({ kind, rem: exact - floor });
  }
  let left = totalCents - kindAssigned;
  kindRemainders.sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < left; i += 1) {
    const kind = kindRemainders[i % kindRemainders.length].kind;
    kindShares.set(kind, kindShares.get(kind) + 1);
  }

  for (const [kind, share] of kindShares) {
    const group = byKind.get(kind);
    const eachExact = share / group.length;
    const rems = [];
    let assigned = 0;
    group.forEach((env, i) => {
      const floor = Math.floor(eachExact);
      result.set(env.id, floor);
      assigned += floor;
      rems.push({ id: env.id, rem: eachExact - floor, i });
    });
    left = share - assigned;
    rems.sort((a, b) => b.rem - a.rem || a.i - b.i);
    for (let i = 0; i < left; i += 1) {
      const id = rems[i % rems.length].id;
      result.set(id, result.get(id) + 1);
    }
  }
  return result;
}
