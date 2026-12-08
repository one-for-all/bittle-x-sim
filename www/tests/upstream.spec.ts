import { test, expect, Page } from "@playwright/test";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Petoi's upstream OpenCatEsp32, unmodified, uploaded the way a user would:
// the whole repository folder through "Upload Project", compiled with the
// Compile button, then driven from the serial monitor through its skills.
// The browser counterpart of esp32rs's `upstream_skills` test
// (esp32rs/src/esp32/upstream_tests.rs), which runs the same image without
// the page.
//
// Slow -- the compile alone takes minutes -- so `npm test` skips it; run it
// with `npm run test:upstream`.

// The upstream repository. Its working tree may hold local edits, so the
// test takes the firmware as committed (`git archive HEAD`) and never touches
// the working tree.
// Any clone of Petoi's repository will do, at whatever commit it is on:
// UPSTREAM_REPO=<path> to test one other than the usual checkout
const UPSTREAM =
  process.env.UPSTREAM_REPO ?? path.join(os.homedir(), "Developer/ape/robots/OpenCatEsp32");

// The BiBoard's servos, in the order the page's robot has its joints: the
// head, then the eight leg joints. joint_q() leads with the body's floating
// joint (a quaternion and a position), so the servos start at entry 7.
const FIRST_SERVO_Q = 7;
const SERVOS = 9;

test.skip(!process.env.UPSTREAM_E2E, "slow; run it with `npm run test:upstream`");

