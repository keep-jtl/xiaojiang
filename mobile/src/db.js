// Android 本地 SQLite（@capacitor-community/sqlite，原生 SQLite/SQLCipher 引擎）
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';

const DB_NAME = 'xiaolicaitong';
// v7：新增基金定投（计划 + 流水）；v6：自选基金加加入时净值基线（添加后收益）；v5：新增自选基金；v4：新增本地记账模块；v3 市场事件/持仓/提醒数据原地升级，不删除。
const DB_VERSION = 7;
const sqlite = new SQLiteConnection(CapacitorSQLite);
let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fund_code TEXT NOT NULL,
  name TEXT NOT NULL,
  fund_type TEXT,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  shares_scaled INTEGER NOT NULL DEFAULT 0,
  open_date TEXT,
  status TEXT NOT NULL DEFAULT 'holding',
  tag TEXT NOT NULL DEFAULT 'normal',
  nav_date TEXT,
  nav_scaled INTEGER,
  prev_nav_scaled INTEGER,
  daily_pct_scaled INTEGER,
  fetched_at TEXT,
  closed_at TEXT,
  sell_cents INTEGER,
  profit_cents INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_holdings_status ON holdings(status);

CREATE TABLE IF NOT EXISTS fund_favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fund_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  fund_type TEXT,
  nav_date TEXT,
  nav_scaled INTEGER,
  prev_nav_scaled INTEGER,
  daily_pct_scaled INTEGER,
  gsz_scaled INTEGER,
  gsz_pct_scaled INTEGER,
  gz_time TEXT,
  base_nav_scaled INTEGER,
  base_nav_date TEXT,
  fetched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_fund_favorites_code ON fund_favorites(fund_code);

CREATE TABLE IF NOT EXISTS alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  obj_type TEXT NOT NULL,
  obj_code TEXT NOT NULL,
  obj_name TEXT NOT NULL,
  market_type TEXT NOT NULL DEFAULT 'index',
  cond_type TEXT NOT NULL,
  cond_value TEXT NOT NULL,
  direction TEXT NOT NULL,
  valid_type TEXT NOT NULL DEFAULT 'until_trigger',
  valid_until TEXT,
  note TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_state INTEGER NOT NULL DEFAULT 0,
  last_triggered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_alert_rules_enabled ON alert_rules(enabled);

CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  trigger_value TEXT,
  triggered_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_alert_events_time ON alert_events(triggered_at);

