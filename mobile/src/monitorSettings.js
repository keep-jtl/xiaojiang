// 盯盘服务桥接：读写原生 SharedPreferences、环境检测、系统设置跳转。
// 与原生 XltcMonitorPlugin 一一对应，Web 端不缓存第二份状态。
import { registerPlugin } from '@capacitor/core';

const XltcMonitor = registerPlugin('XltcMonitor');

export async function loadMonitorState() {
  try {
    return await XltcMonitor.getState();
  } catch (err) {
    return null;
  }
}

export async function setMonitorBoolean(key, value) {
  await XltcMonitor.setBoolean({ key, value });
}

export async function setMonitorNumber(key, value) {
  await XltcMonitor.setNumber({ key, value });
}

export async function loadEnvironment() {
  try {
    return await XltcMonitor.getEnvironment();
  } catch (err) {
    return null;
  }
}

export async function openMonitorSettings(kind) {
  await XltcMonitor.openSettings({ kind });
}

export async function startMonitorNow() {
  await XltcMonitor.startNow();
}

export async function checkNewsNow() {
  return await XltcMonitor.checkNews();
}

// 市场事件后台状态（上次成功、连续失败、海外源三态）
export async function loadNewsStatus() {
  try {
    return await XltcMonitor.getNewsStatus();
  } catch (err) {
    return null;
  }
}

// 海外源三态：0=自动 1=强制开 2=关闭
export async function setOverseasMode(mode) {
  await XltcMonitor.setOverseasMode({ mode });
}

// 通知点击的冷启动跳转；没有待处理目标时返回空对象。
export async function consumeLaunchNews() {
  try {
    return await XltcMonitor.consumeLaunchNews();
  } catch (err) {
    return null;
  }
}

// App 已在前台时，通知点击会触发这个事件。
export function addNewsDeepLinkListener(handler) {
  return XltcMonitor.addListener('newsDeepLink', handler);
}
