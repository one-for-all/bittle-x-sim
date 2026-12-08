// The physics engine and the robot are wasm (~8 MB), so they are imported
// only here, and dynamically, in initSimulator. A static import makes this
// module wait for the wasm, and with it every module that imports this one --
// index.ts, which wires the page's buttons -- so the buttons were on screen
// and did nothing until the download finished. Nothing else may import
// bittle-x or gorilla-physics-ui other than as types or dynamically.
import type { Simulator } from "gorilla-physics-ui";
import type { SimulatorHybrid } from "chimpanzee-ui";

let _simulator: Simulator | null = null;
let setReady!: (sim: Simulator) => void;
const simulatorReady = new Promise<Simulator>((resolve) => (setReady = resolve));

export const cameraPosition = {
  eye: { x: 0.0, y: -1.2, z: 0.4 },
  target: { x: 0.0, y: 0, z: 0.0 },
};

export async function initSimulator() {
  const [{ createBittleX }, { Simulator }] = await Promise.all([
    import("bittle-x"),
    import("gorilla-physics-ui"),
  ]);
  let interfaceSimulator = null;
  let showGrid = true;
  let simulator = new Simulator(interfaceSimulator, showGrid);
  simulator.showHalfspaces = false;

  createBittleX().then((state) => {
    simulator.addHybrid(state);
    simulator.updateHybrid();

    simulator.graphics.lookAt(cameraPosition);

    simulator.run(60, 0); // 10

    setSimulator(simulator);

    setInterval(() => {
      const realtimeRatio = document.getElementById("realtimeRatio");
      realtimeRatio.innerHTML =
        "realtime rate: " + simulator.realtimeRatio.toFixed(2);
    }, 500);

    const loadingUI = document.getElementById("loading");
    if (loadingUI) {
      loadingUI.remove();
    }
  });
}

function setSimulator(sim: Simulator) {
  _simulator = sim;
  setReady(sim);
  // A test hook, used by nothing on the page: the end-to-end tests (www/tests)
  // read the robot's joint angles through it, to see a skill move the legs
  (window as any).bittleTestSimulator = sim;
}

export function getSimulator(): Simulator | null {
  return _simulator;
}

// The pose the robot powers on in
export function setPowerOnPose(hybrid: SimulatorHybrid) {
  const targets = [135, 190, 190, 80, 80, 190, 80, 80, 190];
  for (let i = 0; i < targets.length; i++) {
    hybrid.set_joint_q?.(i + 1, targets[i] * (Math.PI / 180)); // skip first floating joint
  }
}

/// Reset the simulator and run a freshly compiled sketch, once the simulator
/// has loaded: a compile can finish before it has
export async function reset_simulator(ino_bin: Uint8Array, symbols: string) {
  const simulator = await simulatorReady;
  simulator.hybrid.reset();
  setPowerOnPose(simulator.hybrid);
  simulator.hybrid.reboot_esp32_controller(0, ino_bin, symbols);
}
