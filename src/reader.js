// Factory-local source fragment. Uses only shell-shared React/Markdown modules and
// the public Conversation Chat snapshot; rendered transcript text is never Markdown.
function annotationReaderContent(ctx, sessionId, anchor) {
  try {
    var chat = ctx.uiConversation.binding(sessionId).target("chat").getSnapshot();
    var source = chat && chat.nodes.get(anchor.messageKey);
    if (!source || !source.data || !Array.isArray(source.data.blocks)) return [];
    var keys = anchor.sourceTurn && chat.locations
      ? chat.locations.getTurn(anchor.sourceTurn) : [anchor.messageKey];
    var result = [];
    var seen = new Set();
    for (var key of keys || []) {
      if (seen.has(key)) continue;
      seen.add(key);
      var node = chat.nodes.get(key);
      if (!node || (node.kind !== "assistant-step" && node.kind !== "assistant")) continue;
      var data = node.data;
      if (!data || data.status === "running" || !Array.isArray(data.blocks)) continue;
      var blocks = data.blocks.filter(function (block) {
        return block && block.kind === "text" && typeof block.text === "string" && block.text.trim();
      });
      if (blocks.length) result.push({ key: key, blocks: blocks });
    }
    // An unloaded/deleted source must not silently preview some other message.
    return result.some(function (entry) { return entry.key === anchor.messageKey; }) ? result : [];
  } catch (_) {
    return [];
  }
}

