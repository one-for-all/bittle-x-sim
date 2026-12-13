import { test, expect, Page } from "@playwright/test";
import JSZip from "jszip";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The "Upload Project" button, and folder and .zip drops (chimpanzee-ui's
// upload.ts).
// Playwright hands the folder straight to the page's folder input, which is
// what macOS's folder dialog does; only the dialog itself is skipped.

const OPENCAT = path.resolve(__dirname, "../../OpenCatEsp32");
const GREETING = "Hello from uploaded folder!";
// The file types upload.ts loads
const LOADED = /\.(ino|c|cpp|cc|cxx|s|h|hh|hpp|tpp|ipp|md|txt|properties)$/i;

let tmp: string;
test.beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bittle-upload-"));
});
test.afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Write a project folder: path inside the folder -> contents
function makeFolder(name: string, files: Record<string, string | Buffer>) {
  const dir = path.join(tmp, name);
  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), contents);
  }
  return dir;
}

// The OpenCatEsp32 sources, renamed and with a boot message that a second
// top-level .ino supplies -- Arduino compiles every top-level .ino as one
// sketch -- plus .ino files in subfolders that would not compile, which
// Arduino ignores, and files upload.ts must skip
function makeTestBot() {
  const files: Record<string, string | Buffer> = {};
  const ino = fs.readFileSync(path.join(OPENCAT, "OpenCatEsp32.ino"), "utf8");
  const changed = ino.replace('"Hello robot!"', "uploadGreeting()");
  expect(changed, "OpenCatEsp32.ino no longer prints \"Hello robot!\"").not.toBe(ino);
  files["UploadTestBot.ino"] = changed;
  files["Greeting.ino"] = `const char *uploadGreeting() { return ${JSON.stringify(GREETING)}; }\n`;
  files["examples/Blink/Blink.ino"] = '#error "an example is not part of the sketch"\n';
  files["src/src.ino"] = '#error "an .ino in src/ is not part of the sketch"\n';
  for (const name of fs.readdirSync(path.join(OPENCAT, "src"), { recursive: true }) as string[]) {
    const file = path.join(OPENCAT, "src", name);
    if (fs.statSync(file).isFile() && !name.split(path.sep).some((p) => p.startsWith("."))) {
      files[`src/${name.split(path.sep).join("/")}`] = fs.readFileSync(file);
    }
  }
  const expected = Object.keys(files).filter((file) => LOADED.test(file));

  // To be skipped
  Object.assign(files, {
    "build/UploadTestBot.ino.bin": Buffer.from([0, 1, 2, 3]),
    "build/generated.h": "// build output",
    ".DS_Store": "junk",
    "src/.DS_Store": "junk",
    ".git/HEAD.h": "junk",
    "photo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    "huge.h": "a".repeat(1024 * 1024 + 1),
  });
  return { dir: makeFolder("UploadTestBot", files), expected };
}

async function openSim(page: Page) {
  await page.goto("/");
  await expect(page.locator("#fileTabScroll .file-tab").first()).toBeVisible();
}

const tabNames = (page: Page) =>
  page.locator("#fileTabScroll .file-tab span:last-child").allTextContents();

async function upload(page: Page, dir: string) {
  await page.locator("#uploadInput").setInputFiles(dir);
}

// Uploads that cannot compile are refused and leave the project as it was
async function expectRefused(page: Page, dir: string, message: RegExp) {
  const before = await tabNames(page);
  const dialog = page.waitForEvent("dialog");
  // The alert can come inside the change event, which holds setInputFiles up
  // until it is answered: start the upload, answer the alert, then await it
  const uploaded = upload(page, dir);
  const alert = await dialog;
  expect(alert.message()).toMatch(message);
  await alert.accept();
  await uploaded;
  expect(await tabNames(page)).toEqual(before);
}

