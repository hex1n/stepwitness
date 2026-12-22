// The driver for a web page inside WeChat, such as one of an official account: the web driver, with what the app gives a
// page put in its place. The page and its requests are real; the app around it is a stand-in, and the records say so.
import web from './web.mjs';

const AGENT = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.49.2600(0x28003133) NetType/WIFI Language/zh_CN';
const PHONE = { viewport: { width: 412, height: 839 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: AGENT };

/** What the app answers to one call of the page. The project states others under `bridge`, by the name in the output. */
const ANSWERS = { getBrandWCPayRequest: 'get_brand_wcpay_request:cancel', getNetworkType: 'network_type:wifi' };
export function bridgeAnswer(name, stated = {}) {
  const a = stated[name] ?? ANSWERS[name] ?? (/^(preVerify|hide|show|enable|disable|set|update)/.test(name) ? `${name}:ok` : `${name}:fail not available in the session`);
  return typeof a === 'string' ? { err_msg: a } : a;
}

// The official script of the page (jweixin) talks to the app through this object, so that script stays the real one.
const BRIDGE = `(() => {
  const ask = window.__sessionBridge, handlers = {}, call = (name, params, done) => { ask(name).then((r) => done && done(r)); };
  window.WeixinJSBridge = { invoke: call, call: (name) => call(name), on: (name, f) => { handlers[name] = f; }, publish() {}, subscribe() {} };
  const ready = () => document.dispatchEvent(new Event('WeixinJSBridgeReady'));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();`;

export default {
  describe: (options) => ({ ...web.describe(options), name: 'wechat-page', simulated: ['the WeChat app around the page (its functions and the check of the page signature)'] }),
  open: (options, onRequest, hooks) => web.open({ ...options, context: { ...PHONE, ...options.context },
    inject: { name: '__sessionBridge', script: BRIDGE, call: (name) => { const r = bridgeAnswer(name, options.bridge); hooks.note('app', `the page called ${name}; answer ${JSON.stringify(r)}`); return r; } } }, onRequest, hooks),
  fixture: web.fixture,
};
