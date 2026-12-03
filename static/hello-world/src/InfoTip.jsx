import React, { useEffect, useRef, useState } from 'react';
import { GLOSSARY_BY_KEY } from './glossary';

let tipSeq = 0;

const SUPPORTS_ANCHOR =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('position-area: block-end');

function positionFallback(trigger, tip) {
  if (!trigger || !tip) return;
  const tr = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;
  const pad = 8;

  // Reset inline coords so we can measure natural popover box size
  tip.style.top = '0px';
  tip.style.left = '0px';
  const box = tip.getBoundingClientRect();
  const w = box.width || 280;
  const h = box.height || 100;

  let top = tr.bottom + gap;
  if (top + h > vh - pad && tr.top - gap - h >= pad) {
    top = tr.top - gap - h;
  }
  top = Math.max(pad, Math.min(top, vh - h - pad));

  let left = tr.left;
  if (left + w > vw - pad) {
    left = vw - w - pad;
  }
  left = Math.max(pad, left);

  tip.style.top = `${Math.round(top)}px`;
  tip.style.left = `${Math.round(left)}px`;
}

/**
 * Accessible inline ⓘ toggletip powered by native Popover (`popover="hint"` + `interestfor`
 * + click/Enter/Space `popovertarget` + Esc light-dismiss).
 */
export default function InfoTip({ term, label }) {
  const entry = GLOSSARY_BY_KEY[term];
  const idRef = useRef(null);
  if (!idRef.current) {
    tipSeq += 1;
    idRef.current = `lp-tip-${tipSeq}`;
  }

  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const tipRef = useRef(null);

  useEffect(() => {
    const tip = tipRef.current;
    if (!tip) return undefined;

    const onToggle = (e) => {
      const isOpen = e.newState === 'open';
      setOpen(isOpen);
      if (isOpen && !SUPPORTS_ANCHOR) {
        requestAnimationFrame(() => positionFallback(btnRef.current, tip));
      }
    };

    tip.addEventListener('toggle', onToggle);
    return () => tip.removeEventListener('toggle', onToggle);
  }, []);

  if (!entry) {
    return null;
  }

  const tipId = idRef.current;
  const anchorName = `--${tipId}-anchor`;
  const ariaLabel = label || `Explain ${entry.term}`;

  return (
    <span className="lp-infotip-wrap">
      <button
        ref={btnRef}
        type="button"
        className="lp-infotip-btn"
        style={SUPPORTS_ANCHOR ? { anchorName } : undefined}
        aria-label={ariaLabel}
        aria-expanded={open ? 'true' : 'false'}
        popovertarget={tipId}
        popovertargetaction="show"
        interestfor={tipId}
      >
        <span aria-hidden="true">i</span>
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        popover="hint"
        data-lp-infotip=""
        className="lp-infotip"
        style={SUPPORTS_ANCHOR ? { positionAnchor: anchorName } : undefined}
      >
        <strong className="lp-infotip-title">{entry.term}</strong>
        <span className="lp-infotip-body">{entry.short}</span>
        {entry.long && <span className="lp-infotip-long">{entry.long}</span>}
      </span>
    </span>
  );
}