test("Upload Project is the third sidebar button, before Download, and offers a folder or a .zip", async ({ page }) => {
  await openSim(page);
  const ids = await page
    .locator("#projectSidebar button")
    .evaluateAll((buttons) => buttons.map((b) => b.id));
  expect(ids.slice(2, 4)).toEqual(["uploadButton", "downloadButton"]);

  // The button opens a menu, beside it
  const menu = page.locator("#uploadMenu");
  await expect(menu).toBeHidden();
  await page.locator("#uploadButton").click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["Folder…", "Zip file…"]);
  const button = (await page.locator("#uploadButton").boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(button.x + button.width);
  expect(Math.abs(box.y - button.y)).toBeLessThan(2);

  // Folder… opens a folder dialog
  let chooser = page.waitForEvent("filechooser");
  await page.locator("#uploadFolderOption").click();
  expect((await chooser).isMultiple()).toBe(true);
  await expect(page.locator("#uploadInput")).toHaveAttribute("webkitdirectory", "");
  await expect(menu).toBeHidden();

  // Zip file… opens a dialog for one .zip
  await page.locator("#uploadButton").click();
  chooser = page.waitForEvent("filechooser");
  await page.locator("#uploadZipOption").click();
  expect((await chooser).isMultiple()).toBe(false);
  await expect(page.locator("#uploadZipInput")).toHaveAttribute("accept", /\.zip/);
  await expect(menu).toBeHidden();

  // The menu closes on Escape, on a click elsewhere, and on the button again
  await page.locator("#uploadButton").click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.locator("#uploadButton").click();
  await page.locator("#editor").click();
  await expect(menu).toBeHidden();
  await page.locator("#uploadButton").click();
  await page.locator("#uploadButton").click();
  await expect(menu).toBeHidden();
});

test("a folder that is not an Arduino sketch is refused", async ({ page }) => {
  await openSim(page);
  await expectRefused(
    page,
    makeFolder("NoIno", { "notes.md": "# hi" }),
    /no \.ino file at the top of the project/,
  );
  // An .ino in a subfolder is not a sketch
  await expectRefused(
    page,
    makeFolder("NestedOnly", { "examples/Blink/Blink.ino": "" }),
    /ignores \.ino files in subfolders, like examples\/Blink\/Blink\.ino/,
  );
  // Several top-level ones are, if one is named after the folder
  await expectRefused(
    page,
    makeFolder("TwoTop", { "a.ino": "", "b.ino": "", "src/c.ino": "" }),
    /2 \.ino files at its top \(a\.ino, b\.ino\).*named after the folder \(TwoTop\.ino\)/,
  );
});

test("an uploaded folder replaces the project, compiles and runs", async ({ page }) => {
  const { dir, expected } = makeTestBot();
  await openSim(page);
  await upload(page, dir);

  // The folder's sources, and nothing else, replaced the project
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/UploadTestBot\.ino$/);
  expect((await tabNames(page)).sort()).toEqual(expected.sort());
  // The .ino files Arduino ignores are still in the file view
  await expect(page.locator("#explorerFiles")).toContainText("examples");
  await expect(page.locator("#explorerFiles")).toContainText("src.ino");

  // It compiles on the local compile service and the simulator runs it
  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText("Compile successful", {
    timeout: 120_000,
  });
  await expect(page.locator("#serialMonitor")).toContainText(GREETING, { timeout: 30_000 });
});

