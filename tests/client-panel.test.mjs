import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

const clientSource = await readFile(new URL("../client.js", import.meta.url), "utf8");

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function makeSource(name, overrides = {}) {
  return {
    name,
    connected: true,
    launching: false,
    targetId: `${name}-p1`,
    targetTitle: name === "liepin" ? "猎聘推荐" : "BOSS直聘",
    targetUrl: name === "liepin" ? "https://lpt.liepin.com/recommend" : "https://www.zhipin.com/web/chat/index",
    viewport: name === "liepin" ? { width: 1440, height: 1149 } : { width: 958, height: 1149 },
    frameMode: "screencast",
    headless: false,
    busy: null,
    risk: null,
    error: null,
    pages: [
      { id: `${name}-p1`, title: "主页面", url: "https://example.com/1" },
      { id: `${name}-p2`, title: "第二页", url: "https://example.com/2" }
    ],
    ...overrides
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    }
  };
}

function textResponse(text, status = 500) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      throw new SyntaxError(`Unexpected token in ${text}`);
    }
  };
}

function createHarness(t, { fetchImpl, collapsed = "0" }) {
  const dom = new JSDOM("<!doctype html><html><head></head><body><div id='root'></div><div id='panel-host'></div></body></html>", {
    url: "http://localhost:3000/",
    runScripts: "outside-only"
  });
  const win = dom.window;
  win.localStorage.setItem("rcp.panel.collapsed", collapsed);

  const intervals = new Map();
  const timeouts = new Map();
  let nextTimerId = 1;

  win.setInterval = (fn, ms) => {
    const id = nextTimerId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  win.clearInterval = (id) => {
    intervals.delete(id);
  };
  win.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timeouts.set(id, { fn, ms });
    return id;
  };
  win.clearTimeout = (id) => {
    timeouts.delete(id);
  };
  win.fetch = fetchImpl;

  const hooks = [];
  let hookIdx = 0;
  let pendingEffects = [];
  let activeCleanups = new Map();
  let rootComponent = null;
  let container = win.document.getElementById("panel-host");
  let unmounted = false;

  const depsChanged = (prev, next) => {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  function flattenChildren(list, out = []) {
    for (const item of list) {
      if (Array.isArray(item)) flattenChildren(item, out);
      else if (item !== null && item !== undefined && item !== false && item !== true) out.push(item);
    }
    return out;
  }

  function renderVNode(vnode) {
    if (typeof vnode === "string" || typeof vnode === "number") {
      return win.document.createTextNode(String(vnode));
    }
    const el = win.document.createElement(vnode.type);
    const props = vnode.props ?? {};
    for (const [key, val] of Object.entries(props)) {
      if (key === "key" || key === "children" || val === undefined || val === null) continue;
      if (key === "ref") {
        if (typeof val === "function") val(el);
        else if (typeof val === "object") val.current = el;
      } else if (key === "className") {
        el.className = String(val);
      } else if (key === "style" && typeof val === "object") {
        for (const [sk, sv] of Object.entries(val)) {
          if (sv !== undefined && sv !== null) el.style[sk] = typeof sv === "number" && sk !== "opacity" ? `${sv}px` : String(sv);
        }
      } else if (key === "disabled") {
        el.disabled = Boolean(val);
      } else if (key === "value") {
        el.value = String(val);
      } else if (key === "spellCheck") {
        el.spellcheck = Boolean(val);
      } else if (key === "onChange") {
        el.addEventListener("input", (ev) => val(ev));
      } else if (key.startsWith("on") && typeof val === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), val);
      } else {
        el.setAttribute(key, String(val));
      }
    }
    for (const child of flattenChildren(vnode.children)) {
      el.appendChild(renderVNode(child));
    }
    return el;
  }

  function rerender() {
    if (unmounted || !rootComponent) return;
    hookIdx = 0;
    pendingEffects = [];
    const tree = rootComponent();
    container.replaceChildren(renderVNode(tree));
    const toRun = pendingEffects;
    pendingEffects = [];
    for (const item of toRun) {
      const prevCleanup = activeCleanups.get(item.index);
      if (typeof prevCleanup === "function") prevCleanup();
      const cleanup = item.fn();
      activeCleanups.set(item.index, typeof cleanup === "function" ? cleanup : null);
    }
  }

  const reactMock = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      const index = hookIdx++;
      if (hooks.length <= index) {
        hooks.push(typeof initial === "function" ? initial() : initial);
      }
      const setState = (next) => {
        if (unmounted) return;
        const resolved = typeof next === "function" ? next(hooks[index]) : next;
        if (!Object.is(hooks[index], resolved)) {
          hooks[index] = resolved;
          rerender();
        }
      };
      return [hooks[index], setState];
    },
    useRef(initial) {
      const index = hookIdx++;
      if (hooks.length <= index) {
        hooks.push({ current: initial });
      }
      return hooks[index];
    },
    useCallback(fn, deps) {
      const index = hookIdx++;
      const prev = hooks[index];
      if (!prev || depsChanged(prev.deps, deps)) {
        hooks[index] = { fn, deps };
      }
      return hooks[index].fn;
    },
    useEffect(fn, deps) {
      const index = hookIdx++;
      const prev = hooks[index];
      if (!prev || depsChanged(prev.deps, deps)) {
        hooks[index] = { deps };
        pendingEffects.push({ index, fn });
      }
    }
  };

  let registeredPanel = null;
  let pluginExports = null;
  win.__ModuleLoader__ = {
    load({ factory }) {
      pluginExports = factory((id) => {
        if (id === "react") return reactMock;
        throw new Error(`Unexpected module: ${id}`);
      });
    }
  };

  win.eval(clientSource);
  assert.ok(pluginExports && typeof pluginExports.apply === "function");

  pluginExports.apply({
    inject(_deps, cb) {
      cb({
        effect(fn) {
          fn();
        },
        slots: {
          register(_meta, component) {
            registeredPanel = component;
            return () => {};
          }
        }
      });
    }
  });

  assert.ok(typeof registeredPanel === "function");
  rootComponent = registeredPanel;
  rerender();

  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    for (const cleanup of activeCleanups.values()) {
      if (typeof cleanup === "function") cleanup();
    }
    activeCleanups.clear();
  };

  t.after(() => {
    unmount();
    dom.window.close();
  });

  return {
    win,
    doc: win.document,
    intervals,
    timeouts,
    unmount,
    triggerPoll() {
      for (const { fn } of intervals.values()) fn();
    },
    runTimeouts() {
      const list = [...timeouts.entries()];
      timeouts.clear();
      for (const [, { fn }] of list) fn();
    }
  };
}

