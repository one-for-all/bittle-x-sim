import JSZip from "jszip";
import { files, findMainIno, projectName } from "./files";

export function setupDownload() {
  document
    .getElementById("downloadButton")!
    .addEventListener("click", async () => {
      const zip = new JSZip();

      for (const [filename, fileEntry] of Object.entries(files)) {
        zip.file(filename, fileEntry.content);
      }

      const content = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(content);
      const a = document.createElement("a");

      // Named after the sketch, if it has one; no need to complain if not
      const found = findMainIno(Object.keys(files), projectName);
      a.download =
        "main" in found
          ? found.main.replace(/\.ino$/, ".zip")
          : "bittle_x_project.zip";

      document.body.appendChild(a);
      a.href = url;
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
}