// Every kind of file arduino-cli builds into a sketch is loaded, and builds:
// sources in .cc, .cxx and .S, headers in .hh, .tpp and .ipp. Sketch
// metadata is not: here the board is always the Bittle's, and a sketch.yaml
// whose default_profile names another one would break the build.
test("an uploaded folder keeps every file type Arduino builds", async ({ page }) => {
  const greeting = "Hello from every file type!";
  const dir = makeFolder("TypesBot", {
    "TypesBot.ino":
      '#include "src/t.hh"\n#include "src/t.tpp"\n#include "src/t.ipp"\n' +
      'int fromCc();\nint fromCxx();\nextern "C" int fromAsm;\n' +
      "void setup() {\n  Serial.begin(115200);\n" +
      `  Serial.println(${JSON.stringify(greeting)});\n` +
      '  Serial.printf("sum=%d\\n", fromHh() + fromTpp() + fromIpp() + fromCc() + fromCxx() + fromAsm);\n' +
      "}\nvoid loop() { delay(100); }\n",
    "src/t.hh": "inline int fromHh() { return 1; }\n",
    "src/t.tpp": "inline int fromTpp() { return 2; }\n",
    "src/t.ipp": "inline int fromIpp() { return 3; }\n",
    "src/f.cc": "int fromCc() { return 4; }\n",
    "src/f.cxx": "int fromCxx() { return 5; }\n",
    "src/f.S": ".data\n.global fromAsm\n.align 4\nfromAsm: .word 6\n",
    "sketch.yaml":
      "profiles:\n  uno:\n    fqbn: arduino:avr:uno\n    platforms:\n      - platform: arduino:avr (1.8.6)\n" +
      "default_profile: uno\n",
    // Left out: arduino-cli never copies these to the build
    "sketch.json": "{}",
    "src/t.hxx": "",
    "src/t.inl": "",
  });
  await openSim(page);
  await upload(page, dir);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/TypesBot\.ino$/);
  expect((await tabNames(page)).sort()).toEqual(
    [
      "TypesBot.ino",
      "src/f.S",
      "src/f.cc",
      "src/f.cxx",
      "src/t.hh",
      "src/t.ipp",
      "src/t.tpp",
    ].sort(),
  );

  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText("Compile successful", {
    timeout: 120_000,
  });
  await expect(page.locator("#serialMonitor")).toContainText(greeting, { timeout: 30_000 });
  await expect(page.locator("#serialMonitor")).toContainText("sum=21");
});

// What an empty project looks like, and that it can be added to
async function expectEmptyProject(page: Page) {
  const editorText = page.locator("#editor .view-lines");
  await expect(page.locator("#fileTabScroll .file-tab")).toHaveCount(0);
  await expect(page.locator("#explorerFiles > *")).toHaveCount(0);
  await expect(editorText).toHaveText("");

  // With no file open the editor takes no typing...
  await page.locator("#editor").click();
  await page.keyboard.type("lost");
  await expect(editorText).toHaveText("");
  await expect(page.locator("#editor")).toContainText("No file is open. Add one with New File");

  // ...and a new file can be added and edited
  await page.locator("#projectDialogButton").click();
  await page.locator("#newFileBtn").click();
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/untitled$/);
  await page.locator("#editor").click();
  await page.keyboard.type("kept");
  await expect(editorText).toHaveText("kept");
}

function failOnDialog(page: Page) {
  page.on("dialog", (dialog) => {
    throw new Error(`unexpected dialog: ${dialog.message()}`);
  });
}

// A folder with only hidden files, like the .DS_Store Finder leaves, becomes
// an empty project to add files to, not an error
test("a folder with only hidden files becomes an empty project", async ({ page }) => {
  await openSim(page);
  failOnDialog(page);
  await upload(page, makeFolder("FinderBot", { ".DS_Store": "junk" }));
  await expectEmptyProject(page);
});

// Cancel in Chrome's "Upload N files to this site?" confirmation, after a
// folder is chosen, gives the page no files, as an empty folder does. Chrome
// and the browsers built on it are let be: it is almost always a Cancel.
test("in Chrome, a folder dialog that gives no files leaves the project alone without an alert", async ({ page }) => {
  await openSim(page);
  const before = await tabNames(page);
  const editorText = page.locator("#editor .view-lines");
  const edit = "keepThisEditAfterCancel";
  await editorText.click();
  await page.keyboard.insertText(edit);
  await expect(editorText).toContainText(edit);

  const alerts: string[] = [];
  page.on("dialog", async (dialog) => {
    alerts.push(dialog.message());
    await dialog.dismiss();
  });
  await page.locator("#uploadInput").dispatchEvent("change");

  expect(alerts).toEqual([]);
  expect(await tabNames(page)).toEqual(before);
  await expect(editorText).toContainText(edit);

  const dir = makeFolder("RetryBot", { "RetryBot.ino": "void setup() {}\nvoid loop() {}\n" });
  await page.locator("#uploadButton").click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#uploadFolderOption").click();
  await (await chooser).setFiles(dir);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/RetryBot\.ino$/);
  expect(alerts).toEqual([]);
});