CREATE TABLE IF NOT EXISTS news_cache (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_name TEXT,
  title TEXT NOT NULL,
  summary TEXT,
  title_zh TEXT,
  summary_zh TEXT,
  translation_status TEXT,
  url TEXT,
  published_at TEXT,
  published_ts INTEGER,
  importance REAL,
  category TEXT,
  relation TEXT,
  relation_text TEXT,
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_news_cache_time ON news_cache(published_ts);

CREATE TABLE IF NOT EXISTS news_state (
  news_id TEXT PRIMARY KEY,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS translation_cache (
  source_text TEXT PRIMARY KEY,
  translated_text TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT 'zh-CN',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bk_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'cash',
  initial_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL DEFAULT 'active',
  sort_order INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bk_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#2f6fed',
  parent_id INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  built_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bk_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_type TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  to_account_id INTEGER,
  category_id INTEGER,
  tx_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'cleared',
  recurring_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bk_tx_time ON bk_transactions(tx_at);
CREATE INDEX IF NOT EXISTS ix_bk_tx_account ON bk_transactions(account_id);
CREATE INDEX IF NOT EXISTS ix_bk_tx_category ON bk_transactions(category_id);

CREATE TABLE IF NOT EXISTS bk_budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  category_id INTEGER,
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bk_budgets_month ON bk_budgets(month);

CREATE TABLE IF NOT EXISTS bk_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '',
  target_cents INTEGER NOT NULL DEFAULT 0,
  weekly_cents INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#2f6fed',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bk_deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id INTEGER,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'manual',
  saved_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bk_deposits_goal ON bk_deposits(goal_id);

-- r6.5 钱钱账户（信封）：收入按用途分流，与资金账户是同一笔钱的分区而非新钱
CREATE TABLE IF NOT EXISTS bk_envelopes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'dream',
  emoji TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#2f6fed',
  target_cents INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  built_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bk_allocs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_id INTEGER NOT NULL,
  envelope_id INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bk_allocs_tx ON bk_allocs(tx_id);
CREATE INDEX IF NOT EXISTS ix_bk_allocs_env ON bk_allocs(envelope_id);

-- v7 基金定投：计划（定期定额规则）与执行流水（每一期真实买入）
CREATE TABLE IF NOT EXISTS fund_invest_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  holding_id INTEGER NOT NULL,
  fund_code TEXT NOT NULL,
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  frequency TEXT NOT NULL,
  day_of_week INTEGER,
  day_of_month INTEGER,
  start_date TEXT NOT NULL,
  next_run_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_invest_plans_status ON fund_invest_plans(status);
CREATE INDEX IF NOT EXISTS ix_invest_plans_holding ON fund_invest_plans(holding_id);

CREATE TABLE IF NOT EXISTS fund_invest_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL,
  holding_id INTEGER NOT NULL,
  fund_code TEXT NOT NULL,
  run_date TEXT NOT NULL,
  nav_date TEXT,
  amount_cents INTEGER NOT NULL,
  nav_scaled INTEGER,
  shares_scaled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(plan_id, run_date)
);
CREATE INDEX IF NOT EXISTS ix_invest_records_plan ON fund_invest_records(plan_id);
CREATE INDEX IF NOT EXISTS ix_invest_records_holding ON fund_invest_records(holding_id);
`;

export async function initDb() {
  try { await sqlite.checkConnectionsConsistency(); } catch (_) { /* web/dev 或首次启动 */ }
  const has = await sqlite.isConnection(DB_NAME, false);
  db = has.result
    ? await sqlite.retrieveConnection(DB_NAME, false)
    : await sqlite.createConnection(DB_NAME, false, 'no-encryption', DB_VERSION, false);
  const opened = await db.isDBOpen();
  if (!opened.result) await db.open();
  await db.execute(SCHEMA, true);
  // 旧 v2 库补列：SQLite 的 CREATE TABLE IF NOT EXISTS 不会改已存在的表。
  const info = await db.query('PRAGMA table_info(news_cache)');
  const cols = new Set(rows(info).map((c) => c.name));
  for (const col of ['title_zh', 'summary_zh', 'translation_status']) {
    if (!cols.has(col)) {
      await db.execute(`ALTER TABLE news_cache ADD COLUMN ${col} TEXT`, true);
    }
  }
  // v6：自选基金补「加入时净值基线」两列，老库原地升级不丢已有的 11 条自选。
  const favInfo = await db.query('PRAGMA table_info(fund_favorites)');
  const favCols = new Set(rows(favInfo).map((c) => c.name));
  if (!favCols.has('base_nav_scaled')) {
    await db.execute('ALTER TABLE fund_favorites ADD COLUMN base_nav_scaled INTEGER', true);
  }
  if (!favCols.has('base_nav_date')) {
    await db.execute('ALTER TABLE fund_favorites ADD COLUMN base_nav_date TEXT', true);
  }
  await ensureBookkeepingSeed();
}

function rows(result) {
  return (result && result.values) || [];
}

export async function getHoldings() {
  const q = await db.query(
    'SELECT * FROM holdings ORDER BY CASE status WHEN \'holding\' THEN 0 ELSE 1 END, id DESC'
  );
  return rows(q);
}

export async function addHolding(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO holdings
      (fund_code, name, fund_type, cost_cents, shares_scaled, open_date, status, tag,
       nav_date, nav_scaled, prev_nav_scaled, daily_pct_scaled, fetched_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'holding', 'normal', ?, ?, ?, ?, ?, ?, ?)`,
    [item.fund_code, item.name, item.fund_type || '', item.cost_cents,
     item.shares_scaled, item.open_date || todayStr(), item.nav_date || null,
     item.nav_scaled == null ? null : item.nav_scaled,
     item.prev_nav_scaled == null ? null : item.prev_nav_scaled,
     item.daily_pct_scaled == null ? null : item.daily_pct_scaled,
     item.fetched_at || null, now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0] ? rows(r)[0].id : null;
}

export async function updateNav(id, nav) {
  await db.run(
    `UPDATE holdings SET nav_date=?, nav_scaled=?, prev_nav_scaled=?, daily_pct_scaled=?,
       fetched_at=?, updated_at=? WHERE id=?`,
    [nav.nav_date, nav.nav_scaled,
     nav.prev_nav_scaled == null ? null : nav.prev_nav_scaled,
     nav.daily_pct_scaled == null ? null : nav.daily_pct_scaled,
     nowStr(), nowStr(), id]
  );
}

// 后续加仓 / 减仓后修改持仓：只改投入成本与份额，不动已抓取的净值。
export async function updateHolding(id, patch) {
  await db.run(
    'UPDATE holdings SET cost_cents=?, shares_scaled=?, updated_at=? WHERE id=? AND status=\'holding\'',
    [patch.cost_cents, patch.shares_scaled, nowStr(), id]
  );
}

// v7 定投每期买入：在一条 SQL 内原子递增成本与份额，避免读-改-写竞态。
export async function addInvestToHolding(holdingId, addCents, addSharesScaled) {
  await db.run(
    `UPDATE holdings SET cost_cents = cost_cents + ?, shares_scaled = shares_scaled + ?, updated_at=?
     WHERE id=? AND status='holding'`,
    [Math.round(addCents), Math.round(addSharesScaled), nowStr(), holdingId]
  );
}

export async function clearHolding(id, sellCents, profitCents) {
  await db.run(
    `UPDATE holdings SET status='closed', closed_at=?, sell_cents=?, profit_cents=?, updated_at=?
     WHERE id=? AND status='holding'`,
    [todayStr(), sellCents, profitCents, nowStr(), id]
  );
}

export async function deleteHolding(id) {
  await db.run('DELETE FROM holdings WHERE id=?', [id]);
}

/* ---------- 自选基金 ---------- */
export async function getFundFavorites() {
  const q = await db.query('SELECT * FROM fund_favorites ORDER BY id DESC');
  return rows(q);
}

export async function getFavoriteCodeSet() {
  const q = await db.query('SELECT fund_code FROM fund_favorites');
  return new Set(rows(q).map((r) => String(r.fund_code)));
}

export async function addFundFavorite(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO fund_favorites
      (fund_code, name, fund_type, nav_date, nav_scaled, prev_nav_scaled,
       daily_pct_scaled, gsz_scaled, gsz_pct_scaled, gz_time,
       base_nav_scaled, base_nav_date, fetched_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(fund_code) DO UPDATE SET
       name=excluded.name,
       fund_type=excluded.fund_type,
       updated_at=excluded.updated_at`,
    [item.fund_code, item.name, item.fund_type || '', item.nav_date || null,
     item.nav_scaled == null ? null : item.nav_scaled,
     item.prev_nav_scaled == null ? null : item.prev_nav_scaled,
     item.daily_pct_scaled == null ? null : item.daily_pct_scaled,
     item.gsz_scaled == null ? null : item.gsz_scaled,
     item.gsz_pct_scaled == null ? null : item.gsz_pct_scaled,
     item.gz_time || null,
     item.base_nav_scaled == null ? null : item.base_nav_scaled,
     item.base_nav_date || null,
     item.fetched_at || null, now, now]
  );
}

/* 回填/冻结加入时净值基线（添加后收益的基准，后续行情刷新不会改它） */
export async function updateFundFavoriteBaseline(code, navScaled, navDate) {
  await db.run(
    `UPDATE fund_favorites SET base_nav_scaled=?, base_nav_date=?, updated_at=?
     WHERE fund_code=? AND base_nav_scaled IS NULL`,
    [navScaled == null ? null : navScaled, navDate || null, nowStr(), String(code)]
  );
}

export async function removeFundFavorite(code) {
  await db.run('DELETE FROM fund_favorites WHERE fund_code=?', [String(code)]);
}

export async function updateFundFavoriteQuote(code, quote) {
  const now = nowStr();
  await db.run(
    `UPDATE fund_favorites SET
       nav_date=?, nav_scaled=?, prev_nav_scaled=?, daily_pct_scaled=?,
       gsz_scaled=?, gsz_pct_scaled=?, gz_time=?, fetched_at=?, updated_at=?
     WHERE fund_code=?`,
    [quote.nav_date || null,
     quote.nav_scaled == null ? null : quote.nav_scaled,
     quote.prev_nav_scaled == null ? null : quote.prev_nav_scaled,
     quote.daily_pct_scaled == null ? null : quote.daily_pct_scaled,
     quote.gsz_scaled == null ? null : quote.gsz_scaled,
     quote.gsz_pct_scaled == null ? null : quote.gsz_pct_scaled,
     quote.gz_time || null, quote.fetched_at || now, now, String(code)]
  );
}

export async function getMeta(key) {
  const r = await db.query('SELECT value FROM meta WHERE key=?', [key]);
  return rows(r)[0] ? rows(r)[0].value : null;
}

export async function setMeta(key, value) {
  await db.run(
    'INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
    [key, String(value), nowStr()]
  );
}

/* ---------- v2：盯盘规则 ---------- */
export async function getAlertRules() {
  const r = await db.query('SELECT * FROM alert_rules ORDER BY enabled DESC, id DESC');
  return rows(r);
}

export async function addAlertRule(rule) {
  const now = nowStr();
  await db.run(
    `INSERT INTO alert_rules
      (obj_type, obj_code, obj_name, market_type, cond_type, cond_value, direction,
       valid_type, valid_until, note, enabled, last_state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
    [rule.obj_type, rule.obj_code, rule.obj_name, rule.market_type || 'index',
     rule.cond_type, String(rule.cond_value), rule.direction, rule.valid_type || 'until_trigger',
     rule.valid_until || null, rule.note || '', now, now]
  );
  const id = await db.query('SELECT last_insert_rowid() AS id');
  return rows(id)[0] ? rows(id)[0].id : null;
}

export async function setAlertRuleEnabled(id, enabled) {
  await db.run(
    'UPDATE alert_rules SET enabled=?, last_state=0, updated_at=? WHERE id=?',
    [enabled ? 1 : 0, nowStr(), id]
  );
}

export async function deleteAlertRule(id) {
  await db.run('DELETE FROM alert_rules WHERE id=?', [id]);
}

export async function updateAlertRule(id, rule) {
  const now = nowStr();
  await db.run(
    `UPDATE alert_rules SET
       obj_type=?, obj_code=?, obj_name=?, market_type=?,
       cond_type=?, cond_value=?, direction=?,
       valid_type=?, valid_until=?, note=?,
       last_state=0, updated_at=?
     WHERE id=?`,
    [rule.obj_type, rule.obj_code, rule.obj_name, rule.market_type || 'index',
     rule.cond_type, String(rule.cond_value), rule.direction,
     rule.valid_type || 'until_trigger', rule.valid_until || null, rule.note || '',
     now, id]
  );
}

export async function markAlertRuleState(id, state, triggeredAt) {
  await db.run(
    'UPDATE alert_rules SET last_state=?, last_triggered_at=COALESCE(?, last_triggered_at), updated_at=? WHERE id=?',
    [state ? 1 : 0, triggeredAt || null, nowStr(), id]
  );
}

export async function addAlertEvent(event) {
  await db.run(
    `INSERT INTO alert_events (rule_id, title, body, trigger_value, triggered_at)
     VALUES (?, ?, ?, ?, ?)`,
    [event.rule_id, event.title, event.body, String(event.trigger_value || ''),
     event.triggered_at || nowStr()]
  );
}

export async function getAlertEvents(limit = 50) {
  const r = await db.query(
    'SELECT * FROM alert_events ORDER BY id DESC LIMIT ?', [limit]
  );
  return rows(r);
}

/* ---------- v2：市场事件缓存与阅读状态 ---------- */
export async function saveNewsCache(items) {
  const at = nowStr();
  for (const item of (items || [])) {
    await db.run(
      `INSERT INTO news_cache
        (id, source, source_name, title, summary, title_zh, summary_zh, translation_status,
         url, published_at, published_ts, importance, category, relation, relation_text, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         source_name=excluded.source_name, title=excluded.title, summary=excluded.summary,
         title_zh=excluded.title_zh, summary_zh=excluded.summary_zh,
         translation_status=excluded.translation_status,
         url=excluded.url, published_at=excluded.published_at, published_ts=excluded.published_ts,
         importance=excluded.importance, category=excluded.category, relation=excluded.relation,
         relation_text=excluded.relation_text, fetched_at=excluded.fetched_at`,
      [item.id, item.source, item.source_name || '', item.title, item.summary || '',
       item.title_zh || '', item.summary_zh || '', item.translation_status || '',
       item.url || '', item.published_at || '', item.published_ts || 0, item.importance || 0,
       item.category || '', item.relation || 'discover', item.relation_text || '', at]
    );
  }
}

export async function getNewsCache(limit = 40) {
  const r = await db.query(
    `SELECT c.*, COALESCE(s.is_read, 0) AS is_read, COALESCE(s.is_favorite, 0) AS is_favorite
     FROM news_cache c LEFT JOIN news_state s ON s.news_id = c.id
     ORDER BY c.published_ts DESC LIMIT ?`, [limit]
  );
  return rows(r);
}

// 通知点击定位单条：列表只留最近 36 条，被挤掉的条目仍可能在本机缓存里。
export async function getNewsById(newsId) {
  const id = String(newsId || '').trim();
  if (!id) return null;
  const r = await db.query(
    `SELECT c.*, COALESCE(s.is_read, 0) AS is_read, COALESCE(s.is_favorite, 0) AS is_favorite
     FROM news_cache c LEFT JOIN news_state s ON s.news_id = c.id
     WHERE c.id = ? LIMIT 1`, [id]
  );
  return rows(r)[0] || null;
}

/* ---------- v3：英文市场事件翻译缓存（同一条原文只请求一次） ---------- */
export async function getTranslationCache(sourceText) {
  const text = String(sourceText || '').trim();
  if (!text) return '';
  const r = await db.query(
    'SELECT translated_text FROM translation_cache WHERE source_text=? LIMIT 1', [text]
  );
  return rows(r)[0] ? String(rows(r)[0].translated_text || '') : '';
}

export async function saveTranslationCache(sourceText, translatedText, target = 'zh-CN') {
  const text = String(sourceText || '').trim();
  const out = String(translatedText || '').trim();
  if (!text || !out) return;
  await db.run(
    `INSERT INTO translation_cache (source_text, translated_text, target, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT(source_text) DO UPDATE SET
       translated_text=excluded.translated_text, target=excluded.target, created_at=excluded.created_at`,
    [text, out, target, nowStr()]
  );
}

export async function setNewsState(newsId, patch) {
  const current = await db.query(
    'SELECT is_read, is_favorite FROM news_state WHERE news_id=?', [newsId]
  );
  const old = rows(current)[0] || { is_read: 0, is_favorite: 0 };
  const isRead = Object.prototype.hasOwnProperty.call(patch, 'is_read')
    ? (patch.is_read ? 1 : 0) : (old.is_read || 0);
  const isFavorite = Object.prototype.hasOwnProperty.call(patch, 'is_favorite')
    ? (patch.is_favorite ? 1 : 0) : (old.is_favorite || 0);
  await db.run(
    `INSERT INTO news_state (news_id, is_read, is_favorite, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(news_id) DO UPDATE SET is_read=excluded.is_read,
       is_favorite=excluded.is_favorite, updated_at=excluded.updated_at`,
    [newsId, isRead, isFavorite, nowStr()]
  );
}

/* ---------- v4：本地记账模块（账户、分类、流水、预算） ---------- */
async function ensureBookkeepingSeed() {
  const now = nowStr();
  const accountCount = await db.query('SELECT COUNT(*) AS n FROM bk_accounts');
  if (rows(accountCount)[0].n === 0) {
    const accounts = [
      ['现金', 'cash', 0], ['储蓄卡', 'bank', 0], ['支付宝', 'ewallet', 0], ['微信钱包', 'ewallet', 0]
    ];
    for (let i = 0; i < accounts.length; i += 1) {
      const [name, type, initialCents] = accounts[i];
      await db.run(
        `INSERT INTO bk_accounts
          (name, type, initial_cents, currency, status, sort_order, note, created_at, updated_at)
         VALUES (?, ?, ?, 'CNY', 'active', ?, '', ?, ?)`,
        [name, type, initialCents, i, now, now]
      );
    }
  }

  const categoryCount = await db.query('SELECT COUNT(*) AS n FROM bk_categories');  if (rows(categoryCount)[0].n === 0) {
    const expenseCategories = [
      ['餐饮', '#e86a5c'], ['交通', '#f0a23b'], ['购物', '#8b5cf6'], ['日用', '#3b82f6'],
      ['娱乐', '#ec4899'], ['学习', '#14b8a6'], ['医疗', '#ef4444'], ['通讯', '#06b6d4'],
      ['房租', '#6366f1'], ['人情', '#a16207'], ['其他', '#64748b']
    ];
    const incomeCategories = [
      ['生活费', '#22c55e'], ['兼职', '#0ea5e9'], ['奖学金', '#84cc16'],
      ['红包', '#f43f5e'], ['投资收益', '#10b981'], ['其他', '#64748b']
    ];
    let order = 0;
    for (const [name, color] of expenseCategories) {
      await db.run(
        `INSERT INTO bk_categories
          (name, kind, icon, color, parent_id, sort_order, status, built_in, created_at, updated_at)
         VALUES (?, 'expense', '', ?, NULL, ?, 'active', 1, ?, ?)`,
        [name, color, order, now, now]
      );
      order += 1;
    }
    for (const [name, color] of incomeCategories) {
      await db.run(
        `INSERT INTO bk_categories
          (name, kind, icon, color, parent_id, sort_order, status, built_in, created_at, updated_at)
         VALUES (?, 'income', '', ?, NULL, ?, 'active', 1, ?, ?)`,
        [name, color, order, now, now]
      );
      order += 1;
    }
  }
  await ensureBkSavingAccount();
  await ensureEnvelopeSeed();
}

// 钱钱账户预置：金鹅（只存不花）、梦想（中长期目标）、日常（开销备用）
async function ensureEnvelopeSeed() {
  const countRes = await db.query('SELECT COUNT(*) AS n FROM bk_envelopes');
  if (rows(countRes)[0].n !== 0) return;
  const now = nowStr();
  const items = [
    ['金鹅账户', 'goose', '🪿', '#d9a441'],
    ['梦想账户', 'dream', '🎯', '#8b5cf6'],
    ['日常账户', 'daily', '🛒', '#22c55e']
  ];
  for (let i = 0; i < items.length; i += 1) {
    const [name, kind, emoji, color] = items[i];
    await db.run(
      `INSERT INTO bk_envelopes
        (name, kind, emoji, color, target_cents, sort_order, status, built_in, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, 'active', 1, ?, ?)`,
      [name, kind, emoji, color, i, now, now]
    );
  }
}

// 存钱账户：用固定 note 标记，避免和用户自建账户重名混淆。
const SAVING_ACCOUNT_TAG = '__saving__';

export async function ensureBkSavingAccount() {
  const existing = rows(await db.query(
    'SELECT id FROM bk_accounts WHERE note=? AND status=\'active\' LIMIT 1', [SAVING_ACCOUNT_TAG]
  ))[0];
  if (existing) return existing.id;
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_accounts
      (name, type, initial_cents, currency, status, sort_order, note, created_at, updated_at)
     VALUES ('存钱', 'other', 0, 'CNY', 'active', 99, ?, ?, ?)`,
    [SAVING_ACCOUNT_TAG, now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0].id;
}

export async function listBkAccounts(includeArchived = false) {
  const sql = includeArchived
    ? 'SELECT * FROM bk_accounts ORDER BY status, sort_order, id'
    : "SELECT * FROM bk_accounts WHERE status='active' ORDER BY sort_order, id";
  return rows(await db.query(sql));
}

export async function addBkAccount(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_accounts
      (name, type, initial_cents, currency, status, sort_order, note, created_at, updated_at)
     VALUES (?, ?, ?, 'CNY', 'active', 0, ?, ?, ?)`,
    [item.name, item.type || 'cash', Math.round(item.initial_cents || 0), item.note || '', now, now]
  );
}

export async function updateBkAccount(id, item) {
  await db.run(
    'UPDATE bk_accounts SET name=?, type=?, initial_cents=?, note=?, updated_at=? WHERE id=?',
    [item.name, item.type || 'cash', Math.round(item.initial_cents || 0),
     item.note || '', nowStr(), id]
  );
}

export async function setBkAccountStatus(id, status) {
  await db.run(
    'UPDATE bk_accounts SET status=?, updated_at=? WHERE id=?',
    [status === 'archived' ? 'archived' : 'active', nowStr(), id]
  );
}

export async function deleteBkAccount(id) {
  const used = await db.query(
    'SELECT COUNT(*) AS n FROM bk_transactions WHERE account_id=? OR to_account_id=?',
    [id, id]
  );
  if (rows(used)[0].n > 0) throw new Error('该账户已有流水，不能删除，可改为归档');
  await db.run('DELETE FROM bk_accounts WHERE id=?', [id]);
}

export async function listBkCategories(kind = '') {
  const sql = kind
    ? 'SELECT * FROM bk_categories WHERE kind=? AND status=\'active\' ORDER BY sort_order, id'
    : "SELECT * FROM bk_categories WHERE status='active' ORDER BY kind, sort_order, id";
  return rows(await db.query(sql, kind ? [kind] : []));
}

export async function addBkCategory(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_categories
      (name, kind, icon, color, parent_id, sort_order, status, built_in, created_at, updated_at)
     VALUES (?, ?, '', ?, NULL, 0, 'active', 0, ?, ?)`,
    [item.name, item.kind, item.color || '#2f6fed', now, now]
  );
}

export async function updateBkCategory(id, item) {
  await db.run(
    'UPDATE bk_categories SET name=?, kind=?, color=?, updated_at=? WHERE id=?',
    [item.name, item.kind, item.color || '#2f6fed', nowStr(), id]
  );
}

export async function deleteBkCategory(id) {
  const used = await db.query(
    'SELECT COUNT(*) AS n FROM bk_transactions WHERE category_id=?', [id]
  );
  if (rows(used)[0].n > 0) throw new Error('该分类已有流水，不能删除');
  await db.run('DELETE FROM bk_categories WHERE id=?', [id]);
}

export async function listBkTransactions() {
  return rows(await db.query(
    'SELECT * FROM bk_transactions ORDER BY tx_at DESC, id DESC'
  ));
}

export async function addBkTransaction(tx) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_transactions
      (tx_type, amount_cents, account_id, to_account_id, category_id, tx_at,
       note, tags, status, recurring_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [tx.tx_type, Math.round(tx.amount_cents), tx.account_id,
     tx.to_account_id || null, tx.category_id || null, tx.tx_at,
     tx.note || '', tx.tags || '', tx.status || 'cleared', now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0] ? rows(r)[0].id : null;
}

export async function updateBkTransaction(id, tx) {
  await db.run(
    `UPDATE bk_transactions SET tx_type=?, amount_cents=?, account_id=?, to_account_id=?,
       category_id=?, tx_at=?, note=?, tags=?, status=?, updated_at=? WHERE id=?`,
    [tx.tx_type, Math.round(tx.amount_cents), tx.account_id,
     tx.to_account_id || null, tx.category_id || null, tx.tx_at,
     tx.note || '', tx.tags || '', tx.status || 'cleared', nowStr(), id]
  );
}

export async function deleteBkTransaction(id) {
  await db.run('DELETE FROM bk_allocs WHERE tx_id=?', [id]);
  await db.run('DELETE FROM bk_transactions WHERE id=?', [id]);
}

export async function listBkBudgets(month) {
  return rows(await db.query(
    'SELECT * FROM bk_budgets WHERE month=? ORDER BY category_id', [month]
  ));
}

export async function upsertBkBudget(month, categoryId, amountCents) {
  const current = categoryId == null
    ? await db.query('SELECT id FROM bk_budgets WHERE month=? AND category_id IS NULL', [month])
    : await db.query('SELECT id FROM bk_budgets WHERE month=? AND category_id=?', [month, categoryId]);
  const existing = rows(current)[0];
  if (existing) {
    await db.run(
      'UPDATE bk_budgets SET amount_cents=?, updated_at=? WHERE id=?',
      [Math.round(amountCents), nowStr(), existing.id]
    );
  } else {
    const now = nowStr();
    await db.run(
      `INSERT INTO bk_budgets (month, category_id, amount_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [month, categoryId == null ? null : categoryId, Math.round(amountCents), now, now]
    );
  }
}

