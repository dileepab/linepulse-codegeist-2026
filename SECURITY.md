# Security Policy — LinePulse (Apparel Execution Twin)

## Architecture & Zero-Egress Security Model

**LinePulse — Apparel Execution Twin** runs **100% natively on Atlassian Forge (`nodejs24.x`)** and qualifies for **Runs on Atlassian**:

- **Zero External Egress:** LinePulse declares no external `fetch`, `connect`, or remote backend endpoints in `manifest.yml`. No customer or end-user data ever leaves Atlassian Cloud infrastructure.
- **Caller-Authorized Jira APIs (`asUser()`):** All interactive Custom UI resolver and action requests execute via `asUser().requestJira(...)`, enforcing the authenticated user's native Jira project and issue permissions. Background product event triggers (`avi:jira:*`) operate strictly within the installed Jira site using minimal scopes (`read:jira-work`, `write:jira-work`, `storage:app`).
- **Atlassian-Managed Encryption & Residency:** All plant configurations, anonymized or custom GSD operation breakdowns, operator skill matrices, and audit hashes are stored exclusively in Atlassian Forge Storage (`@forge/kvs`), encrypted in transit (TLS 1.2+) and at rest by Atlassian Cloud.
- **No Shared Secrets or PATs:** LinePulse never collects, stores, or logs Personal Access Tokens (PATs), passwords, API keys, or external credentials.
- **Automated Static Security Verification:** Every release is scanned with `forge lint`, `npm audit`, TypeScript strict mode, and Atlassian's **Forge Security Requirements Tester (`FSRT`)** prior to deployment.

---

## Reporting a Vulnerability

If you discover a potential security issue or vulnerability in LinePulse:

1. **Email (Primary Security Contact):** `bmdbalasuriya@gmail.com` (Subject: `[SECURITY] LinePulse Forge App`)
2. **GitHub Security Advisories:** [Report a vulnerability privately on GitHub](https://github.com/dileepab/linepulse-codegeist-2026/security/advisories/new)

### Response & Patching SLA

We follow the [Atlassian Marketplace Security Bug Fix Policy](https://developer.atlassian.com/platform/marketplace/security-bugfix-policy/):

- **Acknowledgement:** Within **24–48 hours** of report receipt.
- **Critical (`P1`) Vulnerabilities:** Patched and deployed within **7 days** (target `< 48 hours`).
- **High/Severe (`P2`) Vulnerabilities:** Patched and deployed within **14–28 days**.
- **Customer & Atlassian Notification:** Coordinated disclosure and incident reporting via the Atlassian Marketplace Partner Portal in accordance with Atlassian's Security Incident Management Guidelines.
