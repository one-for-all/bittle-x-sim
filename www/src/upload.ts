import { openFile } from "./editor";
import { FileEntry, findMainIno, replaceFiles } from "./files";
import { renderExplorer } from "./explorer";
import { renderFileBar } from "./filebar";

// Files we load from an uploaded folder, and the editor language for each
const LANGUAGES: Record<string, string> = {
  ino: "cpp",
  h: "cpp",
  hpp: "cpp",
  c: "cpp",
  cpp: "cpp",
  md: "markdown",
  txt: "plaintext",
  properties: "plaintext",
};

// Source files bigger than this are almost certainly not hand-written code
const MAX_FILE_BYTES = 1024 * 1024;

// Folders whose contents are never part of the project's source
const SKIPPED_FOLDERS = new Set(["build", "node_modules"]);

function languageOf(path: string): string | undefined {
  const name = path.split("/").pop()!;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined; // no extension, or a dotfile
  return LANGUAGES[name.slice(dot + 1).toLowerCase()];
}

// Path inside the project: a folder input names each file after the chosen
// folder ("MyBot/src/servo.h"), so drop that first part
function projectPath(file: File): string {
  const parts = (file.webkitRelativePath || file.name).split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : parts[0];
}

function isSkipped(path: string): boolean {
  const parts = path.split("/");
  const folders = parts.slice(0, -1);
  return (
    parts.some((part) => part.startsWith(".")) ||
    folders.some((folder) => SKIPPED_FOLDERS.has(folder))
  );
}

// What acts on the project, and so must wait while a folder loads: Compile
// above all, which would otherwise build the project still on screen -- with
// a big folder (Petoi's OpenCatEsp32 is about 2,000 files) that is seconds
// in which nothing says the new one isn't there yet.
const PROJECT_BUTTONS = ["runButton", "uploadButton", "downloadButton", "createProjectBtn"];

// Disable those buttons until `done` settles, then put each back as it was
// (Compile may already have been disabled by a compile in progress)
async function whileLoading<T>(done: Promise<T>): Promise<T> {
  const buttons = PROJECT_BUTTONS.map(
    (id) => document.getElementById(id) as HTMLButtonElement | null,
  ).filter((b): b is HTMLButtonElement => b !== null);
  const before = buttons.map((b) => b.disabled);
  const upload = document.getElementById("uploadButton");
  const title = upload?.title;
  buttons.forEach((b) => (b.disabled = true));
  if (upload) upload.title = "Loading the folder...";
  document.body.classList.add("project-loading");
  try {
    return await done;
  } finally {
    buttons.forEach((b, i) => (b.disabled = before[i]));
    if (upload && title !== undefined) upload.title = title;
    document.body.classList.remove("project-loading");
  }
}

// Replace the current project with the files of an uploaded folder
export async function loadProjectFolder(picked: Iterable<File>) {
  await whileLoading(readProjectFolder(picked));
}

async function readProjectFolder(picked: Iterable<File>) {
  const wanted: { path: string; file: File; language: string }[] = [];
  let folder: string | null = null;
  for (const file of picked) {
    folder ??= (file.webkitRelativePath || "").split("/")[0] || null;
    const path = projectPath(file);
    if (isSkipped(path)) continue;
    const language = languageOf(path);
    if (!language || file.size > MAX_FILE_BYTES) continue;
    wanted.push({ path, file, language });
  }
  // All at once rather than one after another
  const contents = await Promise.all(wanted.map(({ file }) => file.text()));
  const newFiles: Record<string, FileEntry> = {};
  wanted.forEach(({ path, language }, i) => {
    newFiles[path] = { content: contents[i], language };
  });

  // Arduino's rules for which .ino is the sketch (see findMainIno)
  const found = findMainIno(Object.keys(newFiles), folder);
  if ("problem" in found) {
    alert(`That folder is not an Arduino sketch. ${found.problem}`);
    return; // keep the current project
  }

  replaceFiles(newFiles, folder);
  renderExplorer();
  renderFileBar();
  openFile(found.main);
}

export function setupUpload() {
  const input = document.getElementById("uploadInput") as HTMLInputElement;
  document.getElementById("uploadButton")!.addEventListener("click", () => {
    input.click();
  });
  input.addEventListener("change", async () => {
    if (input.files && input.files.length > 0) {
      await loadProjectFolder(Array.from(input.files));
    }
    input.value = ""; // so choosing the same folder again fires change
  });
}