test("用户触发的控制动作报错会在 .rcp-notice 展示，成功后自动清除；后台 watch/fit 报错不弹提示", async (t) => {
  const controlCalls = [];
  const stateData = {
    sources: [
      makeSource("boss", {
        risk: { url: "https://www.zhipin.com/web/common/403.html", at: Date.now() }
      })
    ]
  };
  const responses = {
    watch: () => Promise.reject(new Error("watch background fail")),
    fit: () => textResponse("<html>502</html>", 502),
    unfit: () => textResponse("<html>502</html>", 502),
    back: () => jsonResponse({ ok: false, error: "已因风控页熔断：「back」已拒绝" }, 409),
    forward: () => jsonResponse({ ok: false, error: "history boundary" }, 400),
    reload: () => textResponse("bad gateway", 502),
    navigate: () => Promise.reject(new Error("network down")),
    "new-tab": () => jsonResponse({ ok: false, error: "new tab: HTTP 500" }, 400),
    "set-target": () => jsonResponse({ ok: false, error: "target rejected" }, 400),
    "close-tab": () => jsonResponse({ ok: false, error: "close rejected" }, 400),
    activate: () => jsonResponse({ ok: false, error: "activate rejected" }, 400),
    "clear-risk": () => jsonResponse({ ok: true }, 200)
  };

  const { doc } = createHarness(t, {
    fetchImpl: async (url, init) => {
      if (String(url).includes("/state.json")) return jsonResponse(stateData);
      const body = JSON.parse(init.body);
      controlCalls.push(body);
      return responses[body.action]();
    }
  });

  await settle();
  assert.equal(doc.querySelector(".rcp-notice"), null);

  doc.querySelector("button[title='后退']").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "已因风控页熔断：「back」已拒绝");

  doc.querySelector("button[title='前进']").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "history boundary");

  doc.querySelector("button[title='刷新']").click();
  await settle();
  assert.match(doc.querySelector(".rcp-notice")?.textContent ?? "", /HTTP 502/);

  doc.querySelector("form").dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  assert.match(doc.querySelector(".rcp-notice")?.textContent ?? "", /network down/);

  doc.querySelector("button[title='新标签页']").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "new tab: HTTP 500");

  doc.querySelector(".rcp-page[title='https://example.com/2']").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "target rejected");

  doc.querySelector(".rcp-page[title='https://example.com/2'] .rcp-x").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "close rejected");

  doc.querySelector(".rcp-foot .rcp-x").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "activate rejected");

  doc.querySelector(".rcp-risk button").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice"), null);

  const actions = controlCalls.map((c) => c.action);
  for (const expected of ["back", "forward", "reload", "navigate", "new-tab", "set-target", "close-tab", "activate", "clear-risk"]) {
    assert.ok(actions.includes(expected), `expected action ${expected}`);
  }
});

