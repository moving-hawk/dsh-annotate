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
      // Reader highlight mirrors the in-message mark's dashed underline, but uses
      // the business-blue token on purpose: --dsw-alias-brand-primary is a neutral
      // blue-grey in DSH themes and reads as black. CSS Highlight supports the
      // longhand text-decoration properties, so inline math/code is underlined
      // without touching the DOM.
      '::highlight(dsh-annotate-reader){text-decoration-line:underline;text-decoration-style:dashed;',
      'text-decoration-color:var(--dsw-alias-state-business-primary,#5686fe);',
      'text-decoration-thickness:1.5px;text-underline-offset:2px;background:transparent;color:inherit;}'
    ].join("");
    doc.head.appendChild(style);
  }

  function clamp(value, low, high) { return Math.max(low, Math.min(value, Math.max(low, high))); }

  function viewportBox() {
    return {left: 8, top: 8, right: Math.max(8, win.innerWidth - 8), bottom: Math.max(16, win.innerHeight - 8)};
  }

  // The sidebar owns its own column and the composer never extends into it, so
  // the sidebar mode must not read [data-composer-seat]. The 8px insets match the
  // 16px width/height budget: a full-width card is centered at container.left+8.
  function panelBox(rect) {
    return {
      left: rect.left + 8,
      top: rect.top + 8,
      right: rect.left + Math.max(8, rect.width - 8),
      bottom: rect.top + Math.max(16, rect.height - 8)
    };
  }

  function composerSeat() {
    var seat = doc.querySelector("[data-composer-seat]");
    if (!seat) return null;
    var rect = seat.getBoundingClientRect();
    return rect && rect.height > 0 ? rect : null;
  }

  function intersects(rect, other) {
    return rect.left < other.right && rect.right > other.left &&
      rect.top < other.bottom && rect.bottom > other.top;
  }

  function applySize(current, width, maxHeight) {
    current.card.style.width = Math.max(0, Math.round(width)) + "px";
    current.card.style.maxHeight = Math.max(0, Math.round(maxHeight)) + "px";
    return current.card.getBoundingClientRect();
  }

  function widthLimit(containerRect) {
    var viewport = Math.max(0, win.innerWidth - 16);
    if (!containerRect) return Math.min(640, viewport);
    return Math.min(640, Math.max(0, containerRect.width - 16), viewport);
  }

  // Document mode: viewport-bounded, height capped at 30% of the viewport, and
  // never intersecting the composer. When the requested spot would cover the
  // input, the card is shrunk into the band directly above it instead.
  function docLayout(current, left, top) {
    var box = viewportBox();
    var width = widthLimit(null);
    var maxHeight = Math.min(win.innerHeight * 0.3, Math.max(0, box.bottom - box.top));
    var seat = composerSeat();
    var rect = applySize(current, width, maxHeight);
    var height = Math.min(rect.height, Math.max(0, box.bottom - box.top));
    var x = clamp(left, box.left, box.right - width);
    var y = clamp(top, box.top, box.bottom - height);
    if (seat && intersects({left: x, right: x + width, top: y, bottom: y + height}, seat)) {
      var safeBottom = clamp(seat.top - 8, box.top, box.bottom);
      var available = Math.max(0, safeBottom - box.top);
      if (height > available) {
        rect = applySize(current, width, available);
        height = Math.min(rect.height, available);
      }
      x = clamp(left, box.left, box.right - width);
      y = box.top + Math.max(0, available - height);
    }
    current.card.style.left = Math.round(x) + "px";
    current.card.style.top = Math.round(y) + "px";
  }

  // Sidebar mode: bounds are the panel itself; horizontal centering, vertical
  // following of the right-clicked row.
  function sidebarLayout(current, containerRect, left, top) {
    var box = panelBox(containerRect);
    var width = widthLimit(containerRect);
    var maxHeight = Math.min(win.innerHeight * 0.3, Math.max(0, containerRect.height - 16));
    var rect = applySize(current, width, maxHeight);
    var height = Math.min(rect.height, Math.max(0, box.bottom - box.top));
    var centered = containerRect.left + (containerRect.width - width) / 2;
    var x = clamp(left === undefined ? centered : left, box.left, box.right - width);
    var y = clamp(top, box.top, box.bottom - height);
    current.card.style.left = Math.round(x) + "px";
    current.card.style.top = Math.round(y) + "px";
  }

  // Right -> left -> below -> above: the first candidate fully inside the
  // viewport and clear of the composer wins. When nothing fits, the preferred
  // spot is re-clamped by docLayout into the safe band above the input.
  function chooseDocBox(height, trigger) {
    var box = viewportBox();
    var width = widthLimit(null);
    var seat = composerSeat();
    var candidates = [
      {left: trigger.right + 8, top: trigger.top},
      {left: trigger.left - 8 - width, top: trigger.top},
      {left: trigger.left, top: trigger.bottom + 8},
      {left: trigger.left, top: trigger.top - 8 - height}
    ];
    for (var index = 0; index < candidates.length; index++) {
      var candidate = candidates[index];
      var rect = {
        left: candidate.left, top: candidate.top,
        right: candidate.left + width, bottom: candidate.top + height
      };
      if (rect.left < box.left || rect.top < box.top ||
          rect.right > box.right || rect.bottom > box.bottom) continue;
      if (seat && intersects(rect, seat)) continue;
      return candidate;
    }
    return {left: trigger.left, top: trigger.top};
  }

  function chooseSidebarTop(containerRect, height, trigger) {
    var box = panelBox(containerRect);
    var below = trigger.bottom + 8;
    if (below + height <= box.bottom) return below;
    var above = trigger.top - 8 - height;
    if (above >= box.top) return above;
    return clamp(below, box.top, box.bottom - height);
  }

  function fit(current, left, top) {
    if (current.container) sidebarLayout(current, current.container.getBoundingClientRect(), left, top);
    else docLayout(current, left, top);
  }

  // Runs after the real card height is known: the sidebar follows its row, the
  // document preview picks the first free side around the anchor.
  function autoPlace(current, height) {
    if (current.container) {
      fit(current, undefined, chooseSidebarTop(current.container.getBoundingClientRect(), height, current.trigger));
    } else {
      var chosen = chooseDocBox(height, current.trigger);
      fit(current, chosen.left, chosen.top);
    }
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
    var current = {card: card, body: body, anchor: anchor, identity: identity, root: null, drag: null};
    active = current;
    doc.body.appendChild(card);
    var trigger = anchorEl.getBoundingClientRect();
    var container = opts.container || null;
    var saved = positions[identity];
    var remembered = !!saved && Number.isFinite(saved.left) && Number.isFinite(saved.top);
    current.trigger = trigger;
    current.container = container;
    // A remembered (or dragged) card keeps its own left edge; an auto-placed
    // sidebar card stays horizontally centered until the user drags it.
    current.pinned = remembered;
    if (remembered) fit(current, saved.left, saved.top);
    else if (container) fit(current, undefined, trigger.bottom + 8);
    else fit(current, trigger.left, trigger.bottom + 8);

    current.resize = function () {
      if (active !== current) return;
      var left = parseFloat(card.style.left);
      var top = parseFloat(card.style.top);
      if (container && !current.pinned) fit(current, undefined, top);
      else fit(current, left, top);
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
      var up = function () { stopDrag(current); current.pinned = true; savePosition(current); };
      current.drag = { move: move, up: up };
      doc.addEventListener("mousemove", move);
      doc.addEventListener("mouseup", up);
    });

    var content = annotationReaderContent(ctx, sessionId, anchor);
    function unavailable(message) {
      body.setAttribute("data-dsh-anno-reader-unavailable", "");
      body.textContent = message;
      if (remembered) fit(current, saved.left, saved.top);
      else autoPlace(current, card.getBoundingClientRect().height);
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
          var rect = card.getBoundingClientRect();
          if (remembered) fit(current, saved.left, saved.top);
          else autoPlace(current, rect.height);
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
