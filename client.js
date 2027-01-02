window.__ModuleLoader__.load({
  id: 'recruiting-copilot',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    let react = require('react');
    const h = react.createElement;

    const BASE = '/plugins/recruiting-view';
    const MIN_W = 360;
    const WIDTH_KEY = 'rcp.panel.width';
    const COLLAPSED_KEY = 'rcp.panel.collapsed';
    const FIXED_VIEWPORT = {
      boss: { width: 958, height: 1149 },
      liepin: { width: 1440, height: 1149 },
    };
    const DEFAULT_VIEWPORT = FIXED_VIEWPORT.boss;

    const EMPTY_HINT = {
      boss: '用 boss-cli 同一用户数据目录和调试端口，登录态通用',
      liepin:
        '需要 liepin-cli 支持固定调试端口 53471（旧版本用随机端口，面板接管不了，' +
        '先跑 npm update -g @viyzhu/liepin-cli）；版本已够就点上面的按钮启动',
    };

    const css = [
      '#root{margin-right:var(--rcp-dock-width,0px);transition:margin-right var(--ds-transition-duration-slow,.3s) var(--ds-ease-in-out,ease)}',
      "body[data-rcp-dragging='true'] #root{transition:none}",
      '@media (prefers-reduced-motion:reduce){#root{transition:none}}',
      '.rcp-panel{position:fixed;z-index:60;display:flex;flex-direction:column;box-sizing:border-box;border-left:1px solid var(--dsw-alias-border-l2,#333);background:var(--dsw-alias-bg-layer-1,#1b1b1f);overflow:hidden}',
      ".rcp-panel[data-mode='side']{right:0;top:0;bottom:0;min-width:360px;max-width:92vw}",
      ".rcp-panel[data-mode='max']{left:0;right:0;top:0;bottom:0;width:auto!important;border-left:none}",
      '.rcp-head{display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,#26262b);flex:none}',
      '.rcp-title{font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary,#eee);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px;flex:none}',
      '.rcp-spacer{flex:1}',
      '.rcp-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-state-error-primary,#f2574b)}',
      ".rcp-dot[data-ok='true']{background:var(--dsw-alias-state-success-primary,#3fb68b)}",
      '.rcp-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border:1px solid transparent;background:0 0;color:var(--dsw-alias-label-secondary,#b8b8c0);cursor:pointer;font-size:13px;line-height:1;padding:0 5px;border-radius:6px}',
      '.rcp-btn:hover{color:var(--dsw-alias-label-primary,#eee);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}',
      ".rcp-btn[data-on='true']{color:var(--dsw-alias-label-primary,#eee);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));border-color:var(--dsw-alias-border-l2,#3a3a42)}",
      '.rcp-btn:disabled{opacity:.35;cursor:default;background:0 0}',
      '.rcp-addr{flex:1;min-width:60px;height:24px;font-size:11px;line-height:22px;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,#26262b);background:var(--dsw-alias-bg-layer-2,#141417);color:var(--dsw-alias-label-secondary,#b8b8c0);font-family:var(--ds-font-family-code,ui-monospace,monospace);outline:0}',
      '.rcp-addr:focus{border-color:var(--dsw-alias-border-l3,#4a4a55);color:var(--dsw-alias-label-primary,#eee)}',
      '.rcp-pages{flex:none;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,#26262b);display:flex;gap:4px;overflow-x:auto;scrollbar-width:thin}',
      '.rcp-page{flex:none;display:flex;align-items:center;gap:4px;max-width:220px;font-size:11px;line-height:20px;padding:0 4px 0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,#26262b);color:var(--dsw-alias-label-secondary,#b8b8c0);cursor:pointer;background:0 0;white-space:nowrap}',
      '.rcp-page span{overflow:hidden;text-overflow:ellipsis;max-width:170px}',
      ".rcp-page[data-active='true']{color:var(--dsw-alias-label-primary,#eee);border-color:var(--dsw-alias-border-l2,#3a3a42);background:var(--dsw-alias-bg-module-platform,#26262b)}",
      '.rcp-x{opacity:.45;padding:0 3px;border-radius:4px;cursor:pointer}',
      '.rcp-x:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}',
      '.rcp-busy{color:var(--dsw-alias-state-warning-primary,#e0a458)}',
      '.rcp-notice{padding:6px 10px;font-size:12px;line-height:1.5;color:#f0d8a8;background:#3a2f1c;border-bottom:1px solid #4d3f26;cursor:pointer}',
      '.rcp-risk{padding:8px 10px;font-size:12px;line-height:1.6;color:#ffd9d9;background:#4a1f1f;border-bottom:1px solid #6b2b2b;display:flex;flex-direction:column;gap:6px;align-items:flex-start}',
      '.rcp-risk-hint{opacity:.85}',
      '.rcp-body{flex:1;min-height:0;position:relative;background:var(--dsw-alias-bg-layer-3,#0b0b0d);overflow:hidden;outline:0}',
      '.rcp-body img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block;user-select:none;-webkit-user-drag:none}',
      ".rcp-body[data-live='true']{cursor:default}",
      '.rcp-focus{position:absolute;inset:0;pointer-events:none;border:2px solid transparent;border-radius:2px;transition:border-color .15s}',
      ".rcp-body[data-focus='true'] .rcp-focus{border-color:var(--dsw-alias-state-success-primary,#3fb68b)}",
      '.rcp-ime{position:absolute;width:2px;height:16px;opacity:0;border:0;padding:0;margin:0;background:0 0;color:transparent;resize:none;outline:0;pointer-events:none;overflow:hidden}',
      '.rcp-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--dsw-alias-label-tertiary,#8a8a93);font-size:12px;text-align:center;padding:20px}',
      '.rcp-empty-icon{font-size:30px;line-height:1}',
      '.rcp-empty-title{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary,#eee)}',
      '.rcp-cta{border:1px solid transparent;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4176e6));color:var(--dsw-alias-label-primary-foreground,#fff);border-radius:8px;padding:6px 14px;font-size:12px;cursor:pointer}',
      '.rcp-cta:hover{background:var(--dsw-alias-button-primary-hover,#2f4c8f)}',
      '.rcp-foot{flex:none;display:flex;align-items:center;gap:8px;padding:3px 8px;border-top:1px solid var(--dsw-alias-border-l1,#26262b);font-size:10px;color:var(--dsw-alias-label-tertiary,#8a8a93);font-family:var(--ds-font-family-code,ui-monospace,monospace)}',
      '.rcp-resizer{position:absolute;left:-4px;top:0;bottom:0;width:8px;cursor:col-resize;z-index:2}',
      '.rcp-pill{position:fixed;right:0;top:40%;z-index:60;display:flex;align-items:center;gap:6px;padding:10px 10px 10px 12px;border:1px solid var(--dsw-alias-border-l2,#333);border-right:0;border-radius:12px 0 0 12px;background:var(--dsw-alias-bg-layer-1,#1b1b1f);color:var(--dsw-alias-label-secondary,#b8b8c0);cursor:pointer;font-size:12px;box-shadow:var(--dsw-shadow-lv2,0 4px 12px rgba(0,0,0,.2))}',
    ].join('\n');
    const tagId = 'recruiting-copilot/BrowserPanel.css';
    if (
      typeof document !== 'undefined' &&
      document.querySelector(
        'style[data-plugin-css=' + JSON.stringify(tagId) + ']',
      ) === null
    ) {
      const tag = document.createElement('style');
      tag.dataset.plugin = 'recruiting-copilot';
      tag.dataset.pluginCss = tagId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    function makeInputQueue(source) {
      let queue = [];
      let flying = false;
      const flush = () => {
        if (flying || queue.length === 0) return;
        const events = queue;
        queue = [];
        flying = true;
        fetch(`${BASE}/input?source=${encodeURIComponent(source())}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ events }),
        })
          .catch(() => {})
          .finally(() => {
            flying = false;
            if (queue.length > 0) flush();
          });
      };
      return {
        push(ev) {
          const last = queue[queue.length - 1];
          if (
            ev.kind === 'mouse' &&
            ev.type === 'mouseMoved' &&
            last &&
            last.kind === 'mouse' &&
            last.type === 'mouseMoved'
          ) {
            queue[queue.length - 1] = ev;
          } else {
            queue.push(ev);
          }
          flush();
        },
      };
    }

    function modifiersOf(e) {
      return (
        (e.altKey ? 1 : 0) |
        (e.ctrlKey ? 2 : 0) |
        (e.metaKey ? 4 : 0) |
        (e.shiftKey ? 8 : 0)
      );
    }

    function normalize(e, box, img) {
      const rect = box.getBoundingClientRect();
      const natW = img?.naturalWidth || 0;
      const natH = img?.naturalHeight || 0;
      let dispW = rect.width;
      let dispH = rect.height;
      let offX = 0;
      let offY = 0;
      if (natW > 0 && natH > 0) {
        const scale = Math.min(rect.width / natW, rect.height / natH);
        dispW = natW * scale;
        dispH = natH * scale;
        offX = (rect.width - dispW) / 2;
        offY = (rect.height - dispH) / 2;
      }
      return {
        nx: dispW > 0 ? (e.clientX - rect.left - offX) / dispW : 0,
        ny: dispH > 0 ? (e.clientY - rect.top - offY) / dispH : 0,
        dispW,
        dispH,
      };
    }

    const BUTTONS = ['left', 'middle', 'right', 'back', 'forward'];

    function readStoredCollapsed() {
      try {
        return localStorage.getItem(COLLAPSED_KEY) !== '0';
      } catch {
        return true;
      }
    }

    function readStoredWidth() {
      try {
        const saved = Number.parseInt(localStorage.getItem(WIDTH_KEY), 10);
        if (Number.isFinite(saved) && saved >= MIN_W)
          return Math.min(saved, Math.floor(window.innerWidth * 0.92));
      } catch {}
      return Math.min(Math.round(window.innerWidth * 0.42), 720);
    }

    function BrowserPanel() {
      const [state, setState] = react.useState(null);
      const [notice, setNotice] = react.useState(null);
      const [activeSource, setActiveSource] = react.useState('boss');
      const [collapsed, setCollapsed] = react.useState(readStoredCollapsed);
      const [mode, setMode] = react.useState('side');
      const [width, setWidth] = react.useState(readStoredWidth);
      const [fit, setFit] = react.useState(true);
      const [interactive, setInteractive] = react.useState(false);
      const [focused, setFocused] = react.useState(false);
      const [addr, setAddr] = react.useState('');
      const [addrDirty, setAddrDirty] = react.useState(false);
      const [streamKey, setStreamKey] = react.useState(0);

      const bodyRef = react.useRef(null);
      const imgRef = react.useRef(null);
      const setImgEl = react.useCallback((el) => {
        const prev = imgRef.current;
        if (prev !== null && prev !== el) {
          try {
            prev.src = '';
            prev.removeAttribute('src');
          } catch {}
        }
        imgRef.current = el;
      }, []);
      const imeRef = react.useRef(null);
      const dragging = react.useRef(false);
      const sourceRef = react.useRef(activeSource);
      sourceRef.current = activeSource;
      const queueRef = react.useRef(null);
      if (queueRef.current === null)
        queueRef.current = makeInputQueue(() => sourceRef.current);

      const control = react.useCallback((action, payload) => {
        return fetch(
          `${BASE}/control?source=${encodeURIComponent(sourceRef.current)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(Object.assign({ action }, payload ?? {})),
          },
        )
          .then((r) => r.json())
          .catch(() => ({ ok: false }));
      }, []);

      react.useEffect(() => {
        let alive = true;
        const loadState = () => {
          fetch(`${BASE}/state.json`, { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (alive && data) setState(data);
            })
            .catch(() => {});
        };
        loadState();
        const timer = setInterval(loadState, 1500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      react.useEffect(() => {
        const dock = mode === 'side' && !collapsed ? Math.round(width) : 0;
        document.documentElement.style.setProperty(
          '--rcp-dock-width',
          `${dock}px`,
        );
        return () => {
          document.documentElement.style.removeProperty('--rcp-dock-width');
        };
      }, [mode, collapsed, width]);

      react.useEffect(() => {
        try {
          localStorage.setItem(WIDTH_KEY, String(width));
        } catch {}
      }, [width]);

      react.useEffect(() => {
        try {
          localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
        } catch {}
      }, [collapsed]);

      react.useEffect(() => {
        control('watch', { on: !collapsed });
        return () => {
          control('watch', { on: false });
        };
      }, [collapsed, control]);

      const sources = (state?.sources ?? []).filter((s) => s != null);
      const active = sources.find((s) => s.name === activeSource) ?? sources[0];
      const sourceName = active?.name ?? 'boss';
      const pages = active?.pages ?? [];
      const connected = active?.connected === true;
      const launching = active?.launching === true;
      const viewport = active?.viewport ?? { width: 0, height: 0 };

      react.useEffect(() => {
        if (!addrDirty) setAddr(active?.targetUrl ?? '');
      }, [active?.targetUrl, addrDirty]);

      react.useEffect(() => {
        if (!fit) {
          control('unfit');
          return undefined;
        }
        const vp = FIXED_VIEWPORT[sourceName] ?? DEFAULT_VIEWPORT;
        control('fit', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: Math.min(
            Math.max(window.devicePixelRatio || 1, 1),
            2,
          ),
        });
      }, [fit, collapsed, mode, control, sourceName]);

      react.useEffect(() => {
        if (connected) setStreamKey((k) => k + 1);
      }, [connected, sourceName]);

      react.useEffect(() => {
        const onMove = (e) => {
          if (!dragging.current) return;
          setWidth(
            Math.min(
              Math.max(window.innerWidth - e.clientX, MIN_W),
              Math.floor(window.innerWidth * 0.92),
            ),
          );
        };
        const onUp = () => {
          dragging.current = false;
          document.body.removeAttribute('data-rcp-dragging');
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          document.body.removeAttribute('data-rcp-dragging');
        };
      }, []);

      const sendMouse = react.useCallback((type, e, extra) => {
        const box = bodyRef.current;
        if (!box) return;
        const { nx, ny, dispW, dispH } = normalize(e, box, imgRef.current);
        const ev = {
          kind: 'mouse',
          type,
          nx,
          ny,
          button:
            type === 'mouseMoved' && e.buttons === 0
              ? 'none'
              : (BUTTONS[e.button] ?? 'left'),
          buttons: e.buttons ?? 0,
          clickCount:
            type === 'mousePressed' || type === 'mouseReleased'
              ? e.detail || 1
              : 0,
          modifiers: modifiersOf(e),
        };
        if (type === 'mouseWheel') {
          ev.button = 'none';
          ev.ndx = dispW > 0 ? extra.deltaX / dispW : 0;
          ev.ndy = dispH > 0 ? extra.deltaY / dispH : 0;
        }
        queueRef.current.push(ev);
      }, []);

      const focusIme = react.useCallback((e) => {
        const ime = imeRef.current;
        const box = bodyRef.current;
        if (!ime || !box) return;
        if (e) {
          const rect = box.getBoundingClientRect();
          ime.style.left = `${Math.round(e.clientX - rect.left)}px`;
          ime.style.top = `${Math.round(e.clientY - rect.top)}px`;
        }
        ime.focus({ preventScroll: true });
      }, []);

      const onMouseDown = react.useCallback(
        (e) => {
          if (!interactive || !connected) return;
          e.preventDefault();
          focusIme(e);
          sendMouse('mousePressed', e);
        },
        [interactive, connected, focusIme, sendMouse],
      );

      const onMouseMove = react.useCallback(
        (e) => {
          if (!interactive || !connected) return;
          sendMouse('mouseMoved', e);
        },
        [interactive, connected, sendMouse],
      );

      const onMouseUp = react.useCallback(
        (e) => {
          if (!interactive || !connected) return;
          e.preventDefault();
          sendMouse('mouseReleased', e);
        },
        [interactive, connected, sendMouse],
      );

      // wheel 要用非 passive 监听才能 preventDefault，React 的 onWheel 是 passive
      react.useEffect(() => {
        const box = bodyRef.current;
        if (!box) return undefined;
        const onWheel = (e) => {
          if (!interactive || !connected) return;
          e.preventDefault();
          sendMouse('mouseWheel', e, { deltaX: e.deltaX, deltaY: e.deltaY });
        };
        box.addEventListener('wheel', onWheel, { passive: false });
        return () => box.removeEventListener('wheel', onWheel);
      }, [interactive, connected, sendMouse]);

      const onKey = react.useCallback(
        (e, type) => {
          if (!interactive || !connected) return;
          if (e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          e.stopPropagation();
          const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey;
          queueRef.current.push({
            kind: 'key',
            type:
              type === 'down'
                ? printable
                  ? 'keyDown'
                  : 'rawKeyDown'
                : 'keyUp',
            key: e.key,
            code: e.code,
            keyCode: e.keyCode || e.which || 0,
            text: type === 'down' && printable ? e.key : undefined,
            autoRepeat: e.repeat === true,
            location: e.location ?? 0,
            modifiers: modifiersOf(e),
          });
        },
        [interactive, connected],
      );

      const onCompositionEnd = react.useCallback((e) => {
        const text = e.data ?? '';
        if (text.length > 0) queueRef.current.push({ kind: 'text', text });
        if (imeRef.current) imeRef.current.value = '';
      }, []);

      const onPaste = react.useCallback(
        (e) => {
          if (!interactive || !connected) return;
          const text = e.clipboardData?.getData('text') ?? '';
          e.preventDefault();
          if (text.length > 0) queueRef.current.push({ kind: 'text', text });
        },
        [interactive, connected],
      );

      const submitAddr = react.useCallback(
        (e) => {
          e.preventDefault();
          setAddrDirty(false);
          control('navigate', { url: addr });
        },
        [addr, control],
      );

      if (collapsed) {
        return h(
          'div',
          {
            className: 'rcp-pill',
            onClick: () => setCollapsed(false),
            title: '展开招聘浏览器',
          },
          '▶ 招聘浏览器',
        );
      }

      const btn = (label, title, onClick, extra) =>
        h(
          'button',
          Object.assign(
            { className: 'rcp-btn', title, onClick, key: title },
            extra ?? {},
          ),
          label,
        );

      const head = h(
        'div',
        { className: 'rcp-head' },
        h('span', { className: 'rcp-dot', 'data-ok': String(connected) }),
        h(
          'span',
          { className: 'rcp-title', title: active?.targetTitle ?? sourceName },
          active?.targetTitle || sourceName,
        ),
        btn('←', '后退', () => control('back'), { disabled: !connected }),
        btn('→', '前进', () => control('forward'), { disabled: !connected }),
        btn('⟳', '刷新', () => control('reload'), { disabled: !connected }),
        h(
          'form',
          {
            className: 'rcp-spacer',
            style: { display: 'flex' },
            onSubmit: submitAddr,
          },
          h('input', {
            className: 'rcp-addr',
            value: addr,
            placeholder: connected ? '输入网址回车跳转' : '浏览器未连接',
            spellCheck: false,
            disabled: !connected,
            onChange: (e) => {
              setAddr(e.target.value);
              setAddrDirty(true);
            },
            onBlur: () => setAddrDirty(false),
          }),
        ),
        btn('＋', '新标签页', () => control('new-tab'), {
          disabled: !connected,
        }),
        btn(
          interactive ? '🖱' : '🔒',
          interactive
            ? '可操作（点画面直接操作浏览器）'
            : '只读（点击不再传给浏览器）',
          () => setInteractive((v) => !v),
          { 'data-on': String(interactive) },
        ),
        btn(
          '贴合',
          '贴合：页面视口固定 958×1149（截得全）；关掉则显示浏览器真实窗口画面',
          () => setFit((v) => !v),
          { 'data-on': String(fit) },
        ),
        btn(
          mode === 'max' ? '⇲' : '⇱',
          mode === 'max' ? '还原为右侧面板' : '放大到整屏',
          () => setMode((m) => (m === 'max' ? 'side' : 'max')),
        ),
        btn('—', '折叠', () => setCollapsed(true)),
      );

      const tabs = h(
        'div',
        { className: 'rcp-pages' },
        sources.length > 1
          ? sources.map((s) =>
              h(
                'button',
                {
                  key: `src-${s.name}`,
                  className: 'rcp-page',
                  'data-active': String(s.name === sourceName),
                  onClick: () => setActiveSource(s.name),
                },
                h('span', null, s.name),
              ),
            )
          : null,
        pages.map((p) =>
          h(
            'div',
            {
              key: p.id,
              className: 'rcp-page',
              'data-active': String(p.id === active?.targetId),
              title: p.url,
              onClick: () => control('set-target', { pageId: p.id }),
            },
            h('span', null, p.title || p.url || 'untitled'),
            h(
              'span',
              {
                className: 'rcp-x',
                title: '关闭标签',
                onClick: (e) => {
                  e.stopPropagation();
                  control('close-tab', { pageId: p.id });
                },
              },
              '×',
            ),
          ),
        ),
      );

      const body = h(
        'div',
        {
          className: 'rcp-body',
          ref: bodyRef,
          'data-live': String(connected && interactive),
          'data-focus': String(focused && interactive),
          onMouseDown,
          onMouseMove,
          onMouseUp,
          onContextMenu: (e) => e.preventDefault(),
        },
        connected
          ? h('img', {
              key: `${sourceName}-${streamKey}`,
              ref: setImgEl,
              src: `${BASE}/stream.mjpg?source=${encodeURIComponent(sourceName)}&k=${streamKey}`,
              alt: 'browser',
              draggable: false,
            })
          : h(
              'div',
              { className: 'rcp-empty' },
              h('span', { className: 'rcp-empty-icon' }, '🌐'),
              h(
                'span',
                { className: 'rcp-empty-title' },
                launching ? '正在启动浏览器…' : '浏览器未运行',
              ),
              h(
                'button',
                {
                  className: 'rcp-cta',
                  onClick: () =>
                    control('launch').then(() =>
                      setTimeout(() => setStreamKey((k) => k + 1), 1500),
                    ),
                },
                launching ? '启动中…' : '在这里启动浏览器',
              ),
              h(
                'span',
                { style: { opacity: 0.7 } },
                EMPTY_HINT[sourceName] ?? EMPTY_HINT.boss,
              ),
              active?.error
                ? h(
                    'span',
                    {
                      style: {
                        color: 'var(--dsw-alias-state-error-primary,#f2574b)',
                      },
                    },
                    String(active.error),
                  )
                : null,
            ),
        h('textarea', {
          ref: imeRef,
          className: 'rcp-ime',
          autoComplete: 'off',
          spellCheck: false,
          onKeyDown: (e) => onKey(e, 'down'),
          onKeyUp: (e) => onKey(e, 'up'),
          onCompositionEnd,
          onPaste,
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          onInput: (e) => {
            if (!e.nativeEvent.isComposing) e.target.value = '';
          },
        }),
        h('div', { className: 'rcp-focus' }),
      );

      const foot = h(
        'div',
        { className: 'rcp-foot' },
        h(
          'span',
          null,
          connected ? `${viewport.width}×${viewport.height}` : '—',
        ),
        h(
          'span',
          null,
          active?.frameMode === 'screencast'
            ? '推流'
            : active?.frameMode === 'poll'
              ? '轮询'
              : '空闲',
        ),
        h(
          'span',
          { title: '浏览器当前是无头还是有头窗口' },
          active?.headless === false
            ? '有头'
            : active?.headless === true
              ? '无头'
              : '—',
        ),
        active?.busy
          ? h(
              'span',
              {
                className: 'rcp-busy',
                title: `pid ${active.busy.pid}，已跑 ${Math.round(active.busy.ageMs / 1000)}s`,
              },
              `⏳ ${active.busy.command}`,
            )
          : null,
        h('span', { className: 'rcp-spacer' }),
        h(
          'span',
          {
            className: 'rcp-x',
            title: '把真实浏览器窗口唤到前台',
            onClick: () => control('activate'),
          },
          '唤起窗口',
        ),
      );

      return h(
        'div',
        {
          className: 'rcp-panel',
          'data-mode': mode,
          style: mode === 'side' ? { width } : undefined,
        },
        mode === 'side'
          ? h('div', {
              className: 'rcp-resizer',
              onMouseDown: () => {
                dragging.current = true;
                document.body.setAttribute('data-rcp-dragging', 'true');
              },
            })
          : null,
        head,
        active?.risk
          ? h(
              'div',
              { className: 'rcp-risk' },
              h('div', null, `已因风控/验证页停手：${active.risk.url}`),
              h(
                'div',
                { className: 'rcp-risk-hint' },
                '本源的自动动作已全停（不再自动重启浏览器、不重发贴合、拒绝导航与启动）。请在浏览器里人工处理完，再解除。',
              ),
              h(
                'button',
                {
                  className: 'rcp-btn',
                  onClick: async () => {
                    const res = await control('clear-risk');
                    if (!res?.ok && res?.error) setNotice(res.error);
                  },
                },
                '我已处理完，解除',
              ),
            )
          : null,
        notice
          ? h(
              'div',
              {
                className: 'rcp-notice',
                onClick: () => setNotice(null),
                title: '点掉这条提示',
              },
              notice,
            )
          : null,
        pages.length > 0 || sources.length > 1 ? tabs : null,
        body,
        foot,
      );
    }

    function apply(ctx) {
      // slots 是 cordis 服务，必须经 inject 才能访问；放子纤维里等服务就绪再注册。
      ctx.inject(['slots'], (ctx) => {
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'recruiting-view',
                priority: 0,
                label: '招聘浏览器',
              },
              BrowserPanel,
            ),
          'recruiting-copilot: browser panel',
        );
      });
    }

    exports.apply = apply;
    return module.exports;
  },
});