test("/state.json 轮询失败时切换为离线状态并提示，重连后自动清除离线提示且不误清控制报错", async (t) => {
  let stateMode = "ok";
  const stateData = { sources: [makeSource("boss")] };

  const { doc, triggerPoll } = createHarness(t, {
    fetchImpl: async (url, init) => {
      if (String(url).includes("/state.json")) {
        if (stateMode === "network-error") throw new Error("ECONNREFUSED");
        if (stateMode === "http-503") return textResponse("unavailable", 503);
        return jsonResponse(stateData);
      }
      const body = JSON.parse(init.body);
      if (body.action === "back") return jsonResponse({ ok: false, error: "history boundary" }, 400);
      return jsonResponse({ ok: true });
    }
  });

  await settle();
  assert.equal(doc.querySelector(".rcp-dot")?.getAttribute("data-ok"), "true");
  assert.equal(doc.querySelector(".rcp-notice"), null);

  doc.querySelector("button[title='后退']").click();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "history boundary");

  triggerPoll();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "history boundary");

  stateMode = "network-error";
  triggerPoll();
  await settle();
  assert.equal(doc.querySelector(".rcp-dot")?.getAttribute("data-ok"), "false");
  assert.equal(doc.querySelector("button[title='后退']")?.disabled, true);
  const offlineText = doc.querySelector(".rcp-notice")?.textContent ?? "";
  assert.match(offlineText, /断开/);

  doc.querySelector(".rcp-notice").click();
  assert.equal(doc.querySelector(".rcp-notice"), null);

  stateMode = "http-503";
  triggerPoll();
  await settle();
  assert.equal(doc.querySelector(".rcp-notice"), null);
  assert.equal(doc.querySelector(".rcp-dot")?.getAttribute("data-ok"), "false");

  stateMode = "ok";
  triggerPoll();
  await settle();
  assert.equal(doc.querySelector(".rcp-dot")?.getAttribute("data-ok"), "true");
  assert.equal(doc.querySelector(".rcp-notice"), null);

  stateMode = "http-503";
  triggerPoll();
  await settle();
  assert.match(doc.querySelector(".rcp-notice")?.textContent ?? "", /断开/);

  stateMode = "ok";
  triggerPoll();
  await settle();
  assert.equal(doc.querySelector(".rcp-dot")?.getAttribute("data-ok"), "true");
  assert.equal(doc.querySelector(".rcp-notice"), null);
});

test("启动按钮防重复点击、失败恢复可用且不刷新流、成功时才调度刷新并在卸载时清理定时器", async (t) => {
  let launchCount = 0;
  let resolveLaunch = null;
  let nextLaunchMode = "pending";
  const stateData = {
    sources: [makeSource("boss", { connected: false, launching: false, pages: [] })]
  };

  const { doc, timeouts, unmount } = createHarness(t, {
    fetchImpl: async (url, init) => {
      if (String(url).includes("/state.json")) return jsonResponse(stateData);
      const body = JSON.parse(init.body);
      if (body.action === "launch") {
        launchCount += 1;
        if (nextLaunchMode === "pending") {
          return new Promise((resolve) => {
            resolveLaunch = resolve;
          });
        }
        if (nextLaunchMode === "reject") throw new Error("spawn failed");
        return jsonResponse({ ok: true, pid: 1234 });
      }
      return jsonResponse({ ok: true });
    }
  });

  await settle();
  const styleText = doc.querySelector("style[data-plugin='recruiting-copilot']")?.textContent ?? "";
  assert.match(styleText, /\.rcp-cta:disabled\{/);

  const cta = () => doc.querySelector(".rcp-cta");
  assert.equal(cta()?.disabled, false);

  cta().click();
  assert.equal(launchCount, 1);
  assert.equal(cta()?.disabled, true);
  assert.equal(cta()?.textContent, "启动中…");

  cta().click();
  assert.equal(launchCount, 1);

  resolveLaunch(jsonResponse({ ok: false, error: "未找到本机 Chrome/Edge" }, 400));
  await settle();
  assert.equal(cta()?.disabled, false);
  assert.equal(doc.querySelector(".rcp-notice")?.textContent, "未找到本机 Chrome/Edge");
  assert.equal(timeouts.size, 0);

  nextLaunchMode = "reject";
  cta().click();
  await settle();
  assert.equal(launchCount, 2);
  assert.equal(cta()?.disabled, false);
  assert.match(doc.querySelector(".rcp-notice")?.textContent ?? "", /spawn failed/);
  assert.equal(timeouts.size, 0);

  nextLaunchMode = "ok";
  cta().click();
  await settle();
  assert.equal(launchCount, 3);
  assert.equal(doc.querySelector(".rcp-notice"), null);
  assert.equal(timeouts.size, 1);

  unmount();
  assert.equal(timeouts.size, 0);
});

test("贴合按钮提示文案随 boss / liepin 切换实时更新视口尺寸", async (t) => {
  const stateData = {
    sources: [makeSource("boss"), makeSource("liepin")]
  };

  const { doc } = createHarness(t, {
    fetchImpl: async (url) => {
      if (String(url).includes("/state.json")) return jsonResponse(stateData);
      return jsonResponse({ ok: true });
    }
  });

  await settle();
  const fitBtn = () => [...doc.querySelectorAll(".rcp-head .rcp-btn")].find((el) => el.textContent === "贴合");
  assert.match(fitBtn()?.getAttribute("title") ?? "", /958×1149/);

  const liepinTab = [...doc.querySelectorAll(".rcp-pages button.rcp-page")].find((el) => el.textContent === "liepin");
  assert.ok(liepinTab);
  liepinTab.click();
  await settle();

  assert.match(fitBtn()?.getAttribute("title") ?? "", /1440×1149/);
});
