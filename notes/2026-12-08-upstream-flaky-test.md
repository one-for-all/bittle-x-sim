# The flaky upstream OpenCat test, and what fixing it changed

December 2026, commit 0e1c430. The upstream e2e test (`www/tests/upstream.spec.ts`)
failed now and then. This note covers why, what changed in the model, and what the
change did to the rest of the robot's motions.

## Why it was flaky

Upstream OpenCatEsp32 randomizes on purpose. Every static posture is shifted by up
to 3 degrees (`protectiveShift` in `skill.h`), and skills without an L/R suffix are
mirrored at random. Every run of the test therefore plays a different draw. Over 16
jittered runs of the test's sequence natively, 8 failed, for two reasons.

- **kjmp, a false alarm.** The jump rears the head up 50-65 degrees as it pushes
  off. That is up.z 0.48-0.69, and the test failed anything under 0.7. Nothing was
  wrong with the robot.
- **kvtL, a real fall.** After `d`, upstream switches the servos off. With gear
  friction at 8e-3 N m, the limp legs folded 150-200 degrees under the robot's weight
  in a fraction of a second. They went through the chassis, since there was no
  self-collision, and past the servos' end stops (a shoulder reached 301 degrees, and
  three joints went below 0). The next command, kvtL, slammed them back and flipped
  the robot onto its back or side.

## What changed

- **Self-collision.** The legs collide with the body, the head and each other
  (`articulated.self_collision = true`).
- **End stops.** Each servo joint stops at 0 and 270 degrees, the P1L's travel.
- **Gear friction: 8e-3 to 3e-2 N m.** This is the same value whether the servo is
  powered or limp. It is about 7% of the 0.45 N m stall torque, in line with a small
  DC motor's free-running current. The user ruled out friction that only applies to
  limp servos, because real servos don't change friction when switched off. Limp-only
  experiments showed that 0.02 N m was enough to hold the legs.
- **The jump check is now "never on its back or side".** For kjmp the test requires
  up.z > 0 throughout, roll under 45 degrees, and up.z > 0.95 once it has landed.
  Every other skill keeps the 0.7 limit.

## A bug found on the way: uploads kept the old app's symbols

`BittleXEsp32Controller::reboot_esp32` added the uploaded app's symbols on top of the
old app's. The old names stayed on addresses where the new app has other code.
`ESP32::reflash`'s doc says the table should be replaced instead. For some random
draws, upstream then stalled at boot: 10 s before reading NVS and 46 s in IMU start-up,
with more than 90 s to "Ready!" instead of about 20 s. Uploads now keep the ROM's and
the bootloader's symbols and replace the app's. This was also live on the site
before this fix, so it may account for some of the e2e test's slowness.

## The seed sweep, `tests/upstream_seeds.rs`

This test runs the e2e sequence natively over seeds of the emulated RNG. It is
ignored by default, because it needs an upstream build in `UPSTREAM_BUILD`. It takes
about 4 minutes for 8 seeds on 8 cores, with one seed per core by default and more
via `SEEDS=1-32`. Two things were easy to get wrong:

- **Holding the lock.** `while let Some(x) = mutex.lock().unwrap().pop()` holds the
  lock for the whole loop body. The workers ran one at a time, and 16 seeds took
  37 minutes.
- **Seeding too early.** Reflashing rebuilds the chip with a fresh `from_entropy`
  RNG, so the seed has to be set after `reboot_esp32`. Seeded before it, nothing
  repeats.

The test also answers the boot questions when they are asked and starts the skills
one second after "Ready!", as the page test does. Fixed-time answers went to the
wrong question in slow boots.

## Results

- Seed sweep, 8 seeds: all upright. The lowest kvtL value was 0.84 and the lowest
  kjmp value 0.67, and every jump landed upright.
- Upstream e2e test: 3 of 3 local runs passed. One run against staging also passed,
  with boots to "Ready!" in 23-27 s.
- Full e2e suite, including flipF and flipD, and the crate's unit tests: all pass.

## Effect on the built-in firmware's motions

Each of the page's 55 motion buttons was run natively, before and after the change.
The robot stood with `kup` at 4 s, got the motion at 7 s, and ran it for 10 s with
SEED=1. To separate the three changes, variants were built with each one undone (a
copy of `tools/realtime/native` whose `#[path]`s point at edited copies of `src`).

- **Unchanged within a few cm and degrees:** walk forward, trot, stride, push,
  moonwalk and leap over, and every pose and trick. Both flips still go fully over
  and land upright. Backflip now ends 11 degrees off its starting heading instead of
  32. The jump rears up less: lowest up.z 0.75, was 0.51.
- **Self-collision and the end stops** have no effect on powered motion. The
  variants without them match the new results exactly.
- **The higher friction shortens some gaits.** A powered servo now stops about 1.5
  degrees short of its target (friction x ramp / stall torque).

| Motion | Before | After |
|---|---|---|
| BackLeft / BackRight | 45-47 cm back | 29-31 cm back |
| CrawlForward | 26 cm | 18 cm |
| WalkLeft / WalkRight, sideways | 41-42 cm | 32 cm |
| SpinRight, drift | 13 cm | 5 cm |

  These come back to the old distances with the old friction. Which set is closer to
  the real Bittle is not known: it needs a measurement on the robot. If the shorter
  gaits turn out to be wrong, try one uniform value between the two, such as 2e-2,
  then rerun the seed sweep and this comparison.

- **Roll (`krl`) didn't work before and doesn't now.** It balances on a knife edge
  on its side. Sent at 12 slightly different times, the old model reached its back 2
  times, and both times the firmware reported a fall and its recovery skill stood it
  up. The new model reaches its side and falls back all 12 times. No joint passed an
  end stop in either model. The end stops still change the outcome, because their
  presence alone shifts the numerics enough to tip the balance. This needs its own
  look, for example at whether the real robot rolls fully over.
