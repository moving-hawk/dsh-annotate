// Native plugin settings page mounted into the host `plugins.bundle.config` slot.
// Copy lives in src/i18n.js: each field carries translation keys, and the
// component re-renders when the locale changes so the page never mixes languages.
var SETTINGS_GROUPS = [
  {
    id: 'hover',
    titleKey: 'settings.group.hover',
    fields: [
      {
        key: 'enableFormulaHover',
        labelKey: 'settings.field.enableFormulaHover.label',
        descKey: 'settings.field.enableFormulaHover.desc'
      },
      {
        key: 'enableOutlineHover',
        labelKey: 'settings.field.enableOutlineHover.label',
        descKey: 'settings.field.enableOutlineHover.desc'
      },
      {
        key: 'hoverDelayMs',
        labelKey: 'settings.field.hoverDelayMs.label',
        descKey: 'settings.field.hoverDelayMs.desc'
      },
      {
        key: 'hoverContextLimit',
        labelKey: 'settings.field.hoverContextLimit.label',
        descKey: 'settings.field.hoverContextLimit.desc',
        presets: HOVER_CONTEXT_PRESETS
      }
    ]
  },
  {
    id: 'outline',
    titleKey: 'settings.group.outline',
    fields: [
      {
        key: 'outlineCollapseThreshold',
        labelKey: 'settings.field.outlineCollapseThreshold.label',
        descKey: 'settings.field.outlineCollapseThreshold.desc'
      },
      {
        key: 'outlineResponseLimit',
        labelKey: 'settings.field.outlineResponseLimit.label',
        descKey: 'settings.field.outlineResponseLimit.desc'
      }
    ]
  },
  {
    id: 'picker-reader',
    titleKey: 'settings.group.pickerReader',
    fields: [
      {
        key: 'pickerFormulaLimit',
        labelKey: 'settings.field.pickerFormulaLimit.label',
        descKey: 'settings.field.pickerFormulaLimit.desc'
      },
      {
        key: 'readerMaxWidth',
        labelKey: 'settings.field.readerMaxWidth.label',
        descKey: 'settings.field.readerMaxWidth.desc'
      },
      {
        key: 'readerMaxHeightVh',
        labelKey: 'settings.field.readerMaxHeightVh.label',
        descKey: 'settings.field.readerMaxHeightVh.desc'
      }
    ]
  }
];

function buildSettingDrafts(settings) {
  var drafts = {};
  var keys = Object.keys(PLUGIN_SETTINGS_SPEC);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (PLUGIN_SETTINGS_SPEC[key].type === 'int') drafts[key] = String(settings[key]);
  }
  return drafts;
}

