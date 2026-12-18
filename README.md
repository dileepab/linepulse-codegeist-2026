# LinePulse — Apparel Execution Twin for Atlassian Jira & Rovo

![Atlassian Forge](https://img.shields.io/badge/Atlassian_Forge-nodejs24.x-0052CC?logo=atlassian&logoColor=white)
![Runs on Atlassian](https://img.shields.io/badge/Runs_on_Atlassian-100%25_Zero_Egress-00875A)
![Tests](https://img.shields.io/badge/Vitest-273%2F273_Passing-36B37E?logo=vitest&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict_Checked-3178C6?logo=typescript&logoColor=white)
![Category](https://img.shields.io/badge/Codegeist_2026-Specialized_Industries-2684FF)

**When a sewing machine breaks or operators call in absent, LinePulse reads the Jira ticket and, in seconds, tells the line supervisor exactly who to move where, so the line keeps sewing and the export order still ships on time.**

[**Judges start here →**](JUDGES.md) · [**Install on Jira Cloud →**](#install-on-your-jira-cloud-site-public-production-link) · [**Watch the 4:28 demo →**](https://www.youtube.com/watch?v=RnccvztGWpw) · [**Verify every claim (`CLAIMS.md`) →**](CLAIMS.md) · [**428-scenario benchmark →**](benchmarks/RESULTS.md)

![LinePulse — Apparel Execution Twin Overview](docs/linepulse-hero.svg)

## The Problem

A garment sewing line is a chain of 11 to 30+ operations (attach collar, hem sleeve, overlock side seam), each passing bundles to the next. When an overlock machine breaks at 8:00 AM and two operators are absent, every step after them runs out of work within minutes. The supervisor rebalances the line by hand, from experience, while the order's shipping deadline (the *vessel cutoff*) gets closer.

- Garment work employs an estimated **94 million people worldwide** (2021), about 75% of them in Asia. — [ILO Research Brief, May 2023](https://www.ilo.org/wcmsp5/groups/public/---asia/---ro-bangkok/documents/briefingnote/wcms_882560.pdf)
- Across **73 production lines** at a large Indian garment maker, an average of **11% of workers were absent on any given day** (sometimes 20%), and a 10-point rise in absenteeism cut line productivity by about 4 points. — [Adhvaryu et al. 2024, *Journal of the European Economic Association*, summarized on VoxDev](https://voxdev.org/topic/how-managers-indian-factories-mitigate-impacts-absenteeism)
- Apparel is **Sri Lanka's largest export industry: $4.9 billion in 2025**. — [U.S. International Trade Administration](https://www.trade.gov/country-commercial-guides/sri-lanka-apparel). LinePulse's three real line datasets come from Sri Lankan export intimate-apparel production.

Factories already log breakdowns, absences and purchase orders as tickets. What is missing is the answer to *"who do I move, and will we still ship on time?"*

## What LinePulse Does

1. **A disruption is logged in Jira:** `[BREAKDOWN] Overlock M-OL-02 down` and `[ABSENT] op-09`, typed in or created by scanning the QR sticker on the machine.
2. **LinePulse simulates the shift in seconds.** A deterministic model of the line (no LLM guessing at numbers) compares four options: do nothing, swap in a spare machine, the supervisor's usual rule of thumb, and the LinePulse rebalance.
3. **It posts the plan on the linked export order** as a native Jira table, with pieces per hour and an `ON_TRACK` / `LATE` status for the shipping deadline.
4. **The supervisor clicks Apply Rebalance** to save the new seat plan and record it in Jira.
5. **When the ticket is marked Done**, LinePulse clears that disruption and posts `[LinePulse Line Recovered]`.

On the demo line: **0 pcs/h (raw shock) → 59.4 (machine swap) → 89.0 (supervisor rule) → 99.0 pcs/h (LinePulse)**, moving the order from `LATE` to `ON_TRACK`. Across all 428 single- and two-absence scenarios on the four shipped lines, LinePulse is never worse than the supervisor rule ([results](benchmarks/RESULTS.md)).

It runs entirely on Atlassian Forge with zero external servers: Jira triggers, an issue panel, a full-page app, a Rovo agent, a Rovo MCP server and a reusable skill. **Rovo is optional**: everything above works on any Jira Cloud site.

**Also included:** shop-floor Andon calls (help calls from the line) to the Mechanic and the Trim & Needle stores (routed with that department's response SLA, lost minutes beyond the SLA attributed in the ticket to that department as off-standard delay, and the station held until the ticket is Done while LinePulse rebalances), a printable A4 line-balancing sheet, QR stickers for machines, a custom style importer (paste your own operation list), an operator skill matrix, and shift handover pay sheets in 7 currencies.

- **Category:** Apps for Specialized Industries *(apparel & garment manufacturing)*
- **Bonus prizes:** Best Agents (`rovo:agent` + `action` + `rovo:skill`) · Best app with Atlassian MCP (`rovo:mcp`)
- **Marketplace compliance & support:** [Privacy & Security (`PRIVACY.md`)](PRIVACY.md) · [Support & SLA (`SUPPORT.md`)](SUPPORT.md) · [Terms / EULA (`TERMS.md`)](TERMS.md)

> **Why Jira and not a factory Andon system?** In export garment plants, existing Andon systems call the **Mechanic** or the **Trim / Needle Room** (broken needles, thread cones, elastic) and charge the lost minutes to that department *after* production is lost, without rebalancing the line while it waits. **LinePulse + Jira** keeps that routing and delay attribution (`dept-mechanic`, `dept-stores`, `dept-qc`) and adds an instant rebalance (`MACHINE_SWAP` + `Couple O:P`, where one operator splits time across two or three operations), so pieces keep flowing while the support team responds.

### Shop-Floor Practitioner Feedback

> *"Reviewing the printable GSD floor sheet and U-shaped machine layout, about 80% of the line-balancing workflow already matches how we run an export sewing floor—with the remaining 20% simply coming down to plugging in each physical garment's exact factory time-study SMVs. On our floor, machine breakdowns and needle or thread shortages alert Mechanics or Stores and log off-standard delay to that department; pairing that same delay attribution with an instant rebalance plan while waiting is genuinely practical."*
> — **Production Engineer, Export Apparel Manufacturing Plant, Sri Lanka**

*GSD (General Sewing Data) is a standard method garment factories use to time each sewing step. An SMV (standard minute value) is the time one step should take, in minutes.*

---

## Install on Your Jira Cloud Site (Public Production Link)

Judges can install the deployed `production` version (`Runs on Atlassian` eligible, zero external egress, Jira-only permissions) onto any Jira Cloud site using this public installation link:

[**Install LinePulse on Jira Cloud →**](https://developer.atlassian.com/console/install/6df7ad47-95f4-4a9a-9f80-a39d8250e9c2?signature=AYABeNX2%2FZB%2FTuwzB9S4IVrOJswAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBxLjCBWGB2ykUWizNSNTieQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDPqh17N8pVVKuIWQfwIBEIA7cxEUxBx5vlozOONrNysc4rPyxs%2BL9YMOfyg5TZQQnYjy6JiEL9%2BNGkToXwThanochqyS6PRmqfvTVzsAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHQDnGKU8pfwDude%2FNo8a1%2FAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMf5TAfSPU4gVIuTc8AgEQgDt8O3XdpMXJIGLn%2BN5xnGx3Ba1ZjbBhX4cRj5XGFZOU2IlJ%2BCR24Nyjmf2vE9y0YSk%2B4n4g06UhzygILwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUDEf%2B6ckd0sO%2F87TB9Xv84AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzr4Zb0Jp0d7gdQHZUCARCAO5T6mZk0WhzIum06heY8CvFuALBREC1Olra9GmwyS2wKnDQinmTKKnI13zP6STLYZ%2BD%2FjBTi4LzDJgLqAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFYXm3PiNwu2kFUoruBjJu3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJZI0WdmSIOCaDQTmuzmkdq64fipJn8EaawwSsngXbHbiDI8hWuoH%2FSPzckEweXNqOegGmd6DCGB2hNUjHdODHNxJo%3D&product=jira)

> **Minimal Scopes Requested:** `read:jira-work`, `write:jira-work`, `storage:app` *(Confluence scopes are intentionally omitted so Jira-only sites install cleanly without blocked consent).*

---

## Verified Simulation & Line-Balancing Benchmarks

Every number in this table is deterministically reproduced by `npm test` ([`tests/domain/benchmarkTable.test.ts`](tests/domain/benchmarkTable.test.ts) recomputes each row with `src/domain/simulator.ts` + `src/domain/balancer.ts`), and the stress check below by `npm run benchmark`, under simultaneous machine breakdowns and operator absences—using identical `SMV`, identical operator skill matrices, and identical physical machine pools. LinePulse is compared against **two baselines**:

- **Naive Machine Swap** — only swaps broken machines to standby spares.
- **Supervisor Rule of Thumb** *(realistic manual baseline)* — the whole-operator moves an experienced floor supervisor makes by hand: fill every empty station with a skilled floater or a helper from a multi-operator station, then move helpers from the fastest station to the slowest while output improves. No `Couple O:P` splitting, no station swaps, no shared-machine time-slicing.

| Garment Line / Preset | Staffing & Ops | Raw Shock | Naive Swap | Supervisor Rule | **LinePulse** | **Gain vs Supervisor** | Operator Wait (Supervisor → LinePulse) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Line A`** — Crew-neck Basic Tee *(Demo)* | `15` Mo · `12` SQ (`5.550` SMV) | `0.0` | `59.4` | `89.0` | **`99.0 pcs/h`** | **`+11%`** *(+67% vs naive)* | `25.4%` → `17.4%` |
| **`GSD-BRA-01`** — Classic Cup Bra *(Real GSD)* | `16` Mo · `14` SQ (`6.936` SMV) | `0.0` | `0.0` | `66.6` | **`103.3 pcs/h`** | **`+55%`** | `37.6%` → `8.0%` |
| **`GSD-BRIEF-01`** — Seamless Brief *(Real GSD)* | **`8` Mo → `11` SQ** (`3.002` SMV) | `0.0` | `0.0` | `0.0` | **`118.9 pcs/h`** | **Only `Couple O:P` restarts the line** | `92.0%` → `6.4%` |
| **`GSD-BODY-01`** — Bodysuit Bra *(Real GSD)* | `16` Mo · `16` SQ (`8.691` SMV) | `0.0` | `0.0` | `67.1` | **`88.6 pcs/h`** | **`+32%`** | `29.0%` → `10.7%` |

`Mo` = operators on the line, `SQ` = sewing operations (steps). The `SMV` shown is the total for one garment.

**Stress check:** across all **428 single- and two-operator absence scenarios** on the four lines, LinePulse never recommends a plan that simulates worse than the supervisor rule. The supervisor rule stalls at `0 pcs/h` in **146** of them (sub-unity lines or sole-skill gaps that whole-operator moves cannot cover), and where it does run, the median LinePulse gain is **+39%** (`Line A`), **+55%** (`GSD-BRA-01`) and **+49%** (`GSD-BODY-01`). LinePulse keeps 130 of the 146 stalled lines running; in the other 16 both stall. Reproduce all 428 with `npm run benchmark` ([`benchmarks/stressBenchmark.test.ts`](benchmarks/stressBenchmark.test.ts), full table and method in [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md)); the single-absence subset also runs in `npm test` ([`tests/domain/supervisorBaseline.test.ts`](tests/domain/supervisorBaseline.test.ts)).

**4-Mode Industrial Engineering Optimizer (`src/domain/balancer.ts`):**
1. **`MACHINE_SWAP`** — Activates standby spare machines (`Standby / Spare Machine Pool`) when active floor machines go down.
2. **`REASSIGN`** — Moves surplus multi-skilled operators (`>= 65%` machine-class proficiency) onto unstaffed or bottleneck stations.
3. **`SWAP` (Station Exchange)** — Exchanges slower operators on heavy bottlenecks with 100%-efficiency operators on lighter upstream/downstream tasks.
4. **`COUPLE` (`Couple O:P` + Shared-Machine Time-Slicing)** — Splits operator capacity down to `10%–15%` increments across conflict-free 120-tick `Uint8Array` machine windows, displaying actionable **10-minute bundle switch piece counts** (`Sew ~16 pcs → switch`) directly on each U-line seat card.

---

## 60-Second Judge Test Path

> **Rovo is optional.** Every core feature (Command Center, U-line layout, Supervisor vs LinePulse comparison, Skill Matrix, Custom GSD Style, Shift Handover, Jira triggers, issue panel and `Done` recovery) works on any Jira Cloud site without Rovo. Step 7 (Rovo Chat / MCP) only adds a conversational layer on top of the same deterministic actions.

1. **Open LinePulse in Jira:** From the left Jira sidebar under **Apps** (or from any Jira project sidebar), click **LinePulse**. If Jira shows an **Allow access** prompt on first open, click it once (for the site admin who just installed the app, it loads directly without an extra prompt). LinePulse acts as you, so it only sees and changes the projects and issues you can. Every garment/GSD term (`Mo`, `W/P`, `SMV`, `Couple O:P`) includes an inline **`ⓘ`** toggletip, and clicking **`ⓘ What does this mean?`** in the header opens a plain-English glossary.
2. **Switch Between Real Anonymized GSD Lines & Seed Jira Issues:** Use the **Quick Style Presets** bar to explore three **anonymized real export intimate-apparel GSD breakdowns** (`GSD-BRA-01`, `GSD-BRIEF-01` where **`8` operators run `11` operations**, and `GSD-BODY-01`) alongside `Line A`, or select any Jira project and click **Seed Jira Demo** to create live Export PO + Floor Disruption tickets with a rolling 3-working-day vessel cutoff.
3. **Inspect U-Shaped Floor Layout & `Couple O:P` Bundle Rules:** Compare **Baseline** / **Naive Swap** / **Supervisor Rule** / **Rebalanced** on the single-row **U-Shaped Machine Layout (GSD)** or **Operation Flow Graph (DAG)**. Inspect physical machine seats, **`Sew ~X pcs → switch` 10-minute bundle instructions**, **`↔ SQ #` walking paths**, and the **Standby / Spare Machine Pool**, then click **Apply Rebalance** to persist to Forge KVS and comment on Jira.
4. **Non-Hardcoded Custom Path (`+ Custom GSD Style` & `Operator Roster & Skill Matrix`):**
   - Click **`+ Custom GSD Style`** to build a custom garment line or paste any CSV/Excel SMV breakdown and configure standby machines.
   - Open the **Operator Roster & Skill Matrix** tab to rename operators or cycle machine-class skills (`— → 85% → 100%`) with instant Forge KVS sync.
   - Or tweak `Order Qty`, `Vessel Cutoff Date`, station `SMV`, absent operators, and machine breakdowns in Steps 1–2 and click **Run Custom Simulation**.
5. **Shift Handover, 7 Global Currencies, Printable A4 GSD Sheet & Machine QR Labels:** Switch across **7 global apparel hub currencies** (`USD`, `EUR`, `VND`, `BDT`, `INR`, `LKR`, `MXN`), click **`Print Floor Sheet`** to export a single-page industrial A4 GSD Operation Breakdown Sheet (with authentic `DES. NO` / `SPCM` / `Bight` / `Attachment(s)` folder codes, `TARGET. Pcs` matrix, clockwise U-shaped **`MACHINE LAY OUT`** + **`SUPPORT MODULE`**, Mechanic **`MACHINE DETAILS`** tally, and a zero-egress **Jira QR code**), or click **`Machine QR`** to print scannable sewing-machine breakdown QR stickers (`[BREAKDOWN] M-...`) that open Jira Create Issue in one scan. Click **Post Shift Handover to Jira PO** to post a native ADF payroll table.
6. **In-Issue Context (`jira:issuePanel`) & Automatic `Done` Recovery:** Open the Floor Disruption issue in Jira, launch **LinePulse Floor Twin** from issue app actions (with 7-currency FOB display and inline **`Print Floor Sheet`** / **`Machine QR`** access), inspect the native ADF 4-tier table + colored status lozenges, then transition the issue status to **Done** to watch LinePulse automatically clear that ticket's floor shocks and post `[LinePulse Line Recovered]`.
7. **Rovo Chat (`rovo:agent` + `rovo:mcp` + `rovo:skill`):** Open **Rovo Chat**, select the **LinePulse** agent, and prompt:
   - `"Simulate M-OL-02 down and op-09 absent on Line A"`
   - `"Will PO-2041 make its vessel cutoff?"`
   - Recordings of that second question, in Rovo Chat and from an outside MCP client (Claude Code), with the answers' numbers, are in [`docs/agent-sessions`](docs/agent-sessions/README.md).

---

## System Architecture (`100% Runs on Atlassian`)

```mermaid
flowchart LR
  subgraph Jira["Atlassian Jira & Rovo Surfaces"]
    T["Autonomous Issue Triggers<br/>created · updated"]
    IP["Inline Issue Panel<br/>LinePulse Floor Twin"]
    CC["Command Center UI<br/>U-Line · DAG · Skill Matrix"]
    RC["Rovo Agent & MCP<br/>linepulse-agent · linepulse-mcp"]
  end

  subgraph Forge["Atlassian Forge Serverless Runtime (nodejs24.x · Zero Egress)"]
    SP["Shock Parser & Loop Guard<br/>shockParser.ts · 2-min Cooldown"]
    ACT["5 Shared Rovo / MCP Actions<br/>agentActions.ts + SKILL.md"]
    SIM["Discrete-Time DAG Simulator<br/>simulator.ts (120-tick slots)"]
    BAL["4-Mode GSD Line Optimizer<br/>balancer.ts (Couple O:P)"]
    ECO["PO Risk & 7-Currency Ledger<br/>poRisk.ts · economics.ts"]
    KVS[("Forge KVS Storage<br/>@forge/kvs")]
  end

  T --> SP --> SIM
  IP --> SIM
  CC --> SIM
  RC --> ACT --> SIM
  SIM <--> BAL
  BAL --> ECO
  ECO <--> KVS
  ECO -->|"ADF Risk & Recovery Comments"| Jira
```

- **Zero External Egress:** Simulation physics, multi-skill line balancing, relative PO cutoff risk math (auto-healing stale non-custom cutoff dates across future judging windows), shift economics, and Forge KVS persistence execute 100% inside **Atlassian Forge**.
- **Autonomous Jira Triggers, Lifecycle Recovery & Loop Guard:** `src/forge/eventTriggers.ts` listens for Jira issue created and updated events (`ignoreSelf: true`; an assignment arrives as an updated event), tracks per-issue shocks separately from manual UI shocks (`issueShocksByLine` + `manualShocksByLine`), clears closed (`Done`) ticket shocks automatically, and enforces a 2-minute `(issueKey, shockSignature)` cooldown guard in `src/forge/storage.ts`.
- **Rovo Agent, Actions, MCP & Skill Integration:**
  - `manifest.yml` declares `rovo:agent` (`linepulse-agent`), `rovo:mcp` (`linepulse-mcp`), `rovo:skill` (`skills/line-balancing/SKILL.md`), `jira:issuePanel` (`linepulse-issue-panel`), `jira:globalPage`, `jira:projectPage`, and `global:fullPage`.
  - Five shared Forge `action` handlers in `src/forge/agentActions.ts` power both Rovo Chat and external MCP clients.
  - Recorded sessions are in [`docs/agent-sessions`](docs/agent-sessions/README.md): Rovo Chat (GIF, full-page screenshot and a summary of the answer) and an outside MCP client, Claude Code, calling `linepulse-get-po-status` on the judge test site (setup steps, the tool call and its full result).
  - **Jira UI Assignee Dropdown Note:** Pure Forge app accounts (`accountType: "app"`) appear in Jira's `/rest/api/3/user/assignable/search` API, while Jira's standard UI Assignee dropdown filters out app-type accounts (`rovo:agentConnector` requires an external remote HTTP A2A endpoint, which would break zero-egress *Runs on Atlassian*). LinePulse preserves full *Runs on Atlassian* compliance via Jira issue event triggers (`avi:jira:created:issue` / `avi:jira:updated:issue`, which also fires on assignment), inline `jira:issuePanel`, Rovo Chat, and MCP.

### Repository Structure
- `manifest.yml` — Forge modules, event triggers, Rovo agent/MCP/skill definitions, and minimal Jira permissions
- `src/domain/` — Pure TypeScript industrial-engineering engine (`simulator.ts`, `balancer.ts`, `capacity.ts`, `gsdPresets.ts`, `customStyle.ts`, `poRisk.ts`, `economics.ts`, `validation.ts`)
- `src/forge/` — Atlassian integration layer (`agentActions.ts`, `eventTriggers.ts`, `jiraContext.ts`, `richAdf.ts`, `storage.ts`, `shockParser.ts`, `demoSeeder.ts`)
- `skills/line-balancing/SKILL.md` — Domain skill specification for GSD apparel operations, `Couple O:P` job-sharing & balancing constraints
- `static/hello-world/src/` — React Custom UI (`App.jsx`, `ULineLayout.jsx`, `FloorSheetDialog.jsx`, `FloorCallDialog.jsx`, `qrSvg.js`, `OperatorMatrixTab.jsx`, `CustomStyleDialog.jsx`, `DagFlowGraph.jsx`, `HandoverTab.jsx`, `IssuePanelView.jsx`, `GlossaryDialog.jsx`)
- `benchmarks/` — the 428-scenario absence stress benchmark (`npm run benchmark`) and its [`RESULTS.md`](benchmarks/RESULTS.md)
- `tests/` — **273 Vitest specs across 28 suites** verifying DAG simulation, the supervisor rule-of-thumb baseline, sub-unity `Couple O:P` rescue, shared-machine time-slicing, custom 8-column GSD parsing, native Jira ADF v1 tables/lozenges, Andon department SLA attribution (`Mechanic` & `Trim Stores / Needle Room`), zero-egress ISO QR encoding, shock parsing, and Rovo actions

---

## Dataset Transparency

LinePulse ships with **three anonymized real export intimate-apparel GSD (General Sewing Data) operation breakdowns & U-shaped machine layouts** (`GSD-BRA-01` Cup Bra — `14` ops / `6.936` SMV / `16` operators / `21` workplaces; `GSD-BRIEF-01` Seamless Brief — `11` ops / `3.002` SMV / `8` coupled operators; `GSD-BODY-01` Bodysuit Bra — `16` ops / `8.691` SMV / `16` operators / `21` workplaces, labeled **`ANONYMIZED REAL GSD DATA`**) alongside a **representative Crew-neck Basic Tee preset** (`12` ops / `15` operators, labeled **`REPRESENTATIVE DATA`**) and illustrative multi-currency (`USD`, `EUR`, `VND`, `BDT`, `INR`, `LKR`, `MXN`) wage parameters. All company, factory, and buyer brand identifiers are strictly omitted, and zero external telemetry or credentials are bundled or transmitted externally.

---

## Local Development & Verification

```bash
# Install dependencies (root and Custom UI)
npm ci && npm --prefix static/hello-world ci

# Build Custom UI static bundle
npm --prefix static/hello-world run build

# Run automated test suite (273 Vitest specs; the 22 UI render specs are skipped if the Custom UI dependencies are not installed)
npm test

# Reproduce the 428-scenario stress benchmark (~30s)
npm run benchmark

# Type-check TypeScript sources
npm run typecheck

# Validate Forge manifest and Runs on Atlassian compliance
forge lint

# Deploy to Forge production (Node 24)
forge deploy -e production --non-interactive
```
