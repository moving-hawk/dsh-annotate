// Body-level dock: Lexical continues to own every composer chip.
function createChipDock(host, lifetime, removeOccurrence) {
  function stripChipTitle(chip) {
    chip.removeAttribute('title');
    chip.querySelectorAll('[title]').forEach(function(el) {
      el.removeAttribute('title');
    });
  }

  // ---------- chip × overlay ----------
  // Lexical owns the composer contenteditable, so the close button never enters
  // it: one body-level fixed layer holds one small button per chip, placed from
  // the chip's own client rect and re-synced on input, scroll, resize and tick.
  var chipDockButtons = new Map();
  // The chip element each close button currently sits on (its toast anchor).
  var chipDockChips = new Map();

  var dockElement = null;
  var chipDockOccurrences = new Map();

  function chipDockKey(occurrence, index) {
    // The shell's occurrenceId is stable per chip node, so a button survives a
    // renumber; the fallback keeps fixture/compat hosts deterministic.
    if (occurrence && occurrence.occurrenceId != null) return 'o' + occurrence.occurrenceId;
    return 'r' + (occurrence && occurrence.ref || '') + '#' + index;
  }

  function syncChipKind(chip, ref) {
    if (!chip) return;
    if (isFormulaId(ref || chipTextId(chip))) {
      if (chip.getAttribute('data-dsh-anno-chip-kind') !== 'formula') {
        chip.setAttribute('data-dsh-anno-chip-kind', 'formula');
      }
      return;
    }
    if (chip.hasAttribute('data-dsh-anno-chip-kind')) {
      chip.removeAttribute('data-dsh-anno-chip-kind');
    }
  }

  function chipTextId(chip) {
    if (!chip) return '';
    // Formula ids carry an `F` prefix and note/question ids may carry `N`; the
    // old `/(\d+-\d+)/` turned `!F2-1!` into `2-1` and never paired. The
    // composer chip itself stays native text, so textContent is authoritative.
    var match = /(F\d+-\d+|N?\d+-\d+)/.exec((chip && chip.textContent) || '');
    return match ? match[1] : '';
  }

  // Pair rendered chips with their occurrences. Our chip labels carry the id,
  // so a text match wins; equal counts fall back to document order, which is
  // clipboard order for both sides.
  function chipOccurrencePairs(chips, occurrences) {
    var pairs = [], used = [], i, j;
    for (i = 0; i < chips.length; i++) {
      var wanted = chipTextId(chips[i]);
      var found = -1;
      for (j = 0; j < occurrences.length; j++) {
        if (used[j] || occurrences[j].ref !== wanted) continue;
        found = j;
        break;
      }
      if (found < 0) continue;
      used[found] = true;
      pairs.push({chip: chips[i], occurrence: occurrences[found], index: found});
    }
    if (chips.length !== occurrences.length) {
      // A React/Lexical commit can briefly disagree with the input snapshot.
      // If any id is repeated, guessing a partial match could target the wrong
      // chip. Wait until the next mutation/tick aligns both projections.
      var labels = chips.map(chipTextId);
      var refs = occurrences.map(function(item) { return item.ref; });
      if (new Set(labels).size !== labels.length || new Set(refs).size !== refs.length) return [];
      return pairs;
    }
    if (pairs.length === chips.length) return pairs;
    // Equal counts but unpaired chips means the two projections disagree.
    // Positional pairing is only safe for chips that carry no resolvable id at
    // all (fixture/compat hosts); a mismatched id means a transient React/Lexical
    // commit, so wait for the next frame instead of deleting the wrong chip.
    if (!chips.every(function(chip) { return !chipTextId(chip); })) return [];
    pairs = [];
    for (i = 0; i < chips.length; i++)
      pairs.push({chip: chips[i], occurrence: occurrences[i], index: i});
    return pairs;
  }

  function ensureChipDock() {
    if (dockElement && dockElement.isConnected) return dockElement;
    var dock = document.createElement('div');
    dock.className = 'dshAnnoChipDock';
    dock.setAttribute('data-dsh-annotate', '');
    document.body.appendChild(dock);
    dockElement = dock;
    return dock;
  }

  function teardownChipDock() {
    lifetime.cancel('chipDock');
    if (dockElement && dockElement.parentNode)
      dockElement.parentNode.removeChild(dockElement);
    dockElement = null;
    chipDockButtons.forEach(function(button) {
      if (button.parentNode) button.parentNode.removeChild(button);
    });
    chipDockButtons.clear();
    chipDockChips.clear();
    chipDockOccurrences.clear();
  }

  function chipDockButton(dock, key, occurrence, rect, chip) {
    var id = occurrence.ref;
    var button = chipDockButtons.get(key);
    if (!button || !button.isConnected) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'dshAnnoChipDel';
      button.setAttribute('data-dsh-annotate', '');
      button.setAttribute('data-window-drag-exclude', '');
      // Keep the composer focused and the caret untouched.
      button.addEventListener('mousedown', function(event) {
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener('click', function(event) {
        event.preventDefault();
        event.stopPropagation();
        var target = button.getAttribute('data-dsh-anno-chip-del');
        if (!target) return;
        var anchor = chipDockChips.get(button);
        if (anchor && anchor.isConnected) removeOccurrence(target, anchor, chipDockOccurrences.get(button));
        scheduleChipDock(40);
      });
      chipDockButtons.set(key, button);
    }
    chipDockChips.set(button, chip || null);
    chipDockOccurrences.set(button, occurrence);
    if (button.getAttribute('data-dsh-anno-chip-del') !== id)
      button.setAttribute('data-dsh-anno-chip-del', id);
    var label = t(isFormulaId(id) ? 'chip.removeFormula' : 'chip.removeQuestion');
    if (button.getAttribute('aria-label') !== label)
      button.setAttribute('aria-label', label);
    if (button.textContent !== '×') button.textContent = '×';
    button.style.left = Math.round(rect.right - 7) + 'px';
    button.style.top = Math.round(rect.top - 7) + 'px';
    if (button.parentNode !== dock) dock.appendChild(button);
    return button;
  }

  function refreshChipDock() {
    var shell = host.shellOf(host.sessionId()), snapshot = host.readSnapshot(shell);
    var chips = shell && snapshot ? host.composerChips() : [];
    if (!shell || !snapshot || !chips.length || isFrozenPhase(snapshot.phase)) {
      teardownChipDock();
      return;
    }
    var occurrences = (snapshot.occurrences || []).filter(function(occurrence) {
      return occurrence && occurrence.source === 'annotate' && occurrence.ref;
    });
    var pairs = chipOccurrencePairs(chips, occurrences);
    if (!pairs.length) {
      teardownChipDock();
      return;
    }
    var dock = ensureChipDock();
    var seat = host.composerSeat();
    var seatRect = seat ? seat.getBoundingClientRect() : null;
    var live = new Set();
    for (var i = 0; i < pairs.length; i++) {
      var chip = pairs[i].chip;
      syncChipKind(chip, pairs[i].occurrence.ref);
      var rect = chip.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) continue;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
      if (seatRect && (rect.bottom < seatRect.top - 4 || rect.top > seatRect.bottom + 4)) continue;
      // A chip scrolled out of the composer's inner scroller still reports a
      // rect; only paint the button when the chip really owns that point.
      var atPoint = document.elementFromPoint(
          rect.left + 1, rect.top + rect.height / 2);
      if (!atPoint || (atPoint !== chip && !chip.contains(atPoint))) continue;
      var key = chipDockKey(pairs[i].occurrence, pairs[i].index);
      live.add(key);
      chipDockButton(dock, key, pairs[i].occurrence, rect, chip);
    }
    chipDockButtons.forEach(function(button, buttonKey) {
      if (live.has(buttonKey)) return;
      chipDockButtons.delete(buttonKey);
      chipDockChips.delete(button);
      chipDockOccurrences.delete(button);
      if (button.parentNode) button.parentNode.removeChild(button);
    });
  }

  function scheduleChipDock(delay) {
    lifetime.later(refreshChipDock, typeof delay === 'number' ? delay : 60, 'chipDock');
  }

  function start() {
    lifetime.observe(document.body, function(mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var target = mutations[i].target;
        if (target && target.nodeType === 1 && target.hasAttribute('title') &&
            target.closest('[data-composer-chip="annotate"]') && host.isComposerTarget(target))
          target.removeAttribute('title');
      }
    }, {subtree: true, attributes: true, attributeFilter: ['title']});
  }

  function stripTitles() {
    host.composerChips().forEach(function(chip) {
      stripChipTitle(chip);
      syncChipKind(chip, '');
    });
  }

  return {start: start, schedule: scheduleChipDock, reset: teardownChipDock, stripTitles: stripTitles};
}