// Safari and DuckDuckGo for Mac have no upload confirmation to cancel, so no
// files there is an empty folder or, in some Safari versions, a file chosen in
// the folder dialog: the project is left as it was, with a word on what to do.
test("elsewhere, a folder dialog that gives no files leaves the project and says why", async ({ page }) => {
  // Only Chrome and the browsers built on it have navigator.userAgentData
  await page.addInitScript(() => {
    delete (Navigator.prototype as { userAgentData?: unknown }).userAgentData;
  });
  const empty = path.join(tmp, "EmptyBot");
  fs.mkdirSync(empty);
  await openSim(page);
  await expectRefused(page, empty, /gave the page no files, so the project is unchanged.*drag the folder onto this page/s);
});

// DuckDuckGo for Mac's folder dialog can't choose a folder: Open goes into
// it, and only files in it can be chosen, which come without the folder they
// were in. Those used to replace the project with the .ino alone, without
// src/, so it could not compile; now the project is left as it was.
test("files chosen in the folder dialog leave the project as it was", async ({ page }) => {
  const dir = makeFolder("PickedBot", { "PickedBot.ino": "void setup() {}\nvoid loop() {}\n", "notes.txt": "" });
  await openSim(page);
  const before = await tabNames(page);
  // What WebKit (DuckDuckGo's engine) gives the page for files chosen in a
  // folder dialog: the files, with no webkitRelativePath. Chrome's own file
  // input ignores files given to a folder input, so they are put there here.
  const files = ["PickedBot.ino", "notes.txt"].map((name) => ({
    name,
    text: fs.readFileSync(path.join(dir, name), "utf8"),
  }));
  const dialog = page.waitForEvent("dialog");
  // The alert comes inside the change event, which holds evaluate up
  const picked = page.evaluate((files) => {
    const chosen = new DataTransfer();
    for (const { name, text } of files) chosen.items.add(new File([text], name));
    const input = document.getElementById("uploadInput") as HTMLInputElement;
    input.files = chosen.files;
    input.dispatchEvent(new Event("change"));
  }, files);
  const alert = await dialog;
  expect(alert.message()).toMatch(/chose files, not a folder, so the project is unchanged.*Drag the sketch's folder onto this page.*Zip file/s);
  await alert.accept();
  await picked;
  expect(await tabNames(page)).toEqual(before);
});

// ── Drag and drop ──────────────────────────────────────────────────────
//
// Chrome's own drag input (DevTools protocol), so the page gets what a drop
// from Finder gives it: a real folder entry, read through the file system API

async function drag(page: Page, paths: string[], types: ("dragEnter" | "dragOver" | "drop" | "dragCancel")[]) {
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of types) {
    // The middle of the simulator view: the drop works anywhere on the page
    await cdp.send("Input.dispatchDragEvent", { type, x: 700, y: 300, data });
  }
  await cdp.detach();
}

const drop = (page: Page, paths: string[]) => drag(page, paths, ["dragEnter", "dragOver", "drop"]);

test("dragging files over the page says a folder can be dropped", async ({ page }) => {
  const dir = makeFolder("HoverBot", { "HoverBot.ino": "" });
  await openSim(page);
  const overlay = page.locator("#folderDropOverlay");
  await expect(overlay).toBeHidden();
  await drag(page, [dir], ["dragEnter", "dragOver"]);
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveText("Drop the sketch's folder or .zip to open it as the project");
  await drag(page, [dir], ["dragCancel"]);
  await expect(overlay).toBeHidden();
});

