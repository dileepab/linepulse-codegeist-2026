# Recorded agent sessions

## Rovo Chat: "Will PO-2041 make its vessel cutoff?"

![The LinePulse agent answering in Rovo Chat](rovo-chat-po-2041.gif)

- **When and where:** 2026-12-18, on the developer's own Jira Cloud site, which has Rovo. The judge test site is a free Jira site without Rovo, so the session could not be recorded there. The site ran the development build of the same code that is in production v2.33.0.
- **Agent and question:** the **LinePulse** agent (`rovo:agent`, `linepulse-agent`) and its conversation starter `Will PO-2041 make its vessel cutoff?`.
- **What the agent did:** it called one action, **Check PO Vessel Cutoff & Line Status** (`linepulse-get-po-status`), which only reads. No Jira issue and no line was changed.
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
