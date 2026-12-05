import React from 'react';
import { GLOSSARY, GLOSSARY_CATEGORIES } from './glossary';

/**
 * Native modal `<dialog closedby="any">` containing plain-English definitions
 * for garment engineering, GSD, floor flow, and LinePulse economic terms.
 */
const GlossaryDialog = React.forwardRef(function GlossaryDialog(_props, ref) {
  return (
    <dialog
      ref={ref}
      className="lp-glossary"
      aria-labelledby="lp-glossary-title"
      closedby="any"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          e.currentTarget.close();
        }
      }}
    >
      <form method="dialog" className="lp-glossary-head">
        <div>
          <h2 id="lp-glossary-title" className="lp-glossary-title">
            Garment &amp; GSD Glossary — What Do These Terms Mean?
          </h2>
          <p className="lp-glossary-sub">
            Plain-English guide to General Sewing Data (GSD) metrics, U-line balancing,
            Couple O:P operator sharing, and export shift economics.
          </p>
        </div>
        <button
          type="submit"
          className="lp-btn"
          aria-label="Close glossary"
          style={{ marginLeft: '12px', flexShrink: 0 }}
        >
          Close ✕
        </button>
      </form>

      <div className="lp-glossary-body">
        {GLOSSARY_CATEGORIES.map((category) => {
          const items = GLOSSARY.filter((g) => g.category === category);
          if (items.length === 0) return null;
          return (
            <section key={category} className="lp-glossary-section">
              <h3 className="lp-glossary-cat">{category}</h3>
              <dl className="lp-glossary-list">
                {items.map((item) => (
                  <div key={item.key} className="lp-glossary-item">
                    <dt className="lp-glossary-term">{item.term}</dt>
                    <dd className="lp-glossary-def">
                      <span>{item.short}</span>
                      {item.long && (
                        <span className="lp-glossary-long">{item.long}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}

        <section className="lp-glossary-section">
          <h3 className="lp-glossary-cat">Step 5 Guide — Jira Issue Panel, Rovo Chat &amp; Done Recovery</h3>
          <dl className="lp-glossary-list">
            <div className="lp-glossary-item">
              <dt className="lp-glossary-term">1. Jira Issue Panel (LinePulse Floor Twin)</dt>
              <dd className="lp-glossary-def">
                Open any breakdown or PO Jira ticket → click <strong>Apps</strong> /{' '}
                <strong>View app actions</strong> → select <strong>LinePulse Floor Twin</strong> to
                inspect Raw → Naive → Supervisor → LinePulse impact and click <strong>Analyze &amp; Post Plan</strong>,{' '}
                <strong>Apply Rebalance</strong>, or <strong>Post Handover Sheet</strong>.
              </dd>
            </div>
            <div className="lp-glossary-item">
              <dt className="lp-glossary-term">2. Rovo Chat (LinePulse Agent)</dt>
              <dd className="lp-glossary-def">
                Open <strong>Rovo Chat</strong> → select the <strong>LinePulse</strong> agent → ask
                e.g. <code>&quot;Simulate bo-M-OL-06 down and Body-Op-01 absent on line-gsd-body&quot;</code>{' '}
                or <code>&quot;Will PO-2041 make Friday&apos;s vessel cutoff?&quot;</code>.
              </dd>
            </div>
            <div className="lp-glossary-item">
              <dt className="lp-glossary-term">3. Done Lifecycle Recovery</dt>
              <dd className="lp-glossary-def">
                Once a machine is repaired or an absent operator returns, transition the Jira breakdown
                ticket status to <strong>Done</strong> — LinePulse automatically clears that ticket&apos;s
                shocks and posts a <code>[LinePulse Line Recovered]</code> comment onto both the
                breakdown ticket and linked Export PO issue.
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </dialog>
  );
});

export default GlossaryDialog;
