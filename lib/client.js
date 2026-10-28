/* global window, document, localStorage, Node, MutationObserver */
// dsh-annotate — browser bundle for the DSH Web client module loader.
//
// Independent implementation (no code from @changfenhuang/dsh-annotation).
// Only public client contracts are used:
//   * ctx.sessions.scope(id) + ctx.conversation.input.for(scope).setDraft()
//   * the chat flow DOM anchors: data-chat-flow-kind / data-chat-node-key /
//     data-chat-turn / data-streaming / data-conversation-session
//   * dsh design tokens (--dsw-alias-*) for theme-following colors
//
// Layout of this file:
//   §0 pure helpers            (no DOM; unit-tested through __internals)
//   §1 styles
//   §2 store (per-session, localStorage)
//   §3 text map + anchor resolution
//   §4 decorator (dashed underline + tag, idempotent)
//   §5 UI (selection bar, editor, tooltip, dock/panel)
//   §6 app wiring (session binding, composer sync, observers)
window.__ModuleLoader__.load({
  id: "dsh-annotate",
  factory: (require) => {
    "use strict";
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");
    var h = React ? React.createElement : null;

    // ============================== §0 pure helpers ==============================
    var STYLE_ID = "dsh-annotate-style";
    var STORE_PREFIX = "dsh-annotate/v1/";
    var READER_POS_KEY = "dsh-annotate/v1/reader-positions";
    var FORK_CUT_KEY = "dsh-annotate/v1/fork-cuts";
    var BLOCK_HEAD = "【批注】";
    var BLOCK_TAIL_PREFIX = "（回答时请用 ";
    var OWN_CLASS = "dshAnnoOwn";
    var ROW_SELECTOR = '[data-chat-flow-kind="assistant"][data-chat-node-key],' +
      '[data-chat-flow-kind="assistant-step"][data-chat-node-key]';
    var USER_ROW_SELECTOR = '[data-chat-flow-kind="user"]';
    var PLUGIN_VERSION = "0.14.0";
    var HISTORY_ID = "dsh-annotate/history";
    var HISTORY_KIND = "dsh-annotate-history";

    function isStreamingRow(row) {
      return row.hasAttribute("data-streaming") || row.querySelector("[data-streaming]") !== null;
    }

    function normalizeText(value) {
      return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    }

    function truncate(value, limit) {
      var text = String(value == null ? "" : value);
      if (text.length <= limit) return text;
      return text.slice(0, Math.max(0, limit - 1)) + "…";
    }

    function findAll(text, quote) {
      var hits = [];
      if (!quote) return hits;
      var from = 0;
      while (from <= text.length) {
        var at = text.indexOf(quote, from);
        if (at < 0) break;
        hits.push(at);
        from = at + Math.max(1, quote.length);
      }
      return hits;
    }

    function allocateTag(items, turn) {
      var used = 0;
      for (var i = 0; i < items.length; i++) {
        if (items[i].turn === turn && items[i].c > used) used = items[i].c;
      }
      return { turn: turn, c: used + 1, id: turn + "-" + (used + 1) };
    }

    function locationText(anchor) {
      var a = anchor || {};
      var parts = [];
      if (a.sourceTurn) parts.push("第" + a.sourceTurn + "轮");
      if (a.role === "user") parts.push("你");
      else parts.push("助手");
      if (a.heading) parts.push("「" + truncate(a.heading, 24) + "」");
      if (a.blockIndex) parts.push("第" + a.blockIndex + "个正文块");
      return parts.join(" · ");
    }

    function buildBlock(items) {
      if (!items || items.length === 0) return "";
      var sorted = items.slice().sort(function (a, b) {
        return (a.turn - b.turn) || (a.c - b.c);
      });
      var lines = [];
      lines.push(BLOCK_HEAD + "以下是我对前文做的批注，请结合引用的原文与位置理解。");
      lines.push("");
      for (var i = 0; i < sorted.length; i++) {
        var item = sorted[i];
        var anchor = item.anchor || {};
        lines.push("- " + item.id + "｜位置：" + locationText(anchor));
        lines.push("  原文：“" + truncate(normalizeText(anchor.quote), 400) + "”");
        var note = String(item.note || "").replace(/\s*\n\s*/g, " ").trim();
        lines.push("  注释：" + (note || "（仅标记原文，无补充说明）"));
      }
      lines.push("");
      lines.push(BLOCK_TAIL_PREFIX + sorted[0].id + " 这样的编号指代对应批注。）");
      return lines.join("\n");
    }

    // Remove a previously inserted annotation block from a draft, preserving
    // everything the user typed. `blockText` is the exact block we last wrote.
    function stripExistingBlock(draft, blockText) {
      var text = String(draft == null ? "" : draft);
      if (!text) return "";
      if (blockText && text.indexOf(blockText) === 0) {
        return text.slice(blockText.length).replace(/^\n+/, "");
      }
      if (text.indexOf(BLOCK_HEAD) === 0) {
        var tail = text.indexOf(BLOCK_TAIL_PREFIX);
        if (tail >= 0) {
          var lineEnd = text.indexOf("\n", tail);
          if (lineEnd < 0) return "";
          var rest = text.slice(lineEnd + 1).replace(/^\n/, "");
          return rest;
        }
        var blank = text.indexOf("\n\n");
        return blank < 0 ? "" : text.slice(blank + 2);
      }
      return text;
    }

    function migrateId(value) {
      var match = /^t(\d+)c(\d+)$/.exec(String(value == null ? "" : value));
      return match ? match[1] + "-" + match[2] : String(value == null ? "" : value);
    }

    function isValidItem(item) {
      if (!item || typeof item !== "object") return false;
      if (typeof item.id !== "string" || !/^(t\d+c\d+|\d+-\d+)$/.test(item.id)) return false;
      if (typeof item.turn !== "number" || typeof item.c !== "number") return false;
      if (!item.anchor || typeof item.anchor !== "object") return false;
      if (typeof item.anchor.quote !== "string" || !item.anchor.quote) return false;
      return true;
    }

    // ============================== §1 styles ==============================
    var CSS = [
      ':root{--dshAnnoAccent:var(--dsw-alias-brand-primary,#2d99ff);}',
      '[data-dsh-annotate]{box-sizing:border-box;}',
      '[data-dsh-annotate] *{box-sizing:border-box;}',
      // dashed underline over the annotated source
      '.dshAnnoMark{border-bottom:1.5px dashed var(--dshAnnoAccent);',
      '  cursor:pointer;padding-bottom:1px;border-radius:1px;',
      '  transition:background-color .12s ease,box-shadow .12s ease;}',
      '.dshAnnoMark:hover{background-color:rgba(45,153,255,.12);',
      '  background-color:color-mix(in srgb,var(--dshAnnoAccent) 14%,transparent);}',
      '.dshAnnoFlash{background-color:rgba(45,153,255,.28)!important;',
      '  background-color:color-mix(in srgb,var(--dshAnnoAccent) 30%,transparent)!important;',
      '  box-shadow:0 0 0 2px color-mix(in srgb,var(--dshAnnoAccent) 22%,transparent);}',
      // superscript tag
      'sup.dshAnnoTag{font-family:var(--dsw-font-family,system-ui);font-size:10px;',
      '  font-weight:600;line-height:1;color:var(--dshAnnoAccent);margin-left:2px;',
      '  cursor:pointer;user-select:none;-webkit-user-select:none;vertical-align:super;',
      '  white-space:nowrap;opacity:.82;transition:opacity .12s ease;}',
      'sup.dshAnnoTag:hover{opacity:1;text-decoration:underline;}',
      // selection bar
      '.dshAnnoBar{position:fixed;z-index:1330;display:flex;align-items:center;gap:2px;',
      '  padding:4px;border-radius:var(--dsw-radius-md,12px);border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);color:var(--dsw-alias-label-primary,#e6e6e6);',
      '  box-shadow:0 6px 24px rgba(0,0,0,.35);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:12px;line-height:18px;animation:dshAnnoPop .12s ease;}',
      '.dshAnnoBar button{border:0;background:transparent;color:inherit;font:inherit;',
      '  height:26px;padding:0 9px;border-radius:var(--dsw-radius-sm,8px);cursor:pointer;display:inline-flex;',
      '  align-items:center;gap:4px;white-space:nowrap;}',
      '.dshAnnoBar button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}',
      '.dshAnnoBar .dshAnnoBarHint{opacity:.7;font-size:11px;padding-right:2px;}',
      // editor
      '.dshAnnoEditor{position:fixed;z-index:1340;width:392px;max-width:calc(100vw - 24px);',
      '  padding:12px;border-radius:var(--dsw-radius-lg,16px);border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);color:var(--dsw-alias-label-primary,#e6e6e6);',
      '  box-shadow:0 12px 40px rgba(0,0,0,.42);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:13px;line-height:1.5;animation:dshAnnoPop .12s ease;}',
      '.dshAnnoEditorTitle{font-size:12px;font-weight:600;color:var(--dshAnnoAccent);',
      '  margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;',
      '  cursor:move;user-select:none;}',
      '.dshAnnoEditorQuote{border-left:2px solid var(--dshAnnoAccent);padding:2px 0 2px 8px;',
      '  margin-bottom:8px;color:var(--dsw-alias-label-secondary,#a9a9ad);font-size:12px;',
      '  max-height:64px;overflow:auto;white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoEditor textarea{width:100%;min-height:76px;max-height:220px;resize:vertical;',
      '  border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-1,#1e1e21);color:var(--dsw-alias-label-primary,#e6e6e6);',
      '  font:inherit;padding:8px;outline:none;}',
      '.dshAnnoEditor textarea:focus{border-color:var(--dshAnnoAccent);}',
      '.dshAnnoEditorFoot{display:flex;justify-content:space-between;align-items:center;',
      '  margin-top:8px;gap:8px;}',
      '.dshAnnoEditorHint{font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoBtn{height:26px;padding:0 12px;border-radius:7px;border:0;cursor:pointer;',
      '  font:inherit;font-size:12px;background:var(--dshAnnoAccent);color:#fff;font-weight:600;}',
      '.dshAnnoBtn:hover{filter:brightness(1.08);}',
      '.dshAnnoBtnSecond{background:transparent;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));font-weight:400;}',
      // tooltip
      '.dshAnnoTip{position:fixed;z-index:1350;width:340px;max-width:calc(100vw - 20px);',
      '  padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);pointer-events:none;',
      '  border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-tooltip-bg,var(--dsw-alias-bg-layer-2,#26262a));',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:13px;line-height:20px;box-shadow:0 8px 24px rgba(0,0,0,.28);',
      '  animation:dshAnnoPop .1s ease;}',
      '.dshAnnoTip.is-note{width:max-content;max-width:min(420px,calc(100vw - 20px));',
      '  max-height:260px;overflow:auto;overscroll-behavior:contain;padding:8px 10px;}',
      '.dshAnnoTipHead{font-weight:600;color:var(--dshAnnoAccent);margin-bottom:4px;',
      '  display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
      '.dshAnnoTipMeta{font-weight:400;color:var(--dsw-alias-label-tertiary,#7a7a80);font-size:11px;}',
      '.dshAnnoTipNote{white-space:pre-wrap;word-break:break-word;margin-bottom:6px;}',
      '.dshAnnoTipQuote{color:var(--dsw-alias-label-secondary,#a9a9ad);font-size:11px;',
      '  border-left:2px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  padding-left:8px;white-space:pre-wrap;word-break:break-word;max-height:88px;overflow:hidden;}',
      '.dshAnnoTipState{margin-top:6px;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      // dock + panel
      '.dshAnnoDock{position:fixed;z-index:1320;font-family:var(--dsw-font-family,system-ui);',
      '  font-size:12px;color:var(--dsw-alias-label-primary,#e6e6e6);}',
      '.dshAnnoPill{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;',
      '  border-radius:14px;cursor:pointer;user-select:none;',
      '  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);box-shadow:0 4px 16px rgba(0,0,0,.28);',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);font:inherit;}',
      '.dshAnnoPill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}',
      '.dshAnnoPill .dshAnnoCount{min-width:17px;height:17px;padding:0 5px;border-radius:9px;',
      '  background:var(--dshAnnoAccent);color:#fff;font-size:11px;line-height:17px;text-align:center;}',
      '.dshAnnoPill .dshAnnoPillLabel{opacity:.92;}',
      '.dshAnnoPanel{position:absolute;left:0;bottom:100%;margin-bottom:8px;width:356px;',
      '  max-width:calc(100vw - 24px);max-height:46vh;overflow:auto;padding:8px;',
      '  border-radius:12px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);box-shadow:0 12px 40px rgba(0,0,0,.42);',
      '  animation:dshAnnoPop .12s ease;}',
      '.dshAnnoPanel[hidden]{display:none;}',
      '.dshAnnoPanelHead{display:flex;align-items:center;justify-content:space-between;',
      '  padding:2px 4px 8px;font-size:12px;font-weight:600;}',
      '.dshAnnoPanelHead .dshAnnoSub{font-weight:400;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoPanelClose{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  cursor:pointer;font-size:16px;line-height:1;padding:2px 4px;border-radius:4px;}',
      '.dshAnnoPanelClose:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}',
      '.dshAnnoRow{display:flex;gap:8px;align-items:flex-start;padding:7px 6px;border-radius:8px;',
      '  cursor:pointer;}',
      '.dshAnnoRow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));}',
      '.dshAnnoRowTag{flex:0 0 auto;font-size:11px;font-weight:600;color:var(--dshAnnoAccent);',
      '  border:1px solid color-mix(in srgb,var(--dshAnnoAccent) 45%,transparent);',
      '  border-radius:6px;padding:1px 5px;margin-top:1px;white-space:nowrap;}',
      '.dshAnnoRowBody{flex:1 1 auto;min-width:0;}',
      '.dshAnnoRowNote{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);}',
      '.dshAnnoRowNote.is-empty{color:var(--dsw-alias-label-tertiary,#7a7a80);font-style:italic;}',
      '.dshAnnoRowMeta{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.dshAnnoRowDel{flex:0 0 auto;border:0;background:transparent;cursor:pointer;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);font-size:14px;line-height:1;',
      '  padding:2px 4px;border-radius:4px;opacity:0;}',
      '.dshAnnoRow:hover .dshAnnoRowDel{opacity:1;}',
      '.dshAnnoRowDel:hover{color:var(--dsw-alias-state-error-primary,#ff6b6b);',
      '  background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}',
      '.dshAnnoRowState{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  margin-top:3px;white-space:nowrap;}',
      '.dshAnnoEmpty{padding:14px 8px;text-align:center;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  font-size:12px;line-height:1.6;}',
      '.dshAnnoTurnHead{padding:6px 6px 2px;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      ':root{--dshAnnoMultiAccent:#f59e0b;}',
      '.dshAnnoMark.dshAnnoMulti{border-bottom-color:var(--dshAnnoMultiAccent,#f59e0b);}',
      '.dshAnnoMark.dshAnnoMulti:hover{background-color:rgba(245,158,11,.14);',
      '  background-color:color-mix(in srgb,var(--dshAnnoMultiAccent) 16%,transparent);}',
      'sup.dshAnnoTag.dshAnnoMulti{color:var(--dshAnnoMultiAccent,#f59e0b);}',
      // A sent annotation is set off as a block (the way a proof is set off
      // from running text): own line for the tag, then the quoted original and
      // the note. Normal type throughout, no italics for Chinese text.
      '.dshAnnoUserAnno{display:block;margin:8px 0 10px;padding:2px 0 4px 11px;',
      '  border-left:2px solid color-mix(in srgb,var(--dshAnnoAccent) 55%,transparent);',
      '  font-style:normal;font-weight:400;font-size:inherit;line-height:inherit;}',
      '.dshAnnoUserAnnoHead{display:block;margin-bottom:2px;font-size:11px;line-height:16px;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);user-select:none;}',
      '.dshAnnoUserTag{display:inline;padding:0;margin-left:4px;border:0;border-radius:0;',
      '  background:transparent;font-size:inherit;font-weight:500;line-height:inherit;',
      '  color:var(--dshAnnoAccent);cursor:pointer;user-select:none;}',
      '.dshAnnoUserTag:hover{text-decoration:underline;text-underline-offset:2px;}',
      '.dshAnnoUserQuote{display:block;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  font-style:normal;word-break:break-word;}',
      '.dshAnnoUserHistory{display:block;margin-top:2px;font-size:11px;line-height:16px;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoUserNote{display:block;margin-top:3px;font-style:normal;color:inherit;',
      '  white-space:pre-wrap;word-break:break-word;}',
      // Inline citation in an assistant reply: the official reference style is
      // plain accent-colored text, not a pill.
      '.dshAnnoReplyTag{display:inline;padding:0 1px;margin:0 1px;border:0;border-radius:0;',
      '  font-size:inherit;font-weight:500;line-height:inherit;color:var(--dsw-alias-state-business-primary,var(--dshAnnoAccent));',
      '  background:transparent;cursor:pointer;user-select:none;}',
      '.dshAnnoReplyTag:hover{text-decoration:underline;text-underline-offset:2px;}',
      // marker tag in the annotated text: no navigation, right-click lists history
      'sup.dshAnnoTag[data-dsh-anno-marker]{cursor:pointer;}',
      'sup.dshAnnoTag[data-dsh-anno-marker]:hover{text-decoration:none;opacity:1;',
      '  background:color-mix(in srgb,var(--dshAnnoAccent) 14%,transparent);border-radius:3px;}',
      '.dshAnnoChooser{position:fixed;z-index:1378;width:300px;max-width:calc(100vw - 20px);',
      '  max-height:300px;overflow:auto;overscroll-behavior:contain;padding:6px;',
      '  border-radius:var(--dsw-radius-md,12px);border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);color:var(--dsw-alias-label-primary,#e6e6e6);',
      '  font-family:var(--dsw-font-family,system-ui);font-size:13px;line-height:20px;',
      '  box-shadow:0 12px 32px rgba(0,0,0,.32);animation:dshAnnoPop .1s ease;}',
      '.dshAnnoChooserHead{padding:4px 6px 6px;font-size:11px;line-height:16px;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoChooserRow{display:flex;align-items:flex-start;gap:6px;padding:6px;',
      '  border-radius:var(--dsw-radius-sm,8px);cursor:pointer;}',
      '.dshAnnoChooserRow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));}',
      '.dshAnnoChooserRow.is-visible{background:color-mix(in srgb,var(--dshAnnoAccent) 10%,transparent);}',
      '.dshAnnoChooserTag{flex:none;font-weight:500;',
      '  color:var(--dsw-alias-state-business-primary,var(--dshAnnoAccent));}',
      '.dshAnnoChooserBadge{flex:none;font-size:10px;line-height:16px;padding:0 4px;border-radius:var(--dsw-radius-xs,4px);',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);background:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.06));}',
      '.dshAnnoChooserNote{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;',
      '  white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoChooserDel{flex:none;border:0;background:transparent;cursor:pointer;font:inherit;',
      '  font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  padding:1px 4px;border-radius:var(--dsw-radius-xs,4px);}',
      '.dshAnnoChooserDel:hover{color:var(--dsw-alias-state-error-primary,#ff6b6b);',
      '  background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));}',
      '.dshAnnoChooserEmpty{padding:8px 6px 10px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoReader{position:fixed;z-index:1375;max-width:calc(100vw - 20px);display:flex;',
      '  flex-direction:column;overflow:hidden;padding:0;border-radius:var(--dsw-radius-lg,16px);',
      '  border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:13px;line-height:20px;box-shadow:0 12px 32px rgba(0,0,0,.32);}',
      '.dshAnnoReaderGrip{flex:0 0 auto;height:12px;cursor:move;opacity:.35;',
      '  background:repeating-linear-gradient(90deg,var(--dsw-alias-label-tertiary,#7a7a80) 0 2px,transparent 2px 6px) center/24px 2px no-repeat;}',
      '.dshAnnoReaderBody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;',
      '  padding:10px 14px;white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoReaderMark{background:color-mix(in srgb,var(--dshAnnoAccent) 24%,transparent);',
      '  color:inherit;border-radius:3px;padding:0 1px;}',
      '.dshAnnoChipPreview{position:fixed;z-index:1370;width:520px;max-width:calc(100vw - 20px);',
      '  max-height:min(50vh,420px);overflow:auto;overscroll-behavior:contain;padding:10px 14px;',
      '  border-radius:var(--dsw-radius-lg,16px);',
      '  border:.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-2,#26262a);',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:13px;line-height:20px;box-shadow:0 12px 32px rgba(0,0,0,.32);}',
      '.dshAnnoChipPreviewBody{white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoChipPreviewMark{background:color-mix(in srgb,var(--dshAnnoAccent) 24%,transparent);',
      '  color:inherit;border-radius:3px;padding:0 1px;}',
      '.dshAnnoTipContext{margin-top:6px;padding-top:6px;font-size:11px;line-height:1.55;',
      '  color:var(--dsw-alias-label-secondary,#a9a9ad);border-top:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.08));',
      '  max-height:120px;overflow:hidden;word-break:break-word;}',
      // right-sidebar history
      '.dshAnnoSb{height:100%;display:flex;flex-direction:column;overflow:hidden;padding:0;',
      '  font-family:var(--dsw-font-family,system-ui);font-size:13px;line-height:1.55;',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);}',
      '.dshAnnoSbList{flex:1 1 auto;min-height:0;overflow:auto;padding:10px 12px 20px;}',
      '.dshAnnoSbPane{flex:0 0 auto;max-height:min(50vh,360px);overflow:auto;overscroll-behavior:contain;',
      '  border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  padding:10px 12px;background:var(--dsw-alias-bg-layer-1,#1a1a1d);}',
      '.dshAnnoSbPaneBody{font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;',
      '  color:var(--dsw-alias-label-secondary,#b8b8bc);}',
      '.dshAnnoSbPaneMark{background:color-mix(in srgb,var(--dshAnnoAccent) 24%,transparent);',
      '  color:inherit;border-radius:3px;padding:0 1px;}',
      '.dshAnnoSbOverlap{margin-top:7px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;',
      '  font-size:10px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbOverlapTag{border:0;border-radius:4px;padding:1px 4px;cursor:pointer;font:inherit;',
      '  font-size:10px;font-weight:600;color:var(--dshAnnoMultiAccent,#f59e0b);',
      '  background:color-mix(in srgb,var(--dshAnnoMultiAccent) 14%,transparent);}',
      '.dshAnnoSbOverlapTag:hover{background:color-mix(in srgb,var(--dshAnnoMultiAccent) 24%,transparent);}',
      '.dshAnnoSbVersion{font-size:10px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbHead{display:flex;align-items:baseline;gap:8px;padding:2px 2px 10px;',
      '  border-bottom:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.08));margin-bottom:6px;}',
      '.dshAnnoSbTitle{font-size:13px;font-weight:600;}',
      '.dshAnnoSbSub{font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbEmpty{padding:28px 8px;text-align:center;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);line-height:1.7;}',
      '.dshAnnoSbTurn{font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);padding:10px 4px 4px;}',
      '.dshAnnoSbRow{display:flex;gap:8px;padding:8px 6px;border-radius:8px;align-items:flex-start;}',
      '.dshAnnoSbRow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));}',
      '.dshAnnoSbTag{flex:0 0 auto;border:0;background:transparent;',
      '  color:var(--dsw-alias-state-business-primary,var(--dshAnnoAccent));font:inherit;',
      '  font-size:11px;font-weight:500;border-radius:0;padding:0;margin-top:1px;cursor:pointer;white-space:nowrap;}',
      '.dshAnnoSbTag:hover{background:rgba(45,153,255,.12);',
      '  background:color-mix(in srgb,var(--dshAnnoAccent) 14%,transparent);}',
      '.dshAnnoSbMain{flex:1 1 auto;min-width:0;}',
      '.dshAnnoSbNote{word-break:break-word;white-space:pre-wrap;}',
      '.dshAnnoSbNote.is-empty{color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbQuote{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;',
      '  word-break:break-word;}',
      '.dshAnnoSbMeta{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbActions{display:flex;gap:2px;opacity:0;transition:opacity .12s ease;}',
      '.dshAnnoSbRow:hover .dshAnnoSbActions,.dshAnnoSbRow:focus-within .dshAnnoSbActions{opacity:1;}',
      '.dshAnnoSbIcon{width:22px;height:22px;border:0;border-radius:5px;background:transparent;',
      '  color:var(--dsw-alias-label-tertiary,#7a7a80);cursor:pointer;font-size:13px;line-height:1;',
      '  padding:0;}',
      '.dshAnnoSbIcon:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);}',
      '.dshAnnoSbEdit{width:100%;min-height:54px;max-height:200px;resize:vertical;border-radius:8px;',
      '  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-bg-layer-1,#1e1e21);color:var(--dsw-alias-label-primary,#e6e6e6);',
      '  font:inherit;padding:6px 8px;outline:none;box-sizing:border-box;}',
      '.dshAnnoSbEdit:focus{border-color:var(--dshAnnoAccent);}',
      '.dshAnnoSbBtn{height:24px;padding:0 10px;border-radius:6px;border:0;cursor:pointer;',
      '  font:inherit;font-size:11px;background:var(--dshAnnoAccent);color:#fff;font-weight:600;}',
      '.dshAnnoSbBtn.is-ghost{background:transparent;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));font-weight:400;}',
      // right-sidebar groups and items (v0.3)
      '.dshAnnoSbGroupHead{display:flex;align-items:center;gap:6px;width:100%;border:0;',
      '  background:transparent;color:var(--dsw-alias-label-tertiary,#7a7a80);font:inherit;',
      '  font-size:11px;padding:12px 4px 5px;cursor:pointer;text-align:left;}',
      '.dshAnnoSbGroupHead:hover{color:var(--dsw-alias-label-primary,#e6e6e6);}',
      '.dshAnnoSbGroupHead.is-current{color:var(--dshAnnoAccent);font-size:11px;cursor:default;}',
      '.dshAnnoSbGroupChevron{width:10px;flex:0 0 auto;}',
      '.dshAnnoSbGroupCount{margin-left:auto;font-size:10px;opacity:.8;}',
      '.dshAnnoSbItem{position:relative;padding:10px 8px 12px;border-radius:var(--dsw-radius-md,12px);',
      '  border-bottom:.5px solid var(--dsw-alias-border-l1,rgba(255,255,255,.06));}',
      '.dshAnnoSbItem:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05));}',
      '.dshAnnoSbTopActions{position:absolute;right:6px;top:6px;display:flex;gap:2px;',
      '  opacity:.45;transition:opacity .12s ease;}',
      '.dshAnnoSbItem:hover .dshAnnoSbTopActions,.dshAnnoSbItem:focus-within .dshAnnoSbTopActions{opacity:1;}',
      '.dshAnnoSbItemTag{border:0;background:transparent;color:var(--dshAnnoAccent);',
      '  font:inherit;font-size:11px;font-weight:600;cursor:pointer;padding:0 3px;border-radius:3px;}',
      '.dshAnnoSbItemTag:hover{background:color-mix(in srgb,var(--dshAnnoAccent) 16%,transparent);}',
      '.dshAnnoSbItemMeta{font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);',
      '  margin-bottom:5px;padding-right:46px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dshAnnoSbItemQuote{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#a9a9ad);',
      '  white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoSbItemNote{margin-top:6px;font-size:12px;line-height:1.55;',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);white-space:pre-wrap;word-break:break-word;}',
      '.dshAnnoSbEditActions{display:flex;align-items:center;gap:6px;margin-top:6px;}',
      '.dshAnnoSbReviseHint{font-size:10px;color:var(--dsw-alias-label-tertiary,#7a7a80);}',
      '.dshAnnoSbCtx{position:fixed;z-index:1360;width:360px;max-width:calc(100vw - 20px);',
      '  max-height:420px;overflow:auto;overscroll-behavior:contain;padding:10px 12px;border-radius:10px;',
      '  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  background:var(--dsw-alias-tooltip-bg,var(--dsw-alias-bg-layer-2,#26262a));',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);font-family:var(--dsw-font-family,system-ui);',
      '  font-size:12px;line-height:1.6;box-shadow:0 10px 32px rgba(0,0,0,.4);}',
      '.dshAnnoSbCtxLabel{font-size:10px;color:var(--dshAnnoAccent);margin-bottom:5px;}',
      '.dshAnnoSbCtxBody{color:var(--dsw-alias-label-secondary,#a9a9ad);white-space:pre-wrap;',
      '  word-break:break-word;}',
      // toast
      '.dshAnnoToast{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:1360;',
      '  padding:7px 12px;border-radius:8px;font-family:var(--dsw-font-family,system-ui);',
      '  font-size:12px;background:var(--dsw-alias-bg-overlay,rgba(20,20,22,.94));',
      '  color:var(--dsw-alias-label-primary,#e6e6e6);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
      '  box-shadow:0 8px 24px rgba(0,0,0,.4);animation:dshAnnoPop .12s ease;}',
      '@keyframes dshAnnoPop{from{opacity:0;transform:translateY(4px);}to{opacity:1;transform:none;}}',
      '@media (prefers-reduced-motion: reduce){.dshAnnoMark,.dshAnnoBar,.dshAnnoEditor,.dshAnnoTip,' +
      '.dshAnnoPanel,.dshAnnoToast{animation:none;transition:none;}}'
    ].join("\n");

    function injectStyles() {
      if (document.getElementById(STYLE_ID) !== null) return;
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    // ============================== §2 store ==============================
    function createStore() {
      var sessionId = null;
      var data = { items: [], block: "" };
      var listeners = [];
      // Bumped on every persisted mutation; the decorator uses it to tell a
      // real change from its own re-render.
      var rev = 0;

      function key() {
        return STORE_PREFIX + sessionId;
      }

      function load(id) {
        sessionId = id || null;
        data = { items: [], block: "" };
        if (!sessionId) return;
        try {
          var raw = localStorage.getItem(key());
          if (raw) {
            var parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.items)) {
              data.items = parsed.items.filter(isValidItem).map(function (item) {
                item.id = migrateId(item.id);
                if (Array.isArray(item.previousTags)) {
                  item.previousTags = item.previousTags.map(migrateId);
                }
                return item;
              });
            }
            if (parsed && typeof parsed.block === "string") data.block = parsed.block;
          }
        } catch (_) {}
        rev += 1;
        emit();
      }

      function persist() {
        if (!sessionId) return;
        try {
          localStorage.setItem(key(), JSON.stringify({ version: 1, items: data.items, block: data.block }));
        } catch (_) {}
      }

      function emit() {
        var snapshot = listeners.slice();
        for (var i = 0; i < snapshot.length; i++) {
          try { snapshot[i](); } catch (_) {}
        }
      }

      function commit() {
        rev += 1;
        persist();
        emit();
      }

      return {
        sessionId: function () { return sessionId; },
        version: function () { return rev; },
        load: load,
        list: function () { return data.items.slice(); },
        get: function (id) {
          for (var i = 0; i < data.items.length; i++) if (data.items[i].id === id) return data.items[i];
          return null;
        },
        pending: function () {
          return data.items.filter(function (item) { return !item.sentAt; });
        },
        block: function () { return data.block; },
        setBlock: function (text) {
          if (data.block === text) return;
          data.block = text || "";
          persist();
        },
        add: function (entry) {
          data.items.push(entry);
          commit();
          return entry;
        },
        updateNote: function (id, note) {
          var item = this.get(id);
          if (!item) return false;
          item.note = note;
          item.updatedAt = Date.now();
          commit();
          return true;
        },
        remove: function (id) {
          var next = data.items.filter(function (item) { return item.id !== id; });
          if (next.length === data.items.length) return false;
          data.items = next;
          commit();
          return true;
        },
        renumber: function (turn) {
          var pending = data.items.filter(function (item) { return !item.sentAt; })
            .sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
          var changed = false;
          for (var i = 0; i < pending.length; i++) {
            var item = pending[i];
            var c = i + 1;
            var id = turn + "-" + c;
            if (item.turn !== turn || item.c !== c || item.id !== id) {
              item.turn = turn;
              item.c = c;
              item.id = id;
              changed = true;
            }
          }
          if (changed) commit();
          return changed;
        },
        markSent: function (ids) {
          var at = Date.now();
          var changed = false;
          for (var i = 0; i < data.items.length; i++) {
            if (ids.indexOf(data.items[i].id) >= 0 && !data.items[i].sentAt) {
              data.items[i].sentAt = at;
              changed = true;
            }
          }
          if (changed) commit();
          return changed;
        },
        subscribe: function (fn) {
          listeners.push(fn);
          return function () {
            var at = listeners.indexOf(fn);
            if (at >= 0) listeners.splice(at, 1);
          };
        }
      };
    }

    // ============================== §3 text map ==============================
    var BLOCK_TAGS = "p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,div";
    var SKIP_SELECTOR = "pre, .katex, .katex-display, math, svg, textarea, [contenteditable]," +
      " .dshAnnoTag, .dshAnnoBar, .dshAnnoEditor, .dshAnnoDock, .dshAnnoTip";

    function blockAncestor(element, root) {
      var node = element;
      while (node && node !== root) {
        if (node.nodeType === 1 && node.matches && node.matches(BLOCK_TAGS)) return node;
        node = node.parentElement;
      }
      return root;
    }

    function buildTextMap(root) {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
          var element = node.parentElement;
          if (!element) return NodeFilter.FILTER_REJECT;
          if (element.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var pieces = [];
      var byNode = new Map();
      var raw = "";
      var previousBlock = null;
      var node;
      while ((node = walker.nextNode())) {
        var block = blockAncestor(node.parentElement, root);
        if (previousBlock !== null && block !== previousBlock) raw += "\n";
        var start = raw.length;
        var value = node.nodeValue;
        raw += value;
        var piece = { node: node, start: start, end: raw.length };
        pieces.push(piece);
        byNode.set(node, piece);
        previousBlock = block;
      }
      var chars = [];
      var map = [];
      var previousSpace = false;
      for (var i = 0; i < raw.length; i++) {
        var ch = raw.charAt(i);
        var isSpace = ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\u00a0";
        if (isSpace) {
          if (previousSpace) continue;
          chars.push(" ");
          map.push(i);
          previousSpace = true;
        } else {
          chars.push(ch);
          map.push(i);
          previousSpace = false;
        }
      }
      return {
        root: root,
        pieces: pieces,
        byNode: byNode,
        raw: raw,
        text: chars.join(""),
        map: map
      };
    }

    function normIndexFromRaw(map, rawOffset) {
      var lo = 0;
      var hi = map.map.length - 1;
      var answer = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (map.map[mid] <= rawOffset) {
          answer = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return answer;
    }

    function resolveInMap(map, anchor) {
      var quote = normalizeText(anchor && anchor.quote);
      if (!quote) return null;
      var text = map.text;
      var hits = findAll(text, quote);
      if (!hits.length) return null;
      var target = typeof anchor.offset === "number" ? anchor.offset : -1;
      var prefix = normalizeText(anchor.prefix);
      var suffix = normalizeText(anchor.suffix);
      var best = hits[0];
      var bestScore = Infinity;
      for (var i = 0; i < hits.length; i++) {
        var at = hits[i];
        var score = target >= 0 ? Math.abs(at - target) : 0;
        if (prefix) {
          var before = text.slice(Math.max(0, at - prefix.length), at);
          if (!before.endsWith(prefix)) score += 10000;
        }
        if (suffix) {
          var after = text.slice(at + quote.length, at + quote.length + suffix.length);
          if (!after.startsWith(suffix)) score += 5000;
        }
        if (score < bestScore) {
          bestScore = score;
          best = at;
        }
      }
      return { start: best, end: best + quote.length };
    }

    function rawFromBoundary(map, range, isStart) {
      var container = isStart ? range.startContainer : range.endContainer;
      var offset = isStart ? range.startOffset : range.endOffset;
      if (container.nodeType === 3) {
        var piece = map.byNode.get(container);
        if (piece) {
          var local = Math.max(0, Math.min(offset, container.nodeValue.length));
          return piece.start + local;
        }
      }
      if (isStart) {
        for (var i = 0; i < map.pieces.length; i++) {
          var p = map.pieces[i];
          try {
            if (range.comparePoint(p.node, 0) >= 0) return p.start;
          } catch (_) {
            return p.start;
          }
        }
        return -1;
      }
      for (var j = map.pieces.length - 1; j >= 0; j--) {
        var q = map.pieces[j];
        try {
          if (range.comparePoint(q.node, q.node.nodeValue.length) <= 0) return q.end;
        } catch (_) {
          return q.end;
        }
      }
      return -1;
    }

    function rowPreviewText(row) {
      var body = row.querySelector('[class*="_markdown_"]');
      return normalizeText((body || row).innerText || row.textContent || "");
    }

    function anchorFromRange(row, range) {
      var map = buildTextMap(row);
      var rawStart = rawFromBoundary(map, range, true);
      var rawEnd = rawFromBoundary(map, range, false);
      if (rawStart < 0 || rawEnd < 0 || rawEnd <= rawStart) return null;
      var start = normIndexFromRaw(map, rawStart);
      var end = normIndexFromRaw(map, rawEnd);
      if (start < 0 || end <= start) return null;
      var text = map.text;
      while (start < end && text.charAt(start) === " ") start++;
      while (end > start && text.charAt(end - 1) === " ") end--;
      if (end <= start) return null;
      var quote = text.slice(start, end);
      if (!quote.trim()) return null;
      var meta = blockMeta(range, row);
      var sourceTurn = parseInt(row.getAttribute("data-chat-turn") || "0", 10) || 0;
      var turnText = "";
      if (sourceTurn) {
        var parts = [];
        var turnRows = document.querySelectorAll('[data-chat-turn="' + sourceTurn + '"]');
        for (var tr = 0; tr < turnRows.length; tr++) {
          if (!turnRows[tr].matches(ROW_SELECTOR)) continue;
          var partText = rowPreviewText(turnRows[tr]);
          if (partText) parts.push(partText);
        }
        turnText = truncate(parts.join("\n"), 12000);
      }
      return {
        kind: "message",
        messageKey: row.getAttribute("data-chat-node-key") || "",
        sourceTurn: sourceTurn,
        role: "assistant",
        quote: quote,
        prefix: text.slice(Math.max(0, start - 30), start),
        suffix: text.slice(end, end + 30),
        offset: start,
        blockIndex: meta.blockIndex,
        heading: meta.heading,
        context: meta.context,
        messageText: truncate(rowPreviewText(row), 6000),
        turnText: turnText
      };
    }

    function blockMeta(range, row) {
      var startEl = range.startContainer.nodeType === 3
        ? range.startContainer.parentElement
        : range.startContainer;
      var blocks = [];
      var candidates = row.querySelectorAll("p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th");
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        if (el.closest(SKIP_SELECTOR)) continue;
        if (el.textContent && el.textContent.trim()) blocks.push(el);
      }
      var blockEl = startEl && startEl.closest
        ? startEl.closest("p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th")
        : null;
      var index = blockEl ? blocks.indexOf(blockEl) : -1;
      if (index < 0 && startEl) {
        for (var j = 0; j < blocks.length; j++) {
          if (blocks[j].contains(startEl)) {
            index = j;
            break;
          }
        }
      }
      var heading = "";
      if (startEl) {
        var headings = row.querySelectorAll("h1,h2,h3,h4,h5,h6");
        for (var h = 0; h < headings.length; h++) {
          var position = headings[h].compareDocumentPosition(startEl);
          if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
            heading = (headings[h].textContent || "").trim();
          }
        }
      }
      var context = "";
      if (blockEl) context = truncate(normalizeText(blockEl.textContent), 1200);
      else if (index >= 0 && blocks[index]) context = truncate(normalizeText(blocks[index].textContent), 1200);
      return {
        blockIndex: index >= 0 ? index + 1 : 0,
        heading: truncate(heading, 40),
        context: context
      };
    }

    // ============================== §4 decorator ==============================
    function unwrapRow(row) {
      var marks = row.querySelectorAll("span." + OWN_CLASS + ".dshAnnoMark");
      for (var i = 0; i < marks.length; i++) {
        var mark = marks[i];
        var parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
      }
      var tags = row.querySelectorAll("sup." + OWN_CLASS + ".dshAnnoTag");
      for (var j = 0; j < tags.length; j++) {
        if (tags[j].parentNode) tags[j].parentNode.removeChild(tags[j]);
      }
      var replies = row.querySelectorAll("span." + OWN_CLASS + ".dshAnnoReplyTag");
      for (var r = 0; r < replies.length; r++) {
        var reply = replies[r];
        var replyParent = reply.parentNode;
        if (!replyParent) continue;
        var replyId = reply.getAttribute("data-dsh-anno-reply") || "";
        replyParent.replaceChild(document.createTextNode("!" + replyId + "!"), reply);
      }
    }

    function decorateReplyTags(row, store) {
      var walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
          var element = node.parentElement;
          if (!element) return NodeFilter.FILTER_REJECT;
          if (element.closest("pre, .katex, .katex-display, math, svg, ." + OWN_CLASS)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var nodes = [];
      var node;
      while ((node = walker.nextNode())) nodes.push(node);
      var pattern = /!(\d+)-(\d+)!/g;
      for (var i = 0; i < nodes.length; i++) {
        var textNode = nodes[i];
        var text = textNode.nodeValue;
        var match;
        var last = 0;
        var fragment = null;
        pattern.lastIndex = 0;
        while ((match = pattern.exec(text)) !== null) {
          var id = match[1] + "-" + match[2];
          if (!store.get(id)) continue;
          if (!fragment) fragment = document.createDocumentFragment();
          if (match.index > last) {
            fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
          }
          var chip = document.createElement("span");
          chip.className = "dshAnnoReplyTag " + OWN_CLASS;
          chip.setAttribute("data-dsh-anno-reply", id);
          chip.setAttribute("data-dsh-anno-tag", id);
          chip.setAttribute("data-dsh-anno-cluster", clusterOfAnno.get(id) || "");
          chip.textContent = id;
          fragment.appendChild(chip);
          last = match.index + match[0].length;
        }
        if (fragment) {
          if (last < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(last)));
          }
          if (textNode.parentNode) textNode.parentNode.replaceChild(fragment, textNode);
        }
      }
    }

    var clusterPicks = new Map();
    var clusterMembers = new Map();
    var clusterOfAnno = new Map();

    function clearClusters() {
      clusterPicks.clear();
      clusterMembers.clear();
      clusterOfAnno.clear();
    }

    function rebuildNode(node, segments) {
      var text = node.nodeValue || "";
      segments.sort(function (a, b) { return a.start - b.start; });
      var fragment = document.createDocumentFragment();
      var cursor = 0;
      for (var i = 0; i < segments.length; i++) {
        var segment = segments[i];
        var start = Math.max(cursor, segment.start);
        var end = Math.min(text.length, segment.end);
        if (start > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, start)));
        if (end > start) {
          var span = document.createElement("span");
          span.className = "dshAnnoMark " + OWN_CLASS + (segment.multi ? " dshAnnoMulti" : "");
          span.setAttribute("data-dsh-anno-tags", segment.anno.id);
          span.setAttribute("data-dsh-anno-id", segment.anno.id);
          span.setAttribute("data-dsh-anno-cluster", segment.cluster);
          span.textContent = text.slice(start, end);
          fragment.appendChild(span);
          if (segment.last) {
            var sup = document.createElement("sup");
            sup.className = "dshAnnoTag " + OWN_CLASS + (segment.multi ? " dshAnnoMulti" : "");
            sup.setAttribute("data-dsh-anno-tag", segment.anno.id);
            sup.setAttribute("data-dsh-anno-cluster", segment.cluster);
            // A tag in the annotated text is a marker, not a reference: it does
            // not jump anywhere, and its context menu lists the history here.
            sup.setAttribute("data-dsh-anno-marker", "");
            sup.textContent = segment.anno.id;
            fragment.appendChild(sup);
          }
        }
        cursor = Math.max(cursor, end);
      }
      if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
      if (node.parentNode) node.parentNode.replaceChild(fragment, node);
    }

    function decorateRow(row, items) {
      unwrapRow(row);
      if (isStreamingRow(row)) return;
      if (!items.length) return;
      var rowKey = row.getAttribute("data-chat-node-key") || "";
      var map = buildTextMap(row);
      var resolved = [];
      for (var i = 0; i < items.length; i++) {
        var range = resolveInMap(map, items[i].anchor);
        if (range) resolved.push({ anno: items[i], start: range.start, end: range.end });
      }
      if (!resolved.length) return;
      resolved.sort(function (a, b) { return a.start - b.start; });

      // Group annotations whose ranges overlap (transitively) into one cluster.
      var clusters = [];
      for (var r = 0; r < resolved.length; r++) {
        var entry = resolved[r];
        var last = clusters.length ? clusters[clusters.length - 1] : null;
        if (last !== null && entry.start < last.end) {
          last.items.push(entry);
          if (entry.end > last.end) last.end = entry.end;
        } else {
          clusters.push({ start: entry.start, end: entry.end, items: [entry] });
        }
      }

      // Pick the visible annotation of each cluster: the latest created one,
      // unless the reader right-clicked to select an older revision.
      var chosen = [];
      for (var c = 0; c < clusters.length; c++) {
        var cluster = clusters[c];
        var sorted = cluster.items.slice().sort(function (a, b) {
          return (b.anno.createdAt || 0) - (a.anno.createdAt || 0) ||
                 ((b.anno.turn || 0) - (a.anno.turn || 0)) ||
                 ((b.anno.c || 0) - (a.anno.c || 0));
        });
        var key = rowKey + "|" + sorted.map(function (item) { return item.anno.id; }).sort().join(",");
        var members = sorted.map(function (item) {
          return { id: item.anno.id, createdAt: item.anno.createdAt || 0 };
        });
        clusterMembers.set(key, members);
        for (var m = 0; m < members.length; m++) clusterOfAnno.set(members[m].id, key);
        var pickedId = clusterPicks.get(key);
        var visible = sorted[0];
        if (pickedId) {
          for (var p2 = 0; p2 < sorted.length; p2++) {
            if (sorted[p2].anno.id === pickedId) { visible = sorted[p2]; break; }
          }
        }
        chosen.push({
          anno: visible.anno,
          start: visible.start,
          end: visible.end,
          cluster: key,
          multi: sorted.length > 1
        });
      }

      var plan = [];
      for (var v = 0; v < chosen.length; v++) {
        var pick = chosen[v];
        var rawStart = map.map[pick.start];
        var rawEnd = map.map[pick.end - 1] + 1;
        var segments = [];
        for (var q = 0; q < map.pieces.length; q++) {
          var piece = map.pieces[q];
          var s = Math.max(rawStart, piece.start);
          var e = Math.min(rawEnd, piece.end);
          if (e > s) {
            segments.push({
              node: piece.node,
              start: s - piece.start,
              end: e - piece.start,
              anno: pick.anno,
              cluster: pick.cluster,
              multi: pick.multi,
              last: false
            });
          }
        }
        if (segments.length) {
          segments[segments.length - 1].last = true;
          plan = plan.concat(segments);
        }
      }
      if (!plan.length) return;
      var byNode = new Map();
      for (var k = 0; k < plan.length; k++) {
        var segment = plan[k];
        var list = byNode.get(segment.node);
        if (!list) {
          list = [];
          byNode.set(segment.node, list);
        }
        list.push(segment);
      }
      byNode.forEach(function (segments, node) {
        rebuildNode(node, segments);
      });
    }

    // The exact text a referenced chip expands to. Both the codec and the
    // sent-message decorator build it from this one helper, so the transcript
    // can be matched byte for byte.
    function annotationRowText(item) {
      if (!item) return "";
      var row = "!" + item.id + "! “" + truncate(normalizeText(item.anchor && item.anchor.quote), 400) + "”";
      if (item.previousTags && item.previousTags.length) {
        row += "（历史批注：" + item.previousTags.map(function (id) { return "!" + id + "!"; }).join("、") + "）";
      }
      var note = String(item.note || "").trim();
      if (note) row += " — " + note;
      return row;
    }

    function unwrapUserRow(row) {
      // v0.12 blocks restore their original serialized text wholesale.
      var blocks = row.querySelectorAll("span." + OWN_CLASS + ".dshAnnoUserAnno");
      for (var b = 0; b < blocks.length; b++) {
        var block = blocks[b];
        var blockParent = block.parentNode;
        if (!blockParent) continue;
        var raw = block.getAttribute("data-dsh-anno-raw") || "";
        blockParent.replaceChild(document.createTextNode(raw), block);
      }
      var tags = row.querySelectorAll("span." + OWN_CLASS + ".dshAnnoUserTag");
      for (var i = 0; i < tags.length; i++) {
        var tag = tags[i];
        var parent = tag.parentNode;
        if (!parent) continue;
        var tagId = tag.getAttribute("data-dsh-anno-user-tag") || "";
        parent.replaceChild(document.createTextNode("!" + tagId + "!"), tag);
      }
      var quotes = row.querySelectorAll("span." + OWN_CLASS + ".dshAnnoUserQuote");
      for (var q = 0; q < quotes.length; q++) {
        var quote = quotes[q];
        var quoteParent = quote.parentNode;
        if (!quoteParent) continue;
        while (quote.firstChild) quoteParent.insertBefore(quote.firstChild, quote);
        quoteParent.removeChild(quote);
      }
    }

    // Decorate the annotation rows a referenced chip expanded into a sent user
    // message: the !N-M! token becomes a chip, and the quoted original is set
    // apart from the user's own words. Rows are matched by the exact text the
    // codec produced, so the user's question after the row stays untouched.
    // Parse the serialized annotation that follows a !N-M! token. The codec and
    // this parser share `annotationRowText`, so the block can claim exactly the
    // text the chip expanded to and leave the user's own words alone.
    function parseAnnotationTail(text, tokenEnd, item) {
      // annotationRowText carries the token itself; the tail starts after it.
      var expected = annotationRowText(item);
      var token = "!" + item.id + "!";
      if (expected.indexOf(token) === 0) expected = expected.slice(token.length).replace(/^\s+/, "");
      var tail = text.slice(tokenEnd);
      var gapMatch = /^\s*/.exec(tail);
      var gap = gapMatch ? gapMatch[0].length : 0;
      var body = tail.slice(gap);
      var start = tokenEnd + gap;
      if (body.indexOf(expected) === 0) {
        return { end: start + expected.length, raw: expected, note: false };
      }
      var loose = /^“([^”]*)”/.exec(body);
      if (!loose) return null;
      return { end: start + loose[0].length, raw: loose[0], note: false };
    }

    function annotationBlock(id, item, parsed) {
      var block = document.createElement("span");
      block.className = "dshAnnoUserAnno " + OWN_CLASS;
      block.setAttribute("data-dsh-anno-user-tag", id);
      block.setAttribute("data-dsh-anno-raw", parsed.raw);

      var head = document.createElement("span");
      head.className = "dshAnnoUserAnnoHead";
      head.appendChild(document.createTextNode("批注"));
      var chip = document.createElement("span");
      chip.className = "dshAnnoUserTag " + OWN_CLASS;
      chip.setAttribute("data-dsh-anno-tag", id);
      chip.textContent = id;
      head.appendChild(chip);
      block.appendChild(head);

      var quote = "“" + truncate(normalizeText(item.anchor && item.anchor.quote), 400) + "”";
      if (parsed.raw.indexOf(quote) === 0) {
        var quoteLine = document.createElement("span");
        quoteLine.className = "dshAnnoUserQuote";
        quoteLine.textContent = quote;
        block.appendChild(quoteLine);
      }
      if (item.previousTags && item.previousTags.length) {
        var history = document.createElement("span");
        history.className = "dshAnnoUserHistory";
        history.textContent = "历史批注：" + item.previousTags.join("、");
        block.appendChild(history);
      }
      var note = String(item.note || "").trim();
      if (note && parsed.raw.length > quote.length) {
        var noteLine = document.createElement("span");
        noteLine.className = "dshAnnoUserNote";
        noteLine.textContent = "— " + note;
        block.appendChild(noteLine);
      }
      return block;
    }

    // Decorate the annotation rows a referenced chip expanded into a sent user
    // message: the whole row (tag, quoted original, note) becomes one set-off
    // block, the way a proof is set off from running text.
    function decorateUserTags(row, store) {
      // User messages are immutable after they render. Re-running the
      // unwrap/rewrap cycle would split the chip from the quoted original and
      // re-create them as separate text nodes, losing the quote styling.
      if (row.querySelector("[data-dsh-anno-user-tag]")) return;
      unwrapUserRow(row);
      var walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
        acceptNode: function (node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
          var element = node.parentElement;
          if (!element) return NodeFilter.FILTER_REJECT;
          if (element.closest("pre, .katex, .katex-display, math, svg, ." + OWN_CLASS)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      var nodes = [];
      var node;
      while ((node = walker.nextNode())) nodes.push(node);
      var pattern = /!(\d+)-(\d+)!/g;
      for (var i = 0; i < nodes.length; i++) {
        var textNode = nodes[i];
        var text = textNode.nodeValue;
        var match;
        var last = 0;
        var fragment = null;
        pattern.lastIndex = 0;
        while ((match = pattern.exec(text)) !== null) {
          var id = match[1] + "-" + match[2];
          var item = store.get(id);
          if (!item) continue;
          var tokenEnd = match.index + match[0].length;
          var parsed = parseAnnotationTail(text, tokenEnd, item);
          if (!parsed) {
            if (window.console && window.console.warn) {
              window.console.warn("dsh-annotate: unparsed token", id,
                JSON.stringify(text.slice(tokenEnd, tokenEnd + 160)));
            }
            continue;
          }
          if (!fragment) fragment = document.createDocumentFragment();
          if (match.index > last) {
            fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
          }
          fragment.appendChild(annotationBlock(id, item, parsed));
          last = parsed.end;
          pattern.lastIndex = parsed.end;
        }
        if (fragment) {
          if (last < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(last)));
          }
          if (textNode.parentNode) textNode.parentNode.replaceChild(fragment, textNode);
        }
      }
    }

    function readReaderPositions() {
      try {
        var parsed = JSON.parse(localStorage.getItem(READER_POS_KEY) || "{}");
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch (_) {
        return {};
      }
    }

    function writeReaderPositions(positions) {
      try {
        localStorage.setItem(READER_POS_KEY, JSON.stringify(positions || {}));
      } catch (_) {}
    }

    // ============================== §6 app ==============================
    function createApp(ctx) {
      var store = createStore();
      var state = {
        sessionId: null,
        expanded: false,
        editor: null,
        editorPayload: null,
        bar: null,
        barPayload: null,
        tip: null,
        tipTarget: null,
        tipId: null,
        tipHideTimer: 0,
        reader: null,
        readerTimer: 0,
        chooser: null,
        chooserKey: null,
        editorPos: null,
        readerPositions: {},
        decorateEpoch: 0,
        picksVersion: 0,
        pendingInherit: null,
        forkTries: 0,
        composerTip: null,
        composerTipChip: null,
        composerTipId: null,
        composerTipTimer: 0,
        toast: null,
        toastTimer: 0,
        decorateTimer: 0,
        lastDecorateAt: 0,
        lastSeenTurn: 0,
        safetyTicks: 0,
        tickTimer: 0,
        disposers: [],
        disposed: false,
        dock: null,
        panel: null,
        pill: null,
        count: null
      };

      function isOurs(element) {
        return element && element.closest
          ? element.closest(".dshAnnoBar,.dshAnnoEditor,.dshAnnoDock,.dshAnnoTip,.dshAnnoToast")
          : null;
      }

      function currentSessionId() {
        var holder = document.querySelector("[data-conversation-session]");
        var fromDom = holder ? holder.getAttribute("data-conversation-session") : "";
        if (fromDom) return fromDom;
        try {
          var face = ctx.get && ctx.get("uiSession");
          var adapter = face && face.adapter;
          var source = adapter && adapter.current;
          if (source && typeof source.getSnapshot === "function") {
            var binding = source.getSnapshot();
            if (binding && typeof binding.key === "string") return binding.key;
          }
        } catch (_) {}
        try {
          var raw = localStorage.getItem("dsh.sessions.current");
          if (raw) {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed.sessionId === "string") return parsed.sessionId;
          }
        } catch (_) {}
        return "";
      }

      function shellOf(sessionId) {
        if (!sessionId || !ctx.sessions || !ctx.conversation) return null;
        try {
          var scoped = ctx.sessions.scope(sessionId);
          if (!scoped) return null;
          return ctx.conversation.input.for(scoped);
        } catch (_) {
          return null;
        }
      }

      function readDraft(shell) {
        try {
          var snapshot = shell.state.getSnapshot();
          return snapshot && typeof snapshot.draft === "string" ? snapshot.draft : "";
        } catch (_) {
          return null;
        }
      }

      function writeDraft(shell, text) {
        try {
          shell.setDraft(text);
          return true;
        } catch (_) {
          return false;
        }
      }

      function lastTurn() {
        var rows = document.querySelectorAll("[data-chat-turn]");
        var max = 0;
        for (var i = 0; i < rows.length; i++) {
          var value = parseInt(rows[i].getAttribute("data-chat-turn") || "0", 10);
          if (value > max) max = value;
        }
        return max;
      }

      function assistantRows() {
        return document.querySelectorAll(ROW_SELECTOR);
      }

      function rowOfNode(node) {
        var element = node && node.nodeType === 3 ? node.parentElement : node;
        if (!element || !element.closest) return null;
        return element.closest(ROW_SELECTOR);
      }

      var STAMP_ATTR = "data-dsh-anno-stamp";

      function textDigest(value) {
        var text = String(value || "");
        var hash = 5381;
        for (var i = 0; i < text.length; i++) {
          hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
        }
        return text.length + ":" + hash;
      }

      // Re-decorating an already decorated row replaces the marks, which drops
      // the element under the pointer and makes the hover tooltip flicker. The
      // stamp records the exact inputs of the last decoration pass so an
      // unchanged row is left alone.
      function rowStamp(row, items) {
        return [
          state.decorateEpoch,
          state.picksVersion,
          store.version(),
          items.length,
          row.getAttribute("data-chat-node-key") || "",
          textDigest(row.textContent)
        ].join("|");
      }

      function decorationIntact(row, items) {
        if (!items.length) return !row.querySelector("span." + OWN_CLASS + ".dshAnnoMark");
        return row.querySelector("span." + OWN_CLASS + ".dshAnnoMark") !== null;
      }

      function decorateAll() {
        if (state.disposed) return;
        var rows = assistantRows();
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          var key = row.getAttribute("data-chat-node-key");
          if (!key) continue;
          var items = store.list().filter(function (item) {
            return item.anchor && item.anchor.messageKey === key;
          });
          if (!isStreamingRow(row) && row.getAttribute(STAMP_ATTR) === rowStamp(row, items) &&
              decorationIntact(row, items)) {
            continue;
          }
          try {
            if (!items.length) {
              unwrapRow(row);
            } else {
              decorateRow(row, items);
            }
            decorateReplyTags(row, store);
          } catch (error) {
            if (window.console && window.console.warn) {
              window.console.warn("dsh-annotate: decorate row failed", error);
            }
            continue;
          }
          row.setAttribute(STAMP_ATTR, rowStamp(row, items));
        }
        var userRows = document.querySelectorAll(USER_ROW_SELECTOR);
        for (var u = 0; u < userRows.length; u++) {
          try {
            decorateUserTags(userRows[u], store);
          } catch (error) {
            if (window.console && window.console.warn) {
              window.console.warn("dsh-annotate: decorate user row failed", error);
            }
          }
        }
        state.lastDecorateAt = Date.now();
      }

      function decorateUserRows() {
        if (state.disposed) return;
        var rows = document.querySelectorAll(USER_ROW_SELECTOR);
        for (var i = 0; i < rows.length; i++) decorateUserTags(rows[i], store);
        state.lastDecorateAt = Date.now();
      }

      function scheduleDecorate() {
        if (state.decorateTimer || state.disposed) return;
        state.decorateTimer = window.setTimeout(function () {
          state.decorateTimer = 0;
          decorateAll();
        }, 120);
      }

      // ---------- selection ----------
      function lastClientRect(range) {
        var rects = range.getClientRects();
        if (rects && rects.length) return rects[rects.length - 1];
        var bounding = range.getBoundingClientRect();
        if (bounding && (bounding.width || bounding.height)) return bounding;
        return null;
      }

      function readSelection() {
        var selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
        var range = selection.getRangeAt(0);
        var row = rowOfNode(range.startContainer);
        if (!row || row !== rowOfNode(range.endContainer)) return null;
        if (isStreamingRow(row)) return null;
        if (!(range.toString() || "").trim()) return null;
        var rect = lastClientRect(range);
        if (!rect) return null;
        return { range: range, row: row, rect: rect };
      }

      function resolvedForRow(row) {
        var map = buildTextMap(row);
        var key = row.getAttribute("data-chat-node-key");
        var items = store.list().filter(function (item) {
          return item.anchor && item.anchor.messageKey === key;
        });
        var out = [];
        for (var i = 0; i < items.length; i++) {
          var range = resolveInMap(map, items[i].anchor);
          if (range) out.push({ anno: items[i], start: range.start, end: range.end });
        }
        return { map: map, items: out };
      }

      function findOverlap(row, range) {
        var candidate = anchorFromRange(row, range);
        if (!candidate) return null;
        var start = candidate.offset;
        var end = start + candidate.quote.length;
        var info = resolvedForRow(row);
        for (var i = 0; i < info.items.length; i++) {
          var entry = info.items[i];
          if (start < entry.end && end > entry.start) return entry.anno;
        }
        return null;
      }

      function hideBar() {
        if (state.bar && state.bar.parentNode) state.bar.parentNode.removeChild(state.bar);
        state.bar = null;
        state.barPayload = null;
      }

      function showBar(payload) {
        hideBar();
        var bar = document.createElement("div");
        bar.className = "dshAnnoBar";
        bar.setAttribute("data-dsh-annotate", "");
        var button = document.createElement("button");
        button.type = "button";
        button.textContent = "＋ 批注";
        button.addEventListener("mousedown", function (event) {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          openEditorFromSelection(payload);
        });
        bar.appendChild(button);
        document.body.appendChild(bar);
        var rect = payload.rect;
        var left = Math.max(8, Math.min(rect.left, window.innerWidth - bar.offsetWidth - 8));
        var top = rect.top - bar.offsetHeight - 8;
        if (top < 8) top = rect.bottom + 8;
        bar.style.left = left + "px";
        bar.style.top = top + "px";
        state.bar = bar;
        state.barPayload = payload;
      }

      function onMouseUp(event) {
        if (state.disposed) return;
        if (event.button !== 0) return;
        if (isOurs(event.target)) return;
        if (event.target && event.target.closest && event.target.closest("[data-composer-seat]")) return;
        var selection = readSelection();
        if (!selection) {
          hideBar();
          return;
        }
        showBar({ selection: selection, rect: selection.rect });
      }

      function openEditorFromSelection(payload) {
        var selection = payload.selection;
        var row = selection.row;
        var anchor = anchorFromRange(row, selection.range);
        if (!anchor) {
          toast("这段选区无法定位到文本，请重新选择");
          hideBar();
          return;
        }
        openEditor({ mode: "new", anchor: anchor, quote: anchor.quote, rect: payload.rect });
        hideBar();
      }

      // ---------- editor ----------
      function closeEditor() {
        if (state.editor && state.editor.parentNode) state.editor.parentNode.removeChild(state.editor);
        state.editor = null;
        state.editorPayload = null;
      }

      function openEditor(payload) {
        closeEditor();
        hideBar();
        var card = document.createElement("div");
        card.className = "dshAnnoEditor";
        card.setAttribute("data-dsh-annotate", "");
        card.addEventListener("mousedown", function (event) { event.stopPropagation(); });

        var title = document.createElement("div");
        title.className = "dshAnnoEditorTitle";
        var titleText = document.createElement("span");
        if (payload.mode === "edit") {
          titleText.textContent = "编辑批注 " + payload.anno.id;
        } else if (payload.mode === "revise") {
          titleText.textContent = "修订批注 " + payload.anno.id;
        } else {
          titleText.textContent = "新建批注";
        }
        var titleMeta = document.createElement("span");
        titleMeta.style.cssText = "font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);";
        if (payload.mode === "edit" || payload.mode === "revise") {
          titleMeta.textContent = locationText(payload.anno.anchor) +
            (payload.mode === "revise" ? " · 将生成第" + (lastTurn() + 1) + "轮的新批注" : "");
        } else if (payload.anchor) {
          titleMeta.textContent = "第" + (lastTurn() + 1) + "轮";
        }
        title.appendChild(titleText);
        title.appendChild(titleMeta);

        var quote = document.createElement("div");
        quote.className = "dshAnnoEditorQuote";
        quote.textContent = "“" + truncate(
          (payload.mode === "edit" || payload.mode === "revise")
            ? normalizeText(payload.anno.anchor.quote)
            : normalizeText(payload.quote),
          220
        ) + "”";

        var textarea = document.createElement("textarea");
        textarea.placeholder = "写下你的注释（可留空）";
        textarea.value = (payload.mode === "edit" || payload.mode === "revise")
          ? String(payload.anno.note || "")
          : "";
        textarea.addEventListener("keydown", function (event) {
          if (event.key === "Escape") {
            event.stopPropagation();
            closeEditor();
            return;
          }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
            event.preventDefault();
            saveEditor(textarea.value);
          }
        });

        var foot = document.createElement("div");
        foot.className = "dshAnnoEditorFoot";
        var hint = document.createElement("span");
        hint.className = "dshAnnoEditorHint";
        hint.textContent = "Ctrl+Enter 保存 · Esc 取消";
        var actions = document.createElement("span");
        actions.style.cssText = "display:inline-flex;gap:6px;";
        var cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "dshAnnoBtn dshAnnoBtnSecond";
        cancel.textContent = "取消";
        cancel.addEventListener("click", closeEditor);
        var save = document.createElement("button");
        save.type = "button";
        save.className = "dshAnnoBtn";
        save.textContent = "保存";
        save.addEventListener("click", function () { saveEditor(textarea.value); });
        actions.appendChild(cancel);
        actions.appendChild(save);
        foot.appendChild(hint);
        foot.appendChild(actions);

        card.appendChild(title);
        card.appendChild(quote);
        card.appendChild(textarea);
        card.appendChild(foot);
        document.body.appendChild(card);
        state.editor = card;
        state.editorPayload = payload;

        var rect = payload.rect || { left: window.innerWidth / 2 - 196, top: 120, bottom: 160 };
        var height = card.offsetHeight;
        var left;
        var top;
        if (state.editorPos) {
          left = state.editorPos.left;
          top = state.editorPos.top;
        } else {
          left = Math.max(8, Math.min(rect.left, window.innerWidth - card.offsetWidth - 8));
          top = rect.top - height - 10;
          if (top < 8) top = Math.min(window.innerHeight - height - 8, rect.bottom + 10);
        }
        left = Math.max(8, Math.min(left, window.innerWidth - card.offsetWidth - 8));
        top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
        card.style.left = left + "px";
        card.style.top = Math.max(8, top) + "px";

        // The title row is the drag handle; the position is reused next time so
        // the editor stays where the user put it.
        title.addEventListener("mousedown", function (event) {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          var startRect = card.getBoundingClientRect();
          var offsetX = event.clientX - startRect.left;
          var offsetY = event.clientY - startRect.top;
          function move(e) {
            var nextLeft = Math.max(8, Math.min(e.clientX - offsetX, window.innerWidth - card.offsetWidth - 8));
            var nextTop = Math.max(8, Math.min(e.clientY - offsetY, window.innerHeight - card.offsetHeight - 8));
            card.style.left = nextLeft + "px";
            card.style.top = nextTop + "px";
          }
          function up() {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", up);
            state.editorPos = {
              left: parseFloat(card.style.left) || 8,
              top: parseFloat(card.style.top) || 8
            };
          }
          document.addEventListener("mousemove", move);
          document.addEventListener("mouseup", up);
        });
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }

      function addAnnotation(anchor, note, previousTags) {
        var turn = lastTurn() + 1;
        var tag = allocateTag(store.list(), turn);
        var item = {
          id: tag.id,
          turn: tag.turn,
          c: tag.c,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          sentAt: null,
          note: String(note == null ? "" : note),
          anchor: anchor,
          previousTags: Array.isArray(previousTags) ? previousTags : []
        };
        store.add(item);
        return item;
      }

      function saveEditor(note) {
        var payload = state.editorPayload;
        if (!payload) return;
        var value = String(note == null ? "" : note);
        if (payload.mode === "edit") {
          store.updateNote(payload.anno.id, value);
        } else if (payload.mode === "new") {
          addAnnotation(payload.anchor, value, []);
        } else if (payload.mode === "revise") {
          addAnnotation(payload.anno.anchor, value,
            [payload.anno.id].concat(payload.anno.previousTags || []));
        }
        closeEditor();
        decorateAll();
        renderDock();
        syncComposer();
      }

      // ---------- tooltip ----------
      function hideTip() {
        if (state.tipHideTimer) {
          window.clearTimeout(state.tipHideTimer);
          state.tipHideTimer = 0;
        }
        if (state.tip && state.tip.parentNode) state.tip.parentNode.removeChild(state.tip);
        state.tip = null;
        state.tipTarget = null;
        state.tipId = null;
      }

      function showTip(target, isMark) {
        var id = target.getAttribute("data-dsh-anno-tag") || target.getAttribute("data-dsh-anno-tags");
        if (!id) return;
        var item = store.get(id);
        if (!item) return;
        if (state.tip && state.tipTarget === target && state.tipId === id) return;
        hideTip();
        var tip = document.createElement("div");
        tip.className = "dshAnnoTip" + (isMark ? " is-note" : "");
        tip.setAttribute("data-dsh-annotate", "");
        var noteText = String(item.note || "").trim();
        var note = document.createElement("div");
        note.className = "dshAnnoTipNote";
        note.textContent = noteText || "（无注释）";
        if (!noteText) note.style.opacity = "0.65";
        tip.appendChild(note);
        if (!isMark) {
          var head = document.createElement("div");
          head.className = "dshAnnoTipHead";
          head.appendChild(document.createTextNode(item.id));
          var meta = document.createElement("span");
          meta.className = "dshAnnoTipMeta";
          meta.textContent = locationText(item.anchor);
          head.appendChild(meta);
          tip.insertBefore(head, note);
          var context = document.createElement("div");
          context.className = "dshAnnoTipContext";
          var contextText = item.anchor.turnText || item.anchor.messageText || item.anchor.context ||
            ((item.anchor.prefix || "") + item.anchor.quote + (item.anchor.suffix || ""));
          context.textContent = truncate(normalizeText(contextText), 1200);
          tip.appendChild(context);
          var clusterKey = target.getAttribute("data-dsh-anno-cluster");
          var members = clusterKey ? clusterMembers.get(clusterKey) : null;
          if (members && members.length > 1) {
            var stateLine = document.createElement("div");
            stateLine.className = "dshAnnoTipState";
            stateLine.textContent = "这处有 " + members.length + " 条历史批注";
            tip.appendChild(stateLine);
          }
        }
        document.body.appendChild(tip);
        var rect = target.getBoundingClientRect();
        var width = tip.offsetWidth;
        var height = tip.offsetHeight;
        var left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
        var top = rect.top - height - 8;
        if (top < 8) top = rect.bottom + 8;
        tip.style.left = left + "px";
        tip.style.top = Math.max(8, top) + "px";
        state.tip = tip;
        state.tipTarget = target;
        state.tipId = id;
      }

      function hideTipSoon() {
        if (state.tipHideTimer) window.clearTimeout(state.tipHideTimer);
        state.tipHideTimer = window.setTimeout(function () {
          state.tipHideTimer = 0;
          hideTip();
        }, 140);
      }

      function readerBody(item) {
        var body = document.createElement("div");
        body.className = "dshAnnoReaderBody";
        var text = normalizeText(item.anchor.turnText || item.anchor.messageText ||
          item.anchor.context || ((item.anchor.prefix || "") + item.anchor.quote + (item.anchor.suffix || "")));
        var quote = normalizeText(item.anchor.quote || "");
        var at = quote ? text.indexOf(quote) : -1;
        if (at >= 0) {
          body.appendChild(document.createTextNode(text.slice(0, at)));
          var mark = document.createElement("mark");
          mark.className = "dshAnnoReaderMark";
          mark.textContent = text.slice(at, at + quote.length);
          body.appendChild(mark);
          body.appendChild(document.createTextNode(text.slice(at + quote.length)));
        } else {
          body.textContent = text;
        }
        return body;
      }

      // The composer floats over the transcript; a transcript preview must stay
      // above it instead of covering the input. The seat wraps the whole composer
      // panel, so its top edge is the line the preview may not cross.
      function composerTopEdge() {
        var seat = document.querySelector("[data-composer-seat]");
        if (!seat) return window.innerHeight;
        var rect = seat.getBoundingClientRect();
        if (!rect.height) return window.innerHeight;
        return Math.min(window.innerHeight, Math.max(0, rect.top));
      }

      function hideReader() {
        if (state.readerTimer) {
          window.clearTimeout(state.readerTimer);
          state.readerTimer = 0;
        }
        if (state.reader && state.reader.parentNode) state.reader.parentNode.removeChild(state.reader);
        state.reader = null;
      }

      function showReader(item, anchorEl, options) {
        if (!item || !anchorEl) return;
        hideReader();
        var card = document.createElement("div");
        card.className = "dshAnnoReader";
        card.setAttribute("data-dsh-annotate", "");
        card.setAttribute("data-dsh-anno-reader", item.id);
        var grip = document.createElement("div");
        grip.className = "dshAnnoReaderGrip";
        var body = readerBody(item);
        card.appendChild(grip);
        card.appendChild(body);
        card.addEventListener("contextmenu", function (event) {
          event.preventDefault();
          event.stopPropagation();
          hideReader();
        });
        document.body.appendChild(card);

        var rect = anchorEl.getBoundingClientRect();
        var container = options && options.container ? options.container.getBoundingClientRect() : null;
        var width = container ? Math.min(520, container.width - 16) : Math.min(520, window.innerWidth - 20);
        width = Math.max(240, width);
        card.style.width = width + "px";
        var containerTop = container ? container.top + 8 : 8;
        var containerBottom = container
          ? container.bottom - 8
          : Math.min(window.innerHeight - 8, composerTopEdge() - 8);
        var spaceAbove = rect.top - 8 - containerTop;
        var spaceBelow = containerBottom - rect.bottom - 8;
        var below = spaceBelow >= 160 || spaceBelow >= spaceAbove;
        var available = below ? spaceBelow : spaceAbove;
        card.style.maxHeight = Math.max(120, Math.min(260, available)) + "px";
        var height = card.offsetHeight;

        var left;
        var top;
        // Every tag location keeps its own spot: moving the preview of a tag in
        // the transcript must not move the one opened from the sidebar.
        var posKey = (options && options.posKey) || ("doc:" + item.id);
        var savedPos = state.readerPositions[posKey];
        if (savedPos) {
          left = savedPos.left;
          top = savedPos.top;
        } else {
          left = container ? container.left + 8 : Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
          top = below ? rect.bottom + 8 : rect.top - height - 8;
        }
        left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
        top = Math.max(8, Math.min(top, containerBottom - height));
        if (top + height > containerBottom) {
          card.style.maxHeight = Math.max(96, containerBottom - top) + "px";
          height = card.offsetHeight;
          top = Math.max(8, containerBottom - height);
        }
        card.style.left = left + "px";
        card.style.top = top + "px";

        // Start at the annotated passage, not at the top of the whole turn.
        var mark = body.querySelector(".dshAnnoReaderMark");
        if (mark) {
          var bodyRect = body.getBoundingClientRect();
          var markRect = mark.getBoundingClientRect();
          var delta = (markRect.top - bodyRect.top) - body.clientHeight / 2 + markRect.height / 2;
          body.scrollTop = Math.max(0, body.scrollTop + delta);
        }

        // Drag by the grip; the position is remembered for the next preview.
        grip.addEventListener("mousedown", function (event) {
          event.preventDefault();
          event.stopPropagation();
          var startRect = card.getBoundingClientRect();
          var offsetX = event.clientX - startRect.left;
          var offsetY = event.clientY - startRect.top;
          function move(e) {
            var nextLeft = Math.max(8, Math.min(e.clientX - offsetX, window.innerWidth - card.offsetWidth - 8));
            var nextTop = Math.max(8, Math.min(e.clientY - offsetY, containerBottom - card.offsetHeight));
            card.style.left = nextLeft + "px";
            card.style.top = nextTop + "px";
          }
          function up() {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", up);
            state.readerPositions[posKey] = {
              left: parseFloat(card.style.left) || 8,
              top: parseFloat(card.style.top) || 8
            };
            writeReaderPositions(state.readerPositions);
          }
          document.addEventListener("mousemove", move);
          document.addEventListener("mouseup", up);
        });

        state.reader = card;
      }

      function toggleReader(item, anchorEl, options) {
        if (!item) return;
        if (state.reader && state.reader.getAttribute("data-dsh-anno-reader") === item.id) {
          hideReader();
          return;
        }
        showReader(item, anchorEl, options);
      }

      // ---------- cluster chooser (right-click a transcript marker tag) ----------
      function hideChooser() {
        if (state.chooser && state.chooser.parentNode) state.chooser.parentNode.removeChild(state.chooser);
        state.chooser = null;
        state.chooserKey = null;
      }

      function chooseCluster(key, id) {
        if (!key || !id) return;
        clusterPicks.set(key, id);
        state.picksVersion += 1;
        decorateAll();
        hideChooser();
      }

      function deleteClusterItem(id) {
        if (!id) return;
        store.remove(id);
        decorateAll();
        renderDock();
        syncComposer();
        hideChooser();
      }

      function showChooser(key, anchorEl, visibleId) {
        if (!key) return;
        var members = clusterMembers.get(key);
        if (!members || !members.length) return;
        if (state.chooser && state.chooserKey === key) {
          hideChooser();
          return;
        }
        hideChooser();
        hideTip();
        var card = document.createElement("div");
        card.className = "dshAnnoChooser";
        card.setAttribute("data-dsh-annotate", "");
        card.addEventListener("mousedown", function (event) { event.stopPropagation(); });

        var head = document.createElement("div");
        head.className = "dshAnnoChooserHead";
        head.textContent = members.length > 1
          ? "这处有 " + members.length + " 条批注"
          : "这处批注";
        card.appendChild(head);

        for (var i = 0; i < members.length; i++) {
          var id = members[i].id;
          var item = store.get(id);
          if (!item) continue;
          var row = document.createElement("div");
          row.className = "dshAnnoChooserRow" + (id === visibleId ? " is-visible" : "");
          row.setAttribute("data-dsh-anno-choice", id);
          var tag = document.createElement("span");
          tag.className = "dshAnnoChooserTag";
          tag.textContent = id;
          row.appendChild(tag);
          if (!item.sentAt) {
            var badge = document.createElement("span");
            badge.className = "dshAnnoChooserBadge";
            badge.textContent = "本轮";
            row.appendChild(badge);
          }
          var note = document.createElement("span");
          note.className = "dshAnnoChooserNote";
          note.textContent = String(item.note || "").trim() || "（无注释）";
          row.appendChild(note);
          if (!item.sentAt) {
            var del = document.createElement("button");
            del.type = "button";
            del.className = "dshAnnoChooserDel";
            del.title = "删除这条批注";
            del.setAttribute("data-dsh-anno-choice-delete", id);
            del.textContent = "✕";
            del.addEventListener("click", function (event) {
              event.preventDefault();
              event.stopPropagation();
              var target = event.currentTarget.getAttribute("data-dsh-anno-choice-delete");
              deleteClusterItem(target);
            });
            row.appendChild(del);
          }
          row.addEventListener("click", function (event) {
            var choice = event.currentTarget.getAttribute("data-dsh-anno-choice");
            chooseCluster(key, choice);
          });
          card.appendChild(row);
        }
        document.body.appendChild(card);
        state.chooser = card;
        state.chooserKey = key;

        var rect = anchorEl.getBoundingClientRect();
        var width = card.offsetWidth;
        var height = card.offsetHeight;
        var left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
        var limit = Math.min(window.innerHeight - 8, composerTopEdge() - 8);
        var top = rect.top - height - 8;
        if (top < 8) top = rect.bottom + 8;
        top = Math.max(8, Math.min(top, limit - height));
        card.style.left = left + "px";
        card.style.top = top + "px";
      }

      // ---------- references popup (left-click a transcript marker tag) ----------
      function referenceEntries(id) {
        var entries = [];
        function add(kind, el, turn, label) {
          if (!el) return;
          var row = el.closest ? el.closest("[data-chat-turn]") : null;
          var turnText = turn != null ? turn : (row ? row.getAttribute("data-chat-turn") : "");
          entries.push({
            kind: kind,
            el: el,
            label: (turnText ? "第 " + turnText + " 轮 · " : "") + label
          });
        }
        var userTags = document.querySelectorAll('[data-dsh-anno-user-tag="' + id + '"]');
        for (var u = 0; u < userTags.length; u++) {
          add("user", userTags[u], null, "用户消息");
        }
        var replyTags = document.querySelectorAll('[data-dsh-anno-reply="' + id + '"]');
        for (var r = 0; r < replyTags.length; r++) {
          add("reply", replyTags[r], null, "回复引用");
        }
        var chips = document.querySelectorAll('[data-composer-chip="annotate"]');
        for (var c = 0; c < chips.length; c++) {
          var text = chips[c].textContent || "";
          if (text.indexOf(id) >= 0) add("composer", chips[c], "", "输入框草稿");
        }
        return entries;
      }

      function flashElement(el) {
        if (!el || !el.classList) return;
        el.classList.add("dshAnnoFlash");
        window.setTimeout(function () { el.classList.remove("dshAnnoFlash"); }, 1400);
      }

      function jumpToReference(entry) {
        var el = entry && entry.el;
        if (!el || !el.isConnected) return;
        if (entry.kind === "composer") {
          el.scrollIntoView({ block: "nearest" });
        } else {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
        }
        flashElement(el);
        var chip = el.querySelector ? el.querySelector(".dshAnnoUserTag") : null;
        if (chip) flashElement(chip);
      }

      function showReferences(id, anchorEl) {
        var key = "refs:" + id;
        if (state.chooser && state.chooserKey === key) {
          hideChooser();
          return;
        }
        var entries = referenceEntries(id);
        hideChooser();
        hideTip();
        var card = document.createElement("div");
        card.className = "dshAnnoChooser";
        card.setAttribute("data-dsh-annotate", "");
        card.addEventListener("mousedown", function (event) { event.stopPropagation(); });

        var head = document.createElement("div");
        head.className = "dshAnnoChooserHead";
        head.textContent = id + " 的引用" + (entries.length ? " · " + entries.length + " 处" : "");
        card.appendChild(head);

        if (!entries.length) {
          var empty = document.createElement("div");
          empty.className = "dshAnnoChooserEmpty";
          empty.textContent = "还没有在别处引用这条批注";
          card.appendChild(empty);
        }
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          var row = document.createElement("div");
          row.className = "dshAnnoChooserRow";
          row.setAttribute("data-dsh-anno-ref-kind", entry.kind);
          var label = document.createElement("span");
          label.className = "dshAnnoChooserBadge";
          label.textContent = entry.label;
          row.appendChild(label);
          var excerpt = document.createElement("span");
          excerpt.className = "dshAnnoChooserNote";
          excerpt.textContent = entry.kind === "composer"
            ? "点击回到输入框中的引用"
            : String(entry.el.innerText || "").replace(/\s+/g, " ").slice(0, 80);
          row.appendChild(excerpt);
          (function (target) {
            row.addEventListener("click", function (event) {
              event.preventDefault();
              event.stopPropagation();
              jumpToReference(target);
              hideChooser();
            });
          })(entry);
          card.appendChild(row);
        }
        document.body.appendChild(card);
        state.chooser = card;
        state.chooserKey = key;

        var rect = anchorEl.getBoundingClientRect();
        var width = card.offsetWidth;
        var height = card.offsetHeight;
        var left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
        var limit = Math.min(window.innerHeight - 8, composerTopEdge() - 8);
        var top = rect.top - height - 8;
        if (top < 8) top = rect.bottom + 8;
        top = Math.max(8, Math.min(top, limit - height));
        card.style.left = left + "px";
        card.style.top = top + "px";
      }

      function hideComposerTip() {
        if (state.composerTipTimer) {
          window.clearTimeout(state.composerTipTimer);
          state.composerTipTimer = 0;
        }
        if (state.composerTip && state.composerTip.parentNode) {
          state.composerTip.parentNode.removeChild(state.composerTip);
        }
        state.composerTip = null;
        state.composerTipChip = null;
        state.composerTipId = null;
      }

      function hideComposerTipSoon() {
        if (state.composerTipTimer) window.clearTimeout(state.composerTipTimer);
        state.composerTipTimer = window.setTimeout(function () {
          state.composerTipTimer = 0;
          // A portal re-render can deliver mouseout after the replacement
          // chip's mouseover; keep the card while the pointer is still on it.
          if (document.querySelector('[data-composer-chip="annotate"]:hover, .dshAnnoChipPreview:hover')) {
            return;
          }
          hideComposerTip();
        }, 200);
      }

      function stripChipTitle(chip) {
        if (!chip) return;
        chip.removeAttribute("title");
        var titled = chip.querySelectorAll("[title]");
        for (var i = 0; i < titled.length; i++) titled[i].removeAttribute("title");
      }

      function showComposerTip(chip) {
        if (state.composerTipTimer) {
          window.clearTimeout(state.composerTipTimer);
          state.composerTipTimer = 0;
        }
        stripChipTitle(chip);
        var match = /(\d+)-(\d+)/.exec(chip.textContent || "");
        if (!match) return;
        var id = match[1] + "-" + match[2];
        var item = store.get(id);
        if (!item) return;
        // The chip's decorator portal may re-render while the pointer rests on
        // it; keep the existing card instead of rebuilding (that was the flicker).
        if (state.composerTip && state.composerTipId === id &&
            state.composerTip.parentNode) return;
        hideComposerTip();
        var card = document.createElement("div");
        card.className = "dshAnnoChipPreview";
        card.setAttribute("data-dsh-annotate", "");
        var body = document.createElement("div");
        body.className = "dshAnnoChipPreviewBody";
        var text = normalizeText(item.anchor.turnText || item.anchor.messageText || item.anchor.context ||
          ((item.anchor.prefix || "") + item.anchor.quote + (item.anchor.suffix || "")));
        var quote = normalizeText(item.anchor.quote);
        var at = quote ? text.indexOf(quote) : -1;
        if (at >= 0) {
          body.appendChild(document.createTextNode(text.slice(0, at)));
          var mark = document.createElement("mark");
          mark.className = "dshAnnoChipPreviewMark";
          mark.textContent = text.slice(at, at + quote.length);
          body.appendChild(mark);
          body.appendChild(document.createTextNode(text.slice(at + quote.length)));
        } else {
          body.textContent = text;
        }
        card.appendChild(body);
        card.addEventListener("mouseenter", function () {
          if (state.composerTipTimer) {
            window.clearTimeout(state.composerTipTimer);
            state.composerTipTimer = 0;
          }
        });
        card.addEventListener("mouseleave", hideComposerTipSoon);
        document.body.appendChild(card);
        var rect = chip.getBoundingClientRect();
        var width = card.offsetWidth;
        var height = card.offsetHeight;
        var left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        var top = rect.top - height - 8;
        if (top < 8) top = Math.min(window.innerHeight - height - 8, rect.bottom + 8);
        card.style.left = left + "px";
        card.style.top = Math.max(8, top) + "px";
        state.composerTip = card;
        state.composerTipChip = chip;
        state.composerTipId = id;
      }

      function onMouseOver(event) {
        var mark = event.target && event.target.closest
          ? event.target.closest("span.dshAnnoMark")
          : null;
        if (!mark) return;
        // The superscript is a jump/reader target, not a hover target.
        if (event.target.closest("sup.dshAnnoTag")) {
          hideTipSoon();
          return;
        }
        if (state.tipTarget === mark) return;
        showTip(mark, true);
      }

      function onMouseOut(event) {
        var mark = event.target && event.target.closest
          ? event.target.closest("span.dshAnnoMark")
          : null;
        if (!mark) return;
        var related = event.relatedTarget;
        if (related && related.nodeType === 1 && related.closest &&
            related.closest("span.dshAnnoMark")) return;
        if (state.tipTarget === mark) hideTipSoon();
      }

      // ---------- jump ----------
      function flash(id) {
        var elements = document.querySelectorAll('[data-dsh-anno-id="' + id + '"]');
        if (!elements.length) return false;
        for (var i = 0; i < elements.length; i++) {
          elements[i].classList.add("dshAnnoFlash");
          (function (element) {
            window.setTimeout(function () { element.classList.remove("dshAnnoFlash"); }, 1400);
          })(elements[i]);
        }
        elements[0].scrollIntoView({ block: "center", behavior: "smooth" });
        return true;
      }

      function findLoadEarlier() {
        var buttons = document.querySelectorAll("button");
        for (var i = 0; i < buttons.length; i++) {
          var text = (buttons[i].innerText || "").trim();
          if (/加载更早|加载历史|Load earlier|Load history/i.test(text)) return buttons[i];
        }
        return null;
      }

      function tryLoadMessage(item) {
        var anchor = item.anchor || {};
        var turn = anchor.sourceTurn;
        if (turn) {
          var groups = document.querySelectorAll('[data-chat-turn="' + turn + '"] [data-step-process]');
          for (var g = 0; g < groups.length; g++) {
            var body = groups[g].querySelector("[data-step-process-body]");
            if (body && body.offsetHeight === 0) {
              var header = groups[g].querySelector("button");
              if (header) {
                header.click();
                return true;
              }
            }
          }
        }
        if (anchor.messageKey) {
          var row = document.querySelector('[data-chat-node-key="' + anchor.messageKey + '"]');
          if (row) {
            decorateAll();
            return true;
          }
        }
        var earlier = findLoadEarlier();
        if (earlier) {
          earlier.click();
          return true;
        }
        var scroller = document.querySelector("[data-conversation-scroll]");
        if (scroller && scroller.scrollTop > 0) {
          scroller.scrollTop = 0;
          return true;
        }
        return false;
      }

      function attemptJump(id, attempt) {
        var item = store.get(id);
        if (!item) return;
        var key = clusterOfAnno.get(id);
        if (key) {
          clusterPicks.set(key, id);
          decorateAll();
        }
        if (flash(id)) return;
        if (attempt >= 8) {
          toast("目标消息尚未加载，请先向上滚动到" + locationText(item.anchor));
          return;
        }
        var acted = false;
        try {
          acted = tryLoadMessage(item);
        } catch (_) {
          acted = false;
        }
        window.setTimeout(function () {
          attemptJump(id, attempt + 1);
        }, acted ? 650 : 300);
      }

      function jumpTo(id) {
        attemptJump(id, 0);
      }

      function openHistory() {
        try {
          ctx.sidebarRight.openTab(HISTORY_KIND);
        } catch (_) {
          toast("右侧栏里的批注历史暂时打不开");
        }
      }

      // ---------- toast ----------
      function toast(message) {
        if (state.toast && state.toast.parentNode) state.toast.parentNode.removeChild(state.toast);
        var el = document.createElement("div");
        el.className = "dshAnnoToast";
        el.setAttribute("data-dsh-annotate", "");
        el.textContent = message;
        document.body.appendChild(el);
        state.toast = el;
        if (state.toastTimer) window.clearTimeout(state.toastTimer);
        state.toastTimer = window.setTimeout(function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (state.toast === el) state.toast = null;
          state.toastTimer = 0;
        }, 2600);
      }

      // ---------- dock + panel ----------
      function relativeTime(timestamp) {
        if (!timestamp) return "";
        var delta = Math.max(0, Date.now() - timestamp);
        var minute = 60000;
        if (delta < minute) return "刚刚";
        if (delta < 60 * minute) return Math.floor(delta / minute) + " 分钟前";
        if (delta < 24 * 60 * minute) return Math.floor(delta / (60 * minute)) + " 小时前";
        return Math.floor(delta / (24 * 60 * minute)) + " 天前";
      }

      // v0.4: no floating pill above the composer. The sidebar tab is opened
      // automatically after adding an annotation and through the guide entry.
      function renderDock() {
        if (state.dock && state.dock.parentNode) state.dock.parentNode.removeChild(state.dock);
        state.dock = null;
        state.pill = null;
        state.count = null;
        state.expanded = false;
      }

      function positionDock() {
        if (!state.dock) return;
        var seat = document.querySelector("[data-composer-seat]");
        var rect = seat ? seat.getBoundingClientRect() : null;
        if (!rect) {
          state.dock.style.left = "24px";
          state.dock.style.bottom = "96px";
          return;
        }
        var left = Math.max(12, Math.min(rect.left + 14, window.innerWidth - 380));
        state.dock.style.left = left + "px";
        state.dock.style.bottom = (window.innerHeight - rect.top + 8) + "px";
      }

      // ---------- right-sidebar history tab (React) ----------
      function formatStamp(timestamp) {
        if (!timestamp) return "";
        var date = new Date(timestamp);
        function pad(value) { return value < 10 ? "0" + value : String(value); }
        return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
          " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
      }

      function HistoryBody() {
        var bump = React.useState(0);
        var force = bump[1];
        var editState = React.useState(null);
        var editing = editState[0];
        var setEditing = editState[1];
        var collapseState = React.useState({});
        var collapsed = collapseState[0];
        var setCollapsed = collapseState[1];
        React.useEffect(function () {
          return store.subscribe(function () {
            force(function (n) { return n + 1; });
          });
        }, []);

        function startEdit(item) {
          setEditing({
            id: item.id,
            text: String(item.note || ""),
            revise: item.sentAt != null
          });
        }

        function saveEdit() {
          if (!editing) return;
          if (editing.revise) {
            var old = store.get(editing.id);
            if (old) {
              addAnnotation(old.anchor, editing.text,
                [old.id].concat(old.previousTags || []));
            }
          } else {
            store.updateNote(editing.id, editing.text);
          }
          setEditing(null);
          decorateAll();
          syncComposer();
        }

        function cancelEdit() {
          setEditing(null);
        }

        function removeItem(id) {
          store.remove(id);
          setEditing(null);
          hideTip();
          decorateAll();
          syncComposer();
        }

        function toggleTurn(turn) {
          var next = Object.assign({}, collapsed);
          next[turn] = collapsed[turn] === false ? true : false;
          setCollapsed(next);
        }

        function overlapsFor(item) {
          var a = item.anchor || {};
          if (!a.messageKey) return [];
          var start = typeof a.offset === "number" ? a.offset : 0;
          var end = start + String(a.quote || "").length;
          return store.list().filter(function (other) {
            if (other.id === item.id) return false;
            var b = other.anchor || {};
            if (b.messageKey !== a.messageKey) return false;
            var bStart = typeof b.offset === "number" ? b.offset : 0;
            var bEnd = bStart + String(b.quote || "").length;
            return start < bEnd && bStart < end;
          }).sort(function (x, y) {
            return (x.createdAt || 0) - (y.createdAt || 0);
          });
        }

        function renderItem(item) {
          var isEditing = editing !== null && editing.id === item.id;
          var quote = truncate(normalizeText(item.anchor.quote), 220);
          var noteText = String(item.note || "").trim();
          var overlaps = overlapsFor(item);
          var children = [
            h("div", { key: "actions", className: "dshAnnoSbTopActions" },
              h("button", {
                key: "edit",
                type: "button",
                className: "dshAnnoSbIcon",
                "data-dsh-anno-sb-edit": item.id,
                title: item.sentAt ? "修订（生成当前轮新批注）" : "编辑注释",
                onClick: function () { startEdit(item); }
              }, "✎"),
              item.sentAt ? null : h("button", {
                key: "del",
                type: "button",
                className: "dshAnnoSbIcon",
                "data-dsh-anno-sb-del": item.id,
                title: "删除批注",
                onClick: function () { removeItem(item.id); }
              }, "×")
            ),
            h("div", { key: "meta", className: "dshAnnoSbItemMeta" },
              h("button", {
                key: "tag",
                type: "button",
                className: "dshAnnoSbItemTag",
                "data-dsh-anno-sb-tag": item.id,
                title: "跳到原文",
                onClick: function (id) {
                  return function (event) { event.stopPropagation(); jumpTo(id); };
                }(item.id)
              }, item.id),
              " 原文第" + (item.anchor.sourceTurn || "?") + "轮 · " + formatStamp(item.createdAt))
          ];
          if (isEditing) {
            children.push(h("div", { key: "quote", className: "dshAnnoSbItemQuote" }, "“" + quote + "”"));
            children.push(h("textarea", {
              key: "edit",
              className: "dshAnnoSbEdit",
              value: editing.text,
              autoFocus: true,
              onChange: function (event) {
                setEditing({ id: item.id, text: event.target.value, revise: editing.revise });
              },
              onKeyDown: function (event) {
                if (event.key === "Escape") { event.preventDefault(); cancelEdit(); }
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                  event.preventDefault();
                  saveEdit();
                }
              }
            }));
            children.push(h("div", { key: "editActions", className: "dshAnnoSbEditActions" },
              h("button", { type: "button", className: "dshAnnoSbBtn", "data-dsh-anno-sb-save": "", onClick: saveEdit }, "保存"),
              h("button", { type: "button", className: "dshAnnoSbBtn is-ghost", "data-dsh-anno-sb-cancel": "", onClick: cancelEdit }, "取消"),
              editing.revise ? h("span", { className: "dshAnnoSbReviseHint" }, "保存后生成当前轮新批注") : null
            ));
          } else {
            children.push(h("div", { key: "quote", className: "dshAnnoSbItemQuote" }, "“" + quote + "”"));
            if (noteText) {
              children.push(h("div", { key: "note", className: "dshAnnoSbItemNote" }, noteText));
            }
          }
          if (overlaps.length) {
            children.push(h("div", { key: "overlap", className: "dshAnnoSbOverlap" },
              h("span", { key: "label", className: "dshAnnoSbOverlapLabel" }, "重叠"),
              overlaps.map(function (other) {
                return h("button", {
                  key: other.id,
                  type: "button",
                  className: "dshAnnoSbOverlapTag",
                  "data-dsh-anno-sb-overlap": other.id,
                  title: "跳到这条重叠批注",
                  onClick: function (event) {
                    event.stopPropagation();
                    jumpTo(other.id);
                  }
                }, other.id);
              })
            ));
          }
          return h("div", {
            key: item.id,
            className: "dshAnnoSbItem",
            "data-dsh-anno-row": item.id,
            onContextMenu: function (event) {
              event.preventDefault();
              event.stopPropagation();
              toggleReader(item, event.currentTarget, {
                container: event.currentTarget.closest("[data-dsh-anno-sidebar]"),
                posKey: "side:" + item.id
              });
            }
          }, children);
        }

        var all = store.list().slice();
        var pending = all.filter(function (item) { return !item.sentAt; })
          .sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
        var sent = all.filter(function (item) { return item.sentAt; });
        var byTurn = {};
        sent.forEach(function (item) {
          if (!byTurn[item.turn]) byTurn[item.turn] = [];
          byTurn[item.turn].push(item);
        });
        var turns = Object.keys(byTurn).map(Number).sort(function (a, b) { return b - a; });

        var children = [
          h("div", { className: "dshAnnoSbHead", key: "head" },
            h("div", { className: "dshAnnoSbTitle", key: "title" }, "批注历史"),
            h("span", { className: "dshAnnoSbVersion", key: "version" }, "v" + PLUGIN_VERSION),
            h("div", { className: "dshAnnoSbSub", key: "sub" },
              all.length + " 条" + (pending.length ? " · " + pending.length + " 条待发送" : ""))
          )
        ];

        if (!all.length) {
          children.push(h("div", { className: "dshAnnoSbEmpty", key: "empty" },
            "还没有批注。选中助手回答里的文字即可开始。"));
        } else {
          for (var t = 0; t < turns.length; t++) {
            var turn = turns[t];
            var items = byTurn[turn].slice().sort(function (a, b) {
              return (a.c || 0) - (b.c || 0);
            });
            var isCollapsed = collapsed[turn] !== false;
            children.push(h("button", {
              type: "button",
              className: "dshAnnoSbGroupHead" + (isCollapsed ? " is-collapsed" : ""),
              key: "turn" + turn,
              onClick: function (value) { return function () { toggleTurn(value); }; }(turn)
            },
              h("span", { className: "dshAnnoSbGroupChevron" }, isCollapsed ? "▸" : "▾"),
              h("span", null, "第 " + turn + " 轮"),
              h("span", { className: "dshAnnoSbGroupCount" }, items.length + " 条")
            ));
            if (!isCollapsed) {
              for (var i = 0; i < items.length; i++) children.push(renderItem(items[i]));
            }
          }
          if (pending.length) {
            children.push(h("div", { className: "dshAnnoSbGroupHead is-current", key: "current" },
              h("span", { className: "dshAnnoSbGroupChevron" }, "▾"),
              h("span", null, "当前轮次"),
              h("span", { className: "dshAnnoSbGroupCount" }, pending.length + " 条待发送")
            ));
            for (var p = 0; p < pending.length; p++) children.push(renderItem(pending[p]));
          }
        }

        return h("div", { className: "dshAnnoSb", "data-dsh-anno-sidebar": "" },
          h("div", { className: "dshAnnoSbList" }, children)
        );
      }

      function registerHistory() {
        if (!ctx || !ctx.sidebarRightTabs || !ctx.sidebarRight || !ctx.slots) return;
        ctx.effect(function () {
          return ctx.sidebarRightTabs.register({
            id: HISTORY_ID,
            kind: HISTORY_KIND,
            priority: "extension",
            title: function () { return "批注"; },
            guide: [{
              id: "history",
              order: 60,
              title: function () { return "批注历史"; },
              description: function () { return "查看和修改本会话的批注"; }
            }]
          });
        }, "dsh-annotate: history tab type");
        ctx.effect(function () {
          return ctx.slots.inject("sidebar.right.pane.tab", function () {
            return ctx.slots.register({
              name: "sidebar.right.pane.tab",
              key: HISTORY_ID
            }, HistoryBody);
          });
        }, "dsh-annotate: history tab body");
      }

      // ---------- composer sync ----------
      // v0.3: the composer no longer carries an auto-inserted annotation block.
      // Only legacy drafts written by v0.2 are cleaned once, so an old block is
      // not silently sent as if it were the user's own text.
      function syncComposer() {
        if (state.disposed) return;
        var shell = shellOf(store.sessionId());
        if (!shell) return;
        var draft = readDraft(shell);
        if (!draft) return;
        if (draft.indexOf(BLOCK_HEAD) === 0 && draft.indexOf(BLOCK_TAIL_PREFIX) >= 0) {
          writeDraft(shell, stripExistingBlock(draft, ""));
        }
      }

      // ---------- send detection ----------
      // A referenced annotation is expanded into the user message as "[2-1] …",
      // so its tag appearing in the newest user row is the send receipt.
      function detectSent() {
        var pending = store.pending();
        if (!pending.length) return;
        var rows = document.querySelectorAll(USER_ROW_SELECTOR);
        if (!rows.length) return;
        var text = "";
        var decoratedIds = {};
        for (var r = rows.length - 1; r >= 0 && r >= rows.length - 4; r--) {
          text += "\n" + (rows[r].textContent || "");
          var rowTags = rows[r].querySelectorAll("[data-dsh-anno-user-tag]");
          for (var t = 0; t < rowTags.length; t++) {
            decoratedIds[rowTags[t].getAttribute("data-dsh-anno-user-tag")] = true;
          }
        }
        var sentIds = [];
        for (var i = 0; i < pending.length; i++) {
          var pid = pending[i].id;
          if (decoratedIds[pid] || text.indexOf("!" + pid + "!") >= 0) sentIds.push(pid);
        }
        if (!sentIds.length) return;
        store.markSent(sentIds);
        renderDock();
      }

      // ---------- !N-M! reference chips ----------
      var chipScanTimer = 0;
      var chipRetry = 0;

      function serializeAnnotation(ref) {
        var item = store.get(ref);
        if (!item) return "!" + ref + "!";
        return " " + annotationRowText(item) + " ";
      }

      function registerAnnotationSource() {
        if (!ctx || !ctx.inputTriggers) return;
        ctx.effect(function () {
          return ctx.inputTriggers.registerSource({
            trigger: "@",
            name: "annotate",
            showGroupTitle: false,
            candidates: function () { return Promise.resolve([]); },
            onPick: function () { return undefined; },
            openReference: function (session, reference) {
              jumpTo(reference.ref);
              return true;
            },
            codec: {
              clipboardText: function (ref) { return "!" + ref + "!"; },
              serialize: function (ref) { return Promise.resolve(serializeAnnotation(ref)); }
            }
          });
        }, "dsh-annotate: annotation reference source");
      }

      function resolveTagExpression(expression) {
        var items = store.list();
        if (/^all$/i.test(expression)) {
          return store.pending().slice().sort(function (a, b) {
            return (a.createdAt || 0) - (b.createdAt || 0);
          }).map(function (item) { return item.id; });
        }
        var parsed = /^(\d+)-(?:\*|\[([0-9,\-\s]+)\])$/.exec(expression);
        if (!parsed) return [];
        var turn = parseInt(parsed[1], 10);
        if (expression.indexOf("*") >= 0) {
          return items.filter(function (item) { return item.turn === turn; })
            .sort(function (a, b) { return (a.c || 0) - (b.c || 0); })
            .map(function (item) { return item.id; });
        }
        var ids = [];
        var parts = String(parsed[2] || "").split(",");
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i].trim();
          if (!part) continue;
          var range = /^(\d+)-(\d+)$/.exec(part);
          if (range) {
            var from = parseInt(range[1], 10);
            var to = parseInt(range[2], 10);
            for (var c = from; c <= to; c++) ids.push(turn + "-" + c);
          } else if (/^\d+$/.test(part)) {
            ids.push(turn + "-" + part);
          }
        }
        var seen = {};
        return ids.filter(function (id) {
          if (seen[id]) return false;
          seen[id] = true;
          return store.get(id) !== null;
        });
      }

      function expandTagExpression(expression, start, end, snapshot, occurrences) {
        var ids = resolveTagExpression(expression);
        if (!ids.length) return false;
        var shift = 0;
        for (var j = 0; j < occurrences.length; j++) {
          var other = occurrences[j];
          if (other.offset + other.length <= start) shift += other.length - 1;
        }
        var span = { start: start - shift, end: end - shift, draftRev: snapshot.draftRev };
        var tokens = ids.map(function (id) { return "!" + id + "!"; }).join(" ");
        var scoped = ctx.sessions && ctx.sessions.scope ? ctx.sessions.scope(store.sessionId()) : null;
        if (!scoped || typeof scoped.emit !== "function") return false;
        try {
          scoped.emit("slash/input-insert-text", { text: tokens, span: span });
        } catch (_) {
          return false;
        }
        scheduleChipScan();
        return true;
      }

      function scanChips() {
        if (state.disposed) return;
        var shell = shellOf(store.sessionId());
        if (!shell) return;
        var snapshot;
        try { snapshot = shell.state.getSnapshot(); } catch (_) { return; }
        var draft = snapshot.draft || "";
        var occurrences = snapshot.occurrences || [];
        var special = /!(all|\d+-(?:\*|\[[0-9,\-\s]+\]))!/i.exec(draft);
        if (special) {
          var exprStart = special.index;
          var exprEnd = exprStart + special[0].length;
          var alreadyChip = false;
          for (var e = 0; e < occurrences.length; e++) {
            if (occurrences[e].source === "annotate" &&
                occurrences[e].offset === exprStart &&
                occurrences[e].length === special[0].length) {
              alreadyChip = true;
              break;
            }
          }
          if (!alreadyChip && expandTagExpression(special[1], exprStart, exprEnd, snapshot, occurrences)) {
            return;
          }
        }
        var re = /!(\d+)-(\d+)!/g;
        var match;
        while ((match = re.exec(draft)) !== null) {
          var id = match[1] + "-" + match[2];
          var start = match.index;
          var end = start + match[0].length;
          if (!store.get(id)) continue;
          var isChip = false;
          for (var i = 0; i < occurrences.length; i++) {
            var occurrence = occurrences[i];
            if (occurrence.source === "annotate" &&
                occurrence.offset === start &&
                occurrence.length === match[0].length) {
              isChip = true;
              break;
            }
          }
          if (isChip) continue;
          var shift = 0;
          for (var j = 0; j < occurrences.length; j++) {
            var other = occurrences[j];
            if (other.offset + other.length <= start) shift += other.length - 1;
          }
          var span = { start: start - shift, end: end - shift, draftRev: snapshot.draftRev };
          var applied = false;
          try {
            applied = shell.insertReference({
              source: "annotate",
              ref: id,
              label: id,
              appearance: "session",
              clipboardText: "!" + id + "!"
            }, span);
          } catch (_) {
            applied = false;
          }
          if (!applied && chipRetry < 3) {
            chipRetry += 1;
            scheduleChipScan();
          } else {
            chipRetry = 0;
            // A batch expansion leaves more !id! tokens in the draft; keep
            // scanning until none remain (each pass consumes one token).
            if (applied) scheduleChipScan();
          }
          return;
        }
        chipRetry = 0;
        var chips = document.querySelectorAll('[data-composer-chip="annotate"]');
        for (var c = 0; c < chips.length; c++) stripChipTitle(chips[c]);
      }

      function scheduleChipScan() {
        if (chipScanTimer || state.disposed) return;
        chipScanTimer = window.setTimeout(function () {
          chipScanTimer = 0;
          scanChips();
        }, 25);
      }

      function onComposerInput(event) {
        hideComposerTip();
        if (event && event.isComposing) return;
        var target = event && event.target;
        if (!target || !target.closest) return;
        if (!target.closest("[data-composer-seat]")) return;
        scheduleChipScan();
      }
      // ---------- fork inheritance ----------
      function readForkCuts() {
        try {
          var parsed = JSON.parse(localStorage.getItem(FORK_CUT_KEY) || "{}");
          return parsed && typeof parsed === "object" ? parsed : {};
        } catch (_) {
          return {};
        }
      }

      function writeForkCuts(cuts) {
        try {
          localStorage.setItem(FORK_CUT_KEY, JSON.stringify(cuts || {}));
        } catch (_) {}
      }

      // The fork child is an ordinary Session whose header names its parent;
      // subagent children also name a parent but are not conversation forks.
      function parentSessionOf(sessionId) {
        if (!sessionId || !ctx.sessions) return "";
        try {
          var snapshot = ctx.sessions.list && ctx.sessions.list.getSnapshot
            ? ctx.sessions.list.getSnapshot()
            : null;
          var entry = snapshot && snapshot.byId ? snapshot.byId[sessionId] : null;
          if (entry && entry.parentId && entry.origin !== "subagent") return entry.parentId;
        } catch (_) {}
        return "";
      }

      function loadStoreItems(sessionId) {
        if (!sessionId) return [];
        try {
          var raw = localStorage.getItem(STORE_PREFIX + sessionId);
          if (!raw) return [];
          var parsed = JSON.parse(raw);
          if (!parsed || !Array.isArray(parsed.items)) return [];
          return parsed.items.filter(isValidItem);
        } catch (_) {
          return [];
        }
      }

      // Record the cut for forks started from this page, so the child inherits
      // exactly the annotations that existed before the cut even when the
      // plugin binds to the child late.
      function patchFork() {
        var service = ctx.sessions;
        if (!service || typeof service.fork !== "function" || service.__dshAnnoForkPatched) return;
        var original = service.fork.bind(service);
        service.fork = function (options) {
          var source = options && options.sessionId;
          var cut = source && source === currentSessionId() ? lastTurn() : 0;
          var previous = options && options.onCreated;
          var next = Object.assign({}, options, {
            onCreated: function (childId) {
              if (source && childId) {
                var cuts = readForkCuts();
                cuts[childId] = { parentId: source, cutTurn: cut, at: Date.now() };
                writeForkCuts(cuts);
              }
              if (typeof previous === "function") previous(childId);
            }
          });
          return original(next);
        };
        service.__dshAnnoForkPatched = true;
      }

      // Fork metadata: a cut recorded by patchFork() always wins, because the
      // session list does not reliably project parentSession for fork children.
      function forkParentOf(childId) {
        if (!childId) return "";
        var cuts = readForkCuts();
        var cut = cuts[childId];
        if (cut && cut.parentId) return cut.parentId;
        return parentSessionOf(childId);
      }

      function inheritFork(childId, forceCut) {
        var parentId = forkParentOf(childId);
        if (!parentId) return 0;
        var cuts = readForkCuts();
        var known = cuts[childId] || null;
        if (known && known.done) return 0;
        var cut = forceCut || (known && known.cutTurn) || 0;
        if (!cut) return -1; // rows not rendered yet; retry from tick
        var added = 0;
        var items = loadStoreItems(parentId);
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if ((item.turn || 0) > cut) continue;
          if (store.get(item.id)) continue;
          var copy = JSON.parse(JSON.stringify(item));
          copy.inheritedFrom = parentId;
          copy.inheritedAt = Date.now();
          if (Array.isArray(copy.previousTags)) copy.previousTags = copy.previousTags.slice();
          store.add(copy);
          added += 1;
        }
        cuts[childId] = {
          parentId: parentId,
          cutTurn: cut,
          at: (known && known.at) || Date.now(),
          done: true,
          inherited: added
        };
        writeForkCuts(cuts);
        return added;
      }

      function inheritPending() {
        var pending = state.pendingInherit;
        if (!pending || pending.sessionId !== state.sessionId) return;
        pending.tries = (pending.tries || 0) + 1;
        var cut = lastTurn();
        if (!cut && Date.now() - pending.since < 4000 && pending.tries < 20) return;
        state.pendingInherit = null;
        var added = inheritFork(state.sessionId, cut);
        if (added > 0) {
          decorateAll();
          renderDock();
          syncComposer();
        }
      }

      // The client list can arrive after the first bind, so keep probing for a
      // parent once the rows are on screen.
      function watchForFork() {
        if (!state.sessionId || state.pendingInherit || state.forkTries >= 20) return;
        var cuts = readForkCuts();
        var known = cuts[state.sessionId];
        if (known && known.done) return;
        if (!forkParentOf(state.sessionId)) return;
        state.forkTries += 1;
        state.pendingInherit = { sessionId: state.sessionId, since: Date.now() };
      }

      // ---------- lifecycle ----------
      function bindSession(force) {
        var sid = currentSessionId();
        if (!force && sid === state.sessionId) return;
        state.sessionId = sid;
        clearClusters();
        state.decorateEpoch += 1;
        store.load(sid);
        state.lastSeenTurn = lastTurn();
        var pendingOnBind = store.pending();
        if (pendingOnBind.length && pendingOnBind.some(function (item) {
          return item.turn <= state.lastSeenTurn;
        })) {
          store.renumber(state.lastSeenTurn + 1);
        }
        hideBar();
        closeEditor();
        hideTip();
        hideReader();
        hideChooser();
        state.pendingInherit = null;
        state.forkTries = 0;
        if (sid && forkParentOf(sid)) {
          var cuts = readForkCuts();
          var known = cuts[sid];
          if (!known || !known.done) state.pendingInherit = { sessionId: sid, since: Date.now() };
        }
        state.decorateEpoch += 1;
        decorateAll();
        renderDock();
        if (sid) syncComposer();
        if (state.pendingInherit) inheritPending();
      }

      function tick() {
        if (state.disposed) return;
        bindSession(false);
        if (state.pendingInherit) inheritPending();
        else watchForFork();
        var turn = lastTurn();
        if (turn > state.lastSeenTurn) {
          detectSent();
          if (store.renumber(turn + 1)) decorateAll();
          else decorateUserRows();
          state.lastSeenTurn = turn;
          window.setTimeout(decorateUserRows, 400);
          window.setTimeout(decorateUserRows, 1200);
        } else if (turn < state.lastSeenTurn) {
          state.lastSeenTurn = turn;
        }
        state.safetyTicks += 1;
        // User rows are cheap to re-check (a decorated row returns at once) and
        // must never be left as raw !N-M! text, so re-check them every tick.
        decorateUserRows();
        positionDock();
      }

      function onMutations(mutations) {
        if (state.disposed) return;
        if (Date.now() - state.lastDecorateAt < 80) return;
        var external = false;
        var sessionChanged = false;
        for (var i = 0; i < mutations.length; i++) {
          var mutation = mutations[i];
          if (mutation.type === "attributes") {
            if (mutation.attributeName === "data-conversation-session") sessionChanged = true;
            external = true;
            continue;
          }
          var nodes = [];
          for (var a = 0; a < mutation.addedNodes.length; a++) nodes.push(mutation.addedNodes[a]);
          for (var b = 0; b < mutation.removedNodes.length; b++) nodes.push(mutation.removedNodes[b]);
          if (!nodes.length) continue;
          var allOurs = true;
          for (var n = 0; n < nodes.length; n++) {
            var node = nodes[n];
            if (node.nodeType === 3) { allOurs = false; break; }
            if (node.nodeType === 1 && node.classList &&
                (node.classList.contains(OWN_CLASS) || node.classList.contains("dshAnnoMark") ||
                 node.classList.contains("dshAnnoTag"))) continue;
            // Overlays (tooltip, reader, editor, dock) carry our marker attribute;
            // they are appended to <body> and must not read as page renders.
            if (node.nodeType === 1 && node.hasAttribute && node.hasAttribute("data-dsh-annotate")) continue;
            allOurs = false;
            break;
          }
          if (!allOurs) external = true;
        }
        if (external) scheduleDecorate();
        if (sessionChanged) bindSession(true);
      }

      function onDocumentMouseDown(event) {
        if (isOurs(event.target)) return;
        hideBar();
        if (state.editor && !state.editor.contains(event.target)) closeEditor();
        if (state.chooser && !state.chooser.contains(event.target)) hideChooser();
        hideTip();
      }

      function onKeyDown(event) {
        if (event.key !== "Escape") return;
        if (state.editor) {
          closeEditor();
          return;
        }
        hideBar();
        hideTip();
        hideChooser();
      }

      function onScroll() {
        hideBar();
        hideTip();
        hideComposerTip();
        positionDock();
      }

      function start() {
        injectStyles();
        state.readerPositions = readReaderPositions();
        patchFork();
        document.documentElement.setAttribute("data-dsh-annotate-version", PLUGIN_VERSION);
        registerHistory();
        registerAnnotationSource();
        bindSession(true);
        var mouseUp = function (event) { onMouseUp(event); };
        var mouseDown = function (event) { onDocumentMouseDown(event); };
        var mouseOver = function (event) { onMouseOver(event); };
        var mouseOut = function (event) { onMouseOut(event); };
        var keyDown = function (event) { onKeyDown(event); };
        var scroll = function () { onScroll(); };
        var markClickTimer = 0;
        var clickMark = function (event) {
          if (event.button !== 0) return;
          var target = event.target;
          if (!target || !target.closest) return;
          var marker = target.closest("sup.dshAnnoTag[data-dsh-anno-marker]");
          if (marker) {
            // Marker semantics: left-click lists where the tag is referenced
            // elsewhere, right-click switches the history of this spot.
            event.preventDefault();
            event.stopPropagation();
            showReferences(marker.getAttribute("data-dsh-anno-tag"), marker);
            return;
          }
          var tag = target.closest("[data-dsh-anno-tag]");
          if (tag) {
            event.preventDefault();
            event.stopPropagation();
            jumpTo(tag.getAttribute("data-dsh-anno-tag"));
            return;
          }
          var mark = target.closest("span.dshAnnoMark");
          if (!mark) return;
          if (target.closest("a")) return;
          var selection = window.getSelection();
          if (selection && !selection.isCollapsed) return;
          var item = store.get(mark.getAttribute("data-dsh-anno-id"));
          if (!item) return;
          if (markClickTimer) {
            window.clearTimeout(markClickTimer);
            markClickTimer = 0;
            return;
          }
          markClickTimer = window.setTimeout(function () {
            markClickTimer = 0;
            openEditor({
              mode: item.sentAt ? "revise" : "edit",
              anno: item,
              rect: mark.getBoundingClientRect()
            });
          }, 260);
        };
        var cancelMarkClick = function () {
          if (markClickTimer) {
            window.clearTimeout(markClickTimer);
            markClickTimer = 0;
          }
        };
        var contextMenu = function (event) {
          var target = event.target;
          if (!target || !target.closest) return;
          var marker = target.closest("sup.dshAnnoTag[data-dsh-anno-marker]");
          if (marker) {
            event.preventDefault();
            event.stopPropagation();
            showChooser(marker.getAttribute("data-dsh-anno-cluster"), marker,
              marker.getAttribute("data-dsh-anno-tag"));
            return;
          }
          var tag = target.closest("span.dshAnnoUserTag, span.dshAnnoUserAnno, span.dshAnnoReplyTag, [data-composer-chip='annotate']");
          if (tag) {
            event.preventDefault();
            event.stopPropagation();
            var id = tag.getAttribute("data-dsh-anno-user-tag") || tag.getAttribute("data-dsh-anno-tag");
            if (!id) {
              var match = /(\d+)-(\d+)/.exec(tag.textContent || "");
              if (match) id = match[1] + "-" + match[2];
            }
            var item = id ? store.get(id) : null;
            if (item) toggleReader(item, tag, {});
            return;
          }
          var mark = target.closest("span.dshAnnoMark");
          if (!mark) return;
          var key = mark.getAttribute("data-dsh-anno-cluster");
          var members = key ? clusterMembers.get(key) : null;
          if (!members || members.length < 2) return;
          event.preventDefault();
          var current = mark.getAttribute("data-dsh-anno-id");
          var index = -1;
          for (var i = 0; i < members.length; i++) {
            if (members[i].id === current) { index = i; break; }
          }
          var next = members[(index + 1) % members.length];
          clusterPicks.set(key, next.id);
          state.picksVersion += 1;
          hideTip();
          decorateAll();
        };
        var resize = function () { positionDock(); };
        var composerInput = function (event) { onComposerInput(event); };
        document.addEventListener("input", composerInput, true);
        document.addEventListener("mouseup", mouseUp, true);
        document.addEventListener("mousedown", mouseDown, true);
        document.addEventListener("mouseover", mouseOver, true);
        document.addEventListener("mouseout", mouseOut, true);
        document.addEventListener("keydown", keyDown, true);
        document.addEventListener("click", clickMark, true);
        document.addEventListener("dblclick", cancelMarkClick, true);
        document.addEventListener("contextmenu", contextMenu, true);
        document.addEventListener("scroll", scroll, true);
        window.addEventListener("resize", resize);
        var titleObserver = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var target = mutations[i].target;
            if (target && target.nodeType === 1 && target.hasAttribute("title") &&
                target.closest && target.closest('[data-composer-chip="annotate"]')) {
              target.removeAttribute("title");
            }
          }
        });
        titleObserver.observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["title"]
        });
        var observer = new MutationObserver(onMutations);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["data-streaming", "data-chat-turn", "data-conversation-session"]
        });
        state.tickTimer = window.setInterval(tick, 900);
        state.disposers.push(function () {
          document.removeEventListener("input", composerInput, true);
          document.removeEventListener("mouseup", mouseUp, true);
          document.removeEventListener("mousedown", mouseDown, true);
          document.removeEventListener("mouseover", mouseOver, true);
          document.removeEventListener("mouseout", mouseOut, true);
          document.removeEventListener("keydown", keyDown, true);
          document.removeEventListener("click", clickMark, true);
          document.removeEventListener("dblclick", cancelMarkClick, true);
          document.removeEventListener("contextmenu", contextMenu, true);
          document.removeEventListener("scroll", scroll, true);
          window.removeEventListener("resize", resize);
          observer.disconnect();
          titleObserver.disconnect();
          window.clearInterval(state.tickTimer);
        });
        scheduleDecorate();
      }

      function dispose() {
        if (state.disposed) return;
        state.disposed = true;
        if (state.decorateTimer) window.clearTimeout(state.decorateTimer);
        if (state.toastTimer) window.clearTimeout(state.toastTimer);
        for (var i = 0; i < state.disposers.length; i++) {
          try { state.disposers[i](); } catch (_) {}
        }
        state.disposers = [];
        var nodes = [state.bar, state.editor, state.tip, state.toast, state.dock, state.reader];
        for (var n = 0; n < nodes.length; n++) {
          if (nodes[n] && nodes[n].parentNode) nodes[n].parentNode.removeChild(nodes[n]);
        }
        var rows = document.querySelectorAll(ROW_SELECTOR);
        for (var r = 0; r < rows.length; r++) unwrapRow(rows[r]);
        document.documentElement.removeAttribute("data-dsh-annotate-version");
        var style = document.getElementById(STYLE_ID);
        if (style && style.parentNode) style.parentNode.removeChild(style);
      }

      return { start: start, dispose: dispose };
    }

    var mounted = null;

    function apply(ctx) {
      if (typeof document === "undefined" || !document.body) return;
      if (mounted) return;
      var app = createApp(ctx);
      mounted = app;
      app.start();
      if (ctx && typeof ctx.effect === "function") {
        ctx.effect(function () {
          return function () {
            if (mounted === app) mounted = null;
            app.dispose();
          };
        });
      }
    }

    exports.name = "dsh-annotate";
    exports.inject = ["sessions", "conversation", "slots", "sidebarRight", "sidebarRightTabs", "inputTriggers"];
    exports.apply = apply;
    exports.__internals = {
      normalizeText: normalizeText,
      truncate: truncate,
      findAll: findAll,
      allocateTag: allocateTag,
      buildBlock: buildBlock,
      stripExistingBlock: stripExistingBlock,
      locationText: locationText,
      isValidItem: isValidItem
    };
    return module.exports;
  }
});
