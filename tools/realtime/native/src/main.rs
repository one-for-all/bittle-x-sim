//! Native stand-in for the browser run loop: the scene `createBittleX` builds
//! (robot, ESP32 board, can, ground), stepped at the substep
//! `simulator.run(60, 0)` uses (1/3600 s), with bittle-x-sim's own sources
//! compiled in through #[path]. See ../README.md.
//!
//! Usage: bittle-realtime [sim seconds] [time:command ...]
//!   e.g. bittle-realtime 8 4.0:kwkF
//! A command `@tip<degrees>` instead tips the robot over about its long axis
//! (`builder::tip_over`): @tip90 onto its left side, @tip-90 its right, @tip180
//! its back. e.g. bittle-realtime 12 4.0:@tip180
//! Env: QUIET=1 (totals only), UART=1 (print the console), NOCAN=1,
//!      TRACE=1 (body attitude every half second; TRACE=<seconds> for another
//!      period; JOINTS=1 adds the joint angles, UART_LIVE=1 the console as it
//!      comes), SLOPE=<roll>,<pitch> (tilted ground, degrees), STATIC_DIR=<dir> (images from there instead of www/static),
//!      REFLASH=<dir> (upload the app in <dir>, OpenCatEsp32.ino.bin and
//!      symbols.txt, as the page's Compile does), SEED=<n> (seed the emulated
//!      esp_random, so a run repeats), LOWEST=1 (after each command, the lowest
//!      the body's top pointed until the next one).
#![allow(dead_code, unused_imports)]

#[path = "../../../../src/can.rs"]
mod can;
#[path = "../../../../src/builder.rs"]
mod builder;
#[path = "../../../../src/control/mod.rs"]
mod control;

use std::time::Instant;

