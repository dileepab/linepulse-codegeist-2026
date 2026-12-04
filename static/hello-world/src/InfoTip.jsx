import React, { useEffect, useRef, useState } from 'react';
import { GLOSSARY_BY_KEY } from './glossary';

let tipSeq = 0;

function positionFallback(trigger, tip) {
  if (!trigger || !tip) return;
  const tr = trigger.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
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
 * Accessible inline ⓘ toggletip powered by native Popover (`popover="auto"` + `interestfor`
 * + click/Enter/Space `popovertarget` + Esc light-dismiss), with resilient fixed positioning.
 */
export default function InfoTip({ term, label }) {
  const entry = GLOSSARY_BY_KEY[term];
  const idRef = useRef(null);
  if (!idRef.current) {
    tipSeq += 1;
    idRef.current = `lp-tip-${tipSeq}`;
  }

  const [open, setOpen] = useState(false);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const tipRef = useRef(null);

  useEffect(() => {
    const tip = tipRef.current;
    if (!tip) return undefined;

    const onToggle = (e) => {
      const isOpen = e.newState === 'open';
      setOpen(isOpen);
      if (isOpen) {
        requestAnimationFrame(() => positionFallback(btnRef.current, tip));
      }
    };

    tip.addEventListener('toggle', onToggle);
    return () => tip.removeEventListener('toggle', onToggle);
  }, []);

  useEffect(() => {
    if (!fallbackOpen) return undefined;
    requestAnimationFrame(() => positionFallback(btnRef.current, tipRef.current));

    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setFallbackOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setFallbackOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [fallbackOpen]);

  if (!entry) {
    return null;
  }

  const tipId = idRef.current;
  const ariaLabel = label || `Explain ${entry.term}`;
  const isExpanded = open || fallbackOpen;

  const handleFallbackClick = () => {
    const tip = tipRef.current;
    if (tip && typeof tip.togglePopover === 'function') {
      return;
    }
    setFallbackOpen((prev) => !prev);
  };

  return (
    <span ref={wrapRef} className="lp-infotip-wrap">
      <button
        ref={btnRef}
        type="button"
        className="lp-infotip-btn"
        aria-label={ariaLabel}
        aria-expanded={isExpanded ? 'true' : 'false'}
        popovertarget={tipId}
        popovertargetaction="toggle"
        interestfor={tipId}
        onClick={handleFallbackClick}
      >
        <span aria-hidden="true">i</span>
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        popover="auto"
        data-lp-infotip=""
        className={`lp-infotip ${fallbackOpen ? 'lp-infotip-fallback-open' : ''}`}
      >
        <strong className="lp-infotip-title">{entry.term}</strong>
        <span className="lp-infotip-body">{entry.short}</span>
        {entry.long && <span className="lp-infotip-long">{entry.long}</span>}
      </span>
    </span>
  );
}
