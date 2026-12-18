---
name: line-balancing
description: Analyze garment sewing line bottlenecks, simulate machine breakdowns or operator absences deterministically, check PO vessel cutoffs, and apply multi-skill rebalances via LinePulse Forge actions.
compatibility: Runs 100% on Atlassian Forge (zero external egress) via Rovo Agent and Rovo MCP tools.
allowed-tools: linepulse-get-po-status linepulse-simulate-shock linepulse-get-handover-brief linepulse-apply-rebalance linepulse-post-issue-plan
---

# Apparel Sewing Line Balancing & PO Cutoff Protection

Use this workflow whenever a line supervisor, industrial engineer (IE), Jira breakdown ticket, or external MCP client asks about sewing line output, bottleneck starved stations, machine breakdowns, operator absences, quality rework spikes, export PO vessel cutoffs, or operator shift handover bonuses.

## Tool Invocation Discipline

Always ground numbers in deterministic outputs from these five tools rather than estimating throughput manually:

1. Use `linepulse-get-po-status` to inspect current baseline vs. balanced output (`pcs/h`), operator wait time (`%`), active bottleneck operation, and export PO vessel-cutoff status (`ON_TRACK`, `AT_RISK`, or `LATE`) with optional what-if cutoff dates. When the user names a PO (`PO-2041`, etc.), pass it as `poId` so the answer is about the line that sews it.
2. Use `linepulse-simulate-shock` to evaluate machine breakdowns (`M-OL-02`, etc.), absent operators (`op-09`, etc.), inline rework spikes, order quantity changes, or a Jira work item key (`issueKey`) on the operation DAG without mutating persisted state.
3. Use `linepulse-get-handover-brief` to generate an auditable Shift Handover & Fair Operator Bonus sheet in `USD` or `LKR` listing updated operator-to-station and machine assignments.
4. Use `linepulse-apply-rebalance` when the supervisor confirms applying the recommended multi-skill moves (`REMOVE_ABSENT`, `MACHINE_SWAP`, `REASSIGN`, `COUPLE`) across any line (`line-gsd-bra`, `line-gsd-brief`, `line-gsd-body`, or `line-a`) to save the updated line state in Forge KVS and comment on the linked Export PO issue.
5. Use `linepulse-post-issue-plan` when asked to triage or analyze a Jira breakdown/absence work item so the bottleneck impact and step-by-step rebalance plan are recorded back onto both the trigger issue and the linked Export PO issue.

## Response Rules

- Present **Raw -> Naive Swap -> Supervisor Rule of Thumb -> LinePulse Rebalance** throughput (`pcs/h`), shift total (`pcs`), operator wait time (`%`), line efficiency (`%`), and PO vessel cutoff slack (`hours`). The supervisor rule is the realistic manual baseline (whole-operator moves only: fill empty stations, move a helper to the slowest station); always quote the LinePulse gain against it, not only against the naive swap.
- Always preserve the dataset transparency tag (`real` anonymized GSD data or `representative`) returned by the simulation engine.
- Never invent operator names, machine IDs, or financial savings outside the exact values returned by the tools.