use gorilla_physics::{
    collision::halfspace::HalfSpace, hybrid::control::ArticulatedController,
    hybrid::mesh::URDFMeshes, hybrid::profile::PHASE_NAMES, na::Vector3, na::vector,
    types::Float,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let t_final: Float = args.get(1).map(|s| s.parse().unwrap()).unwrap_or(6.0);
    // "t:cmd" pairs, e.g. 3.0:kwkF
    let cmds: Vec<(Float, String)> = args
        .iter()
        .skip(2)
        .map(|a| {
            let (t, c) = a.split_once(':').unwrap();
            (t.parse().unwrap(), c.to_string())
        })
        .collect();
    let quiet = std::env::var("QUIET").is_ok();

    // Everything is read from where the page fetches it.
    // STATIC_DIR=<dir> boots another copy of that tree instead, e.g. ../../../docs for
    // what is deployed.
    let static_dir = std::env::var("STATIC_DIR")
        .unwrap_or(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../www/static").to_string());
    std::env::set_current_dir(static_dir).unwrap();
    let urdf_file = std::fs::read_to_string("robot.urdf").unwrap();
    let urdf = urdf_rs::read_from_string(&urdf_file).unwrap();
    let mut meshes = URDFMeshes::empty();
    let mut state = builder::build_bittle_x(&mut meshes, &urdf);

    let mut controller =
        futures::executor::block_on(control::BittleXEsp32Controller::new());
    // SEED=<n>: the emulated hardware RNG (esp_random) repeats the same
    // numbers, so a run can be repeated. Unseeded it draws from the host, and
    // firmware that randomizes (upstream shifts every static posture by up to
    // 3 degrees, and mirrors some skills at random) differs run to run.
    // REFLASH=<dir>: as the page's Compile does, upload the app in <dir>
    // (OpenCatEsp32.ino.bin and symbols.txt) onto the board before it starts
    if let Ok(dir) = std::env::var("REFLASH") {
        let app = std::fs::read(format!("{dir}/OpenCatEsp32.ino.bin")).unwrap();
        let symbols = std::fs::read_to_string(format!("{dir}/symbols.txt")).unwrap();
        controller.reboot_esp32(app, &symbols);
    }
    if let Ok(seed) = std::env::var("SEED") {
        controller.esp32.seed_rng(seed.parse().unwrap());
    }
    state.set_controller(0, controller);
    if std::env::var("NOCAN").is_err() {
        let can = can::build_beverage_can(&vector![0.2, 0.1, 0.]);
        state.add_articulated(can);
    }
    // SLOPE=<roll>,<pitch>: the ground tilted, in degrees, about the robot's
    // long axis (its left side up for a positive roll) and then across it
    // (its head up for a positive pitch), through the point it stands on
    let ground = match std::env::var("SLOPE") {
        Ok(slope) => {
            let (roll, pitch) = slope.split_once(',').unwrap();
            let (roll, pitch): (Float, Float) = (roll.parse().unwrap(), pitch.parse().unwrap());
            // The body's long axis lies along world x with its head toward
            // -x, and its left side toward -y
            let tilt = gorilla_physics::na::UnitQuaternion::from_euler_angles(
                -roll.to_radians(),
                pitch.to_radians(),
                0.,
            );
            let normal = gorilla_physics::na::Unit::new_normalize(tilt * Vector3::z());
            HalfSpace::new(normal, normal.dot(&vector![0., -0.1, 0.]))
        }
        Err(_) => HalfSpace::new(Vector3::z_axis(), 0.),
    };
    state.add_halfspace(ground);

    let dt: Float = 1. / 60. / 60.;
    let steps = (t_final / dt).round() as usize;
    let window = 1800; // 0.5 sim s
    let input = vec![0.; 3];

    // TRACE=1 traces every half second, TRACE=<seconds> at that period
    let trace_every: Option<usize> = std::env::var("TRACE").ok().map(|v| match v.parse::<Float>() {
        Ok(p) if p > 0. && p != 1. => ((p / dt).round() as usize).max(1),
        _ => window,
    });

    // UART_LIVE=1: print the console as it comes, between the trace lines
    let uart_live = std::env::var("UART_LIVE").is_ok();
    let mut uart_seen = 0;

    // LOWEST=1: after each command, the lowest the body's top pointed (the
    // world z of its up axis, as the page's upstream test samples it) until
    // the next command or the end
    let lowest_on = std::env::var("LOWEST").is_ok();
    let mut lowest: Option<(String, Float, Float)> = None; // command, its time, lowest up.z
    let report_lowest = |l: &Option<(String, Float, Float)>| {
        if let Some((cmd, at, up)) = l {
            println!("lowest {cmd:<8} at t={at:6.2}  up.z={up:+.3}");
        }
    };

    let start = Instant::now();
    let mut wstart = Instant::now();
    let mut next_cmd = 0;
    for s in 0..steps {
        let t = s as Float * dt;
        while next_cmd < cmds.len() && t >= cmds[next_cmd].0 {
            let cmd = &cmds[next_cmd].1;
            if lowest_on {
                report_lowest(&lowest);
                lowest = Some((cmd.clone(), t, 1.));
            }
            if let Some(degrees) = cmd.strip_prefix("@tip") {
                let degrees: Float = degrees.parse().unwrap();
                builder::tip_over(&mut state, degrees.to_radians());
            } else {
                // newline-terminated, as the page's motion buttons send them
                state.controllers[0].send_uart(&format!("{cmd}\n"));
            }
            next_cmd += 1;
        }
        state.step(dt, &input);
        if let Some((_, _, up)) = lowest.as_mut() {
            let z = (state.articulated[0].bodies[0].pose.rotation * Vector3::z()).z;
            *up = up.min(z);
        }
        if let Some(every) = trace_every {
            if (s + 1) % every == 0 {
                // Where the body's top (z), head (-y) and left side (+x) point,
                // in the world: pitch is the head's elevation, roll the left
                // side's, both in degrees
                let rotation = state.articulated[0].bodies[0].pose.rotation;
                let up = rotation * Vector3::z();
                let head = rotation * -Vector3::y();
                let left = rotation * Vector3::x();
                println!(
                    "  t={:6.2} up.z={:+.2} head.z={:+.2} pitch={:+6.1} roll={:+6.1} height={:.3}",
                    (s + 1) as Float * dt,
                    up.z,
                    head.z,
                    head.z.clamp(-1., 1.).asin().to_degrees(),
                    left.z.clamp(-1., 1.).asin().to_degrees(),
                    state.articulated[0].bodies[0].pose.translation.z
                );
                if uart_live {
                    // the console's output since the last trace line, so it
                    // can be read against the attitude
                    let uart = state.controllers[0].get_uart();
                    if uart.len() > uart_seen {
                        for line in uart[uart_seen..].lines() {
                            if !line.contains("DPORT") && !line.trim().is_empty() {
                                println!("  > {line}");
                            }
                        }
                        uart_seen = uart.len();
                    }
                }
                if std::env::var("JOINTS").is_ok() {
                    // head, then the legs' shoulder and knee pairs as
                    // `build_bittle_x` orders them, in degrees
                    let q = state.articulated[0].q();
                    let angles: Vec<String> =
                        (7..q.len()).map(|i| format!("{:5.0}", q[i].to_degrees())).collect();
                    println!("    q {}", angles.join(" "));
                }
            }
        }
        if (s + 1) % window == 0 {
            let wall = wstart.elapsed().as_secs_f64();
            let (totals, n) = state.profile.take();
            if !quiet {
                let mut parts: Vec<(usize, Float)> = totals.iter().cloned().enumerate().collect();
                parts.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
                let top: Vec<String> = parts
                    .iter()
                    .take(5)
                    .map(|(i, ms)| format!("{} {:.0}us", PHASE_NAMES[*i], 1000. * ms / n as Float))
                    .collect();
                println!(
                    "t={:5.2} rt={:.2} step={:.0}us | {}",
                    (s + 1) as Float * dt,
                    (window as Float * dt) / wall,
                    1e6 * wall / window as f64,
                    top.join(", ")
                );
            }
            wstart = Instant::now();
        }
    }
    report_lowest(&lowest);
    let wall = start.elapsed().as_secs_f64();
    println!(
        "TOTAL sim {:.2}s wall {:.2}s realtime {:.3}",
        t_final,
        wall,
        t_final / wall
    );

    // Fingerprint the outcome so an optimisation can be checked to leave the
    // trajectory and the firmware's output untouched.
    let body = &state.articulated[0].bodies[0];
    println!(
        "pose t=[{:.12}, {:.12}, {:.12}] r=[{:.12}, {:.12}, {:.12}, {:.12}]",
        body.pose.translation.x,
        body.pose.translation.y,
        body.pose.translation.z,
        body.pose.rotation.i,
        body.pose.rotation.j,
        body.pose.rotation.k,
        body.pose.rotation.w
    );
    let can_body = &state.articulated[state.articulated.len() - 1].bodies[0];
    println!(
        "can t=[{:.12}, {:.12}, {:.12}]",
        can_body.pose.translation.x, can_body.pose.translation.y, can_body.pose.translation.z
    );
    if std::env::var("LEGS").is_ok() {
        // where each leg's knee and the shank frame sit, in the body's frame
        // (x left, y toward the tail, z up), in mm
        let body = state.articulated[0].bodies[0].pose;
        for i in 1..state.articulated[0].bodies.len() {
            let p = body
                .rotation
                .inverse_transform_vector(&(state.articulated[0].bodies[i].pose.translation - body.translation));
            println!("body {i} at x={:+.1} y={:+.1} z={:+.1}", 1e3 * p.x, 1e3 * p.y, 1e3 * p.z);
        }
    }
    let uart = state.controllers[0].get_uart();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in uart.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    println!("uart len {} hash {:016x}", uart.len(), h);
    if std::env::var("UART").is_ok() {
        println!("{}", uart);
    }
}
