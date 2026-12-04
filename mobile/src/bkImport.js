// 微信 / 支付宝账单 CSV 解析：只在本机解析，不上传。
// 支持 UTF-8（微信）与 GBK（支付宝）两种编码，自动跳过导出文件头部的说明行。

const CATEGORY_KEYWORDS = {
  餐饮: ['美团', '饿了么', '麦当劳', '肯德基', 'kfc', '星巴克', '瑞幸', '咖啡', '奶茶', '蜜雪',
    '食堂', '餐厅', '饭店', '小吃', '面馆', '烧烤', '火锅', '早餐', '午饭', '晚饭', '茶',
    '华莱士', '必胜客', '汉堡王', '德克士', '茶百道', '古茗', '沪上阿姨', '霸王茶姬', '沙县',
    '兰州拉面', '米线', '麻辣烫', '烤肉', '蛋糕', '面包', '水果'],
  交通: ['滴滴', '高德', '地铁', '公交', '铁路', '12306', '火车', '高铁', '加油', '中石化',
    '中石油', '停车', '哈啰', '青桔', '打车', '出行', '航空', '机票', '共享单车', '高速', 'etc', '车费'],
  购物: ['淘宝', '天猫', '京东', '拼多多', '唯品会', '商城', '苏宁', '得物', '闲鱼', '抖音商城',
    '优衣库', '名创优品', '小米', '华为', '苹果', '服饰', '鞋'],
  日用: ['超市', '便利店', '沃尔玛', '永辉', '盒马', '华润', '罗森', '全家', '7-11', '日用', '洗护',
    '纸巾', '洗衣', '理发'],
  娱乐: ['电影', '影院', '游戏', '腾讯视频', '爱奇艺', '哔哩哔哩', 'b站', '网易云', '音乐',
    'ktv', '桌游', '剧本', '门票', '景区', 'steam', '网吧', '健身', '球馆'],
  学习: ['书店', '当当', '课程', '学费', '文具', '打印', '知网', '考试', '培训', '慕课', '网课', '教材'],
  医疗: ['药', '医院', '诊所', '挂号', '体检', '口腔', '门诊', '医保', '牙科'],
  通讯: ['话费', '中国移动', '中国联通', '中国电信', '流量', '宽带', '移动', '联通', '电信'],
  房租: ['房租', '租金', '物业', '水费', '电费', '燃气', '押金'],
  人情: ['礼金', '份子', '礼物', '请客', '人情'],
  生活费: ['生活费', '家里给', '转账收入', '父母', '家用'],
  兼职: ['兼职', '工资', '薪', '劳务', '稿费', '外快'],
  奖学金: ['奖学金', '助学金', '补助', '补贴'],
  红包: ['红包', '压岁钱', '收红包', '礼金'],
  投资收益: ['收益', '分红', '利息', '基金', '理财']
};

function decodeBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  // UTF-8 BOM
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > 0) {
    try {
      return new TextDecoder('gbk').decode(bytes);
    } catch (_) {
      return utf8;
    }
  }
  return utf8;
}

function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

function normHeader(cell) {
  return String(cell || '')
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]]/g, '')
    .replace(/[／/]/g, '');
}

function findHeader(lines) {
  for (let i = 0; i < Math.min(lines.length, 40); i += 1) {
    const cells = splitCsvLine(lines[i]);
    const names = cells.map(normHeader);
    if (names.includes('交易时间') && (names.includes('收支') || names.includes('金额') || names.includes('金额元'))) {
      return { index: i, names, cells };
    }
  }
  return null;
}

function colIndex(names, ...candidates) {
  for (const c of candidates) {
    const i = names.indexOf(c);
    if (i >= 0) return i;
  }
  return -1;
}

function parseAmountCents(raw) {
  const text = String(raw || '').replace(/[¥￥,\s]/g, '');
  const value = Number(text);
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.abs(value) * 100);
}

function pad2(n) { return String(n).padStart(2, '0'); }