export async function deleteBkBudget(id) {
  await db.run('DELETE FROM bk_budgets WHERE id=?', [id]);
}

/* ---------- 存钱目标与存入记录 ---------- */
export async function listBkGoals() {
  return rows(await db.query(
    "SELECT * FROM bk_goals WHERE status='active' ORDER BY id"
  ));
}

export async function addBkGoal(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_goals
      (name, emoji, target_cents, weekly_cents, color, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    [item.name, item.emoji || '', Math.round(item.target_cents || 0),
     Math.round(item.weekly_cents || 0), item.color || '#2f6fed', now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0] ? rows(r)[0].id : null;
}

export async function updateBkGoal(id, item) {
  await db.run(
    `UPDATE bk_goals SET name=?, emoji=?, target_cents=?, weekly_cents=?, color=?, updated_at=?
     WHERE id=?`,
    [item.name, item.emoji || '', Math.round(item.target_cents || 0),
     Math.round(item.weekly_cents || 0), item.color || '#2f6fed', nowStr(), id]
  );
}

export async function deleteBkGoal(id) {
  await db.run("UPDATE bk_goals SET status='archived', updated_at=? WHERE id=?", [nowStr(), id]);
}

export async function listBkDeposits() {
  return rows(await db.query(
    'SELECT * FROM bk_deposits ORDER BY saved_at DESC, id DESC'
  ));
}

export async function addBkDeposit(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_deposits (goal_id, amount_cents, method, saved_at, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [item.goal_id == null ? null : item.goal_id, Math.round(item.amount_cents),
     item.method || 'manual', item.saved_at, item.note || '', now]
  );
}

/* ---------- r6.5 钱钱账户（信封）与收入分配 ---------- */
export async function listBkEnvelopes(includeArchived = false) {
  const sql = includeArchived
    ? 'SELECT * FROM bk_envelopes ORDER BY status, sort_order, id'
    : "SELECT * FROM bk_envelopes WHERE status='active' ORDER BY sort_order, id";
  return rows(await db.query(sql));
}

export async function addBkEnvelope(item) {
  const now = nowStr();
  await db.run(
    `INSERT INTO bk_envelopes
      (name, kind, emoji, color, target_cents, sort_order, status, built_in, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 'active', 0, ?, ?)`,
    [item.name, item.kind || 'dream', item.emoji || '', item.color || '#2f6fed',
     Math.round(item.target_cents || 0), now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0] ? rows(r)[0].id : null;
}

export async function updateBkEnvelope(id, item) {
  await db.run(
    `UPDATE bk_envelopes SET name=?, kind=?, emoji=?, color=?, target_cents=?, updated_at=?
     WHERE id=?`,
    [item.name, item.kind || 'dream', item.emoji || '', item.color || '#2f6fed',
     Math.round(item.target_cents || 0), nowStr(), id]
  );
}

export async function deleteBkEnvelope(id) {
  await db.run('DELETE FROM bk_allocs WHERE envelope_id=?', [id]);
  await db.run('DELETE FROM bk_envelopes WHERE id=?', [id]);
}

export async function listBkAllocs() {
  return rows(await db.query('SELECT * FROM bk_allocs ORDER BY id'));
}

export async function replaceBkAllocs(txId, allocRows) {
  await db.run('DELETE FROM bk_allocs WHERE tx_id=?', [txId]);
  const now = nowStr();
  for (const row of allocRows) {
    if (!row.amount_cents) continue;
    await db.run(
      'INSERT INTO bk_allocs (tx_id, envelope_id, amount_cents, created_at) VALUES (?, ?, ?, ?)',
      [txId, row.envelope_id, Math.round(row.amount_cents), now]
    );
  }
}

/* ---------- v7 基金定投：计划与流水 ---------- */
export async function getInvestPlans() {
  return rows(await db.query(
    "SELECT * FROM fund_invest_plans ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, id DESC"
  ));
}

export async function addInvestPlan(plan) {
  const now = nowStr();
  await db.run(
    `INSERT INTO fund_invest_plans
      (holding_id, fund_code, name, amount_cents, frequency, day_of_week, day_of_month,
       start_date, next_run_date, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    [plan.holding_id, String(plan.fund_code), plan.name, Math.round(plan.amount_cents),
     plan.frequency,
     plan.day_of_week == null ? null : plan.day_of_week,
     plan.day_of_month == null ? null : plan.day_of_month,
     plan.start_date, plan.next_run_date, now, now]
  );
  const r = await db.query('SELECT last_insert_rowid() AS id');
  return rows(r)[0] ? rows(r)[0].id : null;
}

export async function updateInvestPlan(id, patch) {
  await db.run(
    `UPDATE fund_invest_plans SET
      amount_cents=?, frequency=?, day_of_week=?, day_of_month=?,
      start_date=?, next_run_date=?, updated_at=?
     WHERE id=?`,
    [Math.round(patch.amount_cents), patch.frequency,
     patch.day_of_week == null ? null : patch.day_of_week,
     patch.day_of_month == null ? null : patch.day_of_month,
     patch.start_date, patch.next_run_date, nowStr(), id]
  );
}

export async function setInvestPlanStatus(id, status) {
  await db.run(
    'UPDATE fund_invest_plans SET status=?, updated_at=? WHERE id=?',
    [status === 'paused' ? 'paused' : 'active', nowStr(), id]
  );
}

export async function deleteInvestPlan(id) {
  await db.run('DELETE FROM fund_invest_records WHERE plan_id=?', [id]);
  await db.run('DELETE FROM fund_invest_plans WHERE id=?', [id]);
}

export async function getInvestRecords(planId) {
  if (planId == null) {
    return rows(await db.query('SELECT * FROM fund_invest_records ORDER BY run_date DESC, id DESC'));
  }
  return rows(await db.query(
    'SELECT * FROM fund_invest_records WHERE plan_id=? ORDER BY run_date DESC, id DESC', [planId]
  ));
}

export async function addInvestRecord(record) {
  await db.run(
    `INSERT INTO fund_invest_records
      (plan_id, holding_id, fund_code, run_date, nav_date, amount_cents, nav_scaled,
       shares_scaled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(plan_id, run_date) DO NOTHING`,
    [record.plan_id, record.holding_id, String(record.fund_code), record.run_date,
     record.nav_date || null, Math.round(record.amount_cents),
     record.nav_scaled == null ? null : record.nav_scaled,
     Math.round(record.shares_scaled), nowStr()]
  );
}

export function nowStr() {
  const d = new Date();
  return fmtDate(d) + ' ' + fmtTime(d);
}

export function todayStr() {
  return fmtDate(new Date());
}

function fmtDate(d) {
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function fmtTime(d) {
  const p = (x) => String(x).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
