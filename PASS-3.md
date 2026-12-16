# Racecraft, mechanical feel and track evolution

## What to watch

At Monza, choose Trackside, TV and 1× speed. A car pulling out of the slipstream can show its nose, wait for the other driver to defend, then make room for a better exit. At a chicane the outside of the first turn can become the inside of the second. The driver estimates the time a tighter radius costs the defender, using the gap, closing speed, available grip and that rival’s past responses. The defender decides independently. A radio call with **S** lets your driver commit to a smaller opening for one attempt.

The car and the sound engine share the same transmission. Listen for the interruption in thrust on upshifts and the engine running up under downshifts. A loaded wheel with a flat spot produces a regular beat. Damaged suspension can scrape continuously. In the old Monaco run, a broken corner generated most of the 91,233 landing events. The revised run recorded two. Impact sounds now require an actual strike, and repeated strikes have a short cooldown.

A worn pair stays on the car during a two-tire service if the opposite side is in worse shape. Follow the tire readout and compare the two sides. Traffic also changes the grip of the road for the next car. The 3D asphalt samples the same rubber and marbles grid. Replay stores the grid at five-second intervals, so small changes can appear in steps.

## Fixed-seed comparison

Run `npm run battles` for all ten races or `npm run battles -- monza` for the three F2 races at Monza. Both versions use the same measurement script, a half-upgraded garage, ten-car fields and 100 ms samples. Values show `880dbbd` → this revision. The results describe the combined changes to driving, power delivery, tire wear, surfaces and coverage. Individual incidents can change the rest of a race.

| Series and circuit | Seeds | Passes | After lap 1 | Repasses | TV setup | Spins | Retirements |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| F2 at Monza | 9, 10, 11 | 81 → 93 | 36 → 50 | 8 → 14 | 39 → 37 | 1 → 10 | 3 → 5 |
| GT3 at Spa | 7, 8, 9 | 84 → 59 | 20 → 21 | 7 → 5 | 17 → 24 | 9 → 10 | 6 → 6 |
| GP at Spa | 202 | 12 → 22 | 5 → 0 | 1 → 1 | 7 → 2 | 5 → 4 | 4 → 4 |
| F2 at Monaco | 11 | 20 → 10 | 13 → 2 | 0 → 2 | 5 → 7 | 6 → 2 | 5 → 1 |
| KART at New Castle | 3 | 8 → 5 | 0 → 1 | 1 → 1 | 3 → 2 | 0 → 1 | 1 → 0 |
| CUP at Bristol | 5 | 41 → 29 | 22 → 21 | 7 → 4 | 10 → 14 | 3 → 9 | 5 → 3 |
| **All ten races** | | **246 → 218** | **96 → 95** | **24 → 27** | **81 → 86** | **24 → 36** | **24 → 19** |

A pass requires a pair to reverse order by a full car length on both sides. Pit visits, spins, recovery and safety car or virtual safety car periods reset the comparison. A repass reverses the previous swap within 20 seconds. TV setup counts swaps where both cars were in the director’s focus group continuously for the preceding four seconds. It measures camera selection. Scenery can still obscure the cars.

The drivers planned 89 feints. In 12 of those encounters the target covered the line. The counts alone cannot establish why a driver defended. The controlled duel in `tools/racecraft-plan-test.mjs` holds speed, rival and random draw constant and shows how a visible move changes the response. Twelve of 13 linked-corner plans occurred at Monza.

## When a battle can develop

The benchmark counts green-flag seconds after lap one with at least one active pair less than three car lengths apart. Several close pairs at once count as one second. The ten races had 1,532 → 1,604 such seconds. Total safety car and virtual safety car time rose from 411 to 899 seconds.

In GT3 at Spa, seed 7, the safety car deployed behind the leader. An earlier build spent 525 seconds under caution. Race control now measures how quickly the gap closes. After one nominal lap of observation it can call the safety car in early if the leader is unlikely to catch up before the existing four-lap time limit and the recovery crews have finished. The safety car still has to reach pit entry before the restart. The final run spent 233 seconds under caution. A change of leader resets the estimate.

## What still needs work

- Monza had more passes after the opening lap and more counterattacks. The increase in spins there and at Bristol deserves attention. Review the approach to each spin before changing aggressiveness across every series.
- In GP at Spa, the field spent 131 → 27 seconds racing close after lap one and recorded every pass on lap one. In Monaco, close running held up at 181 → 173 seconds, but caution time rose from 20 to 331 seconds. The recovery truck was still towing the damaged car late in the race.
- Two optional benchmarks fail on both revisions. At the first Ascari apex, `tools/ai-driver-test.mjs` measures against a line 7.08 m from center while the driver targets 1.87 m from center. The measured miss changed from 5.17 m to 5.16 m. In `tools/ai-overhaul-test.mjs` the slowly closing kart stays on full throttle when the test expects it to coast. Both assertions remain intact.