test("a dropped folder replaces the project, compiles and runs", async ({ page }) => {
  const greeting = "Hello from a dropped folder!";
  const files: Record<string, string> = {
    "DropBot.ino":
      '#include "src/greeting.h"\n' +
      "void setup() {\n  Serial.begin(115200);\n  Serial.println(GREETING);\n}\n" +
      "void loop() { delay(100); }\n",
    "src/greeting.h": `#define GREETING ${JSON.stringify(greeting)}\n`,
    "examples/Blink/Blink.ino": '#error "an example is not part of the sketch"\n',
    // Skipped, and .git and build/ not even read
    ".DS_Store": "junk",
    ".git/HEAD.h": "junk",
    "build/generated.h": "// build output",
    "photo.png": "not a source",
  };
  // More than one batch of readEntries (100 in Chrome)
  for (let i = 0; i < 250; i++) files[`src/part${i}.h`] = `// part ${i}\n`;
  const dir = makeFolder("DropBot", files);

  await openSim(page);
  failOnDialog(page);
  await drop(page, [dir]);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/DropBot\.ino$/);
  const expected = Object.keys(files).filter(
    (file) => LOADED.test(file) && !/^(\.|build\/)/.test(file),
  );
  expect((await tabNames(page)).sort()).toEqual(expected.sort());
  await expect(page.locator("#folderDropOverlay")).toBeHidden();

  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText("Compile successful", {
    timeout: 120_000,
  });
  await expect(page.locator("#serialMonitor")).toContainText(greeting, { timeout: 30_000 });
});

// A dropped folder always brings its name, even with nothing in it, so an
// empty one can be told from nothing and becomes an empty project
test("a dropped empty folder becomes an empty project", async ({ page }) => {
  const empty = path.join(tmp, "EmptyDropBot");
  fs.mkdirSync(empty);
  await openSim(page);
  failOnDialog(page);
  await drop(page, [empty]);
  await expectEmptyProject(page);
});

test("a dropped folder that is not a sketch is refused", async ({ page }) => {
  await openSim(page);
  const before = await tabNames(page);
  const dialog = page.waitForEvent("dialog");
  await drop(page, [makeFolder("DropNoIno", { "notes.md": "# hi" })]);
  const alert = await dialog;
  expect(alert.message()).toMatch(/not an Arduino sketch.*no \.ino file at the top/);
  await alert.accept();
  expect(await tabNames(page)).toEqual(before);
});

// Other files, or more than one thing, are not a project, and the page does
// not leave for them either: the project stays
test("dropped files or several folders are refused and the page stays", async ({ page }) => {
  const a = makeFolder("TwoA", { "TwoA.ino": "" });
  const b = makeFolder("TwoB", { "TwoB.ino": "" });
  const zip = await makeZip("TwoA.zip", { "TwoA.ino": "" });
  await openSim(page);
  const before = await tabNames(page);
  for (const paths of [[path.join(a, "TwoA.ino")], [a, b], [a, zip]]) {
    // Chrome answers the drop only once the alert is gone
    const dialog = page.waitForEvent("dialog");
    const dropped = drop(page, paths);
    const alert = await dialog;
    expect(alert.message()).toBe(
      "To open a project, drop one folder or .zip file: the sketch's folder, or a .zip of it.",
    );
    await alert.accept();
    await dropped;
    expect(page.url()).toMatch(/^http:\/\/localhost:8089\/$/);
    expect(await tabNames(page)).toEqual(before);
  }
});

// ── .zip files ─────────────────────────────────────────────────────────

// Write a .zip: path inside it -> contents
async function makeZip(name: string, files: Record<string, string | Buffer>) {
  const zip = new JSZip();
  for (const [file, contents] of Object.entries(files)) zip.file(file, contents);
  const file = path.join(tmp, name);
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
  return file;
}

// Through the menu's Zip file… dialog
async function uploadZip(page: Page, file: string) {
  await page.locator("#uploadButton").click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#uploadZipOption").click();
  await (await chooser).setFiles(file);
}

// A sketch that says hello, for .zip uploads to compile and run
function helloSketch(name: string, greeting: string): Record<string, string> {
  return {
    [`${name}.ino`]:
      '#include "src/greeting.h"\n' +
      "void setup() {\n  Serial.begin(115200);\n  Serial.println(GREETING);\n}\n" +
      "void loop() { delay(100); }\n",
    "src/greeting.h": `#define GREETING ${JSON.stringify(greeting)}\n`,
  };
}

