# Recorded agent sessions

## Rovo Chat: "Will PO-2041 make its vessel cutoff?"

![The LinePulse agent answering in Rovo Chat](rovo-chat-po-2041.gif)

- **When and where:** 2026-12-18, on the developer's own Jira Cloud site, which has Rovo. The judge test site is a free Jira site without Rovo, so the session could not be recorded there. The site ran the development build of the same code that is in production v2.33.0.
- **Agent and question:** the **LinePulse** agent (`rovo:agent`, `linepulse-agent`) and its conversation starter `Will PO-2041 make its vessel cutoff?`.
- **What the agent did:** its answer carries the fields of the read-only **Check PO Vessel Cutoff & Line Status** action (`linepulse-get-po-status`). On the first try (below) the Rovo panel showed it invoking that action; the recording shows only the final answer. No Jira issue and no line was changed.
- **Full page:** [the Rovo Chat panel next to the LinePulse page](rovo-chat-po-2041-in-jira.jpg).

### The answer

The agent answered for **Line A (Crew-neck Tee)**, the line that sews PO-2041, with the cutoff 2026-12-22. On that site Line A had three shocks from open Jira issues: operator op-09 absent, machines M-SN-01 and M-OL-02 down. (A freshly seeded judge site has two of them, op-09 and M-OL-02, and shows the same four rates.)

| Tier | Output (pcs/h) | Shift total (pcs) | Operator wait | PO status |
| :--- | ---: | ---: | ---: | :--- |
| Raw shock | 0 | 0 | 99.4% | LATE |
| Naive machine swap | 59.4 | 475 | 49.5% | LATE |
| Supervisor rule of thumb | 89 | 712 | 25.4% | ON_TRACK |
| LinePulse rebalance | 99 | 792 | 17.4% | ON_TRACK |

Every number in this table came from the action's result. The model wrote the sentences around them. The answer also gave:

- the slack: `-6.3` hours after the naive swap, `+5.8` hours after the LinePulse rebalance;
- the 7 moves (one absence, two machine swaps, one reassignment, two `Couple O:P` shared operators, one station swap);
- the money: `$3,564` FOB revenue per shift compared with the stalled line;
- the label `(Data Source: representative)`, because Line A uses representative data.

It ended by asking whether to apply the rebalance. We did not answer, so nothing was applied.

### What the first try showed

On the first try the agent answered about **PO-BODY-01** instead. The action took only a line ID, so it read the line the dashboard had open (GSD-BODY-01). Commit `bf2c502` added a `poId` input: the action now finds the line that sews the named PO, and refuses an unknown PO or a line that sews a different one. The recording above was made after that fix.

## MCP client (Claude Code): "Will PO-2041 make its vessel cutoff?"

- **When and where:** 2026-12-18, against the judge test site (`linepulse-judge-test`, production v2.33.0, Jira Free, no Rovo). An outside MCP client does not need Rovo.
- **Client:** Claude Code 2.1.352 (`claude-opus-5-5`), connected to the app's MCP server, **LinePulse Apparel MCP** (`rovo:mcp`, `linepulse-mcp`).
- **Read-only:** the run allowed only ToolSearch and `linepulse-get-po-status`, so the client could not run the two tools that write (`linepulse-apply-rebalance`, `linepulse-post-issue-plan`). Nothing on the site changed.

### Setup

1. A site admin turned on the app's tools: [admin.atlassian.com](https://admin.atlassian.com) → **Apps** → **Sites** → the site → **Connected apps** → **LinePulse — Apparel Execution Twin** → **Details** tab, **Tools** section at the bottom → **Expose tools to MCP-compatible apps** → **Enable tools**.
2. Add the server to Claude Code:

   ```bash
   claude mcp add --transport http linepulse-mcp https://mcp.atlassian.com/forge/6df7ad47-95f4-4a9a-9f80-a39d8250e9c2
   ```

3. In Claude Code, run `/mcp`, pick `linepulse-mcp` and sign in with the Atlassian account of that site. `claude mcp list` then shows `linepulse-mcp … ✔ Connected`.

### The tools the client saw

```text
mcp__linepulse-mcp__linepulse-apply-rebalance: Commit the optimal multi-skill rebalance moves to Forge storage and comment on the linked Export PO issue.
mcp__linepulse-mcp__linepulse-get-handover-brief: Produce a shift handover station roster and fair operator bonus breakdown in global apparel currencies (USD, EUR, VND, BDT, INR, LKR, MXN).
mcp__linepulse-mcp__linepulse-get-po-status: Inspect current output, bottleneck operation, operator wait %, and export PO vessel-cutoff risk before and after rebalance.
mcp__linepulse-mcp__linepulse-post-issue-plan: Analyze a Jira disruption work item and post a deterministic simulation and rebalance plan onto that issue and linked PO.
mcp__linepulse-mcp__linepulse-simulate-shock: Run deterministic discrete-time DAG simulation for machine breakdowns, absent operators, rework spikes, or a Jira issue key.
```

### The run

```bash
claude -p "Skip the workspace start-of-task steps. Question: Will PO-2041 make its vessel cutoff? Load the linepulse-mcp tools with one ToolSearch, then call mcp__linepulse-mcp__linepulse-get-po-status once with poId PO-2041. Answer briefly: the line, the PO status before and after, and a small table of the four tiers (raw, naive swap, supervisor rule, LinePulse rebalance) with pcs/h, wait % and PO status, using only numbers from the tool result. Call no other tool." --allowedTools "ToolSearch,mcp__linepulse-mcp__linepulse-get-po-status" --output-format stream-json --verbose
```

The first sentence of the prompt only told the client to skip the author's own workspace rules; it has nothing to do with LinePulse. The client loaded the tool with one ToolSearch and made one LinePulse call:

```json
{
  "tool": "mcp__linepulse-mcp__linepulse-get-po-status",
  "input": {
    "poId": "PO-2041"
  }
}
```

<details>
<summary>The tool's full result, as returned</summary>

```json
{
  "dataSource": "representative",
  "lineId": "line-a",
  "lineName": "Line A — Crew-neck Tee",
  "poId": "PO-2041",
  "cutoffDate": "2026-12-22",
  "remainingPieces": 1800,
  "activeShocks": [
    {
      "machineId": "M-OL-02",
      "type": "MACHINE_DOWN"
    },
    {
      "operatorId": "op-09",
      "type": "ABSENT"
    }
  ],
  "baseline": {
    "outputPerHour": 0,
    "shiftTotalPieces": 0,
    "operatorWaitPct": 99.35496794871796,
    "lineEfficiencyPct": 0,
    "bottleneckOperationId": "neck-rib-attach",
    "poRiskStatus": "LATE",
    "slackHours": null
  },
  "naiveMachineSwapFix": {
    "outputPerHour": 59.375,
    "shiftTotalPieces": 475,
    "operatorWaitPct": 49.530505952380956,
    "lineEfficiencyPct": 39.22991071428571,
    "bottleneckOperationId": "side-seam",
    "poRiskStatus": "LATE",
    "slackHours": -6.315789473684209
  },
  "gainVsNaiveFix": {
    "extraOutputPerHour": 39.625,
    "gainPct": 66.73684210526316,
    "waitPctDrop": 32.17832341269842,
    "extraShiftPieces": 317,
    "extraFobRevenueUsd": 1426.5
  },
  "supervisorRuleOfThumbFix": {
    "description": "Whole-operator moves a floor supervisor would make by hand (fill vacant stations, move helpers to the slowest station); no Couple O:P splitting.",
    "outputPerHour": 89,
    "shiftTotalPieces": 712,
    "operatorWaitPct": 25.402281746031747,
    "bottleneckOperationId": "trim-fold",
    "poRiskStatus": "ON_TRACK"
  },
  "gainVsSupervisorRule": {
    "extraOutputPerHour": 10,
    "gainPct": 11.235955056179774,
    "waitPctDrop": 8.050099206349206,
    "extraShiftPieces": 80
  },
  "withRecommendedRebalance": {
    "outputPerHour": 99,
    "shiftTotalPieces": 792,
    "operatorWaitPct": 17.35218253968254,
    "lineEfficiencyPct": 65.41071428571428,
    "bottleneckOperationId": "sleeve-hem",
    "poRiskStatus": "ON_TRACK",
    "slackHours": 5.818181818181817,
    "extraShiftPieces": 792,
    "extraFobRevenueUsd": 3564,
    "recommendedMoveCount": 6,
    "recommendedMoves": [
      "Janani (Op-09) is absent; unassigned from Side seam close and freed M-OL-05.",
      "M-OL-02 is down for the full shift; moved Hansani (Op-04) with Attach neck rib to available OVERLOCK machine M-OL-05.",
      "Side seam close is the bottleneck (60.0 pcs/h); Tashmila (Op-15) has OVERLOCK skill 75% and machine M-OL-07 is free.",
      "Couple O:P — Kavindi (Op-01) shares shift (60% Neck rib tack (circle) + 40% Thread trim, fold & pack on M-MAN-02, MANUAL 70%) to clear 90.0 pcs/h bottleneck.",
      "Couple O:P — Bihani (Op-08) shares shift (65% Attach sleeves + 35% Back neck tape & topstitch on M-FL-04, FLATLOCK 65%) to clear 92.7 pcs/h bottleneck.",
      "Swap stations — Devindi (Op-05) (FLATLOCK 85%) moves to bottleneck Hem sleeves (pair) (M-FL-02) while Kasuni (Op-06) (FLATLOCK 80%) covers Back neck tape & topstitch (M-FL-01)."
    ]
  },
  "linkedJiraIssues": {
    "poIssueKey": "GP-17",
    "shockIssueKey": "GP-18"
  }
}
```

</details>

### The client's answer (verbatim)

> **Yes, if the LinePulse rebalance is applied.** PO-2041 is sewn on **Line A — Crew-neck Tee** (`line-a`). It has 1,800 pieces left, and its vessel cutoff is 2026-12-22.
>
> - **Before:** **LATE**. Machine M-OL-02 is down and operator op-09 is absent, so the line produces 0 pcs/h. The bottleneck is `neck-rib-attach`.
> - **After the LinePulse rebalance:** **ON_TRACK**, with +5.82 h of slack. The rebalance is 6 moves, and the new bottleneck is `sleeve-hem`.
>
> | Tier | pcs/h | Wait % | PO status |
> |---|---|---|---|
> | Raw (no fix) | 0 | 99.35 | LATE |
> | Naive machine swap | 59.375 | 49.53 | LATE (slack −6.32 h) |
> | Supervisor rule of thumb | 89 | 25.40 | ON_TRACK |
> | LinePulse rebalance | 99 | 17.35 | ON_TRACK (slack +5.82 h) |
>
> The supervisor's whole-operator moves are also enough to make the cutoff. LinePulse adds 10 pcs/h and 80 pieces per shift over that.
>
> The tool marked this result `"dataSource": "representative"`, so it is sample data, not live floor data. The linked Jira issues are GP-17 for the PO and GP-18 for the shock.

The four rates match the Rovo Chat session above and the comment that Seed Jira Demo posted on GP-17 (`0.0 → 59.4 → 89.0 → 99.0 pcs/h`). The Rovo answer listed 7 moves, not 6, because its line had a third shock (M-SN-01 down). Both answers came from the same action code: the development build on the developer's site, and production v2.33.0 here.
