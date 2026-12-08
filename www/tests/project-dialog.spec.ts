import { test, expect } from "@playwright/test";

// The project menu that the + sidebar button opens (New Project, New File)

test("the + menu closes on a click elsewhere, on Escape, and on + again", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#fileTabScroll .file-tab").first()).toBeVisible();
  const plus = page.locator("#projectDialogButton");
  const menu = page.locator("#projectDialog");
  await expect(menu).toBeHidden();

  // A click inside the menu, off its buttons, keeps it open
  await plus.click();
  await expect(menu).toBeVisible();
  await menu.click({ position: { x: 2, y: 2 } });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // A click elsewhere: the editor, the explorer, the simulator
  for (const elsewhere of ["#editor", "#explorer", "canvas"]) {
    await plus.click();
    await expect(menu).toBeVisible();
    await page.locator(elsewhere).first().click();
    await expect(menu, `click on ${elsewhere}`).toBeHidden();
  }

  await plus.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await plus.click();
  await plus.click();
  await expect(menu).toBeHidden();

  // New File still works and closes the menu
  await plus.click();
  await page.locator("#newFileBtn").click();
  await expect(menu).toBeHidden();
  await expect(page.locator("#fileTabScroll .file-tab span:last-child", { hasText: "untitled" })).toBeVisible();
});
