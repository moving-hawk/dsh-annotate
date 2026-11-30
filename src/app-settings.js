// Native plugin settings page mounted into the host `plugins.bundle.config` slot.
var SETTINGS_GROUPS = [
  {
    id: 'hover',
    title: '悬停预览',
    fields: [
      {
        key: 'enableFormulaHover',
        label: '启用公式引用悬停预览',
        desc: '悬停 !Fn-m! 引用胶囊时弹出公式与上下文预览'
      },
      {
        key: 'enableOutlineHover',
        label: '启用 Navigator 批注悬停预览',
        desc: '悬停左侧大纲批注标签时弹出原文与笔记摘要'
      },
      {
        key: 'hoverDelayMs',
        label: '悬停预览延迟',
        desc: '鼠标停留多久后弹出预览，设为 0 可即时弹出'
      },
      {
        key: 'hoverContextLimit',
        label: '悬停上下文长度',
        desc: '悬停预览中上下文与摘录的最大字符数（与侧栏偏好条同步）',
        presets: HOVER_CONTEXT_PRESETS
      }
    ]
  },
  {
    id: 'outline',
    title: 'Navigator 导览',
    fields: [
      {
        key: 'outlineCollapseThreshold',
        label: '单组批注折叠阈值',
        desc: '同一轮次或标题下批注达到该数量时自动折叠为计数胶囊'
      },
      {
        key: 'outlineResponseLimit',
        label: '卡片回复摘要长度',
        desc: '大纲卡片中轮次回复与输入摘要的最大字符数'
      }
    ]
  },
  {
    id: 'picker-reader',
    title: '补全与阅读器',
    fields: [
      {
        key: 'pickerFormulaLimit',
        label: '! 补全公式候选上限',
        desc: '输入 ! 或 !F 时最多展示的行间公式候选数量'
      },
      {
        key: 'readerMaxWidth',
        label: '原文阅读器最大宽度',
        desc: '并排 Markdown 原文阅读浮窗的最大宽度'
      },
      {
        key: 'readerMaxHeightVh',
        label: '原文阅读器最大高度',
        desc: '并排原文阅读浮窗占视口高度的最大百分比'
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

    React.useEffect(function() {
      return subscribePluginSettings(function(next) {
        setSettings(next);
        setDrafts(buildSettingDrafts(next));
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
      var control;
      if (spec.type === 'bool') {
        var checked = !!settings[field.key];
        control = h(
            'button', {
              type: 'button',
              role: 'switch',
              'aria-checked': checked ? 'true' : 'false',
              'aria-label': field.label,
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
              'aria-label': field.label + ' 预设'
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
              'aria-label': field.label,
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
            spec.unit ? h('span', {className: 'dshAnnoSettingsUnit'}, spec.unit) : null);
      }

      var rangeHint = spec.type === 'int' ?
          '（范围 ' + spec.min + '–' + spec.max + (spec.unit || '') + '）' : '';

      return h(
          'div', {key: field.key, className: 'dshAnnoSettingsRow'},
          h('div', {className: 'dshAnnoSettingsMeta'},
            h('div', {className: 'dshAnnoSettingsLabel'}, field.label),
            h('div', {className: 'dshAnnoSettingsDesc'}, field.desc + rangeHint)),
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
              h('span', {className: 'dshAnnoSettingsTitle'}, '批注插件设置'),
              h('span', {className: 'dshAnnoSettingsVersion'}, 'v' + PLUGIN_VERSION)),
            h('div', {className: 'dshAnnoSettingsSub'}, '更改即时生效并保存在当前浏览器中')),
          h('button', {
            type: 'button',
            className: 'dshAnnoSettingsReset',
            'data-dsh-anno-settings-reset': '1',
            onClick: function() {
              var next = resetPluginSettings();
              setSettings(next);
              setDrafts(buildSettingDrafts(next));
            }
          }, '恢复默认')),
        SETTINGS_GROUPS.map(function(group) {
          return h(
              'section', {key: group.id, className: 'dshAnnoSettingsGroup'},
              h('h3', {className: 'dshAnnoSettingsGroupTitle'}, group.title),
              h('div', {className: 'dshAnnoSettingsList'}, group.fields.map(renderField)));
        }));
  };
}

function registerAnnotationSettings(host) {
  if (!host || typeof host.registerPluginSettings !== 'function') return false;
  return host.registerPluginSettings(createAnnotationSettingsComponent());
}
