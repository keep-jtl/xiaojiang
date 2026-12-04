// 记账图标集（r7.3 浅蓝简约）：改用位图，统一从 public/icons 读取，尺寸由调用方给定。
// 每枚都是 200×200 透明底方图，等比留白，深浅色主题下都不需要再换色。
const ICON_ENTRY = {
  search: 'old-bills',   // 翻旧账：放大镜 + 账单
  calendar: 'calendar',  // 日历：日历 + 对勾
  budget: 'budget',      // 预算：半圆仪表盘 + 指针
  saving: 'saving',      // 存钱：小猪储蓄罐
  more: 'more',          // 更多：三圆点
  envelopes: 'money',    // 钱钱账户：钱包 + 金币
};

const ICON_ENV = {
  goose: 'goose',        // 金鹅账户
  dream: 'dream',        // 梦想账户
  daily: 'daily',        // 日常账户
};

export function iconImg(name, size = 20) {
  const src = `icons/${name}.png`;
  return `<img src="${src}" alt="" aria-hidden="true" ` +
    `style="width:${size}px;height:${size}px;display:block;object-fit:contain">`;
}

export function entryIcon(key, size = 20) {
  return iconImg(ICON_ENTRY[key] || ICON_ENTRY.more, size);
}

export function envIcon(kind, size = 20) {
  return iconImg(ICON_ENV[kind] || ICON_ENV.dream, size);
}

export { ICON_ENTRY, ICON_ENV };
