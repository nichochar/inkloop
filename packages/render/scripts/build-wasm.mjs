// Rebuilds wasm/inkloop_typst.wasm from wasm/src (Rust). The .wasm is committed,
// so this only runs when the engine changes. Needs rustup; the pinned toolchain
// and the wasm32 target come from wasm/rust-toolchain.toml and are installed on
// first use.
import { execFileSync } from "node:child_process";
import { copyFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const crate = join(dirname(fileURLToPath(import.meta.url)), "..", "wasm");
execFileSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown"], { cwd: crate, stdio: "inherit" });
const out = join(crate, "inkloop_typst.wasm");
copyFileSync(join(crate, "target/wasm32-unknown-unknown/release/inkloop_typst.wasm"), out);
console.log(`${out}: ${(statSync(out).size / 1048576).toFixed(1)} MiB`);
