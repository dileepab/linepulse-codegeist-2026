let installed = false;

/**
 * Installs cross-browser support for native interest-triggered hints (`interestfor`)
 * when missing, while InfoTip handles native `popover="auto"` and resilient positioning.
 */
export function installTooltipSupport() {
  if (installed || typeof document === 'undefined') {
    return;
  }
  installed = true;

  // Feature-detect native `interestfor` support; dynamically import polyfill only when missing.
  if (
    typeof HTMLButtonElement !== 'undefined' &&
    !Object.prototype.hasOwnProperty.call(HTMLButtonElement.prototype, 'interestForElement')
  ) {
    import('interestfor').catch(() => {});
  }
}