let tmp: string;
test.beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bittle-upstream-"));
});
test.afterAll(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const serial = (page: Page) => page.locator("#serialMonitor").textContent().then((t) => t ?? "");

// Type a line into the serial monitor, as the user does
async function send(page: Page, line: string) {
  await page.locator("#serialInput").fill(line);
  await page.locator("#serialInput").press("Enter");
}

// Each servo joint's lowest and highest angle, in degrees, since the last
// call: sampled in the page on every frame, so a quick swing is not missed.
// Reads the robot through `bittleTestSimulator`, the test hook in src/sim.ts.
async function startJointSampler(page: Page) {
  await page.evaluate(
    ({ first, count }) => {
      const w = window as any;
      w.jointRange = null;
      const sample = () => {
        const q: Float32Array = w.bittleTestSimulator.hybrid.joint_q();
        const angles = Array.from(q.slice(first, first + count), (a) => (a * 180) / Math.PI);
        w.jointRange ??= angles.map((a) => [a, a]);
        angles.forEach((a, i) => {
          w.jointRange[i][0] = Math.min(w.jointRange[i][0], a);
          w.jointRange[i][1] = Math.max(w.jointRange[i][1], a);
        });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    { first: FIRST_SERVO_Q, count: SERVOS },
  );
}
async function takeJointRange(page: Page): Promise<[number, number][]> {
  return page.evaluate(() => {
    const w = window as any;
    const range = w.jointRange;
    w.jointRange = null;
    return range;
  });
}
const swing = (range: [number, number][]) => Math.max(...range.map(([lo, hi]) => hi - lo));

test("upstream OpenCatEsp32 compiles, boots and runs its skills", async ({ page }) => {
  test.setTimeout(15 * 60_000);
  test.skip(!fs.existsSync(path.join(UPSTREAM, ".git")), `no upstream repository at ${UPSTREAM}`);
  execSync(`git -C "${UPSTREAM}" archive --prefix=OpenCatEsp32/ HEAD | tar -x -C "${tmp}"`);
  const sketch = path.join(tmp, "OpenCatEsp32");

  // What the emulator or the page throws. Missing files are left out: the
  // page has long asked for a mesh the site does not ship
  // (mesh/kp_v5_shaft.obj), which has nothing to do with the firmware.
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource")) {
      errors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => errors.push(String(err)));

  await page.goto("/");
  await expect(page.locator("#fileTabScroll .file-tab").first()).toBeVisible();
  await page.waitForFunction(() => (window as any).bittleTestSimulator?.hybrid);
  await page.locator("#uploadInput").setInputFiles(sketch);
  // The built-in project is an OpenCatEsp32.ino too, so wait for a folder
  // only upstream has: loading two thousand files takes a moment, and
  // compiling before then would compile the built-in project
  await expect(page.locator("#explorerFiles")).toContainText("ModuleTests");
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/OpenCatEsp32\.ino$/);

  // Compile on the local compile service: upstream is big, a minute or more
  // where the built-in project takes seconds
  let t = Date.now();
  const elapsed = () => `${((Date.now() - t) / 1000).toFixed(1)} s`;
  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText(/Compile successful|Compile error/, {
    timeout: 8 * 60_000,
  });
  await expect(page.locator("#outputContent")).toContainText("Compile successful");
  console.log(`compiled in ${elapsed()}`);

  // The simulator was reflashed as the output said so, which starts the UART
  // log afresh, but the serial monitor shows that only at its next poll.
  // Until then it still holds the built-in firmware's "Ready!", which must
  // not count for upstream's.
  t = Date.now();
  await expect(page.locator("#serialMonitor")).not.toContainText("Ready!", { timeout: 10_000 });

  // Boot. A first boot asks three questions on the serial port; answer as
  // the user would: keep the calibration, skip the IMU calibration, skip the
  // assurance test. NVS kept from an earlier boot may skip them.
  const answers: [string, string][] = [
    ["calibration offsets? (Y/n)", "Y"],
    ["(IMU)? (Y/n)", "n"],
    ["assurance program? (Y/n)", "n"],
  ];
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        const out = await serial(page);
        for (const [prompt, answer] of answers) {
          if (out.includes(prompt) && !answered.has(prompt)) {
            answered.add(prompt);
            await send(page, answer);
          }
        }
        return out.includes("Ready!");
      },
      // ~30 s at a realtime rate of 0.7
      { timeout: 5 * 60_000, intervals: [500] },
    )
    .toBe(true);
  console.log(`booted to Ready! in ${elapsed()}, answered: ${[...answered].join(" / ") || "nothing"}`);
  console.log(await page.locator("#realtimeRatio").textContent());
  const boot = (await serial(page)).replace(/\r/g, "");
  // The firmware's own lines; the [timestamp] log lines (Bluetooth's are
  // many) left out
  console.log(boot.split("\n").filter((line) => !line.startsWith("[")).join("\n"));
  // The built-in firmware greets with this; upstream does not
  expect(boot, "the built-in firmware booted, not upstream").not.toContain("Hello robot!");

  // Each skill: send it, wait for its name to come back, then let it play
  // for a while, sampling the joints. The skills of esp32rs's test, in an
  // order where each pose differs from the one before: upstream's "up" and
  // "balance" are the same pose, so one straight after the other would not
  // move a joint.
  await startJointSampler(page);
  const skills = ["ksit", "kbalance", "khi", "kwkF", "kup", "kvtR", "kbkF", "d", "j"];
  const results: Record<string, { reply: string; range: [number, number][] }> = {};
  for (const skill of skills) {
    t = Date.now();
    const mark = (await serial(page)).length;
    await takeJointRange(page);
    await send(page, skill);
    // A right-hand skill answers with its left-hand original, which upstream
    // mirrors; `d` rests; `j` lists the joints
    const name = skill.startsWith("k")
      ? skill.slice(1).replace(/R$/, "L")
      : { d: "rest", j: "0\t1\t2\t3" }[skill]!;
    await expect
      .poll(async () => (await serial(page)).slice(mark), { timeout: 3 * 60_000 })
      .toContain(name);
    const answeredIn = elapsed();
    await page.waitForTimeout(10_000);
    const reply = (await serial(page))
      .slice(mark)
      .replace(/\r/g, "")
      .split("\n")
      .filter((line) => line && !line.startsWith("["))
      .join(" | ");
    const range = await takeJointRange(page);
    results[skill] = { reply, range };
    console.log(
      `${skill.padEnd(9)} answered in ${answeredIn}  swing ${swing(range).toFixed(0)}°  ` +
        `${JSON.stringify(reply.slice(0, 100))}  ` +
        range.map(([lo, hi]) => `${lo.toFixed(0)}..${hi.toFixed(0)}`).join(" "),
    );
  }

  // The poses and gaits move the robot; a gait swings its legs far more
  for (const skill of skills.slice(0, 7)) {
    expect(swing(results[skill].range), `${skill}: nothing moved`).toBeGreaterThan(3);
  }
  expect(swing(results.kwkF.range), "kwkF: the legs did not walk").toBeGreaterThan(40);
  // `d` rests and switches the servos off: from then on the robot lies still
  expect(swing(results.j.range), "after d: the robot still moves").toBeLessThan(3);

  // The skills a real Bittle X does on its feet, which in the simulator used
  // to tip it over -- vtL straight from rest, sit, buttUp -- and a jump, which
  // used to leave it on its back and the firmware waiting for good for it to
  // read level. The body must stay upright throughout, the firmware must not
  // see a fall or a drop, and after the jump it must still take a command.
  await startUprightSampler(page);
  for (const skill of ["kvtL", "ksit", "kbuttUp", "kup", "kjmp", "kup"]) {
    t = Date.now();
    const mark = (await serial(page)).length;
    await send(page, skill);
    await expect
      .poll(async () => (await serial(page)).slice(mark), { timeout: 3 * 60_000 })
      .toContain(skill.slice(1));
    await page.waitForTimeout(8_000);
    const reply = (await serial(page)).slice(mark).replace(/\r/g, "");
    const { lowest, maxRoll, now } = await takeUpright(page);
    console.log(
      `${skill.padEnd(9)} answered in ${elapsed()}  lowest up.z ${lowest.toFixed(2)}  ` +
        `max roll ${maxRoll.toFixed(0)}°  up.z now ${now.toFixed(2)}  ` +
        JSON.stringify(reply.split("\n").filter((l) => l && !l.startsWith("[")).join(" | ").slice(0, 100)),
    );
    expect(reply, `${skill}: the firmware saw the robot fall`).not.toContain("Fall over");
    expect(reply, `${skill}: the firmware saw the robot dropped`).not.toMatch(/^dropped/m);
    if (skill === "kjmp") {
      // A jump rears the head up 50-65 degrees as it pushes off -- more tilt
      // than any pose -- so for it the check is that it did not go over: never
      // past on its back or onto a side, and back on its feet once landed
      expect(lowest, "kjmp: the robot went over onto its back").toBeGreaterThan(0);
      expect(maxRoll, "kjmp: the robot rolled onto its side").toBeLessThan(45);
      expect(now, "kjmp: the robot did not land upright").toBeGreaterThan(0.95);
    } else {
      // Sitting tilts the body some 30 degrees: up.z 0.87
      expect(lowest, `${skill}: the robot tipped over`).toBeGreaterThan(0.7);
    }
  }
  expect(errors, "console errors").toEqual([]);
});

