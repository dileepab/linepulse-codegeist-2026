# Judges start here

LinePulse is a Jira app for garment factories. When a sewing machine breaks or operators are absent, it tells the line supervisor who to move where, and whether the export order still ships on time.

Pick the path that fits your time. Each step says what you should see. Stuck on a term? In the app, click **ⓘ What does this mean?** for a plain-English glossary.

## 1 minute: the result

1. Read [What LinePulse Does](README.md#what-linepulse-does) in the README.
   - **You see:** on the demo line, `0 pcs/h` after the disruption, `59.4` with a spare machine swapped in, `89.0` with the supervisor rule and `99.0 pcs/h` with LinePulse. The export order goes from `LATE` to `ON_TRACK`.
2. Open [a screenshot of the app in Jira](docs/linepulse-live-4tier.jpg).
   - **You see:** the same `0.0 → 59.4 → 89.0 → 99.0 pcs/h` in the Line Output card.
3. Open [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md).
   - **You see:** 428 absence scenarios on 4 lines. LinePulse is worse than the supervisor rule in none of them. The supervisor rule stops the line (0 pcs/h) in 146, and LinePulse keeps 130 of those running. In the other 16, both stop.

The "supervisor rule" is our encoding of a typical supervisor's whole-operator moves, not a measurement of a real supervisor.

## 5 minutes: run it on your Jira site

You need a Jira Cloud site where you can install apps and create issues. Rovo is not needed.

1. Install LinePulse with the link under [Install on Your Jira Cloud Site](README.md#install-on-your-jira-cloud-site-public-production-link).
   - **You see:** **LinePulse** under **Apps** in the Jira sidebar.
2. Click **Apps → LinePulse**. If Jira shows **Allow access**, click it once.
   - **You see:** the LinePulse page, with Line A selected.
3. Pick a project in the Jira project drop-down, then click **Seed Jira Demo**.
   - **You see:** a banner `Connected Jira Context (<project>): Export Order <key> · Floor Disruption <key>`, and `0.0 → 59.4 → 89.0 → 99.0 pcs/h` in the Line Output card.
4. Open the Export Order issue in Jira. Its summary starts with `[PO-2041] Export Order`.
   - **You see:** a LinePulse comment with a 4-tier table, `0.0 → 59.4 → 89.0 → 99.0 pcs/h`, and the order going from `LATE` to `ON_TRACK`.
5. Back in LinePulse, scroll to **Recommended Rebalance & Couple O:P Moves** and click **Apply Rebalance**.
   - **You see:** a banner `Applied N move(s) … plan posted to <issue key>.`

## 15 minutes: the rest

Continue on the same site. **Apply Rebalance** in 5-minute step 5 saved the plan as Line A's new stations, so the line no longer needs moves. Start the demo again first.

1. In LinePulse, click **Reset**, then click it again within 5 seconds (it reads **Click again to reset**). Then click **Seed Jira Demo** again with the same project.
   - **You see:** the same banner and `0.0 → 59.4 → 89.0 → 99.0 pcs/h` as in 5-minute step 3, with new issue keys. Reset deletes the old seeded issues if your Jira permissions allow it.
2. Open the new Floor Disruption issue (its summary starts with `[BREAKDOWN] M-OL-02 Down + [ABSENT] op-09`). Click **View app actions** below the summary and choose **LinePulse Floor Twin**.
   - **You see:** Line Output `0.0 → 99.0 pcs/h` (naive swap `59.4`, supervisor rule `89.0` under it), the wait and PO cutoff cards, and a **Recommended Floor Rebalance** list of moves.
3. Rovo Chat (only on sites with Rovo): open **Rovo Chat**, pick the **LinePulse** agent and ask `Will PO-2041 make its vessel cutoff?` (one of the agent's conversation starters).
   - **You see:** an answer built from the **Check PO Vessel Cutoff & Line Status** action (`linepulse-get-po-status`): pcs/h for each tier and the PO status. The model does not compute these numbers.
   - No Rovo on your site? [`docs/agent-sessions`](docs/agent-sessions/README.md) has a recording of this question and its answer.
4. MCP: open [`manifest.yml`](manifest.yml) and find `rovo:mcp`.
   - **You see:** the app's MCP server, **LinePulse Apparel MCP** (`linepulse-mcp`), lists the same five actions as the Rovo agent. Each one runs the same handler in [`src/forge/agentActions.ts`](src/forge/agentActions.ts), so an MCP client that calls `linepulse-get-po-status` gets the same numbers as Rovo Chat for the same line state.
   - To connect an outside MCP client (Rovo is not needed): a site admin turns on the app's tools (admin.atlassian.com → **Apps** → **Sites** → your site → **Connected apps** → **LinePulse — Apparel Execution Twin** → **Details** tab, **Tools** section at the bottom → **Expose tools to MCP-compatible apps** → **Enable tools**). Then, in Claude Code, run `claude mcp add --transport http linepulse-mcp https://mcp.atlassian.com/forge/6df7ad47-95f4-4a9a-9f80-a39d8250e9c2`, run `/mcp` and sign in with your Atlassian account, and ask, for example, `Use linepulse-get-po-status to check whether PO-2041 will make its vessel cutoff.` Claude Code may ask you to allow the tool call.
   - **You see (recorded on the judge test site):** a `linepulse-get-po-status` call with `poId: PO-2041` that returned Line A's `0 → 59.375 → 89 → 99 pcs/h`. The recorded run, whose prompt named the tool, is in [`docs/agent-sessions`](docs/agent-sessions/README.md#mcp-client-claude-code-will-po-2041-make-its-vessel-cutoff).
5. In LinePulse, click the **GSD-BRA-01** preset (an anonymized real bra line), then **Test Sample Disruption**.
   - **You see:** `0.0 → 0.0 → 66.6 → 103.3 pcs/h`. Here a spare-machine swap alone leaves the line at 0.
6. Click **Clear Shocks**.
   - **You see:** the line back at its normal output, `121.5 pcs/h`.
7. Click **+ Custom GSD Style**, then **Load Sample (Polo 10 Ops)**, then **Create & Simulate Custom Style**. You can also paste your own operation list from Excel or CSV.
   - **You see:** a banner that starts `Created custom GSD line`, and a new preset button for the polo line. **Test Sample Disruption** works on it too.
8. Click **Machine QR**, then **Open Pre-Targeted Jira Ticket ↗** on any sticker (or scan its QR code with a phone).
   - **You see:** Jira's create screen, with a `[BREAKDOWN] <machine> Down (<line>)` summary already filled in.
9. Create that issue, then click **Sync Jira Issues** in LinePulse.
   - **You see:** a banner `Synced N open <project> issue(s) · N new alert(s) posted …`.
10. In Jira, move the Floor Disruption issue to **Done**.
    - **You see:** a **LinePulse Line Recovered** comment with a green `RECOVERED` status. That issue's shocks are cleared from the line.
11. Reproduce the numbers on your own machine (no credentials, about 30 seconds):

    ```bash
    git clone https://github.com/dileepab/linepulse-codegeist-2026.git
    cd linepulse-codegeist-2026
    npm ci
    npm run benchmark
    ```

    - **You see:** the 428-scenario table from `benchmarks/RESULTS.md`, and the run passes. It fails if any headline number drifts. `npm test` also recomputes every row of the README benchmark table.
12. To clean up, click **Reset**, then click it again within 5 seconds (it reads **Click again to reset**).
    - **You see:** the default lines are back and custom styles are gone. The two seeded issues are deleted if your Jira permissions allow it. Other issues stay.

Every claim, with the file or test that proves it: [`CLAIMS.md`](CLAIMS.md).
