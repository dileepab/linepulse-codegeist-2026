# Privacy & Data Security Policy — LinePulse (Apparel Execution Twin)

**Effective Date:** December 8, 2026  
**Last Updated:** December 18, 2026  
**Application:** LinePulse — Apparel Execution Twin for Atlassian Jira & Rovo  
**Hosting & Data Residency Model:** `100% Runs on Atlassian` (Atlassian Forge Hosted Runtime & Storage — Zero External Egress)

---

## 1. Overview & Zero-Egress Architecture

**LinePulse — Apparel Execution Twin** ("LinePulse") is built exclusively on the **Atlassian Forge** serverless platform (`nodejs24.x`) and qualifies for **`Runs on Atlassian`** zero-egress compliance:

- **Zero External Network Egress:** LinePulse declares **no** external domains, remote backends, or third-party webhooks in its `manifest.yml`. No customer data ever leaves Atlassian's Cloud infrastructure.
- **Zero Third-Party Sub-Processors or Analytics:** LinePulse does not embed Google Analytics, external telemetry beacons, third-party QR APIs, or external LLM endpoints. Even QR codes for floor balancing sheets and machine breakdown labels are generated locally in-memory as pure ISO/IEC 18004 SVG paths.
- **Tenant-Isolated Storage:** All application configuration and line-balancing state are stored exclusively inside Atlassian-managed **Forge Key-Value Storage (`@forge/kvs`)**, isolated per customer Atlassian Cloud installation.

---

## 2. Data Accessed & Forge Permissions (`manifest.yml`)

LinePulse requests only three minimal Jira-scoped permissions:

| Forge Scope | Purpose & Data Accessed | Stored Outside Atlassian? |
| :--- | :--- | :---: |
| `read:jira-work` | Reads Jira project keys/names and work item fields (`summary`, `description`, `status`, `labels`) within user-selected projects to parse shop-floor disruption tags (`[BREAKDOWN]`, `[SUPPLY]`, `[ABSENT]`, `[REWORK]`) and Purchase Order (`[PO]`) cutoff metadata. | **No** |
| `write:jira-work` | Creates user-requested demo issues (`Seed Jira Demo`), shop-floor Andon dispatch tickets (`+ Floor Call (Andon)`), and posts deterministic simulation/rebalance comments in Atlassian Document Format (ADF v1) onto linked disruption and PO issues. On `Reset`, or when `Seed Jira Demo` seeds again, deletes the two demo issues it created before, if the user's Jira permissions allow deleting issues. | **No** |
| `storage:app` | Persists sewing-line configurations, custom GSD operation breakdowns, operator skill-matrix proficiency percentages, currency display preferences, active floor shocks, and webhook deduplication hashes in `@forge/kvs`. | **No** |

---

## 3. Personal Data Handling

- **No Atlassian Account PII Stored:** LinePulse does **not** harvest, store, or export Jira users' email addresses, Atlassian Account IDs, IP addresses, or profile photos.
- **Configurable Workstation & Operator Labels:** Built-in presets use illustrative role/first-name labels (e.g., `Op-01` .. `Op-15`). Customers importing custom rosters are advised to use pseudonymous workstation or operator badges (e.g., `OP-101`, `SEAT-04`) rather than sensitive HR records.
- **Conversational AI (`rovo:agent` & `rovo:mcp`):** When invoked on Rovo-enabled sites, natural-language prompts are processed strictly within Atlassian Rovo's native platform governance and invoke LinePulse's deterministic Forge actions inside the customer's tenant.

---

## 4. Data Retention, Reset & Deletion

- **In-App Reset:** The first click on **`Reset`** in the LinePulse Command Center only arms it (the button reads **`Click again to reset`** for 5 seconds). A second click overwrites stored line state, custom styles, and active shocks in `@forge/kvs` with clean factory defaults and deletes the two Jira issues created by `Seed Jira Demo` (the Export PO and the Floor Disruption) as the signed-in user, if that user's Jira permissions allow deleting issues (otherwise they stay and can be deleted by hand).
- **Uninstallation:** Uninstalling LinePulse from an Atlassian Cloud site revokes all app permissions immediately; stored `@forge/kvs` app data is lifecycle-managed and purged according to [Atlassian Forge Data Residency & Storage Policies](https://developer.atlassian.com/platform/forge/Hosted-storage/).
- **Data Subject & Deletion Requests:** Site administrators may reset app storage directly in the UI at any time or open a request via our support portal below.

---

## 5. Security Controls

- Runs inside Atlassian Forge's isolated V8/Node.js sandbox with strict Content Security Policy (CSP) enforcement.
- Uses Forge's native `api.asApp()` and `api.asUser()` short-lived OAuth 2.0 context tokens—no static API keys or credentials are stored.
- Webhook event handlers (`avi:jira:created:issue`, `avi:jira:updated:issue`) enforce `ignoreSelf: true`, FNV-1a alert-hash deduplication, and cooldown guards.

---

## 6. Contact & Updates

For privacy or security inquiries, please open an issue on our public support tracker:  
**Support & Privacy Inquiries:** [https://github.com/dileepab/linepulse-codegeist-2026/issues](https://github.com/dileepab/linepulse-codegeist-2026/issues)