function createAnnotationSettingsComponent() {
  return function AnnotationSettings() {
    if (!h || !React) return null;
    var settingsState = React.useState(function() { return readPluginSettings(); });
    var settings = settingsState[0];
    var setSettings = settingsState[1];
    var draftState = React.useState(function() { return buildSettingDrafts(settings); });
    var drafts = draftState[0];
    var setDrafts = draftState[1];
    var localeState = React.useState(0);
    var setLocaleBump = localeState[1];

    React.useEffect(function() {
      return subscribePluginSettings(function(next) {
        setSettings(next);
        setDrafts(buildSettingDrafts(next));
      });
    }, []);

    // One re-render per locale switch: every label below is read through `t()`
    // during render, so the page language follows the host without a reload.
    React.useEffect(function() {
      return subscribeLocale(function() {
        setLocaleBump(function(n) { return n + 1; });
      });
    }, []);

    function setDraftValue(key, value) {
      setDrafts(function(prev) {
        var copy = Object.assign({}, prev);
        copy[key] = value;
        return copy;
      });
    }

    function commitNumber(key, rawValue) {
      var trimmed = String(rawValue == null ? '' : rawValue).trim();
      var parsed = trimmed === '' ? NaN : Number(trimmed);
      if (!isFinite(parsed)) {
        setDraftValue(key, String(settings[key]));
        return;
      }
      var patch = {};
      patch[key] = parsed;
      var next = updatePluginSettings(patch);
      setSettings(next);
      setDrafts(buildSettingDrafts(next));
    }

    function toggleBool(key) {
      var patch = {};
      patch[key] = !settings[key];
      var next = updatePluginSettings(patch);
      setSettings(next);
    }

    function renderField(field) {
      var spec = PLUGIN_SETTINGS_SPEC[field.key];
      if (!spec) return null;
      var label = t(field.labelKey);
      var desc = t(field.descKey);
      var control;
      if (spec.type === 'bool') {
        var checked = !!settings[field.key];
        control = h(
            'button', {
              type: 'button',
              role: 'switch',
              'aria-checked': checked ? 'true' : 'false',
              'aria-label': label,
              'data-dsh-anno-setting': field.key,
              className: 'dshAnnoSettingsSwitch' + (checked ? ' is-on' : ''),
              onClick: function() { toggleBool(field.key); }
            },
            h('span', {className: 'dshAnnoSettingsSwitchThumb'}));
      } else {
        var presetButtons = field.presets ?
            h('div', {
              className: 'dshAnnoSettingsPresets',
              role: 'group',
              'aria-label': t('settings.presetsAria', {label: label})
            }, field.presets.map(function(preset) {
              var active = settings[field.key] === preset;
              return h(
                  'button', {
                    key: String(preset),
                    type: 'button',
                    className: 'dshAnnoSettingsPresetBtn' + (active ? ' is-active' : ''),
                    'data-dsh-anno-setting-preset': field.key + ':' + preset,
                    'aria-pressed': active ? 'true' : 'false',
                    onClick: function() {
                      var patch = {};
                      patch[field.key] = preset;
                      var next = updatePluginSettings(patch);
                      setSettings(next);
                      setDrafts(buildSettingDrafts(next));
                    }
                  },
                  String(preset));
            })) :
            null;
        var inputValue = Object.prototype.hasOwnProperty.call(drafts, field.key) ?
            drafts[field.key] : String(settings[field.key]);
        control = h(
            'div', {className: 'dshAnnoSettingsNumCtrl'},
            presetButtons,
            h('input', {
              type: 'number',
              className: 'dshAnnoSettingsInput',
              min: spec.min,
              max: spec.max,
              step: spec.step || 1,
              value: inputValue,
              'aria-label': label,
              'data-dsh-anno-setting': field.key,
              onChange: function(event) {
                setDraftValue(field.key, event && event.target ? event.target.value : '');
              },
              onBlur: function(event) {
                commitNumber(field.key, event && event.target ? event.target.value : inputValue);
              },
              onKeyDown: function(event) {
                if (!event) return;
                if (event.key === 'Enter') {
                  commitNumber(field.key, event.target ? event.target.value : inputValue);
                } else if (event.key === 'Escape') {
                  setDraftValue(field.key, String(settings[field.key]));
                }
              }
            }),
            spec.unit ? h('span', {className: 'dshAnnoSettingsUnit'}, t(spec.unit)) : null);
      }

      var rangeHint = spec.type === 'int' ?
          t('settings.range', {
            min: spec.min,
            max: spec.max,
            unit: spec.unit ? t(spec.unit) : ''
          }) :
          '';

      return h(
          'div', {key: field.key, className: 'dshAnnoSettingsRow'},
          h('div', {className: 'dshAnnoSettingsMeta'},
            h('div', {className: 'dshAnnoSettingsLabel'}, label),
            h('div', {className: 'dshAnnoSettingsDesc'}, desc + rangeHint)),
          h('div', {className: 'dshAnnoSettingsCtrl'}, control));
    }

    return h(
        'div', {
          className: 'dshAnnoSettings',
          'data-dsh-anno-settings': '1',
          'data-dsh-annotate': '1'
        },
        h('div', {className: 'dshAnnoSettingsHead'},
          h('div', {className: 'dshAnnoSettingsHeadInfo'},
            h('div', {className: 'dshAnnoSettingsTitleRow'},
              h('span', {className: 'dshAnnoSettingsTitle'}, t('settings.title')),
              h('span', {className: 'dshAnnoSettingsVersion'}, 'v' + PLUGIN_VERSION)),
            h('div', {className: 'dshAnnoSettingsSub'}, t('settings.sub'))),
          h('button', {
            type: 'button',
            className: 'dshAnnoSettingsReset',
            'data-dsh-anno-settings-reset': '1',
            onClick: function() {
              var next = resetPluginSettings();
              setSettings(next);
              setDrafts(buildSettingDrafts(next));
            }
          }, t('settings.reset'))),
        SETTINGS_GROUPS.map(function(group) {
          return h(
              'section', {key: group.id, className: 'dshAnnoSettingsGroup'},
              h('h3', {className: 'dshAnnoSettingsGroupTitle'}, t(group.titleKey)),
              h('div', {className: 'dshAnnoSettingsList'}, group.fields.map(renderField)));
        }));
  };
}

function registerAnnotationSettings(host) {
  if (!host || typeof host.registerPluginSettings !== 'function') return false;
  return host.registerPluginSettings(createAnnotationSettingsComponent());
}
