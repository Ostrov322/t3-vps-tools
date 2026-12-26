(function () {
  var STORAGE_KEY = 't3-tools-shortcut-pos-v1';
  var DRAG_THRESHOLD_PX = 5;
  var HOLD_DELAY_MS = 220;
  var EDGE_MARGIN = 8;

  var el = document.querySelector('.t3-tools-shortcut');
  if (!el) return;

  el.draggable = false;
  el.addEventListener('dragstart', function (e) {
    e.preventDefault();
  });

  function readPos() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (
        !parsed ||
        (parsed.anchorX !== 'left' && parsed.anchorX !== 'right') ||
        (parsed.anchorY !== 'top' && parsed.anchorY !== 'bottom') ||
        !Number.isFinite(parsed.offsetX) ||
        !Number.isFinite(parsed.offsetY)
      ) {
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writePos(pos) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pos));
    } catch (_) {
      // Ignore storage failures (e.g. private browsing restrictions).
    }
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function applyXY(left, top, width, height) {
    var rect = width === undefined || height === undefined ? el.getBoundingClientRect() : null;
    var w = width !== undefined ? width : rect.width;
    var h = height !== undefined ? height : rect.height;
    var maxLeft = Math.max(EDGE_MARGIN, window.innerWidth - w - EDGE_MARGIN);
    var maxTop = Math.max(EDGE_MARGIN, window.innerHeight - h - EDGE_MARGIN);
    var clampedLeft = clamp(Math.round(left), EDGE_MARGIN, maxLeft);
    var clampedTop = clamp(Math.round(top), EDGE_MARGIN, maxTop);
    el.style.left = clampedLeft + 'px';
    el.style.top = clampedTop + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    return { left: clampedLeft, top: clampedTop };
  }

  function toAnchoredPos(left, top, width, height) {
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var anchorX = left + width / 2 < vw / 2 ? 'left' : 'right';
    var anchorY = top + height / 2 < vh / 2 ? 'top' : 'bottom';
    return {
      anchorX: anchorX,
      offsetX:
        anchorX === 'right'
          ? Math.max(EDGE_MARGIN, Math.round(vw - (left + width)))
          : Math.max(EDGE_MARGIN, Math.round(left)),
      anchorY: anchorY,
      offsetY:
        anchorY === 'bottom'
          ? Math.max(EDGE_MARGIN, Math.round(vh - (top + height)))
          : Math.max(EDGE_MARGIN, Math.round(top)),
    };
  }

  function restore() {
    var saved = readPos();
    if (!saved) return;
    var rect = el.getBoundingClientRect();
    var left =
      saved.anchorX === 'right'
        ? window.innerWidth - saved.offsetX - rect.width
        : saved.offsetX;
    var top =
      saved.anchorY === 'bottom'
        ? window.innerHeight - saved.offsetY - rect.height
        : saved.offsetY;
    applyXY(left, top, rect.width, rect.height);
  }

  restore();
  window.addEventListener('load', restore);
  window.addEventListener('resize', restore);

  var pointerId = null;
  var startX = 0;
  var startY = 0;
  var originLeft = 0;
  var originTop = 0;
  var elW = 0;
  var elH = 0;
  var currentLeft = 0;
  var currentTop = 0;
  var dragging = false;
  var moved = false;
  var suppressClick = false;
  var holdTimer = null;
  var suppressTimer = null;

  function clearHold() {
    if (holdTimer !== null) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function scheduleSuppressClear() {
    if (suppressTimer !== null) {
      window.clearTimeout(suppressTimer);
    }
    suppressTimer = window.setTimeout(function () {
      suppressClick = false;
      suppressTimer = null;
    }, 400);
  }

  function engageDrag() {
    if (dragging) return;
    dragging = true;
    suppressClick = true;
    clearHold();
    el.dataset.dragging = 'true';
    try {
      if (typeof el.setPointerCapture === 'function' && pointerId !== null) {
        el.setPointerCapture(pointerId);
      }
    } catch (_) {
      // Ignore synthetic or unsupported pointer capture failures.
    }
    var applied = applyXY(originLeft, originTop, elW, elH);
    currentLeft = applied.left;
    currentTop = applied.top;
  }

  function onPointerMove(e) {
    if (e.pointerId !== pointerId) return;
    var dx = e.clientX - startX;
    var dy = e.clientY - startY;
    if (!dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      engageDrag();
    }
    moved = true;
    e.preventDefault();
    var applied = applyXY(originLeft + dx, originTop + dy, elW, elH);
    currentLeft = applied.left;
    currentTop = applied.top;
  }

  function onPointerEnd(e) {
    if (e.pointerId !== pointerId) return;
    var activeId = pointerId;
    pointerId = null;
    clearHold();
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);

    if (dragging) {
      dragging = false;
      delete el.dataset.dragging;
      try {
        if (typeof el.releasePointerCapture === 'function') {
          el.releasePointerCapture(activeId);
        }
      } catch (_) {
        // Ignore release failures when capture was not active.
      }
      if (moved && e.type === 'pointerup') {
        writePos(toAnchoredPos(currentLeft, currentTop, elW, elH));
      }
      scheduleSuppressClear();
    }
  }

  el.addEventListener('pointerdown', function (e) {
    if (pointerId !== null) return;
    if (e.isPrimary === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (suppressTimer !== null) {
      window.clearTimeout(suppressTimer);
      suppressTimer = null;
      suppressClick = false;
    }

    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    var rect = el.getBoundingClientRect();
    originLeft = rect.left;
    originTop = rect.top;
    elW = rect.width;
    elH = rect.height;
    currentLeft = originLeft;
    currentTop = originTop;
    dragging = false;
    moved = false;

    holdTimer = window.setTimeout(engageDrag, HOLD_DELAY_MS);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  });

  el.addEventListener(
    'click',
    function (e) {
      if (!suppressClick) return;
      suppressClick = false;
      if (suppressTimer !== null) {
        window.clearTimeout(suppressTimer);
        suppressTimer = null;
      }
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
})();
