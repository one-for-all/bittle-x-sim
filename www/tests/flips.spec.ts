import { expect, test, Page } from "@playwright/test";

async function send(page: Page, command: string) {
  const input = page.locator("#serialInput");
  await input.fill(command);
  await input.press("Enter");
}

for (const [skill, direction] of [["flipF", -1], ["flipD", 1]] as const) {
  test(`built-in firmware completes ${skill} and lands upright`, async ({ page }) => {
    await page.goto("/");
    const serial = page.locator("#serialMonitor");
    await expect(serial).toContainText("Ready!", { timeout: 60_000 });
    await send(page, "kup");
    await page.waitForFunction(
      () => (window as any).bittleTestSimulator.hybrid.joint_q()[6] > 0.025,
      undefined,
      { timeout: 20_000 },
    );

    await page.evaluate(() => {
      const w = window as any;
      const state = { rotation: 0, up: 1, height: 0 };
      w.flipTest = state;
      let previous = 0;
      function sample() {
        const [x, y, z, q, , , height] = w.bittleTestSimulator.hybrid.joint_q();
        // The quaternion is relative to the spawn pose. The head points
        // along -y in that frame and the body top along +z.
        const up = 1 - 2 * (x * x + y * y);
        const head = -2 * (y * z + q * x);
        const pitch = Math.atan2(head, up);
        const delta = pitch - previous;
        state.rotation += Math.atan2(Math.sin(delta), Math.cos(delta));
        state.up = up;
        state.height = height + 0.06; // floating joint starts 6 cm above the floor
        previous = pitch;
        requestAnimationFrame(sample);
      }
      sample();
    });

    const mark = (await serial.textContent())!.length;
    await send(page, `k${skill}`);
    await page.waitForFunction((direction) => {
      const { rotation, up, height } = (window as any).flipTest;
      return direction * rotation > 1.8 * Math.PI && up > 0.95 && height > 0.06;
    }, direction, { timeout: 30_000 });

    // The skill's completion echo happens after its last pose; fall recovery
    // must not have supplied the rotation or the standing pose.
    const reply = async () => (await serial.textContent())!.slice(mark);
    await expect.poll(reply, { timeout: 20_000 }).toMatch(/\bk\r?\n/);
    await send(page, "j");
    await expect.poll(reply, { timeout: 20_000 }).toContain("0\t1\t2\t3");
    expect(await reply()).not.toContain("EXCEPTION: Fall over");
    expect(await page.evaluate(() => (window as any).flipTest.up)).toBeGreaterThan(0.95);
  });
}