// How the body has stood since the last call, sampled in the page on every
// frame: the lowest its top has pointed -- the world z of its up axis, 1
// upright, 0 on its side, -1 on its back -- the most it has rolled about its
// long axis, in degrees, and where its top points now. The floating joint's q
// leads with its rotation from the spawn pose as a quaternion (i, j, k, w);
// the spawn pose only turns the robot about z, so the world z of each body
// axis is that rotation's: up (body z) 1 - 2(i^2 + j^2), and the left side
// (body x), whose elevation is the roll, 2(ik - wj).
async function startUprightSampler(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.upright = { lowest: 1, maxRoll: 0 };
    const sample = () => {
      const q: Float32Array = w.bittleTestSimulator.hybrid.joint_q();
      const [i, j, k, r] = [q[0], q[1], q[2], q[3]];
      w.upright.lowest = Math.min(w.upright.lowest, 1 - 2 * (i * i + j * j));
      const roll = (Math.asin(Math.max(-1, Math.min(1, 2 * (i * k - r * j)))) * 180) / Math.PI;
      w.upright.maxRoll = Math.max(w.upright.maxRoll, Math.abs(roll));
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}
async function takeUpright(page: Page): Promise<{ lowest: number; maxRoll: number; now: number }> {
  return page.evaluate(() => {
    const w = window as any;
    const q: Float32Array = w.bittleTestSimulator.hybrid.joint_q();
    const taken = { ...w.upright, now: 1 - 2 * (q[0] * q[0] + q[1] * q[1]) };
    w.upright = { lowest: 1, maxRoll: 0 };
    return taken;
  });
}
