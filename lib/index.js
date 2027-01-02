import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const NAME = "recruiting-copilot";
const inject = [];

const CHROME_LAUNCH_ARGS = [
  "--allow-pre-commit-input",
  "--disable-background-networking",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-breakpad",
  "--disable-client-side-phishing-detection",
  "--disable-component-extensions-with-background-pages",
  "--disable-crash-reporter",
  "--disable-default-apps",
  "--disable-dev-shm-usage",
  "--disable-hang-monitor",
  "--disable-infobars",
  "--disable-ipc-flooding-protection",
  "--disable-popup-blocking",
  "--disable-prompt-on-repost",
  "--disable-renderer-backgrounding",
  "--disable-search-engine-choice-screen",
  "--disable-sync",
  "--force-color-profile=srgb",
  "--metrics-recording-only",
  "--no-first-run",
  "--password-store=basic",
  "--use-mock-keychain",
  "--disable-features=Translate,AcceptCHFrame,MediaRouter,OptimizationHints,WebUIReloadButton,ProcessPerSiteUpToMainFrameThreshold,IsolateSandboxedIframes",
  "--disable-extensions"
];

function hiddenModeEnabled(sourceDefault = false) {
  const shared = process.env.RECRUIT_BROWSER_HIDDEN?.trim().toLowerCase();
  if (shared === "true" || shared === "1" || shared === "yes" || shared === "y") return true;
  if (shared === "false" || shared === "0" || shared === "no" || shared === "n") return false;
  return sourceDefault === true;
}

const HIDDEN_LAUNCH_ARGS = [
  "--headless=new",
  "--window-size=1400,900",
  "--screen-info={0,0 1920x1080 workAreaBottom=40}"
];

const HEADFUL_LAUNCH_ARGS = ["--window-size=1400,900"];

function readHeadless(version) {
  const ua = version?.["User-Agent"] ?? version?.userAgent;
  return typeof ua === "string" ? /HeadlessChrome/i.test(ua) : null;
}

const DEFAULT_SOURCES = [
  {
    name: "boss",
    port: 53470,
    match: /zhipin\.com/i,
    homeUrl: "https://www.zhipin.com/web/chat/index",
    userDataDir: path.join(homedir(), ".boss-cli", ".cache", "browser-data"),
    defaultHidden: false
  },
  {
    name: "liepin",
    port: 53471,
    match: /liepin\.com/i,
    homeUrl: "https://lpt.liepin.com/recommend",
    userDataDir: path.join(homedir(), ".liepin-cli", "user-data"),
    defaultHidden: false
  }
];

const PROBE_TIMEOUT_MS = 900;
const COMMAND_TIMEOUT_MS = 6000;
const SCREENCAST_STALL_MS = 2500;
const VIEWPORT_REFRESH_MS = 2000;
const RISK_URL_RE =
  /\/web\/common\/(?:403|nonsupport)\.html|\/web\/user\/safe\/verify|\/web\/passport\/(?:zp\/(?:403|verify|security)\.html|cm\/(?:403|verify|security-check)\.html)|\/secure\/intercept-abroad-ip(?:[/?#]|$)/i;
const RISK_ALLOWED_ACTIONS = new Set(["watch", "clear-risk", "set-target"]);
const FIT_DRIFT_PX = 24;
const FIT_DRIFT_LIMIT = 3;
const LAUNCH_TIMEOUT_MS = 15000;

const BUSY_DIR = path.join(homedir(), ".recruit-browser");

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM = 进程存在但不属于本用户，仍然算活着
    return error?.code === "EPERM";
  }
}

function readBusyLock(sourceName, now = Date.now()) {
  const file = path.join(BUSY_DIR, `${sourceName}.busy.json`);
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
  let lock;
  try {
    lock = JSON.parse(raw);
  } catch {
    rmSync(file, { force: true });
    return null;
  }
  if (!pidAlive(lock?.pid)) {
    rmSync(file, { force: true });
    return null;
  }
  const startedAt = Number(lock.startedAt) || now;
  return {
    command: typeof lock.command === "string" ? lock.command : "(未命名命令)",
    pid: lock.pid,
    startedAt,
    ageMs: Math.max(0, now - startedAt)
  };
}