// What Download Project saves uploads again as the same project: a round trip
test("Download Project's .zip uploads as the same project", async ({ page }) => {
  await openSim(page);
  const before = await tabNames(page);
  const download = page.waitForEvent("download");
  await page.locator("#downloadButton").click();
  const saved = path.join(tmp, (await download).suggestedFilename());
  await (await download).saveAs(saved);
  expect(path.basename(saved)).toBe("OpenCatEsp32.zip");

  // Something else in between, so the .zip has a project to replace
  await upload(page, makeFolder("OtherBot", { "OtherBot.ino": "" }));
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/OtherBot\.ino$/);

  await uploadZip(page, saved);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/OpenCatEsp32\.ino$/);
  expect((await tabNames(page)).sort()).toEqual(before.sort());
  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText("Compile successful", {
    timeout: 120_000,
  });
  await expect(page.locator("#serialMonitor")).toContainText("Hello robot!", { timeout: 30_000 });
});

// A .zip made by zipping the folder (Finder's Compress, which adds
// __MACOSX/, or a GitHub download) holds the folder: that is the project
test("a .zip of the sketch's folder loads the folder, compiles and runs", async ({ page }) => {
  const greeting = "Hello from a zipped folder!";
  const files: Record<string, string | Buffer> = { ".DS_Store": "junk" };
  for (const [file, contents] of Object.entries(helloSketch("ZipBot", greeting))) {
    files[`ZipBot/${file}`] = contents;
  }
  Object.assign(files, {
    "ZipBot/examples/Blink/Blink.ino": '#error "an example is not part of the sketch"\n',
    "ZipBot/build/generated.h": "// build output",
    "ZipBot/.DS_Store": "junk",
    "ZipBot/photo.png": "not a source",
    "__MACOSX/ZipBot/._ZipBot.ino": "resource fork",
    "__MACOSX/ZipBot/src/._greeting.h": "resource fork",
  });
  const zip = await makeZip("ZipBot.zip", files);
  await openSim(page);
  failOnDialog(page);
  await uploadZip(page, zip);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/ZipBot\.ino$/);
  // Like a folder's: an .ino in a subfolder is shown, and Arduino ignores it
  expect((await tabNames(page)).sort()).toEqual(
    ["ZipBot.ino", "examples/Blink/Blink.ino", "src/greeting.h"].sort(),
  );

  await page.locator("#runButton").click();
  await expect(page.locator("#outputContent")).toContainText("Compile successful", {
    timeout: 120_000,
  });
  await expect(page.locator("#serialMonitor")).toContainText(greeting, { timeout: 30_000 });
});

// With its files at its top, a .zip's name stands for the folder's: it
// picks the main .ino among several, less the " (1)" of a second download
test("a .zip's name stands for the folder's", async ({ page }) => {
  const zip = await makeZip("TwoTop (1).zip", { "TwoTop.ino": "", "helper.ino": "" });
  await openSim(page);
  failOnDialog(page);
  await uploadZip(page, zip);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/TwoTop\.ino$/);
});

test("a .zip that is no sketch, or no .zip at all, is refused", async ({ page }) => {
  await openSim(page);
  const before = await tabNames(page);
  const broken = path.join(tmp, "Broken.zip");
  fs.writeFileSync(broken, "not a zip at all");
  for (const [file, message] of [
    [await makeZip("NoIno.zip", { "notes.md": "# hi" }), /^That zip file is not an Arduino sketch\. There is no \.ino file at the top/],
    [broken, /^The zip file could not be read, so the project is unchanged\./],
  ] as const) {
    const dialog = page.waitForEvent("dialog");
    await uploadZip(page, file);
    const alert = await dialog;
    expect(alert.message()).toMatch(message);
    await alert.accept();
    expect(await tabNames(page)).toEqual(before);
  }
});

test("a dropped .zip loads too", async ({ page }) => {
  const zip = await makeZip("DropZipBot.zip", helloSketch("DropZipBot", "hi"));
  await openSim(page);
  failOnDialog(page);
  await drop(page, [zip]);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/DropZipBot\.ino$/);
  expect((await tabNames(page)).sort()).toEqual(["DropZipBot.ino", "src/greeting.h"]);
});

