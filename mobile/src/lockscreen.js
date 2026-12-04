// 应用锁屏：4 位数字密码，冷启动校验一次（切后台再回来不重复输入）。
// 设计稿：品牌标识 + “输入密码解锁” + 4 个圆点 + 圆形数字键盘 + “忘记密码？”
// 密码记录写在 SQLite meta（PBKDF2 哈希 + 随机盐），localStorage 只放“是否开启了锁”的标记，
// 供 index.html 在脚本加载前同步盖上界面，避免 App 内容一闪而过。
import { getMeta, setMeta } from './db.js';
import { isValidPin, createRecord, verifyRecord } from './lockpin.js';

const FLAG_KEY = 'xltc_lock_enabled';
const PIN_KEY = 'lock_pin';
const MAX_FAILS = 5;
const COOLDOWN_MS = 30000;
const SUBMIT_DELAY = 140;
const LENGTH = 4;

let refs = null;
let entry = '';
let handler = null;
let fails = 0;
let cooldownLeft = 0;
let cooldownTimer = null;
let submitTimer = null;

export function lockEnabledSync() {
  try {
    return localStorage.getItem(FLAG_KEY) === '1';
  } catch (err) {
    return false;
  }
}

function writeFlag(on) {
  try {
    if (on) localStorage.setItem(FLAG_KEY, '1');
    else localStorage.removeItem(FLAG_KEY);
  } catch (err) { /* 隐私模式下 localStorage 不可用时，锁只在本进程有效 */ }
}

async function loadRecord() {
  const raw = await getMeta(PIN_KEY);
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw);
    return rec && rec.hash && rec.salt ? rec : null;
  } catch (err) {
    return null;
  }
}

export async function hasPin() {
  return Boolean(await loadRecord());
}

async function storePin(pin) {
  const rec = await createRecord(pin);
  await setMeta(PIN_KEY, JSON.stringify(rec));
  writeFlag(true);
}

async function wipePin() {
  await setMeta(PIN_KEY, '');
  writeFlag(false);
}

/* ---------- 界面 ---------- */

function ensureUi() {
  if (refs) return refs;
  const screen = document.getElementById('lockScreen');
  if (!screen) return null;
  refs = {
    screen,
    label: document.getElementById('lockLabel'),
    title: document.getElementById('lockTitle'),
    dots: document.getElementById('lockDots'),
    msg: document.getElementById('lockMsg'),
    pad: document.getElementById('lockPad'),
    link: document.getElementById('lockForgot')
  };
  refs.pad.addEventListener('click', onPadClick);
  refs.link.addEventListener('click', onLinkClick);
  return refs;
}

function renderDots() {
  if (!refs) return;
  const dots = refs.dots.children;
  for (let i = 0; i < dots.length; i += 1) {
    dots[i].className = i < entry.length ? 'on' : 'off';
  }
}

function setMsg(text, isError) {
  if (!refs) return;
  refs.msg.textContent = text || '';
  refs.msg.className = isError ? 'lk-msg error' : 'lk-msg';
}

function setPadEnabled(on) {
  if (!refs) return;
  refs.pad.querySelectorAll('button').forEach((b) => { b.disabled = !on; });
}

function shake() {
  if (!refs) return;
  refs.dots.classList.add('is-error');
  refs.screen.classList.add('is-shake');
  setTimeout(() => {
    if (!refs) return;
    refs.dots.classList.remove('is-error');
    refs.screen.classList.remove('is-shake');
  }, 430);
}

function stopCooldown() {
  if (cooldownTimer) clearInterval(cooldownTimer);
  cooldownTimer = null;
  cooldownLeft = 0;
}

function startCooldown() {
  stopCooldown();
  cooldownLeft = COOLDOWN_MS;
  setPadEnabled(false);
  const tick = () => {
    cooldownLeft -= 1000;
    if (cooldownLeft <= 0) {
      stopCooldown();
      setMsg('');
      setPadEnabled(true);
      return;
    }
    setMsg('错误次数过多，' + Math.ceil(cooldownLeft / 1000) + ' 秒后重试', true);
  };
  setMsg('错误次数过多，' + Math.ceil(cooldownLeft / 1000) + ' 秒后重试', true);
  cooldownTimer = setInterval(tick, 1000);
}

function hideLock() {
  if (refs) {
    refs.screen.hidden = true;
    refs.screen.classList.remove('is-shake');
    refs.dots.classList.remove('is-error');
  }
  document.documentElement.classList.remove('boot-locked');
}

function settle(value) {
  const h = handler;
  handler = null;
  stopCooldown();
  clearTimeout(submitTimer);
  submitTimer = null;
  entry = '';
  hideLock();
  if (h && h.resolve) h.resolve(value);
}

function enterDigit(d) {
  if (!handler || cooldownLeft > 0) return;
  if (entry.length >= LENGTH) return;
  entry += d;
  renderDots();
  if (entry.length === LENGTH) {
    clearTimeout(submitTimer);
    submitTimer = setTimeout(submitEntry, SUBMIT_DELAY);
  }
}

function onPadClick(event) {
  const btn = event.target.closest('button[data-k]');
  if (!btn || btn.disabled) return;
  const k = btn.dataset.k;
  if (k === 'del') {
    if (!handler || cooldownLeft > 0) return;
    entry = entry.slice(0, -1);
    renderDots();
    return;
  }
  enterDigit(k);
}

