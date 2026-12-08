import { reset_simulator } from "./sim";
import AnsiToHtml from "ansi-to-html";
import JSZip from "jszip";
import { currentFile, files, inoFileName, sketchInoFiles } from "./files";
import { editor } from "./editor";

// Build and Run the code
// The compile service, by where the page is served from: localhost uses the
// local compile API container on :8091, the staging site the staging service
// (esp32-compiler's `build.sh --staging`), and anything else production.
const STAGING_HOST = "bittle-x-sim-staging.pages.dev";
function compileServiceUrl(hostname: string): string {
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    return "http://localhost:8091";
  }
  if (hostname === STAGING_HOST) {
    return "https://esp32-compile-api-v2-0-12-staging-452188812531.us-central1.run.app";
  }
  return "https://esp32-compile-api-v2-0-12-452188812531.us-central1.run.app";
}
const url = compileServiceUrl(location.hostname);

document.getElementById("runButton").addEventListener("click", async () => {
  await compileCode();
});

// Everything the sketch folder holds besides its main file, which goes
// separately. Of the .ino files only the sketch's own go: the other
// top-level ones, which arduino-cli merges after the main file. Arduino
// ignores those in subfolders. Nor does sketch metadata go, should someone
// add a sketch.yaml by hand (uploads leave it out): the board is ours to
// choose, and one whose default_profile names another board makes
// arduino-cli build for that one (or fail fetching its core).
const SKETCH_METADATA = new Set(["sketch.yaml", "sketch.yml", "sketch.json"]);

async function buildZipBuffer(mainIno: string): Promise<ArrayBuffer> {
  const zip = new JSZip();

  const sketchInos = new Set(sketchInoFiles());
  let zip_file_names = Object.keys(files).filter(
    (key) =>
      key != "README.md" &&
      key != mainIno &&
      !SKETCH_METADATA.has(key) &&
      (!key.endsWith(".ino") || sketchInos.has(key)),
  );

  zip_file_names.forEach((zip_file_name) => {
    zip.file(zip_file_name, files[zip_file_name].content);
  });

  // Generate the zip as an ArrayBuffer
  return await zip.generateAsync({ type: "arraybuffer" });
}

async function compileCode() {
  const runButton = document.getElementById("runButton") as HTMLButtonElement;
  const compileSpinner = document.getElementById("compile-spinner");
  const outputDiv = document.getElementById("buildOutput");
  outputDiv.scrollTop = 0; // scroll to top
  const outputContent = document.getElementById("outputContent");

  // Save current file content
  if (currentFile && files[currentFile]) {
    files[currentFile].content = editor.getValue();
  }

  const mainIno = inoFileName();
  if (!mainIno) return; // no sketch; inoFileName said why
  const ino_source = files[mainIno].content;

  // Disable button and show loading
  runButton.disabled = true;
  runButton.innerHTML = "<span>⏳</span><span>Compiling...</span>";
  compileSpinner?.classList.add("visible");

  outputDiv.classList.add("show");
  outputContent.innerHTML =
    '<div class="success">Compiling esp32 project...</div>';

  try {
    const zipBuffer = await buildZipBuffer(mainIno);

    const result = await compileArduinoFromStrings(url, mainIno, ino_source, zipBuffer);

    let output = "";

    if (result.inoBinBytes) {
      outputDiv.scrollTop = 0; // scroll to top
      output +=
        '<div class="success">✓ Compile successful!\nbin file generated (' +
        result.inoBinBytes.length +
        " bytes)</div>";
      console.log("Compile output:", result.inoBinBytes);
    }

    outputContent.innerHTML =
      output ||
      '<div class="success">Compilation completed successfully!</div>';

    await reset_simulator(result.inoBinBytes, result.symbolsText);
  } catch (error) {
    const ansi = new AnsiToHtml();
    let cleanLog = error.message;

    try {
      // 1. Extract the JSON part from the error message string
      const jsonStartIndex = error.message.indexOf("{");
      if (jsonStartIndex !== -1) {
        const jsonStr = error.message.substring(jsonStartIndex);
        const parsed = JSON.parse(jsonStr);

        // 2. Target the specific log property
        cleanLog =
          parsed.detail?.compile_log || parsed.detail?.message || error.message;
      }
    } catch (e) {
      // If parsing fails, we just fall back to the raw message
      console.error("Could not parse error JSON", e);
    }

    // 3. Convert ANSI to HTML
    const html = ansi.toHtml(cleanLog);

    outputContent.innerHTML = `<div class="stderr">Compile error:\n${html}</div>`;
    console.error("Compile error:", error);
  } finally {
    runButton.disabled = false;
    runButton.innerHTML = "<span>🔨</span><span>Compile</span>";
    compileSpinner?.classList.remove("visible");
  }
}

type CompileStringsResult = {
  inoBinBytes: Uint8Array;
  symbolsText: string;
};

// The compile service names the sketch folder after the main file, as
// Arduino does; it takes only plain file names
const SAFE_SKETCH_NAME = /^[A-Za-z0-9_.-]+\.ino$/;

async function compileArduinoFromStrings(
  apiBaseUrl: string,
  inoName: string,
  inoSource: string,
  zipBuffer: ArrayBuffer,
): Promise<CompileStringsResult> {
  const form = new FormData();
  form.set(
    "ino_file",
    new Blob([inoSource], { type: "text/plain" }),
    SAFE_SKETCH_NAME.test(inoName) ? inoName : "main.ino",
  );
  form.set(
    "zip_bundle",
    new Blob([zipBuffer], { type: "application/zip" }),
    "src.zip",
  );

  const response = await fetch(`${apiBaseUrl.replace(/\/+$/, "")}/compile`, {
    method: "POST",
    body: form,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Compile API failed (${response.status}): ${errorText}`);
  }

  const zipBytes = await response.arrayBuffer();
  const zip = await JSZip.loadAsync(zipBytes);

  const inoBinFile = Object.values(zip.files).find(
    (entry) => !entry.dir && entry.name.endsWith(".ino.bin"),
  );
  const symbolsFile = zip.file("symbols.txt");

  if (!inoBinFile) {
    throw new Error("Response zip missing .ino.bin artifact");
  }
  if (!symbolsFile) {
    throw new Error("Response zip missing symbols.txt");
  }

  const inoBinBytes = await inoBinFile.async("uint8array");
  const symbolsText = await symbolsFile.async("string");

  return { inoBinBytes, symbolsText };
}
