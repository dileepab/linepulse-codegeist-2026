# Support & Troubleshooting Guide — LinePulse (Apparel Execution Twin)

Welcome to **LinePulse — Apparel Execution Twin for Atlassian Jira & Rovo**. This page outlines support channels, response targets, and quick answers to common setup questions.

---

## 1. Support Channels & Response Targets

- **Issue Tracker & Bug Reports (Primary):** [https://github.com/dileepab/linepulse-codegeist-2026/issues](https://github.com/dileepab/linepulse-codegeist-2026/issues)
- **Documentation & Quickstart:** [https://github.com/dileepab/linepulse-codegeist-2026#readme](https://github.com/dileepab/linepulse-codegeist-2026#readme)
- **Verification & Benchmark Ledger:** [CLAIMS.md](CLAIMS.md)
- **Privacy & Security Policy:** [PRIVACY.md](PRIVACY.md)
- **Support Hours & Target Response Time:** Monday – Friday (`09:00 – 18:00 UTC+05:30`), target initial response within **1–2 business days**.

When reporting an issue, please include:
1. Your Jira Cloud product edition (e.g., Jira Standard / Premium, with or without Rovo enabled).
2. Where the issue occurred (`LinePulse Command Center`, `LinePulse Floor Twin` Issue Panel, `+ Floor Call (Andon)`, `Print Floor Sheet / Machine QR`, or `Rovo Chat / MCP`).
3. Steps to reproduce (please avoid attaching confidential garment tech packs or personal employee records).

---

## 2. Frequently Asked Questions (FAQ)

### Q1. Does LinePulse require Atlassian Rovo or Confluence?
**No.** Both Rovo and Confluence are completely optional. Every core feature—the Command Center, U-Shaped Machine Layout, 4-Tier Supervisor vs. LinePulse Optimizer, `+ Floor Call (Andon)` department dispatch, Single-Page A4 GSD Floor Sheet, Zero-Egress `Machine QR` Stickers, Rich Native Jira ADF v1 tables, Custom 8-Column GSD CSV Builder, Skill Matrix, 7-Currency Shift Handover, inline `jira:issuePanel`, and `Done` recovery—works on **any standard Jira Cloud site**. Rovo Chat and `rovo:mcp` simply add a conversational interface on sites with Rovo enabled.

### Q2. Where do I find LinePulse after installing it on Jira Cloud?
1. Open your Jira Cloud site and click **Apps → LinePulse** in the left navigation sidebar (or open any Jira project sidebar and click **LinePulse**).
2. Inside any Jira work item, click **View app actions** (the app icon below the issue summary) and select **LinePulse Floor Twin** to open the inline issue panel.

### Q3. How do I test LinePulse on a fresh Jira project in 30 seconds?
Select any existing Jira project in the top bar of LinePulse and click **`Seed Jira Demo`**. LinePulse will create a sample Export PO issue and a Floor Disruption issue and post a 4-tier native ADF rebalance table automatically.

### Q4. How do I reset all demo data or custom GSD styles?
Click **`Reset`** in the top toolbar of the LinePulse Command Center, then click it again within 5 seconds (the armed button reads **`Click again to reset`**). The second click restores the default presets, removes custom GSD styles, clears active floor shocks stored in Forge KVS, and deletes the two Jira issues that **`Seed Jira Demo`** created (the Export PO and the Floor Disruption), if your Jira permissions allow deleting issues (otherwise delete them by hand). Your other Jira issues are not touched.