function normalizeTime(raw) {
  const text = String(raw || '').trim().replace(/['"]/g, '');
  if (!text) return '';
  const full = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (full) {
    return `${full[1]}-${pad2(full[2])}-${pad2(full[3])} ${pad2(full[4])}:${full[5]}:${full[6] || '00'}`;
  }
  const dateOnly = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (dateOnly) return `${dateOnly[1]}-${pad2(dateOnly[2])}-${pad2(dateOnly[3])} 00:00:00`;
  return '';
}

export function detectPlatform(text) {
  if (text.includes('微信支付') || text.includes('当前状态') || text.includes('商户单号')) return 'wechat';
  if (text.includes('支付宝') || text.includes('交易订单号') || text.includes('对方账号')) return 'alipay';
  return '';
}

export function guessCategoryId(merchant, item, categories, direction) {
  const text = `${merchant || ''} ${item || ''}`.toLowerCase();
  if (!text.trim()) return null;
  const pool = (categories || []).filter((c) => c.kind === direction);
  let best = null;
  for (const category of pool) {
    // 备注里直接写了分类名（如「交通卡充值」）优先认这一类
    const name = String(category.name || '').toLowerCase();
    if (name && text.includes(name)) {
      if (!best || name.length >= best.hit.length) best = { id: category.id, hit: name };
    }
    const words = CATEGORY_KEYWORDS[category.name];
    if (!words) continue;
    for (const word of words) {
      if (text.includes(word.toLowerCase())) {
        if (!best || word.length > best.hit.length) best = { id: category.id, hit: word };
      }
    }
  }
  return best ? best.id : null;
}

export function parseBill(text, platform) {
  const lines = String(text || '').split(/\r?\n/);
  const header = findHeader(lines);
  if (!header) return { platform, rows: [], error: '没有找到账单表头，请确认导出的是官方 CSV' };
  const names = header.names;

  const iTime = colIndex(names, '交易时间', '交易创建时间', '时间');
  const iMerchant = colIndex(names, '交易对方', '对方', '商户名称', '交易对象');
  const iItem = colIndex(names, '商品', '商品说明', '商品名称', '备注');
  const iDir = colIndex(names, '收支', '收支付', '资金方向');
  const iAmount = colIndex(names, '金额元', '金额', '发生金额');
  const iPay = colIndex(names, '支付方式', '收付款方式', '付款方式');
  const iStatus = colIndex(names, '当前状态', '交易状态', '状态');

  const rows = [];
  for (let i = header.index + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const cells = splitCsvLine(line);
    const time = normalizeTime(cells[iTime]);
    const amountCents = parseAmountCents(cells[iAmount]);
    if (!time || !amountCents) continue;

    const dirText = String(iDir >= 0 ? cells[iDir] : '').trim();
    let direction = '';
    if (/收入|收款/.test(dirText)) direction = 'income';
    else if (/支出|付款/.test(dirText)) direction = 'expense';
    else if (/不计收支|中性|转账/.test(dirText)) direction = '';

    const merchant = String(cells[iMerchant] || '').trim();
    const item = String(cells[iItem] || '').trim();
    const pay = String(iPay >= 0 ? cells[iPay] : '').trim();
    const status = String(iStatus >= 0 ? cells[iStatus] : '').trim();

    rows.push({
      time,
      merchant: merchant || item || '未知商户',
      item,
      direction,
      amountCents,
      pay,
      status,
      skipped: !direction
    });
  }

  return { platform, rows, error: '' };
}

export function dedupeKey(row) {
  return `${row.time.slice(0, 16)}|${row.amountCents}|${row.merchant}`;
}

export async function readBillFile(file) {
  const buffer = await file.arrayBuffer();
  const text = decodeBuffer(buffer);
  const platform = detectPlatform(text);
  if (!platform) {
    return { platform: '', rows: [], error: '没法识别这是微信还是支付宝账单，请导出官方 CSV' };
  }
  const parsed = parseBill(text, platform);
  return { ...parsed, fileName: file.name || '' };
}