// Which compile service the page uses depends on where it is served from: the
// built site, served under each host, records where Compile posts to.
for (const [host, service] of [
  ["bittle-x-sim-staging.pages.dev", "esp32-compile-api-v2-0-12-staging-452188812531.us-central1.run.app"],
  ["bittlex-sim.petoi.com", "esp32-compile-api-v2-0-12-452188812531.us-central1.run.app"],
]) {
  test(`${host} compiles on ${service.split("-452")[0]}`, async ({ page }) => {
    const docs = path.resolve(__dirname, "../../docs");
    await page.route(`https://${host}/**`, async (route) => {
      const file = new URL(route.request().url()).pathname.replace(/\/$/, "/index.html");
      const local = path.join(docs, decodeURIComponent(file));
      if (!fs.existsSync(local)) return route.fulfill({ status: 404 });
      await route.fulfill({ path: local });
    });
    const posted = new Promise<string>((resolve) =>
      page.route("**/compile", async (route) => {
        resolve(route.request().url());
        await route.abort();
      }),
    );
    await page.goto(`https://${host}/`);
    await expect(page.locator("#fileTabScroll .file-tab").first()).toBeVisible();
    await page.locator("#runButton").click();
    expect(new URL(await posted).host).toBe(service);
  });
}

// A folder loads asynchronously, and Compile used to stay live meanwhile: a
// click straight after choosing a big folder compiled the project still on
// screen, with nothing to say so. Now the project buttons wait for the load,
// so the click (which Playwright holds until the button is enabled) builds
// the folder just chosen.
test("Compile straight after an upload builds the uploaded project", async ({ page }) => {
  const marker = "compiled the folder just uploaded";
  const files: Record<string, string> = {
    "BigBot.ino": `// ${marker}\nvoid setup() {}\nvoid loop() {}\n`,
  };
  for (let i = 0; i < 1500; i++) files[`src/part${i}.h`] = `// part ${i}\n${"//\n".repeat(200)}`;
  const dir = makeFolder("BigBot", files);

  await openSim(page);
  const sketch = new Promise<string>((resolve) =>
    page.route("**/compile", async (route) => {
      resolve(route.request().postDataBuffer()?.toString("latin1") ?? "");
      await route.abort();
    }),
  );
  await upload(page, dir);
  await page.locator("#runButton").click();
  expect(await sketch).toContain(marker);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/BigBot\.ino$/);
});

// Every mesh robot.urdf names is shipped: a missing one is skipped without a
// word, leaving that part undrawn (it was the nine servo shafts), and 404s
// twice on every load (the .obj.gz, then the .obj).
test("every mesh the robot uses loads", async ({ page }) => {
  const missing: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/mesh/") && response.status() >= 400) {
      missing.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  await openSim(page);
  await expect(page.locator("#loading")).toBeHidden({ timeout: 60_000 });
  expect(missing).toEqual([]);
});

// The page's buttons do not wait for the simulator. Its wasm (~8 MB) used to
// hold up the module that wires them, so for the seconds it took to download
// -- 3.6 s at 5 Mbps -- Upload Project and Compile were on screen and did
// nothing when clicked. Holds the wasm back until both have been used.
test("Upload Project and Compile work before the simulator has loaded", async ({ page }) => {
  const greeting = "Hello from before the simulator loaded!";
  const dir = makeFolder("EarlyBot", {
    "EarlyBot.ino":
      `void setup() {\n  Serial.begin(115200);\n  Serial.println(${JSON.stringify(greeting)});\n}\n` +
      "void loop() { delay(100); }\n",
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*.wasm", async (route) => {
    await released;
    await route.continue();
  });

  await openSim(page);
  await expect(page.locator("#loading")).toBeVisible();
  await upload(page, dir);
  await expect(page.locator("#fileTabScroll .file-tab.active")).toHaveText(/EarlyBot\.ino$/, {
    timeout: 10_000,
  });
  // The request goes out before the simulator exists; the sketch runs once it does
  const compiled = page.waitForResponse("**/compile", { timeout: 60_000 });
  await page.locator("#runButton").click();
  expect((await compiled).ok()).toBe(true);
  await expect(page.locator("#loading")).toBeVisible();
  release();
  await expect(page.locator("#loading")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator("#outputContent")).toContainText("Compile successful");
  await expect(page.locator("#serialMonitor")).toContainText(greeting, { timeout: 30_000 });
});
