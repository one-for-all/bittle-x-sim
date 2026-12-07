import { openFile } from "./editor";
import { FileEntry, inoFileName, replaceFiles } from "./files";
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

// Replace the current project with the files of an uploaded folder
export async function loadProjectFolder(picked: Iterable<File>) {
  const newFiles: Record<string, FileEntry> = {};
  for (const file of picked) {
    const path = projectPath(file);
    if (isSkipped(path)) continue;
    const language = languageOf(path);
    if (!language || file.size > MAX_FILE_BYTES) continue;
    newFiles[path] = { content: await file.text(), language };
  }

  const inoFiles = Object.keys(newFiles).filter((path) => path.endsWith(".ino"));
  if (inoFiles.length !== 1) {
    alert(
      inoFiles.length === 0
        ? "That folder has no .ino file. A project needs exactly one."
        : `That folder has ${inoFiles.length} .ino files (${inoFiles.join(", ")}). A project needs exactly one.`,
    );
    return; // keep the current project
  }

  replaceFiles(newFiles);
  renderExplorer();
  renderFileBar();
  openFile(inoFileName());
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
