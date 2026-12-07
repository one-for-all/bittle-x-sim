import readme from "./assets/README.md";
import default_ino from "./assets/default.ino";
import config_h from "./assets/config.h";
import motion_h from "./assets/motion.h";
import walk_h from "./assets/walk.h";
import turn_h from "./assets/turn.h";

export type FileEntry = {
  content: string;
  language: string;
  scrollTop?: number; // Added for scroll position
  scrollLeft?: number; // Added for scroll position
};

export function resetFiles() {
  files = {
    "main.ino": {
      content: default_ino,
      language: "cpp",
    },
    "config.h": {
      content: config_h,
      language: "cpp",
    },
    "motion.h": {
      content: motion_h,
      language: "cpp",
    },
    "walk.h": {
      content: walk_h,
      language: "cpp",
    },
    "turn.h": {
      content: turn_h,
      language: "cpp",
    },
  };
  projectName = null;
  currentFile = ""; // set to empty current file so editor will reset on open
}

// Swap in a whole project, e.g. one the user uploaded from folder `name`
export function replaceFiles(
  newFiles: Record<string, FileEntry>,
  name: string | null = null,
) {
  files = newFiles;
  projectName = name;
  currentFile = ""; // set to empty current file so editor will reset on open
}

export function renameFile(oldName: string, newName: string) {
  if (files[newName]) {
    alert("A file with that name already exists.");
    return false;
  }
  files[newName] = files[oldName];
  delete files[oldName];
  if (currentFile === oldName) {
    currentFile = newName;
  }
  return true;
}

export let files: Record<string, FileEntry> = {
  "README.md": {
    content: readme,
    language: "markdown",
  },
};
export let currentFile: string = null;
export function setCurrentFile(filename: string) {
  currentFile = filename;
}

initFiles();

function initFiles() {
  // 1. Create the Webpack context
  // Arguments: (Directory, Search Subdirectories?, Regex to match files)
  const filesContext = require.context(
    "./assets/OpenCatEsp32",
    true,
    /\.(cpp|c|h|hpp|ino)$/i,
  );

  // 2. Iterate through all the matched files
  filesContext
    .keys()
    .sort((a, b) => {
      return a.localeCompare(b);
    })
    .forEach((key) => {
      // 'key' looks like: "./main.cpp" or "./utils/config.h"
      // filesContext(key) returns the raw string content (thanks to your asset/source rule)
      const fileContent = filesContext(key);

      // add to files record
      files[key.replace(/^\.\//, "")] = {
        content: fileContent,
        language: "cpp",
      };
    });
}

// The folder an uploaded project came from; null for the built-in one
export let projectName: string | null = null;

// The sketch, as Arduino defines it: the .ino files at the top of the
// project, compiled as one file, main file first. An .ino in a subfolder is
// not part of it -- Arduino ignores those (an example, a test sketch) -- but
// it stays in the project and in the file view.
export function sketchInoFiles(paths: string[] = Object.keys(files)): string[] {
  return paths.filter((path) => path.endsWith(".ino") && !path.includes("/")).sort();
}

// The sketch's main file: its only top-level .ino or, when it has several,
// the one named after the project folder, as Arduino requires. Otherwise
// what is wrong, for the user.
export function findMainIno(
  paths: string[],
  name: string | null,
): { main: string } | { problem: string } {
  const inos = sketchInoFiles(paths);
  if (inos.length === 1) return { main: inos[0] };
  if (inos.length === 0) {
    const nested = paths.filter((path) => path.endsWith(".ino"));
    return {
      problem:
        "There is no .ino file at the top of the project, so there is no sketch to compile." +
        (nested.length > 0
          ? ` (Arduino ignores .ino files in subfolders, like ${nested[0]}.)`
          : ""),
    };
  }
  const named = inos.find((ino) => ino === `${name}.ino`);
  if (named) return { main: named };
  return {
    problem:
      `The project has ${inos.length} .ino files at its top (${inos.join(", ")}). ` +
      `Arduino compiles them as one sketch, so one of them has to be its main file, named after the folder` +
      (name ? ` (${name}.ino).` : "."),
  };
}

// The main file of the current project's sketch, or undefined (after telling
// the user) if it has none
export function inoFileName(): string | undefined {
  const found = findMainIno(Object.keys(files), projectName);
  if ("problem" in found) {
    alert(found.problem);
    return undefined;
  }
  return found.main;
}
