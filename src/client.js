var mounted = null;

function apply(ctx) {
  if (typeof document === 'undefined' || !document.body) return;
  if (mounted) return;
  var app = createApp(ctx);
  mounted = app;
  try {
    app.start();
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(function() {
        return function() {
          if (mounted === app) mounted = null;
          app.dispose();
        };
      });
    }
  } catch (error) {
    if (mounted === app) mounted = null;
    try { app.dispose(); } catch (_) {}
    throw error;
  }
}

exports.name = 'dsh-annotate';
exports.inject = [
  'sessions', 'conversation', 'slots', 'sidebarRight', 'sidebarRightTabs', 'inputTriggers',
  'uiConversation'
];
exports.apply = apply;
exports.__internals = {
  // UI language surface (see src/i18n.js): exposed for diagnostics and the
  // browser-side smoke test that switches languages on a mounted app.
  t: t,
  getLocale: getLocale,
  setLocale: setLocale,
  subscribeLocale: subscribeLocale,
  createStore: createStore,
  createApp: createApp,
  isNote: isNote,
  isQuestion: isQuestion,
  annotationRowText: annotationRowText,
  extractSentComment: extractSentComment,
  parseSentComments: parseSentComments,
  parseDraftScopes: parseDraftScopes,
  detectBangTrigger: detectBangTrigger,
  filterPickerCandidates: filterPickerCandidates,
  buildOutlineTree: buildOutlineTree,
  isSubagentTurn: isSubagentTurn,
  mergeOutlineTurns: mergeOutlineTurns,
  normalizeTurnOutline: normalizeTurnOutline,
  mergeTurnSources: mergeTurnSources,
  computeRailTicks: computeRailTicks,
  findOfficialTurnRail: findOfficialTurnRail,
  userQuestionEntries: userQuestionEntries,
  buildTextMap: buildTextMap,
  normIndexFromRaw: normIndexFromRaw,
  resolveInMap: resolveInMap,
  anchorFromRange: anchorFromRange,
  formulaText: formulaText,
  formulaSourceTex: formulaSourceTex,
  formulaRowTurn: formulaRowTurn,
  formulaChipId: formulaChipId,
  formulaReaderItem: formulaReaderItem,
  collectDomFormulas: collectDomFormulas,
  buildFormulaMap: buildFormulaMap,
  formulaDisplayUnambiguous: formulaDisplayUnambiguous,
  formulaListOf: formulaListOf,
  createFormulaJump: createFormulaJump,
  formulaInteractionTarget: formulaInteractionTarget,
  extractDisplayFormulas: extractDisplayFormulas,
  isFormulaId: isFormulaId,
  normalizeLegacyFences: normalizeLegacyFences,
  draftEndSpan: draftEndSpan,
  decorateRow: decorateRow,
  decorateRowFormulas: decorateRowFormulas,
  decorateTokens: decorateTokens,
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
  isValidItem: isValidItem,
  filterHistoryItems: filterHistoryItems,
  historyTagText: historyTagText,
  historyCopyMessage: historyCopyMessage,
  pickDoubleClickAction: pickDoubleClickAction,
  PLUGIN_SETTINGS_KEY: PLUGIN_SETTINGS_KEY,
  PLUGIN_SETTINGS_SPEC: PLUGIN_SETTINGS_SPEC,
  PLUGIN_SETTINGS_DEFAULTS: PLUGIN_SETTINGS_DEFAULTS,
  normalizePluginSettings: normalizePluginSettings,
  readPluginSettings: readPluginSettings,
  getPluginSetting: getPluginSetting,
  updatePluginSettings: updatePluginSettings,
  resetPluginSettings: resetPluginSettings,
  subscribePluginSettings: subscribePluginSettings,
  readHoverContextLimit: readHoverContextLimit,
  writeHoverContextLimit: writeHoverContextLimit,
  registerAnnotationSettings: registerAnnotationSettings
};
