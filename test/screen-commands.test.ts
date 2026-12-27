// Commands that see the screen or use the mouse and keyboard past Friday's own tool (src/screen-commands.ts). Words only: nothing
// here is run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { screenCommand, screenOffWords, screenTool, type ScreenPlace } from "../src/screen-commands.js";
import { words } from "../src/guardrails.js";

const ps64 = (s: string) => Buffer.from(s, "utf16le").toString("base64");
const how = (cmd: string, at?: ScreenPlace) => screenCommand(cmd, at)?.how ?? null;

const SEE = [
  "screencapture -x /tmp/a.png",
  "/usr/sbin/screencapture -l 42 a.png",
  "cd /tmp && screencapture a.png; echo ok",
  "sh -c 'screencapture -x a.png'",
  `bash -lc "sleep 1 && screencapture a.png"`,
  "sudo -u me screencapture a.png",
  "env FOO=1 nohup screencapture a.png &",
  "timeout 5 screencapture a.png",
  "xcrun screencapture a.png",
  "echo $(screencapture -x a.png)",
  "if true; then screencapture a.png; fi",
  `osascript -e 'do shell script "screencapture -x /tmp/a.png"'`,
  "scrot a.png",
  "grim - | wl-copy",
  "maim -s a.png",
  "gnome-screenshot -f a.png",
  "import -window root a.png",
  "ffmpeg -f avfoundation -i 1 -frames:v 1 a.png",
  'ffmpeg -f avfoundation -framerate 30 -i "1:0" out.mp4',
  "ffmpeg -f x11grab -i :0.0 out.mp4",
  "ffmpeg -f gdigrab -i desktop out.mp4",
  "DISPLAY=:0 scrot a.png",
  `python3 -c "from PIL import ImageGrab; ImageGrab.grab().save('a.png')"`,
  `python3 - <<'PY'\nimport mss\nwith mss.mss() as s:\n    s.shot()\nPY`,
  `python3 -c "import subprocess; subprocess.run(['screencapture','-x','a.png'])"`,
  `node -e 'require("child_process").execSync("screencapture -x a.png")'`,
  `node -e 'require("child_process").execFile("screencapture", ["-x", "a.png"])'`,
  `swift - <<'EOF'\nimport CoreGraphics\nlet i = CGWindowListCreateImage(.infinite, .optionOnScreenOnly, kCGNullWindowID, [])\nEOF`,
  "cat > /tmp/s.sh <<'EOF'\nscreencapture -x a.png\nEOF\nsh /tmp/s.sh",
  "echo 'screencapture a.png' | sh",
  `powershell -Command "[System.Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$s)"`,
  `powershell -EncodedCommand ${ps64("$g.CopyFromScreen(0,0,0,0,$b.Size)")}`,
  `osascript -e 'tell application "System Events" to get name of every window of process "Mail"'`,
  `python3 -c "import subprocess; subprocess.run([\\"screencapture\\", \\"-x\\", \\"a.png\\"])"`,
  "f() { screencapture a.png; }; f",
  "function f { screencapture a.png; }; f",
  "S=screencapture; $S a.png",
  'S=/usr/sbin/screencapture && "${S}" -x a.png',
  "$(which screencapture) a.png",
  "`command -v screencapture` -x a.png",
  "find . -maxdepth 0 -exec screencapture -x a.png \\;",
  `python3 -c "import subprocess; cmd = ['screencapture', '-x', 'a.png']; subprocess.run(cmd)"`,
  `python3 - <<'PY'\nimport subprocess\ncmd = "screencapture -x a.png"\nsubprocess.run(cmd, shell=True)\nPY`,
  `node -e "const cp = require('child_process'); cp.exec('screencapture -x a.png')"`,
  "cat <<'EOF' > s.sh\nscreencapture -x a.png\nEOF\nsh s.sh",
  `out="$(python3 - <<'PY'\nfrom PIL import ImageGrab\nImageGrab.grab()\nPY\n)"`,
];
const DRIVE = [
  "cliclick c:100,200",
  "brew list cliclick || true; cliclick kp:return",
  "xdotool key ctrl+c",
  "xdotool search --name Firefox windowactivate key F5",
  "ydotool type hello",
  "wtype hi",
  `osascript -e 'tell application "System Events" to keystroke "a" using command down'`,
  `osascript -e 'tell application "System Events"' -e 'key code 36' -e 'end tell'`,
  `osascript -e 'tell application "System Events" to tell process "Mail" to click button 1 of window 1'`,
  `osascript <<'EOF'\ntell application "System Events"\n  tell process "Safari"\n    click menu item "Close" of menu "File" of menu bar 1\n  end tell\nend tell\nEOF`,
  `osascript -l JavaScript -e 'Application("System Events").keystroke("a")'`,
  `python3 -c "import pyautogui; pyautogui.click(10,10)"`,
  `uv run --with pyautogui python -c "import pyautogui; pyautogui.press('a')"`,
  `python3 - <<EOF\nfrom Quartz import *\nCGEventPost(kCGHIDEventTap, e)\nEOF`,
  `swift -e 'e.post(tap: .cghidEventTap)'`,
  `node -e 'const r = require("robotjs"); r.keyTap("a")'`,
  `powershell -c "$w = New-Object -ComObject wscript.shell; $w.SendKeys('a')"`,
  `pwsh -NoProfile -Command "[System.Windows.Forms.SendKeys]::SendWait('a')"`,
  `cmd /c powershell -Command "[U]::mouse_event(2,0,0,0,0)"`,
  // Plain ways round (review, 2026-12-25).
  `osascript -e "tell application \\"System Events\\" to keystroke \\"a\\""`,
  `osascript -e "tell application \\"System Events\\" to key code 36"`,
  `osascript -e "tell application \\"System Events\\" to tell process \\"Mail\\" to click button 1 of window 1"`,
  `/bin/zsh -lc "osascript -e 'tell application \\"System Events\\" to keystroke \\"a\\"'"`,
  `osascript -e $'tell application "System Events" to keystroke "it\\'s"'`,
  `python3 -c "import time, pyautogui as pg; pg.click(1, 1)"`,
  `python3 -c "import keyboard; keyboard.press_and_release('a')"`,
  `python3 -c "from mouse import click; click()"`,
  "echo it\\'s fine; cliclick c:1,1",
  "# don't worry\ncliclick c:1,1",
  "echo \"a\\\\\"; cliclick c:1,1; echo \"b\"",
  "find . -name x -exec cliclick c:1,1 \\;",
  `x=$(python3 -c "import pyautogui; print(pyautogui.click(1, 1))")`,
];
const FINE = [
  "xcrun simctl io booted screenshot a.png",
  "xcrun simctl io booted recordVideo a.mp4",
  "adb exec-out screencap -p > a.png",
  "adb shell input tap 100 200",
  "npx playwright screenshot https://example.com a.png",
  "node shot.mjs",
  "cat screencapture.md",
  "vim docs/screencapture.md",
  "grep -rn 'screencapture' src",
  `rg "keystroke|CGEventPost\\(" src`,
  `git commit -m "Refuse screencapture and xdotool key"`,
  `git commit -m "$(cat <<'EOF'\nscreencapture is refused\nEOF\n)"`,
  "echo screencapture",
  "which screencapture cliclick",
  "man screencapture",
  "brew install cliclick",
  "sudo apt-get install -y xdotool scrot",
  "screencapture --help",
  "xdotool getmouselocation",
  `osascript -e 'display notification "Done" with title "Build"'`,
  `osascript -e 'display notification "System Events keystroke" with title "x"'`,
  `osascript -e 'tell application "Music" to pause'`,
  `osascript -e 'tell application "Finder" to get name of every window'`,
  `osascript -e 'tell application "System Events" to get name of every process'`,
  `osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'`,
  "Xvfb :99 & DISPLAY=:99 scrot a.png",
  "xvfb-run scrot a.png",
  "docker run --rm x scrot a.png",
  "ssh box screencapture a.png",
  "ffmpeg -i in.mov out.mp4",
  "ffmpeg -f avfoundation -list_devices true -i ''",
  "ffmpeg -f avfoundation -i :0 voice.wav",
  "cat > notes.md <<'EOF'\nRun screencapture -x a.png\nEOF",
  "python3 -c 'print(\"pyautogui.click()\")' # words",
  // Ordinary scripts that were refused (review, 2026-12-25).
  `node -e "driver.findElement(By.id('q')).sendKeys('hi')"`,
  `node -e 'await el.SendKeys("hi")'`,
  `python3 -c "driver.find_element(By.ID, 'q').send_keys('hi')"`,
  `python3 - <<'PY'\nfrom selenium import webdriver\nel.sendKeys('hi')\nPY`,
  `powershell -c "$driver.FindElementById('q').SendKeys('hi')"`,
  `node -e "const r = new Robot('a'); r.greet()"`,
  `node -e "const m = /capture/.exec('screencapture -x')"`,
  `node -e "db.run('screencapture'); fn.call('xdotool key a')"`,
  `python3 -c "from keyboard import Layout; print(Layout())"`,
  `python3 -c "import mouse_events, mykeyboard"`,
  "vendor/bin/psr check",
  "npx spectacle build",
  "node_modules/.bin/spectacle build",
  "cat > Shot.swift <<'EOF'\nimport CoreGraphics\nlet i = CGWindowListCreateImage(.infinite, [], 0, [])\nEOF",
  "cat <<'EOF' > Shot.swift\nlet i = CGWindowListCreateImage(.infinite, [], 0, [])\nEOF\nswiftc Shot.swift -o shot",
  "tee Shot.swift <<EOF >/dev/null\nlet i = CGWindowListCreateImage(.infinite, [], 0, [])\nEOF",
  `python3 - <<'PY'\nopen("Shot.swift", "w").write("""\nlet i = CGWindowListCreateImage(.infinite, [], 0, [])\n""")\nPY`,
  `node -e "fs.writeFileSync('a.swift', 'CGWindowListCreateImage(x)')"`,
  `echo 'CGWindowListCreateImage(x)' > a.swift`,
  "import os",
  "convert a.png b.jpg",
  "npm test",
  "swiftc hear.swift -o hear",
  `Get-Content CopyFromScreen.md`,
];
test("a command that takes a picture of the screen or reads another app's windows is seen", () => {
  for (const c of SEE) assert.equal(how(c), "see", c);
});
test("a command that presses keys, moves the mouse or presses another app's buttons is seen", () => {
  for (const c of DRIVE) assert.equal(how(c), "drive", c);
});
test("simulators, emulators, browsers, other computers, notifications and mere mentions are left alone", () => {
  for (const c of FINE) assert.equal(how(c), null, c);
});