function normalizeSources(configSources) {
  const list = Array.isArray(configSources) && configSources.length > 0 ? configSources : DEFAULT_SOURCES;
  return list.map((source) => ({ ...DEFAULT_SOURCES.find((d) => d.name === source.name), ...source }));
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

function clampNum(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

function findChromeExecutable() {
  const fromEnv = process.env.CHROME_PATH?.trim() || process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    const pf = process.env.PROGRAMFILES;
    const pf86 = process.env["PROGRAMFILES(X86)"];
    if (local) candidates.push(path.join(local, "Google", "Chrome", "Application", "chrome.exe"));
    if (pf) {
      candidates.push(path.join(pf, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
    if (pf86) {
      candidates.push(path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome-stable",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge-stable"
    );
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

export class BrowserMirror {
  constructor(source, config = {}) {
    this.name = source.name;
    this.port = clampInt(source.port, 53470, 1, 65535);
    this.match = source.match instanceof RegExp ? source.match : new RegExp(source.match ?? "", "i");
    this.homeUrl = typeof source.homeUrl === "string" ? source.homeUrl : "about:blank";
    this.userDataDir = typeof source.userDataDir === "string" ? source.userDataDir : null;
    this.defaultHidden = source.defaultHidden === true;
    this.quality = clampInt(config.jpegQuality, 80, 10, 100);
    this.maxWidth = clampInt(config.maxFrameWidth, 1800, 320, 4096);
    this.state = {
      name: this.name,
      connected: false,
      launching: false,
      browser: null,
      pages: [],
      targetId: null,
      targetTitle: null,
      targetUrl: null,
      headless: null,
      viewport: { width: 0, height: 0 },
      fitted: false,
      frameMode: "idle",
      busy: null,
      risk: null,
      lastFrameAt: 0,
      seq: 0,
      error: null
    };
    this._ws = null;
    this._wsTargetId = null;
    this._pending = new Map();
    this._commandSeq = 0;
    this._targetOverride = null;
    this._frame = null;
    this._subscribers = new Set();
    this._streamStop = null;
    this._lastScreencastAt = 0;
    this._lastPollAt = 0;
    this._lastListAt = 0;
    this._fitRequest = null;
    this._appliedFit = null;
    this._fitBaseline = null;
    this._fitDriftAt = null;
    this._fitDriftCount = 0;
    this._fitGaveUp = false;
    this._clearedOnce = false;
    this._launchingSince = 0;
    this._everConnected = false;
    this._watch = false;
    this._relaunchAt = 0;
  }

  setWatch(on) {
    this._watch = on === true;
  }

  _checkRiskUrl(url) {
    if (typeof url !== "string" || url === "" || !RISK_URL_RE.test(url)) return;
    if (this.state.risk !== null) return;
    this.state.risk = { url, at: Date.now() };
    this.state.error =
      `检测到风控/验证页（${url}）。已停止本源的一切自动动作：不再自动重启浏览器、不再重发贴合、` +
      "拒绝导航与启动。请在浏览器里人工处理完，再点提示条上的解除。";
  }

  clearRisk() {
    if (this.state.risk === null) return { ok: true, already: true };
    this.state.risk = null;
    this.state.error = null;
    return { ok: true };
  }

  _resetFitCache() {
    this._appliedFit = null;
    this._fitBaseline = null;
    this._fitDriftAt = null;
    this._fitDriftCount = 0;
    this._fitGaveUp = false;
  }

  setTarget(pageId) {
    this._targetOverride = pageId || null;
    this._resetFitCache();
    this._dropConnection();
  }

  get frame() {
    return this._frame;
  }

  takeoverStream(stop) {
    const prev = this._streamStop;
    this._streamStop = stop;
    if (prev !== null && prev !== stop) prev();
  }

  releaseStream(stop) {
    if (this._streamStop === stop) this._streamStop = null;
  }

  subscribe(sink) {
    this._subscribers.add(sink);
    if (this._frame) sink(this._frame);
    return () => this._subscribers.delete(sink);
  }

  _publish(buf) {
    this._frame = buf;
    this.state.lastFrameAt = Date.now();
    this.state.seq += 1;
    for (const sink of this._subscribers) {
      try {
        sink(buf);
      } catch {
        this._subscribers.delete(sink);
      }
    }
  }

  _dropConnection() {
    if (this._ws) {
      try {
        this._ws.close();
      } catch { }
      this._ws = null;
    }
    this._wsTargetId = null;
    this.state.frameMode = "idle";
  }

  async _probe() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/version`, { signal: ctrl.signal });
      if (!res.ok) return null;
      const data = await res.json();
      return typeof data?.webSocketDebuggerUrl === "string" ? data : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async _listPages() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/list`, { signal: ctrl.signal });
      if (!res.ok) return [];
      const targets = await res.json();
      return (Array.isArray(targets) ? targets : []).filter(
        (t) => t?.type === "page" && !String(t.url ?? "").startsWith("chrome://") && !String(t.title ?? "").startsWith("chrome://")
      );
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  _pickTarget(pages) {
    if (this._targetOverride && pages.some((p) => p.id === this._targetOverride)) return this._targetOverride;
    const matched = pages.find((p) => this.match.test(p.url ?? ""));
    return (matched ?? pages[0])?.id ?? null;
  }

  _onEvent(msg) {
    if (msg.method === "Page.screencastFrame") {
      this._lastScreencastAt = Date.now();
      this.state.frameMode = "screencast";
      if (msg.params?.sessionId !== undefined) {
        this._command("Page.screencastFrameAck", { sessionId: msg.params.sessionId });
      }
      if (typeof msg.params?.data === "string" && msg.params.data.length > 0) {
        const buf = Buffer.from(msg.params.data, "base64");
        if (buf.length > 0) this._publish(buf);
      }
      return;
    }
    if (msg.method === "Page.frameNavigated" && msg.params?.frame?.parentId === undefined) {
      this.state.targetUrl = msg.params.frame.url ?? this.state.targetUrl;
      this._lastListAt = 0;
      this._checkRiskUrl(this.state.targetUrl);
    }
  }

  async _ensureConnected() {
    const version = await this._probe();
    if (!version) {
      this.state.connected = false;
      this.state.browser = null;
      this.state.headless = null;
      this.state.pages = [];
      this.state.targetId = null;
      this.state.viewport = { width: 0, height: 0 };
      this.state.fitted = false;
      this.state.error = null;
      this._resetFitCache();
      this._dropConnection();
      return false;
    }
    this.state.launching = false;
    this.state.browser = version.Browser ?? version.browser ?? "unknown";
    this.state.headless = readHeadless(version);

    const needList = Date.now() - this._lastListAt > 2000 || this._ws === null;
    let pages = this._rawPages ?? [];
    if (needList) {
      pages = await this._listPages();
      this._rawPages = pages;
      this._lastListAt = Date.now();
      this.state.pages = pages.map((p) => ({ id: p.id, title: p.title ?? "", url: p.url ?? "" }));
    }
    const targetId = this._pickTarget(pages);
    this.state.targetId = targetId;
    if (targetId === null) {
      this.state.connected = false;
      this._dropConnection();
      return false;
    }
    const target = pages.find((p) => p.id === targetId);
    this.state.targetTitle = target?.title ?? null;
    if (needList) this.state.targetUrl = target?.url ?? null;
    this._checkRiskUrl(this.state.targetUrl);

    if (this._ws && this._wsTargetId === targetId && this._ws.readyState === 1) return true;

    this._dropConnection();
    const wsUrl = target?.webSocketDebuggerUrl;
    if (!wsUrl) return false;

    await new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch (error) {
        reject(error);
        return;
      }
      const timer = setTimeout(() => reject(new Error("cdp connect timeout")), PROBE_TIMEOUT_MS);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("cdp websocket error"));
      }, { once: true });
      this._ws = ws;
      this._wsTargetId = targetId;
      ws.addEventListener("message", (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch { return; }
        if (msg?.id !== undefined && this._pending.has(msg.id)) {
          const { resolve: done, timer: t } = this._pending.get(msg.id);
          this._pending.delete(msg.id);
          clearTimeout(t);
          done(msg);
          return;
        }
        if (typeof msg?.method === "string") this._onEvent(msg);
      });
      ws.addEventListener("close", () => {
        if (this._ws === ws) {
          this._ws = null;
          this._wsTargetId = null;
          this.state.connected = false;
          this.state.frameMode = "idle";
        }
        for (const { resolve: done, timer: t } of this._pending.values()) {
          clearTimeout(t);
          done({ error: { message: "cdp closed" } });
        }
        this._pending.clear();
      });
    });

    try {
      await this._command("Page.enable", {});
      this._resetFitCache();
      this._clearedOnce = false;
      await this._applyFit();
      await this._startScreencast();
      this.state.connected = true;
      this.state.error = null;
      this._everConnected = true;
      return true;
    } catch (error) {
      this.state.connected = false;
      this.state.error = String(error?.message ?? error);
      this._dropConnection();
      return false;
    }
  }

  async _startScreencast() {
    this._lastScreencastAt = Date.now();
    await this._command("Page.startScreencast", {
      format: "jpeg",
      quality: this.quality,
      maxWidth: this.maxWidth,
      maxHeight: this.maxWidth,
      everyNthFrame: 1
    });
  }

  _command(method, params) {
    return new Promise((resolve) => {
      if (!this._ws || this._ws.readyState !== 1) {
        resolve({ error: { message: "cdp not connected" } });
        return;
      }
      const id = ++this._commandSeq;
      const timer = setTimeout(() => {
        this._pending.delete(id);
        resolve({ error: { message: `cdp timeout: ${method}` } });
      }, COMMAND_TIMEOUT_MS);
      this._pending.set(id, { resolve, timer });
      try {
        this._ws.send(JSON.stringify({ id, method, params: params ?? {} }));
      } catch (error) {
        clearTimeout(timer);
        this._pending.delete(id);
        resolve({ error: { message: String(error?.message ?? error) } });
      }
    });
  }

  requestFit(width, height, deviceScaleFactor) {
    if (!(width > 0) || !(height > 0)) {
      this._fitRequest = null;
      this._fitGaveUp = false;
      this._fitDriftCount = 0;
      this._fitDriftAt = null;
      return;
    }
    const next = {
      width: clampInt(width, 1280, 320, 3840),
      height: clampInt(height, 900, 320, 3840),
      deviceScaleFactor: clampNum(deviceScaleFactor, 1.5, 1, 3)
    };
    const prev = this._fitRequest;
    if (prev && Math.abs(prev.width - next.width) < 12 && Math.abs(prev.height - next.height) < 12 && prev.deviceScaleFactor === next.deviceScaleFactor) {
      return;
    }
    this._fitRequest = next;
    this._fitGaveUp = false;
    this._fitDriftCount = 0;
    this._fitDriftAt = null;
  }

  async _applyFit() {
    if (this.state.risk !== null) return;
    const want = this._fitRequest;
    const applied = this._appliedFit;
    if (want === null) {
      if (applied !== null || !this._clearedOnce) {
        // 只发 clear 清不掉「别的（已断开）会话留下的」覆盖：先用 0 宽高把覆盖
        // 接管到本会话名下，再 clear 才会真的还原成窗口实际尺寸。
        await this._command("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 0, mobile: false });
        this._appliedFit = null;
        this._clearedOnce = false;
        this.state.fitted = false;
        if (this.state.risk !== null) return;
        await this._command("Emulation.clearDeviceMetricsOverride", {});
        this._clearedOnce = true;
      }
      return;
    }
    if (applied && applied.width === want.width && applied.height === want.height && applied.deviceScaleFactor === want.deviceScaleFactor) {
      return;
    }
    if (this._fitGaveUp) return;
    const msg = await this._command("Emulation.setDeviceMetricsOverride", {
      width: want.width,
      height: want.height,
      deviceScaleFactor: want.deviceScaleFactor,
      mobile: false
    });
    if (msg?.error) {
      this.state.error = msg.error.message ?? "fit failed";
      return;
    }
    this._appliedFit = want;
    this._clearedOnce = false;
    this.state.fitted = true;
    this._fitBaseline = null;
    this._lastViewportAt = 0;
    await this._refreshViewport();
    const vp = this.state.viewport;
    if (!(vp.width > 0 && vp.height > 0)) return;
    const drift = this._fitDriftAt;
    if (drift && Math.abs(vp.width - drift.width) < FIT_DRIFT_PX && Math.abs(vp.height - drift.height) < FIT_DRIFT_PX) {
      this.state.fitted = false;
      this._appliedFit = null;
      this._countFitDrift();
      return;
    }
    this._fitBaseline = { width: vp.width, height: vp.height };
    this._fitDriftAt = null;
  }

  _countFitDrift() {
    this._fitDriftCount += 1;
    if (this._fitDriftCount <= FIT_DRIFT_LIMIT) return;
    this._fitGaveUp = true;
    this.state.error =
      `贴合反复被清掉（${this._fitDriftCount} 次），已停止重发：` +
      "多半有第二个程序在操作同一只浏览器（别并挂第二个 host），也可能是真窗口里改了页面缩放。";
  }

  _checkFitDrift() {
    const base = this._fitBaseline;
    if (this._appliedFit === null || base === null) return;
    const vp = this.state.viewport;
    if (Math.abs(vp.width - base.width) < FIT_DRIFT_PX && Math.abs(vp.height - base.height) < FIT_DRIFT_PX) {
      this._fitDriftCount = 0;
      return;
    }
    this._appliedFit = null;
    this._fitBaseline = null;
    this._fitDriftAt = { width: vp.width, height: vp.height };
    this.state.fitted = false;
    this._countFitDrift();
  }

  async _pollFrame() {
    const msg = await this._command("Page.captureScreenshot", { format: "jpeg", quality: this.quality, fromSurface: true });
    let data = msg?.result?.data;
    if (!(typeof data === "string" && data.length > 0) && this.state.headless === false) {
      data = (await this._command("Page.captureScreenshot", { format: "jpeg", quality: this.quality, fromSurface: false }))?.result?.data;
    }
    if (typeof data === "string" && data.length > 0) {
      const buf = Buffer.from(data, "base64");
      if (buf.length > 0) {
        this.state.frameMode = "poll";
        this._publish(buf);
      }
    }
  }

  async _refreshViewport() {
    const now = Date.now();
    if (now - (this._lastViewportAt ?? 0) < VIEWPORT_REFRESH_MS) return;
    this._lastViewportAt = now;
    const msg = await this._command("Runtime.evaluate", {
      expression: "JSON.stringify({w:innerWidth,h:innerHeight})",
      returnByValue: true
    });
    let viewport;
    try {
      viewport = JSON.parse(msg?.result?.result?.value ?? "{}");
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    if (viewport?.w > 0 && viewport.h > 0) {
      this.state.viewport = { width: Math.round(viewport.w), height: Math.round(viewport.h) };
      this._checkFitDrift();
    }
  }

  async tick() {
    try {
      const ok = await this._ensureConnected();
      if (!ok) {
        if (this.state.launching && Date.now() - this._launchingSince > LAUNCH_TIMEOUT_MS) {
          this.state.launching = false;
          this.state.error = `浏览器启动超时：端口 ${this.port} 未就绪（检查是否有别的实例占用 ${this.name} profile）`;
        }
        if (this.state.risk === null && this._everConnected && this._watch && !this.state.launching && Date.now() - this._relaunchAt > 10000) {
          this._relaunchAt = Date.now();
          await this.launch();
        }
        return;
      }
      await this._applyFit();
      const now = Date.now();
      this.state.busy = readBusyLock(this.name, now);
      const stalled = now - this._lastScreencastAt > SCREENCAST_STALL_MS;
      if (stalled && this._subscribers.size > 0 && now - this._lastPollAt > 700) {
        this._lastPollAt = now;
        await this._pollFrame();
        if (now - this._lastScreencastAt > SCREENCAST_STALL_MS * 4) await this._startScreencast();
      }
      await this._refreshViewport();
    } catch (error) {
      this.state.error = String(error?.message ?? error);
      this.state.connected = false;
    }
  }

  _toPageXY(nx, ny) {
    const vw = this.state.viewport.width || 1280;
    const vh = this.state.viewport.height || 900;
    return {
      x: Math.max(0, Math.min(vw, clampNum(nx, 0, -1, 2) * vw)),
      y: Math.max(0, Math.min(vh, clampNum(ny, 0, -1, 2) * vh))
    };
  }

  dispatchInput(events) {
    if (!Array.isArray(events)) return 0;
    let sent = 0;
    for (const ev of events.slice(0, 200)) {
      if (!ev || typeof ev !== "object") continue;
      if (ev.kind === "mouse") {
        const { x, y } = this._toPageXY(ev.nx, ev.ny);
        const vw = this.state.viewport.width || 1280;
        const vh = this.state.viewport.height || 900;
        const params = {
          type: ev.type,
          x,
          y,
          button: ev.button ?? "none",
          buttons: clampInt(ev.buttons, 0, 0, 31),
          clickCount: clampInt(ev.clickCount, 0, 0, 3),
          modifiers: clampInt(ev.modifiers, 0, 0, 15)
        };
        if (ev.type === "mouseWheel") {
          params.deltaX = clampNum(ev.ndx, 0, -10, 10) * vw;
          params.deltaY = clampNum(ev.ndy, 0, -10, 10) * vh;
        }
        if (params.buttons > 0) params.force = 0.5;
        this._command("Input.dispatchMouseEvent", params);
        sent += 1;
        continue;
      }
      if (ev.kind === "key") {
        this._command("Input.dispatchKeyEvent", {
          type: ev.type,
          key: typeof ev.key === "string" ? ev.key : undefined,
          code: typeof ev.code === "string" ? ev.code : undefined,
          windowsVirtualKeyCode: clampInt(ev.keyCode, 0, 0, 255),
          nativeVirtualKeyCode: clampInt(ev.keyCode, 0, 0, 255),
          text: typeof ev.text === "string" ? ev.text : undefined,
          unmodifiedText: typeof ev.text === "string" ? ev.text : undefined,
          autoRepeat: ev.autoRepeat === true,
          isKeypad: ev.isKeypad === true,
          location: clampInt(ev.location, 0, 0, 3),
          modifiers: clampInt(ev.modifiers, 0, 0, 15)
        });
        sent += 1;
        continue;
      }
      if (ev.kind === "text" && typeof ev.text === "string" && ev.text.length > 0) {
        this._command("Input.insertText", { text: ev.text.slice(0, 4096) });
        sent += 1;
      }
    }
    return sent;
  }

  async navigate(url) {
    if (typeof url !== "string" || url.length === 0) return { ok: false, error: "empty url" };
    const target = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
    const msg = await this._command("Page.navigate", { url: target });
    return msg?.error ? { ok: false, error: msg.error.message } : { ok: true };
  }

  async reload() {
    await this._command("Page.reload", {});
    return { ok: true };
  }

  async history(delta) {
    const msg = await this._command("Page.getNavigationHistory", {});
    const entries = msg?.result?.entries;
    const index = msg?.result?.currentIndex;
    if (!Array.isArray(entries) || typeof index !== "number") return { ok: false, error: "no history" };
    const next = index + delta;
    if (next < 0 || next >= entries.length) return { ok: false, error: "history boundary" };
    await this._command("Page.navigateToHistoryEntry", { entryId: entries[next].id });
    return { ok: true };
  }

  async bringToFront() {
    await this._command("Page.bringToFront", {});
    return { ok: true };
  }

  async newTab(url) {
    const target = typeof url === "string" && url.length > 0 ? url : this.homeUrl;
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(target)}`, { method: "PUT" });
      if (!res.ok) return { ok: false, error: `new tab: HTTP ${res.status}` };
      const created = await res.json();
      this._lastListAt = 0;
      if (created?.id) this.setTarget(created.id);
      return { ok: true, id: created?.id ?? null };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  async closeTab(pageId) {
    if (typeof pageId !== "string" || pageId.length === 0) return { ok: false, error: "no pageId" };
    try {
      await fetch(`http://127.0.0.1:${this.port}/json/close/${encodeURIComponent(pageId)}`);
      if (this._targetOverride === pageId) this._targetOverride = null;
      this._lastListAt = 0;
      this._dropConnection();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  async launch(hidden = null) {
    if (this.state.connected) return { ok: true, already: true };
    if (await this._probe()) return { ok: true, already: true };
    if (!this.userDataDir) return { ok: false, error: `源「${this.name}」未配置 userDataDir，无法拉起浏览器` };
    const exe = findChromeExecutable();
    if (!exe) return { ok: false, error: "未找到本机 Chrome/Edge：请设置 CHROME_PATH" };
    const args = [
      ...CHROME_LAUNCH_ARGS,
      ...((hidden ?? hiddenModeEnabled(this.defaultHidden)) ? HIDDEN_LAUNCH_ARGS : HEADFUL_LAUNCH_ARGS),
      `--user-data-dir=${this.userDataDir}`,
      `--remote-debugging-port=${this.port}`,
      this.homeUrl
    ];
    try {
      const proc = spawn(exe, args, { detached: true, stdio: "ignore", env: process.env });
      proc.unref();
      this.state.launching = true;
      this._launchingSince = Date.now();
      this.state.error = null;
      return { ok: true, pid: proc.pid ?? null };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  dispose() {
    this._streamStop?.();
    this._streamStop = null;
    this._subscribers.clear();
    if (this._appliedFit !== null) {
      this._command("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 0, mobile: false });
      this._command("Emulation.clearDeviceMetricsOverride", {});
      this._command("Page.stopScreencast", {});
      this._resetFitCache();
      this.state.fitted = false;
    }
    this._dropConnection();
    for (const { resolve: done, timer: t } of this._pending.values()) {
      clearTimeout(t);
      done({ error: { message: "disposed" } });
    }
    this._pending.clear();
  }
}

function sourceNameFrom(url) {
  const name = url.searchParams.get("source");
  return typeof name === "string" && name.length > 0 ? name : "boss";
}

function readJsonBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const MJPEG_BOUNDARY = "rcpframe";
const STREAM_STALL_MS = 8000;

function streamMjpeg(mirror, req, res) {
  res.writeHead(200, {
    "content-type": `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
    "cache-control": "no-store, no-transform",
    connection: "close",
    pragma: "no-cache"
  });
  let backedUp = false;
  let backedUpSince = 0;
  res.on("drain", () => {
    backedUp = false;
    backedUpSince = 0;
  });
  let unsubscribe = () => {};
  const stop = () => {
    unsubscribe();
    mirror.releaseStream(stop);
    try {
      res.end();
    } catch { }
  };
  mirror.takeoverStream(stop);
  unsubscribe = mirror.subscribe((buf) => {
    if (res.writableEnded) return;
    if (backedUp) {
      if (Date.now() - backedUpSince > STREAM_STALL_MS) stop();
      return;
    }
    const head = `--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`;
    res.write(head);
    const ok = res.write(buf);
    res.write("\r\n");
    if (!ok) {
      backedUp = true;
      backedUpSince = Date.now();
    }
  });
  req.on("close", stop);
  req.on("error", stop);
  res.on("error", stop);
}

/**
 * @param mirrors - 各浏览器源的 BrowserMirror 列表。
 */
function makeRouteHandler(mirrors) {
  const pick = (url) => mirrors.find((m) => m.name === sourceNameFrom(url)) ?? mirrors[0];
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://dsh.local");
    const pathname = url.pathname;
    const mirror = pick(url);

    if (pathname.endsWith("/state.json")) {
      sendJson(res, 200, { sources: mirrors.map((m) => m.state), ts: Date.now() });
      return;
    }
    if (pathname.endsWith("/stream.mjpg")) {
      if (!mirror) {
        sendJson(res, 404, { ok: false, error: "no source" });
        return;
      }
      streamMjpeg(mirror, req, res);
      return;
    }
    if (pathname.endsWith("/frame.jpg")) {
      const frame = mirror?.frame;
      if (!frame) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end(`no frame yet for source "${mirror?.name ?? sourceNameFrom(url)}"`);
        return;
      }
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store", "content-length": frame.length });
      res.end(frame);
      return;
    }
    if (pathname.endsWith("/input")) {
      const body = await readJsonBody(req);
      if (body === null || !mirror) {
        sendJson(res, 400, { ok: false, error: "bad input body" });
        return;
      }
      const sent = mirror.dispatchInput(body.events);
      sendJson(res, 200, { ok: true, sent, viewport: mirror.state.viewport });
      return;
    }
    if (pathname.endsWith("/control")) {
      const body = req.method === "POST" ? await readJsonBody(req) : {};
      if (body === null || !mirror) {
        sendJson(res, 400, { ok: false, error: "bad control body" });
        return;
      }
      const action = String(body.action ?? url.searchParams.get("action") ?? "");
      let result = { ok: false, error: `unknown action "${action}"` };
      if (mirror.state.risk !== null && !RISK_ALLOWED_ACTIONS.has(action)) {
        sendJson(res, 409, {
          ok: false,
          error: `已因风控页熔断（${mirror.state.risk.url}）：「${action}」会对招聘站产生新的访问，已拒绝。人工处理完再解除。`
        });
        return;
      }
      if (action === "clear-risk") result = mirror.clearRisk();
      else if (action === "launch") result = await mirror.launch();
      else if (action === "navigate") result = await mirror.navigate(body.url);
      else if (action === "reload") result = await mirror.reload();
      else if (action === "back") result = await mirror.history(-1);
      else if (action === "forward") result = await mirror.history(1);
      else if (action === "activate") result = await mirror.bringToFront();
      else if (action === "new-tab") result = await mirror.newTab(body.url);
      else if (action === "close-tab") result = await mirror.closeTab(body.pageId);
      else if (action === "set-target") {
        mirror.setTarget(body.pageId);
        result = { ok: true };
      } else if (action === "fit") {
        mirror.requestFit(body.width, body.height, body.deviceScaleFactor);
        result = { ok: true };
      } else if (action === "unfit") {
        mirror.requestFit(0, 0, 1);
        result = { ok: true };
      } else if (action === "watch") {
        mirror.setWatch(body.on === true);
        result = { ok: true };
      }
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }
    if (pathname.endsWith("/set-target")) {
      mirror?.setTarget(url.searchParams.get("pageId"));
      sendJson(res, 200, { ok: true });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  };
}

/**
 * @param ctx - cordis 上下文。
 * @param rawConfig - profile 补丁里该 entry 的 config。
 */
export function apply(ctx, rawConfig = {}) {
  const config = rawConfig ?? {};
  const sources = normalizeSources(config.sources);
  const intervalMs = clampInt(config.watchdogIntervalMs ?? config.frameIntervalMs, 700, 200, 30000);
  const mirrors = sources.map((source) => new BrowserMirror(source, config));

  const tick = () => {
    for (const mirror of mirrors) void mirror.tick();
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 200)?.unref?.();

  if (typeof ctx.inject === "function") {
    ctx.inject({ webServer: {} }, (webCtx) => {
      webCtx.effect(() => {
        const disposeRoute = webCtx.webServer.register({
          kind: "prefix",
          path: "/plugins/recruiting-view",
          handler: makeRouteHandler(mirrors)
        });
        return () => {
          disposeRoute?.();
        };
      }, "recruiting-copilot: view routes");
    });
  }

  ctx.effect?.(() => () => {
    clearInterval(timer);
    for (const mirror of mirrors) mirror.dispose();
  }, "recruiting-copilot: browser mirror");
}

export { NAME, inject, normalizeSources, hiddenModeEnabled, readHeadless, streamMjpeg, readBusyLock, BUSY_DIR };
