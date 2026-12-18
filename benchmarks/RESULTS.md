# 428-Scenario Absence Stress Benchmark

Reproduce it yourself (no credentials needed, about 30 seconds):

```bash
npm ci
npm run benchmark
```

The script is [`stressBenchmark.test.ts`](stressBenchmark.test.ts). It prints the table below and fails if any headline number drifts.

## Method

- **Lines:** the four lines shipped in the app: `Line A` (representative Crew-neck Tee) and the three anonymized real GSD lines `GSD-BRA-01`, `GSD-BRIEF-01` and `GSD-BODY-01`.
- **Scenarios:** every single-operator absence and every two-operator absence on each line: `15 + 105`, `16 + 120`, `8 + 28` and `16 + 120`, **428 in total**. No scenario is hand-picked.
- **Compared on identical inputs** (same SMVs, skill matrix, machines and spares):
  - **Supervisor rule of thumb:** the whole-operator moves an experienced supervisor makes by hand. Fill each empty station with a skilled floater or a helper from a multi-operator station, then move helpers from the fastest station to the slowest while output improves. No `Couple O:P` splitting, no station swaps, no shared-machine time-slicing. This rule is our encoding of a typical supervisor's whole-operator moves, not a measurement of a real supervisor.
  - **LinePulse rebalance:** the 4-mode optimizer in [`src/domain/balancer.ts`](../src/domain/balancer.ts) (`MACHINE_SWAP`, `REASSIGN`, `SWAP`, `COUPLE`).
- **Measure:** finished pieces per hour from the deterministic shift simulation in [`src/domain/simulator.ts`](../src/domain/simulator.ts). Gain = (LinePulse − supervisor) / supervisor, counted only where the supervisor rule produces output.

## Results

| Line | Operators | Scenarios (1 absent + 2 absent) | LinePulse worse than supervisor | Supervisor stalls at 0 pcs/h | LinePulse stalls at 0 pcs/h | Median gain vs supervisor (where it runs) | Gain range |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Line A | 15 | 15 + 105 = 120 | 0 | 55 | 15 | +38.8% | +8.8% to +53.1% |
| GSD-BRA-01 | 16 | 16 + 120 = 136 | 0 | 23 | 0 | +55.4% | +38.3% to +103.8% |
| GSD-BRIEF-01 | 8 | 8 + 28 = 36 | 0 | 33 | 1 | +130.9% | +130.9% to +131.1% |
| GSD-BODY-01 | 16 | 16 + 120 = 136 | 0 | 35 | 0 | +48.8% | +0.7% to +208.6% |
| **Total** | | **428** | **0** | **146** | **16** | | |

## What this shows

- **Never worse:** in all 428 scenarios, the LinePulse plan simulates at least as well as the supervisor rule.
- **Where manual moves stop the line:** the supervisor rule stalls at 0 pcs/h in 146 scenarios (sub-unity lines such as `GSD-BRIEF-01`, where 8 operators run 11 operations, or a sole-skill gap that whole-operator moves cannot cover). LinePulse keeps 130 of those 146 lines running.
- **Where the supervisor rule runs:** the median LinePulse gain is +39% (`Line A`), +55% (`GSD-BRA-01`) and +49% (`GSD-BODY-01`). `GSD-BRIEF-01` has only 3 such scenarios, so its median is not quoted as a headline.

## Honest limits

- LinePulse also returns 0 pcs/h in **16** scenarios (15 on `Line A`, 1 on `GSD-BRIEF-01`). The supervisor rule stalls in every one of them too, so they are not counted as losses, but they are not wins either.
- These are simulated results on the shipped line data, not measured factory outcomes. The three GSD lines are anonymized real operation breakdowns; `Line A` and all wage figures are representative data.
- The benchmark covers absences only. Machine breakdowns are covered by the 4-tier demo scenarios in the unit tests (`npm test`).
