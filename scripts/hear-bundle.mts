/**
 * Talk to Friday's ears for the app being packaged (src/hear-pick.ts), into build/hear/<os>-<arch>, which electron-builder puts in
 * the app as Resources/hear (extraResources in package.json and scripts/oss-export.mts):
 *   Mac:      hear/hear.swift compiled with swiftc into friday-hear (Apple's speech recognition, on the Mac only), with hear/Info.plist
 *             linked in: macOS refuses speech recognition to a program without its usage line
 *   Windows:  hear/hear.ps1 as it is (System.Speech in Windows PowerShell; nothing to compile)
 *   Linux:    nothing: Friday hears with its own Whisper model
 * and "Lock the screen"'s helper beside it (src/runner/apart.ts), each built on its own system: apart/apart.c into friday-apart (signed with
 * the Mac app), apart/apart-linux.c into friday-apart, apart/apart-windows.cs into friday-apart.exe
 *
 *   npx tsx scripts/hear-bundle.mts                    this computer's system and chip
 *   FRIDAY_HEAR_TARGETS=mac-arm64,mac-x64,win-x64 npx tsx scripts/hear-bundle.mts
 *
 * Without swiftc (a Mac with no Xcode tools) the Mac part is skipped, saying so: that app hears with Whisper.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "hear");
const here = `${process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux"}-${os.arch()}`;
const targets = (process.env.FRIDAY_HEAR_TARGETS || here).split(",").map((t) => t.trim()).filter(Boolean);

let swiftc = "";
if (process.platform === "darwin") {
  try {
    execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" });
    swiftc = "xcrun";
  } catch {
    swiftc = "";
  }
}

for (const t of targets) {
  const [o, a] = t.split("-");
  const out = path.join(root, "build", "hear", t);
  rmSync(out, { recursive: true, force: true });
  if (o === "win") {
    mkdirSync(out, { recursive: true });
    copyFileSync(path.join(src, "hear.ps1"), path.join(out, "hear.ps1"));
    // Windows' own C# compiler, there since Windows 8. Built here, so nothing is compiled on anyone's own computer.
    const csc = path.join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const lock = process.platform === "win32" && existsSync(csc);
    if (lock) execFileSync(csc, ["/nologo", "/optimize+", `/out:${path.join(out, "friday-apart.exe")}`, path.join(root, "apart", "apart-windows.cs")], { stdio: "inherit" });
    console.log(`[hear] ${t}: hear.ps1${lock ? ", friday-apart.exe" : " (no friday-apart.exe: it is built on Windows)"}`);
    continue;
  }
  if (o === "linux") {
    // Whole in one file, so it runs on every Linux whatever its C library. Without a compiler for it here, "Lock the screen" isn't offered.
    const gcc = a === os.arch() ? "gcc" : a === "x64" ? "x86_64-linux-gnu-gcc" : "aarch64-linux-gnu-gcc";
    mkdirSync(out, { recursive: true });
    let lock = false;
    if (process.platform === "linux") {
      try {
        execFileSync(gcc, ["-O2", "-Wall", "-static", "-s", "-o", path.join(out, "friday-apart"), path.join(root, "apart", "apart-linux.c"), "-lpthread"], { stdio: "inherit" });
        lock = true;
      } catch (e) {
        console.log(`[hear] ${t}: ${(e as Error).message}`);
      }
    }
    console.log(`[hear] ${t}: ${lock ? "friday-apart" : "no friday-apart: it is built on Linux, with gcc"} (Friday hears with Whisper)`);
    continue;
  }
  if (!swiftc) {
    console.log(`[hear] ${t}: swiftc isn't here, so this Mac app hears with Whisper.`);
    continue;
  }
  mkdirSync(out, { recursive: true });
  const arch = a === "x64" ? "x86_64" : "arm64";
  execFileSync(swiftc, ["swiftc", "-O", "-target", `${arch}-apple-macos12.0`, "-o", path.join(out, "friday-hear"), "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", path.join(src, "Info.plist"), path.join(src, "hear.swift")], { stdio: "inherit" });
  if (!existsSync(path.join(out, "friday-hear"))) throw new Error(`[hear] ${t}: swiftc made nothing`);
  execFileSync("xcrun", ["clang", "-O2", "-Wall", "-target", `${arch}-apple-macos12.0`, "-o", path.join(out, "friday-apart"), path.join(root, "apart", "apart.c")], { stdio: "inherit" });
  console.log(`[hear] ${t}: friday-hear, friday-apart`);
}
