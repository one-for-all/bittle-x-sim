import { initFiles, FileEntry } from "chimpanzee-ui";
import readme from "./assets/README.md";
import default_ino from "./assets/default.ino";
import config_h from "./assets/config.h";
import motion_h from "./assets/motion.h";
import walk_h from "./assets/walk.h";
import turn_h from "./assets/turn.h";

// The starter project the "New Project" button makes
export const defaultProject: Record<string, FileEntry> = {
  "main.ino": { content: default_ino, language: "cpp" },
  "config.h": { content: config_h, language: "cpp" },
  "motion.h": { content: motion_h, language: "cpp" },
  "walk.h": { content: walk_h, language: "cpp" },
  "turn.h": { content: turn_h, language: "cpp" },
};

// Load the README and the OpenCatEsp32 sources into the shared file store
export function initProjectFiles() {
  const entries: Record<string, FileEntry> = {
    "README.md": { content: readme, language: "markdown" },
  };

  // Arguments: (Directory, Search Subdirectories?, Regex to match files)
  const filesContext = require.context(
    "./assets/OpenCatEsp32",
    true,
    /\.(cpp|c|h|hpp|ino)$/i,
  );
  filesContext
    .keys()
    .sort((a, b) => a.localeCompare(b))
    .forEach((key) => {
      // 'key' looks like: "./main.cpp" or "./utils/config.h"
      // filesContext(key) returns the raw string content (via the asset/source rule)
      entries[key.replace(/^\.\//, "")] = {
        content: filesContext(key),
        language: "cpp",
      };
    });

  initFiles(entries);
}
