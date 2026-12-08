//! Petoi's upstream OpenCatEsp32 keeps its feet, whatever its random numbers.
//!
//! Upstream randomizes on purpose: every static posture is shifted by up to
//! 3 degrees (`protectiveShift`, so the gears do not always wear the same
//! spot) and some skills are mirrored at random, all from `esp_random`. So the
//! page's end-to-end test (`www/tests/upstream.spec.ts`) plays a different
//! draw every run, and once played one in which the robot went over. This
//! runs that test's skill sequence natively over many seeds of the emulated
//! RNG -- seeded, a run repeats exactly -- with the commands at times jittered
//! by up to a second either way, as a user typing them would, and holds every
//! run to the same checks as the page.
//!
//! The image is not committed. Build upstream at its git HEAD on the compile
//! service the simulator uses and point `UPSTREAM_BUILD` at the unzipped
//! result (the folder holding `OpenCatEsp32.ino.bin` and `symbols.txt`), as
//! for esp32rs's `upstream_skills`:
//!
//! ```sh
//! UPSTREAM_BUILD=$DIR cargo test --release --test upstream_seeds -- --ignored --nocapture
//! SEEDS=1-32 UPSTREAM_BUILD=$DIR cargo test --release --test upstream_seeds -- --ignored --nocapture
//! ```
//!
//! Each seed is ~140 simulated seconds. The seeds run in parallel, one per
//! core, and by default there are as many as cores: on an 8-core M-series
//! laptop each takes ~250 s with all eight running, so a run is ~4-5 minutes,
//! and every further eight seeds as long again.

use std::{collections::VecDeque, sync::Mutex, thread};

use bittle_x::{builder::build_bittle_x, can::build_beverage_can, control::BittleXEsp32Controller};
use gorilla_physics::{
    collision::halfspace::HalfSpace,
    hybrid::{control::ArticulatedController, mesh::URDFMeshes},
    na::{Vector3, vector},
    types::Float,
};

/// The page's substep (`simulator.run(60, 0)`)
const DT: Float = 1. / 60. / 60.;
/// The page test's skills: first through the poses and gaits, ending at rest
/// with the servos off, then the ones that must keep the robot on its feet.
const SKILLS: [&str; 9] = ["ksit", "kbalance", "khi", "kwkF", "kup", "kvtR", "kbkF", "d", "j"];
const UPRIGHT: [&str; 6] = ["kvtL", "ksit", "kbuttUp", "kup", "kjmp", "kup"];

/// What one command did, from when it was sent to the next one.
struct Window {
    command: String,
    /// The lowest the body's top pointed: the world z of its up axis
    lowest: Float,
    /// The most the body rolled about its long axis, in degrees
    max_roll: Float,
    /// Where its top pointed at the end
    end: Float,
    /// What the firmware printed, log lines left out
    reply: String,
}

/// A small generator for the timing jitter, so the test needs no RNG crate
struct XorShift(u64);
impl XorShift {
    /// Uniform in [-1, 1)
    fn jitter(&mut self) -> Float {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as Float / (1u64 << 53) as Float * 2. - 1.
    }
}

/// The start-up questions upstream asks on a first boot, answered as the page
/// test answers them: keep the calibration, skip the IMU calibration, skip
/// the assurance test. Each when it is asked: a reply sent early goes to the
/// wrong question, or is flushed.
const BOOT_ANSWERS: [(&str, &str); 3] = [
    ("calibration offsets? (Y/n)", "Y"),
    ("(IMU)? (Y/n)", "n"),
    ("assurance program? (Y/n)", "n"),
];
/// A boot that has not said "Ready!" by now is stuck
const BOOT_LIMIT: Float = 90.;

/// The skills and when they go in, from `start`: a skill every 8 s, then the
/// upright ones every 7 s, each moved by up to a second as a user typing them
/// would; and when the run ends
fn schedule(rng: &mut XorShift, start: Float) -> (VecDeque<(Float, String)>, Float) {
    let mut cmds = VecDeque::new();
    let mut t = start;
    for skill in SKILLS {
        cmds.push_back((t + rng.jitter(), skill.into()));
        t += 8.;
    }
    for skill in UPRIGHT {
        cmds.push_back((t + rng.jitter(), skill.into()));
        t += 7.;
    }
    (cmds, t)
}

