# LinePulse — Verifiable Claims & Proof Ledger (`CLAIMS.md`)

Every technical, architectural, and industrial-engineering claim made on our Devpost page, README, and demo video can be independently verified in **one click** via the source files, automated tests, and commands linked below.

---

## 1. Quick Local Reproduction (Zero Credentials Needed)

```bash
git clone https://github.com/dileepab/linepulse-codegeist-2026.git
cd linepulse-codegeist-2026
npm ci && npm --prefix static/hello-world ci
npm test          # Runs 273/273 Vitest specs across 28 suites (~15s; without the second install, the 22 UI render specs are skipped)
npm run typecheck # Strict TypeScript verification (0 errors)
npm run benchmark # 428-scenario absence stress benchmark (~30s), see benchmarks/RESULTS.md
```

---

## 2. Claim-by-Claim Verification Matrix

| # | Headline Claim | Exact Code & Test Proof (1-Click Verify) | How It Is Enforced |
| :-: | :--- | :--- | :--- |
| **1** | **`100% Runs on Atlassian` · Zero External Egress · Minimal Scopes** | [`manifest.yml`](manifest.yml) (lines 205–226) | Runs on Forge `nodejs24.x` (`arm64`) + `@forge/kvs` with **no** `permissions.external` egress block and only 3 Jira scopes (`read:jira-work`, `write:jira-work`, `storage:app`). Confluence scopes are intentionally omitted so Jira-only judge sites install without blocked consent. |
| **2** | **Agents Propose; Deterministic Code Decides (Zero LLM Math Hallucinations)** | [`src/forge/agentActions.ts`](src/forge/agentActions.ts) · [`src/domain/simulator.ts`](src/domain/simulator.ts) · [`src/domain/balancer.ts`](src/domain/balancer.ts) · [`tests/forge/agentActions.test.ts`](tests/forge/agentActions.test.ts) · [recorded Rovo Chat and MCP client sessions](docs/agent-sessions/README.md) | `rovo:agent` (`linepulse-agent`) and `rovo:mcp` (`linepulse-mcp`, paired with [`skills/line-balancing/SKILL.md`](skills/line-balancing/SKILL.md)) never compute WIP buffers, pitch times, or cutoff dates in prompts—every response invokes shared deterministic TypeScript handlers. |
| **3** | **4-Tier Benchmark: `+11%` to `+55%` Throughput Gain Over Realistic Manual Supervisor Rule** | [`tests/domain/benchmarkTable.test.ts`](tests/domain/benchmarkTable.test.ts) · [`tests/domain/supervisorBaseline.test.ts`](tests/domain/supervisorBaseline.test.ts) · [`tests/domain/gsdBalancing.test.ts`](tests/domain/gsdBalancing.test.ts) · [`tests/domain/balancer.test.ts`](tests/domain/balancer.test.ts) | Under identical SMV, operator skills, and spare-machine pools: `Line A` (`89.0 → 99.0 pcs/h, +11%`; `+67%` vs Naive `59.4`), `GSD-BRA-01` (`66.6 → 103.3 pcs/h, +55%`), `GSD-BRIEF-01` (`0.0 → 118.9 pcs/h`), and `GSD-BODY-01` (`67.1 → 88.6 pcs/h, +32%`). The 'supervisor rule' is our encoding of a typical supervisor's whole-operator moves, not a measurement of a real supervisor. |
| **4** | **Sub-Unity `Couple O:P` Time-Slicing (`8` Operators Running `11` Operations)** | [`src/domain/gsdPresets.ts`](src/domain/gsdPresets.ts) · [`src/domain/simulator.ts`](src/domain/simulator.ts) · [`tests/domain/supervisorBaseline.test.ts`](tests/domain/supervisorBaseline.test.ts#L53-L59) | On `GSD-BRIEF-01` (`7` present operators across `11` operations after disruption), whole-operator Naive and Supervisor rules stall at `0.0 pcs/h`. LinePulse's conflict-free 120-tick `Uint8Array` machine/operator time-slicing recovers **`118.9 pcs/h`** (`6.4%` wait) with concrete 10-minute bundle switch rules (`Sew ~X pcs → switch`). |
| **5** | **428-Scenario Exhaustive Absence Stress Check (`0` Regressions Below Supervisor Rule)** | [`benchmarks/stressBenchmark.test.ts`](benchmarks/stressBenchmark.test.ts) · [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) · [`src/domain/balancer.ts`](src/domain/balancer.ts) | `npm run benchmark` enumerates all **428** single- and two-operator absence combinations on all 4 presets (`15 + 105` on `Line A`, `16 + 120` on `GSD-BRA-01`, `8 + 28` on `GSD-BRIEF-01`, `16 + 120` on `GSD-BODY-01`), prints the table and asserts the headline numbers: LinePulse never simulates below the Supervisor Rule; the Supervisor Rule stalls at `0 pcs/h` in **146 / 428** cases; median gains where it runs are `+39%` / `+55%` / `+49%`. Honest limit: in **16** of the 146 stalls LinePulse also returns `0 pcs/h`. The single-absence subset also runs in `npm test` ([`tests/domain/supervisorBaseline.test.ts`](tests/domain/supervisorBaseline.test.ts#L61-L68)). |
| **6** | **Shop-Floor Andon SLA Dispatch & Off-Standard Delay Attribution** | [`static/hello-world/src/FloorCallDialog.jsx`](static/hello-world/src/FloorCallDialog.jsx) · [`src/forge/shockParser.ts`](src/forge/shockParser.ts) · [`tests/forge/shockParser.test.ts`](tests/forge/shockParser.test.ts) · [`tests/forge/richAdf.test.ts`](tests/forge/richAdf.test.ts#L84-L114) | Dispatches live Jira issues to **Mechanic (`15m SLA · dept-mechanic`)**, **Trim Stores & Needle Room (`10m SLA · dept-stores`)**, or **Inline Quality (`15m SLA · dept-qc`)**, and the ticket attributes lost minutes beyond the SLA to that department as off-standard delay. The SLA is a response target, not a downtime: a Mechanic or Stores call holds that station's machine for the whole shift until the issue is **Done**, while LinePulse rebalances immediately (`MACHINE_SWAP` / `Couple O:P`). |
| **7** | **Closed-Loop Native Jira ADF v1 Alerts, Loop Guards & `Done` Lifecycle Recovery** | [`src/forge/eventTriggers.ts`](src/forge/eventTriggers.ts) · [`src/forge/richAdf.ts`](src/forge/richAdf.ts) · [`tests/forge/richAdf.test.ts`](tests/forge/richAdf.test.ts) · [`tests/forge/storage.test.ts`](tests/forge/storage.test.ts) | Schema-validated Jira ADF v1 comments (`panel`, 5-row 4-tier `table`, colored `LATE` / `ON_TRACK` / `RECOVERED` `status` lozenges); `ignoreSelf: true` manifest filter + FNV-1a alert-hash dedup + 2-minute `(issueKey, shockSignature)` cooldown prevent webhook loops; transitioning an issue to **`Done`** auto-clears only that issue's shocks. |
| **8** | **Zero-Egress ISO/IEC 18004 SVG QR Stickers & Single-Page A4 GSD Floor Sheet** | [`static/hello-world/src/qrSvg.js`](static/hello-world/src/qrSvg.js) · [`static/hello-world/src/FloorSheetDialog.jsx`](static/hello-world/src/FloorSheetDialog.jsx) · [`tests/forge/richAdf.test.ts`](tests/forge/richAdf.test.ts#L176-L190) | Pure in-bundle Galois Field `GF(256)` Reed-Solomon QR encoder generates scannable SVG QR codes for the single-page A4 GSD engineering sheet (`SPCM`, `Bight`, folder `Attachments`, U-line seats, mechanic tallies) and physical sewing-machine breakdown cards with **zero** external API calls. |
| **9** | **Generalizability ("Rule of 2+"): 4 Styles + Full 8-Column Custom CSV/Excel Builder + 7 Currencies** | [`src/domain/customStyle.ts`](src/domain/customStyle.ts) · [`src/domain/economics.ts`](src/domain/economics.ts) · [`tests/domain/customStyle.test.ts`](tests/domain/customStyle.test.ts) · [`tests/domain/economics.test.ts`](tests/domain/economics.test.ts) | Ships with 3 anonymized real GSD styles + 1 demo Tee style, live editable **Operator Roster & Skill Matrix**, **8-column CSV/Excel Custom GSD Builder** (`SQ, DES. NO, Operation, Machine, SMV, SPCM, Bight, Attachment`), and **7 currencies** (`USD, EUR, VND, BDT, INR, LKR, MXN`). |

---

## 3. Dataset Provenance & Honest Operational Scope

- **Anonymized Real GSD Styles vs. Representative Data:** `GSD-BRA-01`, `GSD-BRIEF-01`, and `GSD-BODY-01` are derived from real Sri Lankan export intimate-apparel GSD operation breakdowns (strictly scrubbed of all factory names, buyer brands, and proprietary style codes) and labeled **`ANONYMIZED REAL GSD DATA`** in the UI. `Line A` (`Crew-neck Basic Tee`) and wage/FX tables are labeled **`REPRESENTATIVE DATA`**, and user-imported styles are labeled **`CUSTOM GSD STYLE`**.
- **Rovo-Optional Compatibility:** Every Jira UI, U-line optimizer, Andon dispatch, A4 Floor Sheet, Machine QR, Issue Panel, and autonomous Jira trigger works on **any** Jira Cloud site (including sites without Rovo enabled). Rovo Chat and `rovo:mcp` layer natural-language orchestration on top of the exact same deterministic Forge actions.
- **Rolling Vessel-Cutoff Auto-Healing for Asynchronous Judging:** Built-in demo POs automatically roll expired default vessel cutoffs forward by `+3` working days so judges testing weeks later see live `LATE → ON_TRACK` recovery without stale dates, while preserving any custom cutoff dates edited manually.

---

## 4. Industry Figures Cited in the README and on Devpost

| Figure | Source |
| :--- | :--- |
| ~94 million garment workers worldwide in 2021, ~75% of them in Asia | [ILO Research Brief, *A COVID-19 retrospective: How is the garment sector in Asia rebuilding?*, May 2023](https://www.ilo.org/wcmsp5/groups/public/---asia/---ro-bangkok/documents/briefingnote/wcms_882560.pdf) |
| 11% of workers absent on an average day (sometimes 20%) across 73 lines; a 10-point rise in absenteeism cuts line productivity ~4 points | [Adhvaryu, Gauthier, Nyshadham & Tamayo (2024), *Journal of the European Economic Association*, summarized on VoxDev (12 Nov 2024)](https://voxdev.org/topic/how-managers-indian-factories-mitigate-impacts-absenteeism) |
| Apparel is Sri Lanka's largest export industry, $4.9 billion in 2025 | [U.S. International Trade Administration, Sri Lanka Country Commercial Guide: Apparel](https://www.trade.gov/country-commercial-guides/sri-lanka-apparel) |
