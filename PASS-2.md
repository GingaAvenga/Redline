# Racecraft and broadcast polish

## What changed

At Spa a line of GT3 cars followed the same edge of the straight while the last pair ran alongside. The AI could decide to pull out and immediately abandon the move because the two decisions used different closing speeds. A driver with a sustained tow can now commit at a smaller positive closing speed, especially in push mode or with fresher tires. The extra allowance ends under braking, in traffic without a gap, on short ovals and in conserve mode. The existing clearance, turn-in and caution checks still apply. No engine or grip bonus was added.

The corner scan had a minimum score of 0.20, but resetting a defensive move against a persistent pursuer required 0.15. Drivers can now defend again after completing the move and clearing the corner. Short ovals lost passes in an early tow experiment. Repeated defense on narrow street circuits also increased Monaco's time under caution from 420 to 634 seconds. The final version keeps one defensive move per pursuit on street circuits.

Bristol spins already left visible tire trails. The original sparks were scaled down twice, and replay skipped the event stream that triggered effects and sounds. Sparks now stretch with ejection speed, spins throw a brief fan of smoke or dirt, and incident playback uses recorded wheel, debris and spill state. Seeking clears stale trails and re-arms upcoming events. The simulation still resolves contact with the existing impulse solver.

The grandstands at Monza and Spa looked sparse and static. Spectators now move in sections within one instanced draw. Trackside flags ripple and turn yellow during safety car and virtual safety car periods. The crowd mix swells near side-by-side racing and spins. Flags use two draws across the circuit, with at most 90 poles. Spectators are capped at 8,000 and impact effects use the existing particle pools.

## Fixed-seed comparison

Run `node tools/race-health.mjs`. The same harness and measurement script ran against the simulation from `96ae4f8` and the revised simulation. Each row is one ten-car race. Values show before → after. The golden fingerprint changed from `147682cdb3d9a1f8` to `b1dd6420cba8686a`.

| Series and circuit | Seed | Median lap (s) | Passes | Spins | Major hits | Finishers | SC/VSC (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cup, Bristol | 5 | 19.78 → 19.81 | 21 → 27 | 11 → 8 | 1 → 0 | 8 → 8 | 109 → 109 |
| F2, Monaco | 11 | 103.89 → 103.89 | 17 → 17 | 8 → 8 | 4 → 4 | 7 → 7 | 420 → 420 |
| GT3, Spa | 7 | 164.17 → 163.62 | 47 → 39 | 2 → 4 | 2 → 0 | 8 → 9 | 0 → 33 |
| Kart, New Castle | 3 | 88.61 → 88.61 | 8 → 8 | 0 → 0 | 1 → 1 | 9 → 9 | 0 → 0 |
| F2, Monza | 9 | 104.20 → 103.85 | 32 → 30 | 0 → 0 | 0 → 0 | 10 → 10 | 0 → 0 |

Median laps include cautions. Passes count a pair reversing order by a full car length in both directions, sampled about every 0.3 seconds. Pit, spin, recovery and SC/VSC intervals clear the comparison. Major hits count contact severity or wall impulse above 0.35. Spins and hits can belong to the same incident. All five races reached the flag. Spa traded fewer passes and more spins for fewer major hits and one more finisher. A broader seed sweep is needed before drawing series-wide conclusions.

## Viewing checks and follow-up

Chrome checks covered Bristol at 1× and 10×, Monza at 5× and 10× with auto-slow disabled, Monza incident playback at 1× and 2×, and the standalone Spa safety car at 2×. Selected frames were around 16.7–17.8 ms, with 118–691 draw calls depending on the shot. These are spot checks on one machine. The telemetry overlay now shows smoothed frame time and draw calls.

Future work includes wider testing of GT3 pass conversion and Monaco recovery time, local yellow flag placement, and material-specific barrier damage. Replay recreates cosmetic particles from events. Individual particle paths can vary, and jumping to a time does not rebuild all earlier skidmarks.