fn run(seed: u64, app: &[u8], symbols: &str) -> Vec<Window> {
    let urdf = urdf_rs::read_from_string(&std::fs::read_to_string("robot.urdf").unwrap()).unwrap();
    let mut state = build_bittle_x(&mut URDFMeshes::empty(), &urdf);
    let mut controller = futures::executor::block_on(BittleXEsp32Controller::new());
    // As the page's Compile does: the built-in board, reflashed with the app.
    // Seeded after: reflashing powers the chip up afresh, RNG and all
    controller.reboot_esp32(app.to_vec(), symbols);
    controller.esp32.seed_rng(seed);
    state.set_controller(0, controller);
    state.add_articulated(build_beverage_can(&vector![0.2, 0.1, 0.]));
    state.add_halfspace(HalfSpace::new(Vector3::z_axis(), 0.));

    let mut rng = XorShift(seed.wrapping_mul(0x9E3779B97F4A7C15) | 1);
    let mut answered = [false; BOOT_ANSWERS.len()];
    // Filled once the firmware is ready
    let mut pending: VecDeque<(Float, String)> = VecDeque::new();
    let mut t_final: Option<Float> = None;
    let mut windows: Vec<Window> = vec![];
    let mut uart_mark = 0;
    let close = |w: &mut Window, uart: &str, mark: usize| {
        w.reply = uart[mark..]
            .lines()
            .filter(|l| !l.trim().is_empty() && !l.starts_with('['))
            .collect::<Vec<_>>()
            .join(" | ");
    };
    let mut s: usize = 0;
    while t_final.is_none_or(|end| (s as Float) * DT < end) {
        let t = s as Float * DT;
        // Booting: the console looked at every half second, as the page does
        if t_final.is_none() && s % 1800 == 0 {
            let uart = state.controllers[0].get_uart();
            for (i, (prompt, answer)) in BOOT_ANSWERS.iter().enumerate() {
                if !answered[i] && uart.contains(prompt) {
                    answered[i] = true;
                    state.controllers[0].send_uart(&format!("{answer}\n"));
                }
            }
            if uart.contains("Ready!") {
                let end;
                (pending, end) = schedule(&mut rng, t + 1.);
                t_final = Some(end);
            }
            assert!(t < BOOT_LIMIT, "seed {seed}: no \"Ready!\" in {BOOT_LIMIT} s: {uart}");
        }
        if pending.front().is_some_and(|(at, _)| t >= *at) {
            let (_, cmd) = pending.pop_front().unwrap();
            let uart = state.controllers[0].get_uart();
            if let Some(w) = windows.last_mut() {
                close(w, &uart, uart_mark);
            }
            uart_mark = uart.len();
            state.controllers[0].send_uart(&format!("{cmd}\n"));
            windows.push(Window { command: cmd, lowest: 1., max_roll: 0., end: 1., reply: String::new() });
        }
        state.step(DT, &vec![0.; 3]);
        if let Some(w) = windows.last_mut() {
            let rotation = state.articulated[0].bodies[0].pose.rotation;
            let up = (rotation * Vector3::z()).z;
            let roll = (rotation * Vector3::x()).z.clamp(-1., 1.).asin().to_degrees();
            w.lowest = w.lowest.min(up);
            w.max_roll = w.max_roll.max(roll.abs());
            w.end = up;
        }
        s += 1;
    }
    let uart = state.controllers[0].get_uart();
    if let Some(w) = windows.last_mut() {
        close(w, &uart, uart_mark);
    }
    windows
}

/// The page test's checks on the upright skills; what is wrong, if anything
fn faults(w: &Window) -> Vec<String> {
    let mut faults = vec![];
    if !w.reply.contains(w.command.trim_start_matches('k')) {
        faults.push(format!("no answer: {:?}", w.reply));
    }
    if w.reply.contains("Fall over") {
        faults.push("the firmware saw a fall".into());
    }
    if w.reply.split(" | ").any(|l| l.starts_with("dropped")) {
        faults.push("the firmware saw a drop".into());
    }
    if w.command == "kjmp" {
        // A jump rears the head up 50-65 degrees as it pushes off; what
        // counts is that it does not go over, and lands on its feet
        if w.lowest <= 0. {
            faults.push(format!("went over onto its back (up.z {:.2})", w.lowest));
        }
        if w.max_roll >= 45. {
            faults.push(format!("rolled onto its side ({:.0} deg)", w.max_roll));
        }
        if w.end <= 0.95 {
            faults.push(format!("did not land upright (up.z {:.2})", w.end));
        }
    } else if w.lowest <= 0.7 {
        // Sitting tilts the body some 30 degrees: up.z 0.87
        faults.push(format!("tipped over (up.z {:.2})", w.lowest));
    }
    faults
}

/// `SEEDS`: "a-b" or "a,b,c"; by default one per core, so they finish together
fn seeds() -> Vec<u64> {
    let cores = thread::available_parallelism().map_or(4, |n| n.get());
    let spec = std::env::var("SEEDS").unwrap_or(format!("1-{cores}"));
    match spec.split_once('-') {
        Some((a, b)) => (a.parse().unwrap()..=b.parse().unwrap()).collect(),
        None => spec.split(',').map(|s| s.trim().parse().unwrap()).collect(),
    }
}

#[test]
#[ignore = "needs an upstream OpenCatEsp32 build in UPSTREAM_BUILD; run with --release"]
fn upstream_keeps_its_feet_over_seeds() {
    let build = std::env::var("UPSTREAM_BUILD").expect("UPSTREAM_BUILD: a compiled upstream");
    let app = std::fs::read(format!("{build}/OpenCatEsp32.ino.bin")).unwrap();
    let symbols = std::fs::read_to_string(format!("{build}/symbols.txt")).unwrap();
    // The board's ROMs, bootloader and the robot are read where the page
    // fetches them. Once, before any thread starts: it is process-wide.
    std::env::set_current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/www/static")).unwrap();

    let queue = Mutex::new(seeds());
    let failed = Mutex::new(vec![]);
    let workers = thread::available_parallelism().map_or(4, |n| n.get());
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    // Taken in a statement of its own: a `while let` would
                    // hold the queue's lock through the run, one seed at a time
                    let next = queue.lock().unwrap().pop();
                    let Some(seed) = next else { break };
                    let start = std::time::Instant::now();
                    let windows = run(seed, &app, &symbols);
                    let upright = &windows[windows.len() - UPRIGHT.len()..];
                    let mut line = format!("seed {seed:3}:");
                    let mut bad = vec![];
                    for w in upright {
                        line += &format!("  {} {:+.2}", w.command, w.lowest);
                        for f in faults(w) {
                            bad.push(format!("seed {seed}, {}: {f}", w.command));
                        }
                    }
                    println!(
                        "{line}  ({:.0} s){}",
                        start.elapsed().as_secs_f64(),
                        if bad.is_empty() { "" } else { "  FAIL" }
                    );
                    failed.lock().unwrap().extend(bad);
                }
            });
        }
    });
    let failed = failed.into_inner().unwrap();
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}
