var mounted = null;

function apply(ctx) {
  if (typeof document === 'undefined' || !document.body) return;
  if (mounted) return;
  var app = createApp(ctx);
  mounted = app;
  app.start();
  if (ctx && typeof ctx.effect === 'function') {
    ctx.effect(function() {
      return function() {
        if (mounted === app) mounted = null;
        app.dispose();
      };
    });
  }
}

exports.name = 'dsh-annotate';
exports.inject = [
  'sessions', 'conversation', 'slots', 'sidebarRight', 'sidebarRightTabs', 'inputTriggers',
  'uiConversation'
];
exports.apply = apply;
exports.__internals = {
  createStore: createStore,
  createApp: createApp,
  isNote: isNote,
  isQuestion: isQuestion,
  annotationRowText: annotationRowText,
  extractSentComment: extractSentComment,
  parseSentComments: parseSentComments,
  userQuestionEntries: userQuestionEntries,
  buildTextMap: buildTextMap,
  normIndexFromRaw: normIndexFromRaw,
  resolveInMap: resolveInMap,
  anchorFromRange: anchorFromRange,
  formulaText: formulaText,
  codeBlockContent: codeBlockContent,
  normalizeLegacyFences: normalizeLegacyFences,
  draftEndSpan: draftEndSpan,
  decorateRow: decorateRow,
  unwrapRow: unwrapRow,
  decorateReplyTags: decorateReplyTags,
  decorateUserTags: decorateUserTags,
  decorateUserRichTags: decorateUserRichTags,
  syncUserRichRows: syncUserRichRows,
  planUserRich: planUserRich,
  teardownUserRich: teardownUserRich,
  teardownAllUserRich: teardownAllUserRich,
  markdownKeepBreaks: markdownKeepBreaks,
  looksLikeMarkdown: looksLikeMarkdown,
  markdownMount: markdownMount,
  markdownUnmount: markdownUnmount,
  userNodeText: userNodeText,
  visibleAnnotations: visibleAnnotations,
  normalizeText: normalizeText,
  truncate: truncate,
  findAll: findAll,
  allocateTag: allocateTag,
  locationText: locationText,
  isValidItem: isValidItem
};
