// 单只基金「持仓分析」数据层：东方财富公开接口，CapacitorHttp 走原生网络，绕过 WebView CORS。
// 与 fundApi.js 同一网络口径；本模块只负责取数与解析，不做指标计算、不写库。
import { CapacitorHttp } from '@capacitor/core';

const PINGZHONG_URL = (code) => `https://fund.eastmoney.com/pingzhongdata/${code}.js`;
const POSITION_URL = (code) =>
  'https://fundmobapi.eastmoney.com/FundMNewApi/FundMNInverstPosition' +
  `?FCODE=${code}&deviceid=1&plat=Wap&product=EFund&version=2.0.0`;

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
  'Accept': 'application/json,text/javascript,*/*'
};

async function getText(url, referer) {
  const res = await CapacitorHttp.get({
    url,
    headers: { ...HEADERS, Referer: referer },
    responseType: 'text'
  });
  if (res.status < 200 || res.status >= 300) throw new Error('数据源返回 HTTP ' + res.status);
  return String(res.data || '');
}

// pingzhongdata 是一组「var 名字 = 数据」的纯赋值脚本。把顶层 var 替换成 this.，
// 在一个空沙箱里用 Function 求值，所有变量作为对象属性导出；脚本内无网络/存储能力。
function evalPingzhong(text) {
  const body = String(text).replace(/\bvar\s+/g, 'this.');
  const sandbox = {};
  new Function(body).call(sandbox);
  return sandbox;
}

async function getPosition(code) {
  const res = await CapacitorHttp.get({
    url: POSITION_URL(code),
    headers: HEADERS,
    responseType: 'json'
  });
  if (res.status < 200 || res.status >= 300) throw new Error('持仓接口返回 HTTP ' + res.status);
  let data = res.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (_) {
      throw new Error('持仓数据格式异常');
    }
  }
  // 实际返回成功字段为驼峰 ErrCode（另有字符串 ErrorCode），做多字段兼容，避免字段名误判。
  const retCode = data ? (data.ErrCode ?? data.ERRCODE ?? Number(data.ErrorCode)) : null;
  if (!data || retCode !== 0) {
    throw new Error('持仓接口返回错误：' + (data && (data.ErrMsg || data.ERRMSG) ? (data.ErrMsg || data.ERRMSG) : '未知'));
  }
  return data.Datas || {};
}

// 主入口：并行拉取「评价中心数据 + 重仓持仓」，合并返回。
export async function fetchFundDetail(code) {
  const [pz, position] = await Promise.all([
    getText(PINGZHONG_URL(code), 'https://fund.eastmoney.com/').then(evalPingzhong),
    getPosition(code)
  ]);
  return { code: String(code), pz, position };
}