/** A word between double quotes, between single ones and as $'…', as a shell takes each back. */
const dq = (x: string) => `"${x.replace(/[\\"$`]/g, "\\$&")}"`;
const sq = (x: string) => `'${x.replace(/'/g, "'\\''")}'`;
const ansi = (x: string) => `$'${x.replace(/[\\']/g, "\\$&").replace(/\n/g, "\\n")}'`;
/** One command with nothing the shell itself reads in it: each of its words can be quoted another way and it is the same command. */
const simple = (c: string) => !/[|;&<>\n`#*{}~]|\$\w|\$\(|^\w+=/.test(c.replace(/'[^']*'/g, "")) || /^(osascript|python3|node|swift) [^\n]*$/.test(c);

test("every case the same however it is quoted, and inside a shell the ways the coding tools send one", () => {
  const table: [string[], "see" | "drive" | null][] = [[SEE, "see"], [DRIVE, "drive"], [FINE, null]];
  let n = 0;
  for (const [cases, want] of table)
    for (const c of cases) {
      const ways = [`/bin/zsh -lc ${dq(c)}`, `/bin/zsh -lc ${sq(c)}`, `bash -lc ${ansi(c)}`, `sh -c ${dq(`bash -c ${sq(c)}`)}`];
      if (simple(c)) for (const q of [dq, sq, ansi]) ways.push(words(c).map((w, i) => (i && !/^[<>#&]/.test(w) ? q(w) : w)).join(" "));
      for (const w of ways) (n++, assert.equal(how(w), want, `${w}\n  from: ${c}`));
      assert.equal(screenTool("shell", { command: ["/bin/zsh", "-lc", c] })?.how ?? null, want, c);
    }
  assert.ok(n > 500, String(n));
});

test("a script file is read before it runs, whatever it is written in, and one that can't be read is let by", () => {
  const files: Record<string, string> = {
    "grab.py": "import pyautogui\npyautogui.screenshot('a.png')\n",
    "./grab.sh": "#!/bin/bash\nset -e\nscreencapture -x a.png\n",
    "/tmp/run": "#!/usr/bin/env python3\nfrom pynput.keyboard import Controller\n",
    "x.applescript": 'tell application "System Events" to keystroke "a"',
    "p.ps1": "Add-Type -AssemblyName System.Windows.Forms\n[System.Windows.Forms.SendKeys]::SendWait('a')\n",
    "page.mjs": "import { chromium } from 'playwright'\nawait page.keyboard.press('Enter')\nawait page.screenshot({ path: 'a.png' })\n",
    "talk.py": "# we don't use pyautogui.click() here\nprint('hi')\n",
  };
  const at: ScreenPlace = { read: (f) => files[f] ?? null };
  assert.equal(how("python3 grab.py", at), "drive");
  assert.equal(how("./grab.sh", at), "see");
  assert.equal(how("bash ./grab.sh", at), "see");
  assert.equal(how("/tmp/run --now", at), "drive");
  assert.equal(how("osascript x.applescript", at), "drive");
  assert.equal(how("powershell -File p.ps1", at), "drive");
  assert.equal(how("node page.mjs", at), null, "a browser's keys and screenshots are a page's");
  assert.equal(how("python3 talk.py", at), null, "a comment isn't a call");
  assert.equal(how("python3 gone.py", at), null);
  assert.equal(how("cat grab.py", at), null, "read, not run");
  assert.equal(how("python3 -c 'import keyboard; keyboard.press(1)'", { read: (f) => (f === "keyboard.py" ? "def press(k): pass" : null) }), null, "a module of the project's own");
  assert.equal(how("cd tools && python3 shot.py", { read: (f) => (f === "tools/shot.py" ? files["grab.py"]! : null) }), "drive", "named from where the line went");
});

test("a Linux command on the person's own display counts, one on another doesn't", () => {
  assert.equal(how("DISPLAY=:1 xdotool key a", { display: ":1" }), "drive");
  assert.equal(how("export DISPLAY=:77; xdotool key a", { display: ":1" }), null);
});

test("a tool's call: the shells, a connector made for the screen, one that runs AppleScript, and not a browser's", () => {
  assert.equal(screenTool("Bash", { command: "screencapture a.png" })?.what, "screencapture");
  assert.equal(screenTool("shell", { command: ["bash", "-lc", "screencapture a.png"] })?.how, "see");
  assert.equal(screenTool("PowerShell", { command: "$w.SendKeys('a')" })?.how, "drive");
  assert.equal(screenTool("mcp__computer-use__left_click", {})?.how, "drive");
  assert.equal(screenTool("mcp__peekaboo__see", {})?.how, "drive");
  assert.equal(screenTool("mcp__macos__run_applescript", { script: 'tell application "System Events" to keystroke "a"' })?.how, "drive");
  assert.equal(screenTool("mcp__macos__run_applescript", { script: 'display notification "x"' }), null);
  assert.equal(screenTool("mcp__claude-in-chrome__computer", { action: "screenshot" }), null);
  assert.equal(screenTool("mcp__playwright__browser_take_screenshot", {}), null);
  assert.equal(screenTool("mcp__friday__computer", { action: "screenshot" }), null, "Friday's own asks for itself");
  assert.equal(screenTool("Write", { file_path: "a.sh", content: "screencapture a.png" }), null);
});

test("the refusal names what it was, what to use instead, and who can turn it on", () => {
  const w = screenOffWords({ how: "see", what: "screencapture" });
  for (const said of ["screencapture", "preview_screenshot", "simctl", "Settings › Permissions", "Don't try another way"]) assert.ok(w.includes(said), said);
  assert.doesNotMatch(w, /—/);
});

test("long and odd lines are judged quickly", () => {
  const many = (x: string, n: number) => x.repeat(n);
  const lines: Record<string, string> = {
    words: many("a ", 50_000), subs: many("$(", 5_000), quotes: many("'", 9_999), spaces: `echo a${many(" ", 50_000)}b`, trailing: `echo a${many(" ", 50_000)}`, tabs: many("\t", 50_000),
    newlines: many("\n", 50_000), blankLines: many(" \n", 50_000), brackets: many("{ ", 50_000), closers: many(" }", 50_000), backslashes: many("\\", 50_000), ticks: many("`", 50_000),
    heredoc: `python3 - <<'E'\n${many("x = 1\n", 20_000)}E`, openDocs: many("cat <<E\n", 20_000), docOfSpaces: `cat > a <<'E'\n${many(" ", 100_000)}\nE`,
    comments: `node -e '${many("/*", 125_000)}'`, comment: `node -e '/*${many("x", 250_000)}'`, psComments: `powershell -c "${many("<#", 100_000)}"`, asComments: `osascript -e '${many("(*", 100_000)}'`,
    pySpaces: `python3 -c '${many(" ", 50_000)}x'`, pyDocs: `python3 -c '${many('"', 100_001)}'`, imports: `python3 -c 'import ${many("a, ", 50_000)}'`, mss: `python3 -c '${many("pyscreenshot ", 20_000)}'`,
    runs: `python3 -c '${many("run([", 40_000)}'`, starts: `node -e '${many("exec(`", 40_000)}'`, tells: many('tell application "System Events" ', 3_000), windows: `osascript -e '${many('tell application "System Events" windows ', 3_000)}'`,
    shells: `osascript -e '${many('do shell script "', 20_000)}'`, vars: many("S=1; $S;", 10_000),
  };
  for (const [name, c] of Object.entries(lines)) {
    const t0 = Date.now();
    screenCommand(c);
    assert.ok(Date.now() - t0 < 1_000, `${name}: ${Date.now() - t0} ms`);
  }
});
