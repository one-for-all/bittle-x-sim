// Import shared CSS
import "chimpanzee-ui/css";

import {
  initSimulator,
  getSimulator,
  cameraPosition,
  setPowerOnPose,
  reset_simulator,
} from "./sim";
import { initProjectFiles, defaultProject } from "./files";
import { setupDevTools } from "./devTools";
import {
  createSerialMonitorPanel,
  setupResize,
  updateUIforMode,
  createMotionButton,
  setupWasdControls,
  setupEditor,
  editorIsFocused,
  openFile,
  inoFileName,
  setupExplorerToggle,
  setupDownload,
  setupCompile,
  compileServiceFor,
  setupResetButton,
  setupModeToggleButton,
  setupProjectDialog,
  setupUpload,
  isPhoneUA,
} from "chimpanzee-ui";

if (isPhoneUA()) {
  document.getElementById("explorer")?.classList.add("hidden");
  document.getElementById("editorContainer")!.style.flex = `0 0 10px`;
}

updateUIforMode();
setupResize();

initSimulator();
const panel = createSerialMonitorPanel({ getSimulator });

initProjectFiles();
setupEditor();
openFile(inoFileName());
setupExplorerToggle();
setupUpload();
setupDownload("bittle_x_project.zip");
setupProjectDialog({ defaultProject });

// The compile service, by where the page is served from: localhost uses the
// local compile API container on :8091, the staging site the staging service
// (esp32-compiler's `build.sh --staging`), and anything else chimpanzee-ui's
// default, the production service
setupCompile({
  apiBaseUrl: compileServiceFor({
    localhost: "http://localhost:8091",
    "bittle-x-sim-staging.pages.dev":
      "https://esp32-compile-api-v2-0-12-staging-452188812531.us-central1.run.app",
  }),
  onCompiled: reset_simulator,
});

// reset() zeroes every joint, so put the robot back in the power-on pose and
// stop the firmware
setupResetButton(
  { getSimulator },
  (hybrid) => {
    setPowerOnPose(hybrid);
    hybrid.reboot_code_controller?.(0, "");
  },
  cameraPosition,
);
setupModeToggleButton();

setupWasdControls(
  { getSimulator },
  {
    forward: "ktrF",
    left: "kvtL",
    backward: "kbk",
    right: "kvtR",
    stand: "kup",
    recover: "krc",
  },
  { isTypingElsewhere: editorIsFocused },
);

if (DEV_TOOLS) {
  setupDevTools();
}

const motions = [
  { payload: "kvtF", label: "Step" },
  { payload: "kvtL", label: "SpinLeft" },
  { payload: "kvtR", label: "SpinRight" },
  { payload: "kwkF", label: "WalkForward" },
  { payload: "kwkL", label: "WalkLeft" },
  { payload: "kwkR", label: "WalkRight" },
  { payload: "kbkF", label: "Back" },
  { payload: "kbkL", label: "BackLeft" },
  { payload: "kbkR", label: "BackRight" },
  { payload: "ktrF", label: "TrotForward" },
  { payload: "ktrL", label: "TrotLeft" },
  { payload: "ktrR", label: "TrotRight" },
  { payload: "kcrF", label: "CrawlForward" },
  { payload: "kcrL", label: "CrawlLeft" },
  { payload: "kcrR", label: "CrawlRight" },
  { payload: "kgpF", label: "StrideForward" },
  { payload: "kgpL", label: "StrideLeft" },
  { payload: "kgpR", label: "StrideRight" },
  { payload: "kphF", label: "PushForward" },
  { payload: "kphL", label: "PushLeft" },
  { payload: "kphR", label: "PushRight" },
  { payload: "kmw", label: "Moonwalk" },
  { payload: "kup", label: "Stand" },
  { payload: "kbalance", label: "Balance" },
  { payload: "ksit", label: "Sit" },
  { payload: "kstr", label: "Stretch" },
  { payload: "kbuttUp", label: "ButtUp" },
  { payload: "kcalib", label: "Calibration" },
  { payload: "khds", label: "Handstand" },
  { payload: "kbx", label: "Boxing" },
  { payload: "kflipD", label: "Backflip" },
  { payload: "kflipF", label: "Frontflip" },
  { payload: "kjmp", label: "Jump" },
  { payload: "khi", label: "Hi" },
  { payload: "khsk", label: "Handshake" },
  { payload: "kfiv", label: "HighFive" },
  { payload: "khg", label: "Hug" },
  { payload: "khu", label: "HandsUp" },
  { payload: "knd", label: "Nod" },
  { payload: "kcmh", label: "ComeHere" },
  { payload: "kgdb", label: "GoodBoy" },
  { payload: "kchr", label: "Cheers" },
  { payload: "kpee", label: "Pee" },
  { payload: "ksnf", label: "Sniff" },
  { payload: "kck", label: "Check" },
  { payload: "kdg", label: "Dig" },
  { payload: "kang", label: "Angry" },
  { payload: "kscrh", label: "Scratch" },
  { payload: "kwh", label: "WaveHead" },
  { payload: "ktbl", label: "BeTable" },
  { payload: "kpd", label: "PlayDead" },
  { payload: "krl", label: "Roll" },
  { payload: "krc", label: "Recover" },
  { payload: "kpu", label: "PushUp" },
  { payload: "kpu1", label: "PushUp1Hand" },
  { payload: "kkc", label: "Kick" },
  { payload: "klpov", label: "LeapOver" },
  { payload: "kts", label: "TestServo" },
];
for (const { payload, label } of motions) {
  createMotionButton({ getSimulator }, payload, label);
}
