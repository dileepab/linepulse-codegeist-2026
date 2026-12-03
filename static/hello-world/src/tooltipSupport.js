let installed = false;

/**
 * Installs cross-browser support for native interest-triggered hints (`popover="hint"` + `interestfor`)
 * and click-to-toggle fallback on Safari / Firefox / touch devices.
 */
export function installTooltipSupport() {
  if (installed || typeof document === 'undefined') {
    return;
  }
  installed = true;

  // On browsers without popover="hint" support (e.g. Safari), hint falls back to "manual"
  // which ignores light dismiss; promote user-invoked toggletips to "auto" on open.
  document.addEventListener(
    'beforetoggle',
    (event) => {
      const target = event.target;
      if (
        event.newState === 'open' &&
        target &&
        typeof target.getAttribute === 'function' &&
        target.dataset?.lpInfotip !== undefined &&
        target.popover === 'manual'
      ) {
        target.popover = 'auto';
      }
    },
    true
  );

  // Feature-detect native `interestfor` support; dynamically import polyfill only when missing.
  if (
    typeof HTMLButtonElement !== 'undefined' &&
    !Object.prototype.hasOwnProperty.call(HTMLButtonElement.prototype, 'interestForElement')
  ) {
    import('interestfor').catch(() => {});
  }
}