async function submitEntry() {
  const h = handler;
  if (!h) return;
  const pin = entry;
  if (!isValidPin(pin)) return;
  setPadEnabled(false);
  if (!h.check) {
    settle(pin);
    return;
  }
  let ok = false;
  try {
    ok = await h.check(pin);
  } catch (err) {
    ok = false;
  }
  if (!handler) return;
  if (ok) {
    settle(pin);
    return;
  }
  fails += 1;
  entry = '';
  renderDots();
  shake();
  if (fails >= MAX_FAILS) {
    fails = 0;
    startCooldown();
    return;
  }
  setPadEnabled(true);
  setMsg((h.errorText || '密码错误，请重试') + '（还可尝试 ' + (MAX_FAILS - fails) + ' 次）', true);
}

async function onLinkClick() {
  if (!handler) return;
  if (handler.linkAct === 'cancel') {
    settle(null);
    return;
  }
  const ok = await askConfirm();
  if (!ok) return;
  await wipePin();
  settle(null);
  document.dispatchEvent(new CustomEvent('xltc:lock-reset'));
}

// App 内自绘确认框（不依赖 WebView 的 window.confirm）。
function askConfirm() {
  return new Promise((resolve) => {
    const box = document.getElementById('lockConfirm');
    if (!box) {
      resolve(false);
      return;
    }
    const okBtn = document.getElementById('lockConfirmOk');
    const cancelBtn = document.getElementById('lockConfirmCancel');
    const done = (value) => {
      box.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(value);
    };
    const onOk = () => done(true);
    const onCancel = () => done(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    box.hidden = false;
  });
}

function promptPin(opts) {
  return new Promise((resolve) => {
    const r = ensureUi();
    if (!r) {
      resolve(null);
      return;
    }
    const o = opts || {};
    entry = '';
    fails = 0;
    stopCooldown();
    r.screen.hidden = false;
    r.label.textContent = o.label || '已锁定';
    r.title.textContent = o.title || '输入密码解锁';
    setMsg(o.hint || '');
    r.link.textContent = o.allowForget === false ? '取消' : '忘记密码？';
    r.link.dataset.act = o.allowForget === false ? 'cancel' : 'forgot';
    handler = {
      check: o.check || null,
      errorText: o.errorText || '密码错误，请重试',
      linkAct: o.allowForget === false ? 'cancel' : 'forgot',
      resolve: (value) => { resolve(value); }
    };
    renderDots();
    setPadEnabled(true);
  });
}

/* ---------- 对外流程 ---------- */

// 冷启动时调用：立刻盖上锁屏（不等数据库），避免首页内容闪出。
export function showLockNow() {
  const r = ensureUi();
  if (!r) return;
  entry = '';
  r.screen.hidden = false;
  r.label.textContent = '已锁定';
  r.title.textContent = '输入密码解锁';
  setMsg('');
  r.link.textContent = '忘记密码？';
  r.link.dataset.act = 'forgot';
  renderDots();
  setPadEnabled(true);
}

// 冷启动校验；未开启锁或记录缺失时直接放行，并清掉失效标记。
export async function ensureUnlocked() {
  if (!lockEnabledSync()) {
    hideLock();
    return true;
  }
  const rec = await loadRecord();
  if (!rec) {
    writeFlag(false);
    hideLock();
    return true;
  }
  await promptPin({
    mode: 'unlock',
    label: '已锁定',
    title: '输入密码解锁',
    allowForget: true,
    errorText: '密码错误，请重试',
    check: (pin) => verifyRecord(pin, rec)
  });
  return true;
}

// 首次设置：输入新密码 → 再输一次确认。
export async function runSetup() {
  const first = await promptPin({
    mode: 'set',
    label: '设置应用锁',
    title: '输入 4 位密码',
    hint: '设置后每次打开小财通都要输入',
    allowForget: false
  });
  if (!first) return false;
  const second = await promptPin({
    mode: 'confirm',
    label: '确认密码',
    title: '再输一次',
    hint: '两次输入要保持一致',
    allowForget: false,
    errorText: '两次输入不一致，请重新输入',
    check: async (pin) => pin === first
  });
  if (!second) return false;
  await storePin(first);
  return true;
}

// 修改密码：先验证当前密码，再走一遍设置。
export async function runChange() {
  const rec = await loadRecord();
  if (!rec) return runSetup();
  const ok = await promptPin({
    mode: 'verify',
    label: '修改密码',
    title: '输入当前密码',
    allowForget: false,
    errorText: '密码错误，请重试',
    check: (pin) => verifyRecord(pin, rec)
  });
  if (!ok) return false;
  return runSetup();
}

// 关闭密码锁：验证当前密码后清空记录。
export async function runDisable() {
  const rec = await loadRecord();
  if (!rec) {
    writeFlag(false);
    return true;
  }
  const ok = await promptPin({
    mode: 'verify',
    label: '关闭应用锁',
    title: '输入当前密码',
    allowForget: false,
    errorText: '密码错误，请重试',
    check: (pin) => verifyRecord(pin, rec)
  });
  if (!ok) return false;
  await wipePin();
  return true;
}
