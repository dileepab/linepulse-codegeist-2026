# LinePulse — Apparel Execution Twin for Atlassian Jira & Rovo

**Codegeist 2026** submission built on **Atlassian Forge** (**100% Runs on Atlassian**).

- **Primary Category:** Apps for Specialized Industries (Apparel & Garment Manufacturing)
- **Bonus Targets:** Best Agents (`rovo:agent`) + Best MCP (`rovo:mcp`)

LinePulse turns reactive garment factory floor disruptions (machine breakdowns, operator absences, bottlenecks) logged in Jira into a **deterministic discrete-event Sewing Line Digital Twin**, helping industrial engineers and line supervisors rebalance stations in seconds, track export Purchase Order (PO) vessel cutoff risk, and share fair shift handover pay & bonus ledgers in **USD** and **LKR**.

---

## Install on Your Jira Cloud Site (Public Production Link)

Judges can install the deployed `production` version (`Runs on Atlassian` eligible, zero external egress, Jira-only permissions) onto any Jira Cloud site using this public installation link:

[Install LinePulse on Jira Cloud](https://developer.atlassian.com/console/install/6df7ad47-95f4-4a9a-9f80-a39d8250e9c2?signature=AYABeNX2%2FZB%2FTuwzB9S4IVrOJswAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBxLjCBWGB2ykUWizNSNTieQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDPqh17N8pVVKuIWQfwIBEIA7cxEUxBx5vlozOONrNysc4rPyxs%2BL9YMOfyg5TZQQnYjy6JiEL9%2BNGkToXwThanochqyS6PRmqfvTVzsAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHQDnGKU8pfwDude%2FNo8a1%2FAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMf5TAfSPU4gVIuTc8AgEQgDt8O3XdpMXJIGLn%2BN5xnGx3Ba1ZjbBhX4cRj5XGFZOU2IlJ%2BCR24Nyjmf2vE9y0YSk%2B4n4g06UhzygILwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUDEf%2B6ckd0sO%2F87TB9Xv84AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzr4Zb0Jp0d7gdQHZUCARCAO5T6mZk0WhzIum06heY8CvFuALBREC1Olra9GmwyS2wKnDQinmTKKnI13zP6STLYZ%2BD%2FjBTi4LzDJgLqAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFYXm3PiNwu2kFUoruBjJu3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJZI0WdmSIOCaDQTmuzmkdq64fipJn8EaawwSsngXbHbiDI8hWuoH%2FSPzckEweXNqOegGmd6DCGB2hNUjHdODHNxJo%3D&product=jira)

> **Scopes requested:** `read:jira-work`, `write:jira-work`, `storage:app` (Confluence scopes are intentionally omitted so Jira-only sites install without blocked consent).

---

## 60-Second Judge Test Path

1. **Open LinePulse in Jira:** From the left Jira sidebar under **Apps** (or from a Jira project sidebar), click **LinePulse**. Any garment/GSD term (such as `Mo`, `W/P`, `SMV`, or `Couple O:P`) has an inline **`ⓘ`** tooltip, and clicking **`ⓘ What does this mean?`** in the header opens a plain-English glossary.
2. **Switch Between Real Anonymized GSD Lines & Demo Line:** Use the **Quick Style Presets** bar at the top to explore three **anonymized real Sri Lankan export intimate-apparel GSD operation breakdowns** (`GSD-BRA-01` Classic Cup Bra — `14` Ops / `16` Mo / `21` W/P; `GSD-BRIEF-01` Seamless Brief — **`8` Operators running `11` Operations via `Couple O:P` job-sharing**; `GSD-BODY-01` Bodysuit Bra — `16` Ops / `16` Mo / `21` W/P) alongside `Line A — Crew-neck Tee`, or click **Seed Jira Demo** on any selected project (`GP — Garment Production`) to create live Export PO + Floor Disruption Jira tickets with a rolling 3-working-day vessel cutoff.
3. **Compare Raw Shock vs. Naive Swap vs. LinePulse (`Couple O:P` + U-Shaped Floor Layout):** View KPI recovery (**Line Output `0.0 → 59.4 → 93.9 pcs/h` (`+58% vs naive machine swap`)** on `Line A`, or click **Test Sample Disruption** on `GSD-BRIEF-01` Brief to watch `Couple O:P` rescue a line even when attendance drops below operation count!). Inspect the **GSD Balancing Details & `TARGET. Pcs` (`120% / 100% / 80% / 70%`)** cards, toggle **U-Shaped Machine Layout (GSD)** vs. **Operation Flow Graph (DAG)**, and switch **Baseline** / **Naive Swap** / **Rebalanced** to inspect physical machine seats and **`↔ SQ #` coupled operator walking paths**. Click **Apply Rebalance** to persist the layout to Forge KVS and comment on Jira.
4. **Judge Custom Path (`STEP 1 & STEP 2` — No Restart Needed):** Edit `Order Qty`, `Vessel Cutoff Date`, or any station's `SMV (min)` value, toggle custom **Absent Operators** (even fewer operators than operations!) or **Machine Breakdowns**, and click **Run Custom Simulation** (or **Reset** anytime).
5. **Shift Handover & Fair Bonus Sheet:** Open the **Shift Handover & Fair Bonus Sheet** tab to inspect per-operator `BASE PAY`, `ATTENDANCE BONUS`, and `TEAM INCENTIVE` in **USD** and **LKR**, then click **Post Shift Handover to Jira PO** to publish the formatted handover sheet onto the active Jira PO issue.
6. **In-Issue Context (`jira:issuePanel`) & Done Lifecycle Recovery:** Open the floor disruption issue, click the **View app actions** icon (`LinePulse Floor Twin`) to launch **LinePulse Issue Twin** inline inside Jira, and test **Analyze & Post Plan**, **Apply Rebalance**, or **Post Handover Sheet**. Transition the disruption issue's status to **Done** to watch LinePulse automatically clear that ticket's floor shocks and post a `[LinePulse Line Recovered]` comment onto both Jira issues.
7. **Rovo Chat (`rovo:agent` + `rovo:mcp` + `rovo:skill`):** Open **Rovo Chat**, select the **LinePulse** agent, and prompt:
   - `"Simulate M-OL-02 down and op-09 absent on Line A"`
   - `"Will PO-2041 make Friday's vessel cutoff?"`

---

## Architecture & Runs on Atlassian Compliance

- **Zero External Egress:** Simulation physics, multi-skill line balancing vs. naive machine-swap benchmarking, relative PO cutoff risk calculations (auto-healing stale non-custom cutoff dates across future judging windows), shift economics, and Forge KVS storage run entirely inside **Atlassian Forge** (`100% Runs on Atlassian`).
- **Autonomous Jira Triggers, Lifecycle Recovery + Loop Guard:** `src/forge/eventTriggers.ts` listens for Jira issue created, updated, and assigned events (`ignoreSelf: true`), tracks per-issue shocks separately from manual UI shocks (`issueShocksByLine` + `manualShocksByLine`), clears closed (`Done`) ticket shocks automatically, and enforces a 2-minute `(issueKey, shockSignature)` cooldown guard in `src/forge/storage.ts` (`COMMENT_COOLDOWN_MS = 120000`) to avoid duplicate bot comments.
- **Rovo Agent, Actions, MCP & Skill Integration:**
  - `manifest.yml` declares `rovo:agent` (`linepulse-agent`: `LinePulse`), `rovo:mcp` (`linepulse-mcp`: `LinePulse Apparel MCP`), `rovo:skill` (`skills/line-balancing/SKILL.md`), `jira:issuePanel` (`linepulse-issue-panel`), `jira:globalPage`, `jira:projectPage`, and `global:fullPage`.
  - Five shared Forge `action` handlers in `src/forge/agentActions.ts` back both Rovo Chat agent invocations and MCP clients.
  - **Jira UI Assignee Dropdown Note:** Pure Forge app accounts (`accountType: "app"`) appear in Jira's `/rest/api/3/user/assignable/search` API, while Jira's standard UI Assignee dropdown filters out app-type accounts (`rovo:agentConnector` requires an external remote HTTP A2A endpoint, which would violate zero-egress *Runs on Atlassian*). Accordingly, LinePulse supports floor issue automation via Jira issue event triggers (`avi:jira:assigned:issue` / created / updated), inline `jira:issuePanel` (`LinePulse Floor Twin`), Rovo Chat (`LinePulse` agent), and MCP (`LinePulse Apparel MCP`).
- **Key Source Files:**
  - `manifest.yml` — Forge modules, event triggers, Rovo agent/MCP/skill definitions, and permissions
  - `src/index.ts` — Custom UI resolver handlers (`getDashboard`, custom simulation, rebalance commit, Jira sync/seed, issue panel & shift handover resolvers)
  - `src/forge/agentActions.ts` — Shared Rovo Action & MCP tool handlers and Jira comment formatters
  - `src/forge/eventTriggers.ts` — Autonomous Jira event ingestion and simulation comment triggers
  - `src/forge/jiraContext.ts` — Jira REST helpers (`getJiraIssue` fallback + ADF comment builders)
  - `src/forge/storage.ts` — `@forge/kvs` state persistence & 2-minute cooldown tracking
  - `src/forge/demoSeeder.ts` — Idempotent `GP-1` / `GP-2` (and multi-project) Jira demo seeder
  - `src/domain/gsdPresets.ts` — Anonymized real Sri Lankan GSD intimate-apparel operation breakdowns, machine pools & `Couple O:P` layouts
  - `skills/line-balancing/SKILL.md` — Domain skill guidance for GSD apparel operations, `Couple O:P` job-sharing & balancing constraints
  - `static/hello-world/src/` — React Custom UI (`App.jsx`, `ULineLayout.jsx`, `DagFlowGraph.jsx`, `HandoverTab.jsx`, `IssuePanelView.jsx`)
  - `assets/linepulse-icon.svg` — Bundled SVG icon asset for Jira Issue Panel

---

## Dataset Transparency

LinePulse ships with **three anonymized real Sri Lankan export intimate-apparel GSD (General Sewing Data) operation breakdowns & U-shaped machine layouts** (`GSD-BRA-01` Cup Bra — `14` ops / `6.936` SMV / `16` operators / `21` workplaces; `GSD-BRIEF-01` Seamless Brief — `11` ops / `3.002` SMV / `8` coupled operators; `GSD-BODY-01` Bodysuit Bra — `16` ops / `8.691` SMV / `16` operators / `21` workplaces, labeled **`ANONYMIZED REAL GSD DATA`**) alongside a **representative Crew-neck Basic Tee preset** (`12` ops / `15` operators, labeled **`REPRESENTATIVE DATA`**) and illustrative USD/LKR wage parameters. All company, factory, and buyer brand identifiers are strictly omitted, and zero external telemetry or credentials are bundled or transmitted externally.

---

## Local Development & Verification

```bash
# Build Custom UI static bundle
npm --prefix static/hello-world run build

# Run automated test suite (Vitest)
npm test

# Type-check TypeScript sources
npm run typecheck

# Validate Forge manifest and Runs on Atlassian compliance
forge lint

# Deploy (using Node 24)
forge deploy --approve MAJOR_VERSION_RULE --non-interactive
```
