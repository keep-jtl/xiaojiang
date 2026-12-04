// 同赛道数据层：基于我的持仓，按基金类型与名称关键词客观归类赛道，
// 再从全市场找出同赛道、未持有的基金。只做客观筛选与排序，不做买卖建议。
import { fetchBrowseQuotes } from './fundBrowse.js';

// 主题赛道（按名称关键词命中，顺序即优先级）
const THEME_TRACKS = [
  {
    key: 'ai', label: 'AI / 科技', emoji: '🤖',
    keywords: ['人工智能', 'AI', '信息', '科技', '芯片', '半导体', '集成电路', '云计算',
      '大数据', '计算机', '通信', '电子', '数字', '软件', '智能', '互联', '科创']
  },
  {
    key: 'medical', label: '医药健康', emoji: '💊',
    keywords: ['医药', '医疗', '健康', '生物', '创新药', '护理', '养老']
  },
  {
    key: 'consume', label: '消费', emoji: '🛒',
    keywords: ['消费', '食品', '饮料', '白酒', '零售', '品牌', '家电', '轻工', '酒']
  },
  {
    key: 'newenergy', label: '新能源 / 环保', emoji: '🔋',
    keywords: ['新能源', '光伏', '锂电', '清洁能源', '碳中和', '环保', '绿色', '电池']
  },
  {
    key: 'military', label: '军工', emoji: '🛡️',
    keywords: ['军工', '国防']
  },
  {
    key: 'finance', label: '金融地产', emoji: '🏦',
    keywords: ['金融', '银行', '证券', '保险', '地产']
  },
  {
    key: 'dividend', label: '红利 / 低波', emoji: '🔻',
    keywords: ['红利', '股息', '低波', '价值']
  },
  {
    key: 'broad', label: '宽基指数', emoji: '📊',
    keywords: ['沪深300', '中证500', '上证50', '创业板', '中证1000', 'A500', '中证A', '国证', 'MSCI']
  }
];

const EXTRA_TRACKS = {
  bond: { key: 'bond', label: '债券', emoji: '🪙', keywords: [] },
  index: { key: 'index', label: '指数基金', emoji: '📈', keywords: [] }
};

export const ALL_TRACKS = [...THEME_TRACKS, EXTRA_TRACKS.bond, EXTRA_TRACKS.index];

function trackByKey(key) {
  return ALL_TRACKS.find((t) => t.key === key) || null;
}

// 判定单只基金的主赛道（返回赛道 key 或 null）
export function primaryTrack(fund) {
  const type = String((fund && fund.fund_type) || '');
  const name = String((fund && fund.name) || '');

  // 债券优先
  if (type.includes('债券') || name.includes('债')) return 'bond';

  // 主题关键词
  for (const t of THEME_TRACKS) {
    if (t.keywords.some((kw) => name.includes(kw))) return t.key;
  }

  // 指数兜底
  if (type.includes('指数') || name.includes('指数') || name.includes('ETF')) return 'index';

  return null;
}

/**
 * 根据我的在持基金，汇总命中的赛道（去重，按持仓出现顺序）。
 * @param {Array} holdings 在持基金
 * @returns {Array} 赛道定义数组
 */
export function tracksFromHoldings(holdings) {
  const seen = new Set();
  const out = [];
  for (const h of holdings || []) {
    const key = primaryTrack(h);
    if (key && !seen.has(key)) {
      seen.add(key);
      const t = trackByKey(key);
      if (t) out.push(t);
    }
  }
  return out;
}

const BATCH = 50;
const SHOW = 10;

/**
 * 构建某赛道的同赛道基金（排除已持有），按当日涨跌幅客观排序。
 * @param {string} trackKey 赛道 key
 * @param {Array} fundList 全市场名单 {code,name,fund_type}
 * @param {Set<string>} heldCodes 已持有代码集合
 * @returns {Promise<object>} { track, total, rows }
 */
export async function buildTrackPeers(trackKey, fundList, heldCodes) {
  const track = trackByKey(trackKey);
  if (!track) throw new Error('未知赛道');

  const candidates = (fundList || []).filter(
    (f) => primaryTrack(f) === trackKey && !heldCodes.has(String(f.code))
  );

  const batch = candidates.slice(0, BATCH);
  let quotes = new Map();
  if (batch.length) {
    quotes = await fetchBrowseQuotes(batch.map((f) => f.code));
  }

  const merged = batch.map((f) => {
    const q = quotes.get(String(f.code));
    return {
      code: String(f.code),
      name: f.name,
      fund_type: f.fund_type || '',
      nav_pct: q ? q.nav_pct : null,
      nav: q ? q.nav : null,
      nav_date: q ? q.nav_date : ''
    };
  });

  // 有日涨跌幅的按涨跌幅降序，无数据的排后面
  merged.sort((a, b) => {
    const av = a.nav_pct == null ? -Infinity : a.nav_pct;
    const bv = b.nav_pct == null ? -Infinity : b.nav_pct;
    return bv - av;
  });

  return {
    track,
    total: candidates.length,
    rows: merged.slice(0, SHOW)
  };
}
