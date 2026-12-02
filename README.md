# Codegeist 2026 — Garment Factory Process Automation (Atlassian Forge)

- **Contest URL:** https://codegeist2026.devpost.com/
- **Deadline:** Dec 22, 2026 @ 12:00pm PST (Dec 23, 2026 @ 1:30am IST / Sri Lanka)
- **Sri Lanka Eligibility:** Eligible (not on the excluded countries list).

## Critical Mandatory Requirement

Codegeist 2026 is **Atlassian's Forge hackathon**. To be eligible, the app **MUST be built on Atlassian's Forge platform** and integrate with at least one Atlassian product or capability:
- **Jira**, **Confluence**, **Jira Service Management**, **Bitbucket**, **Teamwork Graph**, or **Rovo**.

> Note on "300 Participant Prizes": The 300-winner Participation Prize is an **Atlassian Developer Swag Pack** (first-come, first-served), not cash. Cash prizes are:
> - **Category Prizes (3 categories):** 1st **$15,000** | 2nd **$8,000** | 3rd **$5,000**
> - **Bonus Cash Prizes ($1,500 × 6 winners each):** Best Rovo/Assignable Agents, Best Atlassian MCP app, Best Teamwork Graph app, Best Marketplace published app.

## Recommended Category & Architecture Fit

- **Primary Category:** **Apps for Specialized Industries** *(explicitly lists manufacturing)*
- **Bonus Tracks to Target (Note: a submission can win at most 1 Grand Prize + 1 Bonus Prize):**
  - **Primary Bonus — Best Agents (Rovo / Assignable Agents)** — `$1,500` (`rovo:agent` + `action`, assignable to Jira work items)
  - **Secondary Bonus — Best app with Atlassian MCP** — `$1,500` (`rovo:mcp` + open-source `SKILL.md`)
- **Dual-Use Strategy (Codegeist + Your Garment Factory):**
  - Model each garment order / cutting batch / sewing line stage / QC inspection as **Jira work items** + tech packs / SOPs in **Confluence**.
  - Build a **Forge Custom UI** production-floor dashboard (cutting → sewing → finishing line balance, operator waiting-time bottleneck detection, defect alerts).
  - Add a **Rovo Agent + MCP tools** running 100% on Atlassian Forge (no external servers) that automatically detects line bottlenecks, suggests operator reassignments to eliminate waiting time, and posts action plans — reusable for your garment business afterward.

See [WINNING_PLAN.md](./WINNING_PLAN.md) (v3.0).

## Required Submission Deliverables

1. Forge app installation link for judges
2. Public YouTube demo video (< 5 minutes)
3. Category + Bonus prize declarations & Forge technical explanation