function createAnnotationReader(options) {
  var ctx = options.ctx;
  var React = options.React;
  var doc = options.document || document;
  var win = options.window || window;
  var storage;
  try { storage = options.storage || win.localStorage; } catch (_) {}
  var storageKey = "dsh-annotate/v2/reader-positions";
  var highlightName = "dsh-annotate-reader";
  var active = null;
  var style = null;
  var disposed = false;
  var positions = {};
  try { positions = JSON.parse(storage.getItem(storageKey) || "{}") || {}; } catch (_) {}
  if (typeof positions !== "object" || Array.isArray(positions)) positions = {};

  function ensureStyle() {
    if (style) return;
    style = doc.createElement("style");
    style.setAttribute("data-dsh-annotate", "reader-style");
    style.textContent = [
      '.dshAnnoReader{position:fixed;z-index:1375;display:flex;flex-direction:column;overflow:hidden;',
      'box-sizing:border-box;max-width:calc(100vw - 16px);padding:0;border-radius:8px;',
      'border:1px solid var(--dsw-alias-border-l2,#555);background:var(--dsw-alias-bg-layer-2,#26262a);',
      'color:var(--dsw-alias-label-primary,#e6e6e6);font:13px/1.6 var(--dsw-font-family,system-ui);',
      'box-shadow:0 8px 28px #0004;}',
      '.dshAnnoReaderGrip{flex:none;height:12px;cursor:move;touch-action:none;user-select:none;',
      'background:repeating-linear-gradient(90deg,currentColor 0 2px,transparent 2px 6px) center/24px 2px no-repeat;opacity:.35;}',
      '.dshAnnoReaderBody{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:8px 14px;',
      'white-space:normal;overflow-wrap:anywhere;}',
      '.dshAnnoReaderBody [data-code-block-banner]{display:none;}',
      // Official typography tokens are optional in minimal plugin/fixture shells.
      // Keep the official CodeBlock/highlighter DOM; only supply scoped fallbacks.
      '.dshAnnoReaderBody .md-code-block{',
      '--dsl-code-block-background:var(--dsw-alias-markdown-code-block,color-mix(in srgb,currentColor 6%,transparent));',
      '--dsl-code-block-content-font:var(--dsw-font-markdown-code-block,12px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace);',
      'background:var(--dsl-code-block-background);border:1px solid var(--dsw-alias-border-l2,#8884);border-radius:6px;}',
      '.dshAnnoReaderBody .md-code-block pre{white-space:pre;word-break:normal;overflow-wrap:normal;}',
      '.dshAnnoReaderBody code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);}',
      '.dshAnnoReaderBody [data-dsh-anno-reader-source]+[data-dsh-anno-reader-source]{margin-top:1em;}',
      '::highlight(dsh-annotate-reader){background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2d99ff) 28%,transparent);color:inherit;}'
    ].join("");
    doc.head.appendChild(style);
  }

  function bounds() {
    var bottom = win.innerHeight - 8;
    var seat = doc.querySelector("[data-composer-seat]");
    if (seat) {
      var rect = seat.getBoundingClientRect();
      if (rect.height && rect.top > 32) bottom = Math.min(bottom, rect.top - 8);
    }
    return { left: 8, top: 8, right: Math.max(8, win.innerWidth - 8), bottom: Math.max(16, bottom) };
  }

  function clamp(value, low, high) { return Math.max(low, Math.min(value, Math.max(low, high))); }

  function fit(current, left, top) {
    var box = bounds();
    current.card.style.width = Math.min(640, Math.max(0, box.right - box.left), current.width) + "px";
    current.card.style.maxHeight = Math.min(win.innerHeight / 2, Math.max(0, box.bottom - box.top)) + "px";
    var rect = current.card.getBoundingClientRect();
    current.card.style.left = clamp(left, box.left, box.right - rect.width) + "px";
    current.card.style.top = clamp(top, box.top, box.bottom - rect.height) + "px";
  }

  function savePosition(current) {
    positions[current.identity] = { left: parseFloat(current.card.style.left), top: parseFloat(current.card.style.top) };
    try { storage.setItem(storageKey, JSON.stringify(positions)); } catch (_) {}
  }

  function clearHighlight() {
    if (win.CSS && win.CSS.highlights) win.CSS.highlights.delete(highlightName);
  }

  function stopDrag(current) {
    if (!current.drag) return;
    doc.removeEventListener("mousemove", current.drag.move);
    doc.removeEventListener("mouseup", current.drag.up);
    current.drag = null;
  }

  function hide() {
    var current = active;
    if (!current) return;
    active = null;
    stopDrag(current);
    if (current.observer) current.observer.disconnect();
    if (current.refreshFrame) win.cancelAnimationFrame(current.refreshFrame);
    win.removeEventListener("resize", current.resize);
    doc.removeEventListener("keydown", current.keydown, true);
    clearHighlight();
    if (current.root) current.root.unmount();
    current.card.remove();
  }

  // Text ranges are reconstructed only inside the original message, so duplicate
  // prose elsewhere in a turn cannot steal the anchor. KaTeX's hidden MathML is
  // excluded; the visible formula remains intact rather than rewritten as text.
  function locate(current, scrollToAnchor) {
    if (active !== current) return;
    var source = Array.from(current.body.querySelectorAll("[data-dsh-anno-reader-source]"))
      .find(function (element) { return element.getAttribute("data-dsh-anno-reader-source") === current.anchor.messageKey; });
    if (!source) return;
    // Official CodeBlock may replace its plain <pre> with Shiki asynchronously.
    // Rebuild only this source's ranges, at most once per frame; never scroll the
    // reader again after the user has started reading. CSS Highlight changes no
    // DOM nodes, so it cannot feed this child/text-only observer back into itself.
    if (!current.observer && win.MutationObserver) {
      current.observer = new win.MutationObserver(function () {
        if (active !== current || current.refreshFrame) return;
        current.refreshFrame = win.requestAnimationFrame(function () {
          current.refreshFrame = 0;
          if (active !== current) return;
          current.resize();
          locate(current, false);
        });
      });
      current.observer.observe(source, {childList: true, characterData: true, subtree: true});
    }
    // Share selection's canonical text map, including atomic TeX and code bodies.
    // anchor.exact is canonical; anchor.quote may contain added Markdown fences.
    if (typeof buildTextMap !== "function" || typeof resolveInMap !== "function") return;
    var map = buildTextMap(source);
    var match = resolveInMap(map, current.anchor);
    clearHighlight();
    var target = source;
    if (match) {
      var start = map.map[match.start];
      var end = map.map[match.end - 1] + 1;
      var first = map.pieces.find(function (piece) { return piece.start <= start && piece.end > start; });
      var last = map.pieces.find(function (piece) { return piece.start < end && piece.end >= end; });
      if (first && last) {
        var range = doc.createRange();
        if (first.atomic) range.setStartBefore(first.node || first.element);
        else range.setStart(first.node, start - first.start);
        if (last.atomic) range.setEndAfter(last.node || last.element);
        else range.setEnd(last.node, end - last.start);
        if (win.CSS && win.CSS.highlights && win.Highlight) {
          win.CSS.highlights.set(highlightName, new win.Highlight(range));
        }
        target = range;
      }
    }
    if (scrollToAnchor !== false) {
      var bodyRect = current.body.getBoundingClientRect();
      var targetRect = target.getBoundingClientRect();
      current.body.scrollTop += targetRect.top - bodyRect.top - current.body.clientHeight / 2 + targetRect.height / 2;
    }
  }

  function show(source, anchorEl, opts) {
    if (disposed || !source || !anchorEl) return;
    opts = opts || {};
    var anchor = source.anchor || source;
    var sessionId = String(opts.sessionId || "");
    var posKey = opts.posKey || source.id || JSON.stringify([anchor.messageKey, anchor.offset, anchor.quote]);
    var identity = JSON.stringify([sessionId, posKey]);
    hide();
    ensureStyle();
    var card = doc.createElement("div");
    card.className = "dshAnnoReader";
    card.setAttribute("data-dsh-annotate", "");
    card.setAttribute("data-dsh-anno-reader", posKey);
    var grip = doc.createElement("div");
    grip.className = "dshAnnoReaderGrip";
    var body = doc.createElement("div");
    body.className = "dshAnnoReaderBody";
    card.appendChild(grip);
    card.appendChild(body);
    var current = { card: card, body: body, anchor: anchor, identity: identity, root: null, drag: null, width: 640 };
    active = current;
    doc.body.appendChild(card);
    var trigger = anchorEl.getBoundingClientRect();
    var container = opts.container && opts.container.getBoundingClientRect();
    if (container && container.width > 16) current.width = Math.min(640, container.width - 16);
    var saved = positions[identity];
    var remembered = saved && Number.isFinite(saved.left) && Number.isFinite(saved.top);
    current.initialLeft = remembered ? saved.left : container ? container.left + 8 : trigger.left;
    current.initialTop = remembered ? saved.top : trigger.bottom + 8;
    fit(current, current.initialLeft, current.initialTop);

    current.resize = function () {
      fit(current, parseFloat(card.style.left), parseFloat(card.style.top));
    };
    current.keydown = function (event) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); hide(); }
    };
    win.addEventListener("resize", current.resize);
    doc.addEventListener("keydown", current.keydown, true);
    card.addEventListener("contextmenu", function (event) {
      event.preventDefault(); event.stopPropagation(); hide();
    });
    grip.addEventListener("mousedown", function (event) {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      stopDrag(current);
      var start = card.getBoundingClientRect();
      var offsetX = event.clientX - start.left;
      var offsetY = event.clientY - start.top;
      var move = function (next) { fit(current, next.clientX - offsetX, next.clientY - offsetY); };
      var up = function () { stopDrag(current); savePosition(current); };
      current.drag = { move: move, up: up };
      doc.addEventListener("mousemove", move);
      doc.addEventListener("mouseup", up);
    });

    var content = annotationReaderContent(ctx, sessionId, anchor);
    function unavailable(message) {
      body.setAttribute("data-dsh-anno-reader-unavailable", "");
      body.textContent = message;
      current.resize();
    }
    if (!content.length) {
      unavailable("正文尚未加载，暂时无法预览。");
      return;
    }
    try {
      var createRoot = options.require("react-dom/client").createRoot;
      var MarkdownText = options.require("@deepseek-ai/dsh-client-ui-primitives").MarkdownText;
      if (!React || !createRoot || !MarkdownText) throw new Error("Missing official Markdown renderer");
      var labels = { code: { copyLabel: "复制", copiedLabel: "已复制" }, footnotes: "脚注" };
      function ReaderContent() {
        React.useLayoutEffect(function () {
          if (active !== current) return;
          var height = card.getBoundingClientRect().height;
          var box = bounds();
          var top = current.initialTop;
          if (!remembered && trigger.bottom + height + 8 > box.bottom && trigger.top - height - 8 >= box.top) {
            top = trigger.top - height - 8;
          }
          fit(current, current.initialLeft, top);
          locate(current);
        }, []);
        return React.createElement(React.Fragment, null, content.map(function (entry) {
          return React.createElement("div", { key: entry.key, "data-dsh-anno-reader-source": entry.key },
            entry.blocks.map(function (block, index) {
              return React.createElement(MarkdownText, {
                key: index, text: block.text, streaming: false, labels: labels, omitHtml: true
              });
            }));
        }));
      }
      current.root = createRoot(body);
      current.root.render(React.createElement(ReaderContent));
    } catch (_) {
      if (current.root) { current.root.unmount(); current.root = null; }
      unavailable("官方正文渲染器不可用，暂时无法预览。");
    }
  }

  function toggle(source, anchorEl, opts) {
    if (!source) return;
    var anchor = source.anchor || source;
    var posKey = opts && opts.posKey || source.id || JSON.stringify([anchor.messageKey, anchor.offset, anchor.quote]);
    var identity = JSON.stringify([String(opts && opts.sessionId || ""), posKey]);
    if (active && active.identity === identity) hide();
    else show(source, anchorEl, opts);
  }

  function dispose() {
    hide();
    disposed = true;
    if (style) { style.remove(); style = null; }
  }

  return { show: show, toggle: toggle, hide: hide, dispose: dispose };
}
