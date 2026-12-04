// 小财通 App 内原文阅读器。
// 用 CapacitorHttp 直接抓取原文网页（原生请求，无 CORS 限制），
// DOMParser 按站点结构提取标题与正文段落；抓取失败时回退到快讯自带正文。
// 长文翻译由 translation.js 负责，译文与原文都只在本机缓存，不上传。
import { CapacitorHttp } from '@capacitor/core';

const CJK = /[㐀-鿿豈-﫿]/;
const MAX_BLOCKS = 240;
const NOISE = /^(share|print|打印|分享|相关阅读|related|advertisement|广告|subscribe|订阅|登录|注册|返回顶部|back to top|follow|关注我们)/i;

function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

function looksEnglish(text) {
  const s = String(text || '').trim();
  return Boolean(s) && /[A-Za-z]/.test(s) && !CJK.test(s);
}

function cleanText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchHtml(url) {
  const res = await CapacitorHttp.get({
    url,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 16; 2211133C) AppleWebKit/537.36 '
        + '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      Accept: 'text/html,application/xhtml+xml'
    },
    responseType: 'text',
    connectTimeout: 8000,
    readTimeout: 12000
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error('HTTP ' + res.status);
  }
  return String(res.data || '');
}

function pickContainer(doc, url) {
  const host = String(url || '').toLowerCase();
  if (host.includes('wallstreetcn.com')) {
    return doc.querySelector('article') || doc.querySelector('#article');
  }
  if (host.includes('federalreserve.gov')) {
    return doc.querySelector('#article') || doc.querySelector('article');
  }
  return doc.querySelector(
    'article, #article, .article-body, .article__body, .article-content, .content, main'
  );
}

// 从容器里按文档顺序抽取标题/段落/列表项，跳过导航与分享噪声。
function collectBlocks(container) {
  container.querySelectorAll(
    'script,style,noscript,nav,aside,footer,button,form,figure,iframe,.share,.related,.advertisement,.ad'
  ).forEach((node) => node.remove());

  const nodes = container.querySelectorAll('h1,h2,h3,h4,p,li');
  const blocks = [];
  const seen = new Set();
  nodes.forEach((node) => {
    if (blocks.length >= MAX_BLOCKS) return;
    const tag = node.tagName.toLowerCase();
    const text = cleanText(node.textContent);
    if (text.length < 2 || NOISE.test(text)) return;
    // 列表项加圆点，标题保留层级，其余按正文。
    const type = tag.startsWith('h') ? 'h' : (tag === 'li' ? 'li' : 'p');
    const key = type + '|' + text;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push({ type, text });
  });
  return blocks;
}

function extractBlocks(html, url) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const container = pickContainer(doc, url);
  if (!container) return [];
  return collectBlocks(container);
}

// 兜底：快讯接口自带的正文（华尔街见闻/金十的短快讯本身就是全文）。
function feedBlocks(item) {
  const text = cleanText(item.summary || item.content || '');
  if (!text) return [];
  const pieces = text.split(/(?<=[。！？!?；;])\s+|\n+/).map(cleanText).filter(Boolean);
  const blocks = pieces.length ? pieces : [text];
  return blocks.map((t) => ({ type: 'p', text: t }));
}

// 构建阅读内容：优先抓网页原文，失败/无链接时回退 feed 正文。
export async function buildReaderContent(item) {
  const url = String(item.url || '').trim();
  const fallback = {
    title: cleanText(item.title_zh || item.title),
    blocks: feedBlocks(item),
    source: 'feed',
    url,
    english: looksEnglish(item.title + ' ' + (item.summary || ''))
  };
  if (!isHttpUrl(url)) return fallback;
  try {
    const html = await fetchHtml(url);
    const blocks = extractBlocks(html, url);
    if (!blocks.length) return fallback;
    const joined = blocks.map((b) => b.text).join(' ');
    return {
      title: cleanText(item.title_zh || item.title),
      blocks,
      source: 'web',
      url,
      english: looksEnglish(joined)
    };
  } catch (err) {
    return { ...fallback, error: err?.message || '抓取失败' };
  }
}

export { looksEnglish, isHttpUrl };
