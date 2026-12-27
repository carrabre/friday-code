import { execs, SHELL, WRAPPER_VALUE } from "./guardrails.js";
import { asLine, mapHeredocs, pieces, substitutions, words } from "./shell-words.js";

/**
 * Whether a command sees this computer's screen, or uses its mouse and keyboard, some other way than Friday's own `computer` tool
 * (asked for 2026-12-24: "Let agents use the screen" was off, and agents drove the Mac with System Events, CoreGraphics and
 * screencapture). The runner asks this of every command a coding tool puts to it (runner.ts screenHeld), in every mode, for the
 * person's own agents and the crew alike: refused while the switch is off, asked for as the `computer` tool is while it is on.
 *
 * It reads words, so it catches what an agent writes plainly, through the shells, languages and script files it is written in. It is
 * no wall: a program built to hide it, or one that does it as part of something else (a package's script, an app's own shortcut),
 * gets by. On a Mac the wall is macOS's own permission (runner/apart.ts).
 *
 * What it must let by, since agents do it all day: a simulator's or an emulator's picture (simctl, adb), a browser's (Playwright), a
 * notification or an app's own AppleScript, another computer's screen (ssh, docker, a virtual display), and any command that only
 * names one of these (grep, git, a file called screencapture.md).
 */
export interface ScreenUse {
  /** see: takes a picture of it, or reads what is on it. drive: the mouse, the keys, another app's buttons. */
  how: "see" | "drive";
  /** What does it, as its refusal and the card say it: "screencapture", "keystrokes through System Events". */
  what: string;
}

export interface ScreenPlace {
  /** The text of a script file about to be run, by the path as the command names it; null when it can't be read. */
  read?: (file: string) => string | null;
  /** The display the person is at (Linux's DISPLAY): a command given another one draws on that. */
  display?: string;
}

const see = (what: string): ScreenUse => ({ how: "see", what });
const drive = (what: string): ScreenUse => ({ how: "drive", what });

/** Programs that take a picture or a video of the screen, whatever they are given. */
const SEES = /^(screencapture|peekaboo|scrot|grim|grimshot|hyprshot|maim|gnome-screenshot|spectacle|flameshot|xwd|ksnip|shutter|xfce4-screenshooter|mate-screenshot|deepin-screenshot|wf-recorder|wl-screenrec|gpu-screen-recorder|recordmydesktop|simplescreenrecorder|byzanz-record|kazam|x11vnc|wayvnc|snippingtool|psr)$/i;
/** Of those and the next, names other things have too (an npm package, a project's own vendor/bin/psr): only as an installed program. */
const SHARED_NAME = /^(spectacle|shutter|grim|maim|kazam|psr|xte|dotool)$/i;
/** Programs that press keys and move the mouse. */
const DRIVES = /^(cliclick|xdotool|ydotool|wtype|dotool|dotoolc|xte|xvkbd|kdotool|autokey-run|autohotkey(?:32|64|u32|u64)?|autoit3)$/i;
/** What those say of a window or the pointer without touching either. */
const XDO_ASKS = /^(getmouselocation|getactivewindow|getwindowfocus|getwindowname|getwindowgeometry|getwindowpid|getdisplaygeometry|search|version|help)$/;
/** Runs its command somewhere that isn't this computer's screen. */
const ELSEWHERE = /^(ssh|docker|podman|nerdctl|kubectl|limactl|colima|orb|vagrant|multipass|xvfb-run|adb|simctl)$/;
/** Only reads or writes the words it is given: a script in one of its arguments isn't run. */
const ONLY_WORDS = /^(echo|printf|cat|grep|egrep|fgrep|rg|ag|ack|git|gh|sed|awk|head|tail|less|more|wc|ls|find|fd|cp|mv|rm|mkdir|touch|tee|diff|which|where|whereis|type|man|brew|apt|apt-get|dnf|pacman|npm|pnpm|yarn|pip|pip3|open|code|jq|tr|cut|sort|uniq|test|\[|select-string|sls|findstr|get-content|gc|set-content|add-content|out-file|write-output|write-host|get-command|gcm|get-help)$/i;

const LANG: Record<string, "py" | "js" | "ps" | "as" | "swift" | "other"> = { python: "py", pythonw: "py", uv: "py", py: "py", node: "js", bun: "js", deno: "js", tsx: "js", "ts-node": "js", ruby: "other", perl: "other", php: "other", swift: "swift", osascript: "as", powershell: "ps", pwsh: "ps" };
/** Where each is handed its script on the command line. */
const INLINE = /^(-[a-zA-Z]{0,8}[ceE]|-p|-pe|--eval|--print|-r|eval|-command|-c(?:o(?:m(?:m(?:a(?:n)?)?)?)?)?)$/i;

type Lang = (typeof LANG)[string];
/** A script with its comments out: `code` as written, `bare` with each string as its number (`"3"`) in `strs`. */
interface Script {
  code: string;
  bare: string;
  strs: { q: string; text: string }[];
}
/** Once through the text, however it is written: a quote or comment never closed is looked for once. */
function readScript(text: string, lang: Lang): Script {
  const strs: Script["strs"] = [];
  let code = "";
  let bare = "";
  const none = new Set<string>();
  const until = (mark: string, from: number) => {
    if (none.has(mark)) return -1;
    const e = text.indexOf(mark, from);
    if (e < 0) none.add(mark);
    return e;
  };
  const slashes = lang === "js" || lang === "swift" || lang === "other";
  const hashes = lang === "py" || lang === "ps" || lang === "other" || lang === "as";
  const long: [string, string] | null = lang === "ps" ? ["<#", "#>"] : lang === "as" ? ["(*", "*)"] : slashes ? ["/*", "*/"] : null;
  const esc = lang === "ps" ? "`" : "\\";
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    const fresh = i === 0 || /\s/.test(text[i - 1]!);
    if (long && text.startsWith(long[0], i)) {
      const e = until(long[1], i + 2);
      if (e >= 0) {
        i = e + 2;
        continue;
      }
    }
    if ((slashes && c === "/" && text[i + 1] === "/" && text[i - 1] !== ":" && text[i - 1] !== "\\") || (hashes && c === "#" && (lang === "py" || fresh)) || (lang === "as" && fresh && text.startsWith("--", i))) {
      const e = text.indexOf("\n", i);
      i = e < 0 ? text.length : e;
      continue;
    }
    // AppleScript's apostrophe is only one; JavaScript for Automation's strings are read by what is around them.
    if (c === '"' || (c === "'" && lang !== "as") || (c === "`" && (lang === "js" || lang === "other"))) {
      const here = lang === "ps" && text[i - 1] === "@";
      const three = (lang === "py" || lang === "swift") && text.startsWith(c + c + c, i);
      let e = here ? until(`\n${c}@`, i + 1) : three ? until(c + c + c, i + 3) : -1;
      if (!here && !three) {
        // One line's, but a template and a shell's or AppleScript's: with no end there, the quote is only a character (a pattern's).
        const wraps = c === "`" || lang === "ps" || lang === "as" || lang === "other";
        if (!none.has(c)) {
          for (e = i + 1; e < text.length && text[e] !== c && (wraps || text[e] !== "\n"); e++) if (text[e] === esc) e++;
          if (e >= text.length) none.add(c);
          if (text[e] !== c) e = -1;
        }
      }
      if (e >= 0) {
        const size = three ? 3 : 1;
        strs.push({ q: c, text: text.slice(i + size, e).replace(/\\(["'`\\])/g, "$1").replace(/\\n/g, "\n") });
        bare += `"${strs.length - 1}"`;
        const stop = e + (here ? 3 : size);
        code += text.slice(i, stop);
        i = stop;
        continue;
      }
    }
    code += c;
    bare += c;
    i++;
  }
  return { code, bare, strs };
}

/** What a script's own code does to the screen, by the language it is in: a call, not a mention or a string. */
const CODE: [Lang[], RegExp, ScreenUse][] = [
  [["py", "swift", "as"], /\bCG(?:Event|)Post(?:ToPid|ToPSN|KeyboardEvent|MouseEvent|ScrollWheelEvent)?\s*\(|\.post\(\s*tap\s*:|\bCGWarpMouseCursorPosition\s*\(|\bCGDisplayMoveCursorToPoint\s*\(/, drive("mouse and key events")],
  [["py", "swift", "as"], /\bAXUIElement(?:PerformAction|SetAttributeValue|PostKeyboardEvent)\s*\(/, drive("another app's buttons, through Accessibility")],
  [["py", "swift", "as"], /\bAXUIElementCopy(?:AttributeValue|AttributeValues|ElementAtPosition|MultipleAttributeValues)\s*\(/, see("another app's window, through Accessibility")],
  [["py", "swift", "as"], /\bCG(?:WindowListCreateImage|WindowListCreateImageFromArray|DisplayCreateImage|DisplayCreateImageForRect|DisplayStreamCreate)\w*\s*\(|\bSCScreenshotManager\s*\.|\bSCStream\s*\(|\bAVCaptureScreenInput\s*\(/, see("a picture of the screen")],
  [["py"], /(?:^|;)[ \t]*(?:from[ \t]+|import[ \t]+(?:[\w.]+(?:[ \t]+as[ \t]+\w+)?[ \t]*,[ \t]*)*)(?:pyautogui|pynput|pywinauto|uiautomation|autopy|pydirectinput|atomacos)\b/m, drive("mouse and key events")],
  [["py"], /\bImageGrab\.grab\w*\s*\(|\bmss(?:\.mss|\.MSS)?\(\s*\)|\bdxcam\.create\s*\(/, see("a picture of the screen")],
  [["py"], /\bfake_input\s*\(|\bXTestFake\w+\s*\(|\bUInput\s*\(/, drive("mouse and key events")],
  // Windows, from PowerShell or through ctypes.
  [["ps", "py"], /\bCopyFromScreen\s*\(|\bBitBlt\s*\(/i, see("a picture of the screen")],
  [["ps", "py"], /\bSendKeys\]?\s*::\s*Send(?:Wait)?\b|\]\s*::\s*(?:SendInput|mouse_event|keybd_event|SetCursorPos)\s*\(|\.(?:SendInput|mouse_event|keybd_event|SetCursorPos)\s*\(|Cursor\]\s*::\s*Position\s*=/i, drive("mouse and key events")],
  [["ps"], /InvokePattern\]|GetCurrentPattern\s*\(/i, drive("another app's buttons, through UI Automation")],
];
/** Packages that do it, named in a string where they are brought in. */
const DRIVE_PACKAGE = /^(robotjs|@jitsi\/robotjs|@hurdlegroup\/robotjs|@nut-tree(-fork)?\/nut-js|nut-js|node-key-sender|uiohook-napi)$/;
const SEE_PACKAGE = /^(screenshot-desktop|node-screenshots|desktop-screenshot)$/;
/** What the Python modules `keyboard` and `mouse` do, whose names a project's own module may have. */
const KEYBOARD = "press|release|send|write|press_and_release|play|hook|record|add_hotkey|on_press|click|double_click|right_click|move|drag|drag_to|wheel|hold";

function codeUse(s: Script, lang: Lang, at: ScreenPlace): ScreenUse | null {
  for (const [langs, re, use] of CODE) if (langs.includes(lang) && re.test(s.bare)) return use;
  const named = (re: RegExp, is: RegExp) => [...s.bare.matchAll(re)].some((m) => is.test(s.strs[+m[1]!]?.text ?? ""));
  if (lang === "js") {
    const BRINGS = /(?:\brequire\(\s*|\bfrom\s+|\bimport\s+|\bimport\(\s*)"(\d+)"/g;
    if (named(BRINGS, DRIVE_PACKAGE)) return drive("mouse and key events");
    if (named(BRINGS, SEE_PACKAGE)) return see("a picture of the screen");
  }
  if (lang === "py") {
    if (named(/\b(?:__import__|import_module)\(\s*"(\d+)"/g, /^(pyautogui|pynput)\b/)) return drive("mouse and key events");
    if (/\bpyscreenshot\b/.test(s.bare) && /\.grab\s*\(/.test(s.bare)) return see("a picture of the screen");
    const m = /(?:^|;)[ \t]*(?:from[ \t]+(keyboard|mouse)[ \t]+import[ \t]+([^\n;]*)|import[ \t]+(?:[\w.]+(?:[ \t]+as[ \t]+\w+)?[ \t]*,[ \t]*)*(keyboard|mouse)\b(?:[ \t]+as[ \t]+(\w+))?)/m.exec(s.bare);
    if (m && !at.read?.(`${m[1] ?? m[3]}.py`) && (m[1] ? new RegExp(`(?:^|[\\s,(])(?:${KEYBOARD}|\\*)(?=$|[\\s,)])`).test(m[2]!) : new RegExp(`(?:^|[^.\\w])${m[4] ?? m[3]}\\.(?:${KEYBOARD})\\s*\\(`).test(s.bare))) return drive("mouse and key events");
  }
  // Windows Script Host's, and Selenium's of the same name in the same language (`$box.SendKeys("hi")`): a page's.
  if ((lang === "ps" && /\.SendKeys\s*\(/i.test(s.bare) && !/selenium|webdriver|FindElement/i.test(s.code)) || (lang === "py" && /\.SendKeys\s*\(/.test(s.bare) && /wscript\.shell/i.test(s.code))) return drive("mouse and key events");
  if (lang === "other" && /\bjava\.awt\.Robot\b/.test(s.bare)) return drive("mouse and key events");
  return null;
}

/** AppleScript and JavaScript for Automation: System Events pressing keys and buttons, or reading other apps' windows. */
function appleScript(text: string, at: ScreenPlace, depth: number): ScreenUse | null {
  if (depth > 4 || !text) return null;
  const s = readScript(text, "as");
  const plain = s.bare.replace(/"(\d+)"/g, (_, n: string) => (/^(System Events|AX\w+)$/i.test(s.strs[+n]!.text) ? `"${s.strs[+n]!.text}"` : '""'));
  if (/System Events/i.test(plain)) {
    if (/\bkeystroke\b|\bkey\s+(?:code|down|up)\b|\.key(?:Code|Down|Up)\s*\(/i.test(plain)) return drive("keystrokes through System Events");
    if (/\bclick\b|\bperform\s+action\b|"AX\w+"|\bset\s+(?:position|size|value)\s+of\b|\.click\s*\(|\.actions\b/i.test(plain)) return drive("another app's buttons through System Events");
    if (/\bUI\s+elements?\b|\bentire\s+contents\b|\b(?:windows?|buttons?|menu\s+(?:bar|item|button)s?|text\s+(?:field|area)s?|static\s+texts?|scroll\s+areas?|sheets?|rows?|groups?)\b(?=[^\n]{0,200}\b(?:of|in|tell|whose)\b|\s{0,20}\d)|\.(?:windows|uiElements|entireContents|menuBars)\b/i.test(plain)) return see("other apps' windows through System Events");
  }
  // A shell run from it, in either language.
  for (const m of s.bare.matchAll(/\bdo\s+shell\s+script\s+"(\d+)"|\bdoShellScript\(\s*(?:"(\d+)"|'([^'\n]*)'|`([^`]*)`)/g)) {
    const u = screenCommand(m[3] ?? m[4] ?? s.strs[+(m[1] ?? m[2])!]!.text, at, depth + 1);
    if (u) return u;
  }
  return codeUse(s, "as", at);
}

/** How each language starts another program. */
const STARTS: Partial<Record<Lang, RegExp>> = {
  py: /\b(?:run|call|check_call|check_output|Popen|popen|system|getoutput|getstatusoutput|create_subprocess_\w+)\s*\(\s*(?:args\s*=\s*)?(?:shlex\.split\(\s*)?[rfbu]{0,2}(?=["[\w])/g,
  js: /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|execa|execaSync|execaCommand)\s*\(\s*(?=["[\w])|\$\s*(?=")/g,
  other: /\b(?:system|exec|popen|popen2e|capture2e?|capture3|spawn|shell_exec|passthru|proc_open)\s*\(?\s*(?=["[\w])/g,
  swift: /\b(?:fileURLWithPath\s*:|launchPath\s*=)\s*(?=")/g,
};
/** The command lines a script starts: its strings where it hands one to a shell, and its lists of words. */
function started(s: Script, lang: Lang): string[] {
  const re = STARTS[lang];
  if (!re) return [];
  const list = (t: string) => asLine([...t.matchAll(/"(\d+)"/g)].map((m) => s.strs[+m[1]!]!.text));
  const LIST = /^\[([^\]]{0,1000})/;
  // `cmd = ["screencapture", …]` and then `run(cmd)`: a name for what it was last given on its own line.
  const names = new Map<string, string>();
  for (const m of s.bare.matchAll(/\b(\w+)\s*=\s*[rfbu]{0,2}(?:"(\d+)"|\[([^\]]{0,1000}))/g)) names.set(m[1]!, m[2] ? s.strs[+m[2]]!.text : list(m[3]!));
  // JavaScript's `.exec(` is a pattern's as well: only that of what child_process was brought in as.
  const cp = new Set(["child_process", "childProcess", "cp", ...[...s.bare.matchAll(/\b(\w+)\s*=\s*(?:await\s+)?(?:require|import)\(\s*"(\d+)"|\bimport\s+(?:\*\s*as\s+)?(\w+)\s+from\s+"(\d+)"/g)].filter((m) => /child_process$/.test(s.strs[+(m[2] ?? m[4])!]?.text ?? "")).map((m) => (m[1] ?? m[3])!)]);
  const out: string[] = [];
  for (const m of s.bare.matchAll(re)) {
    if (lang === "js" && /^exec\s*\(/.test(m[0]) && s.bare[m.index - 1] === ".") {
      const on = /(?:(\w+)|"(\d+)"\s*\))\.$/.exec(s.bare.slice(Math.max(0, m.index - 80), m.index));
      if (!on || !(on[1] ? cp.has(on[1]) : /child_process$/.test(s.strs[+on[2]!]?.text ?? ""))) continue;
    }
    const rest = s.bare.slice(m.index + m[0].length, m.index + m[0].length + 1200);
    const one = /^"(\d+)"(?:\s*,\s*(\[[^\]]{0,1000}))?/.exec(rest);
    if (one) {
      const str = s.strs[+one[1]!]!;
      if (m[0].startsWith("$") && str.q !== "`") continue;
      out.push(str.text);
      // execFile("screencapture", ["-x", …]): the program, then its words.
      if (one[2]) out.push(`${asLine([str.text])} ${list(one[2])}`);
      // Ruby's and Perl's system "screencapture", "-x".
      else if (lang === "other") out.push(list(/^[^\n;)]{0,1000}/.exec(rest)![0]));
    } else if (LIST.test(rest)) out.push(list(LIST.exec(rest)![1]!));
    else {
      const known = names.get(/^\w+/.exec(rest)?.[0] ?? "");
      if (known) out.push(known);
    }
  }
  // Backticks run what is in them in Ruby, Perl and PHP; Ruby's %x( ) too.
  if (lang === "other") out.push(...s.strs.filter((x) => x.q === "`").map((x) => x.text), ...[...s.bare.matchAll(/%x[({[]([^)}\]]{0,1000})/g)].map((m) => m[1]!));
  return [...new Set(out)];
}

/** A script in one of the languages, judged by its code and by what it starts. */
function scriptUse(lang: Lang, text: string, at: ScreenPlace, depth: number): ScreenUse | null {
  if (depth > 4 || !text) return null;
  if (lang === "as") return appleScript(text, at, depth);
  const s = readScript(text, lang);
  const use = codeUse(s, lang, at);
  if (use) return use;
  for (const c of started(s, lang)) {
    const u = screenCommand(c, at, depth + 1);
    if (u) return u;
  }
  return lang === "ps" ? piecesUse(s.code, at, depth + 1, new Map()) : null;
}

const langOf = (prog: string): Lang | undefined => LANG[prog.toLowerCase().replace(/\.exe$/, "").replace(/^(python|node|ruby|perl|php)w?[\d.]+$/, "$1")];
const byName = (file: string): Lang | "sh" | null => {
  const ext = /\.(\w+)$/.exec(file)?.[1]?.toLowerCase() ?? "";
  if (/^(sh|bash|zsh|command|bat|cmd)$/.test(ext)) return "sh";
  return /^(py|pyw)$/.test(ext) ? "py" : /^(m?js|cjs|m?ts|cts)$/.test(ext) ? "js" : ext === "ps1" ? "ps" : /^(scpt|applescript|jxa)$/.test(ext) ? "as" : ext === "swift" ? "swift" : /^(rb|pl|php)$/.test(ext) ? "other" : null;
};

/**
 * What a command line does with the screen; null for nothing that can be seen. `powershell`: the line is PowerShell's own (its tool, or
 * -Command), whose code is on the line itself.
 */
export function screenCommand(cmd: string, at: ScreenPlace = {}, depth = 0, powershell = false): ScreenUse | null {
  if (depth > 4 || !cmd) return null;
  if (powershell) return scriptUse("ps", cmd, at, depth);
  // One command over several lines, and a program looked up on the spot (`$(which screencapture)`).
  cmd = cmd.replace(/\\\r?\n/g, " ").replace(/\r\n/g, "\n").replace(/(?:\$\(|`)[ \t]*(?:which|command[ \t]+-v|type[ \t]+-p)[ \t]+([\w./-]+)[ \t]*[)`]/g, "$1");
  /** Files this same line writes before it runs them. */
  const wrote = new Map<string, string>();
  let found: ScreenUse | null = null;
  // A here-document's body goes to the program that runs it, into a file (judged only if the line then runs that), or down the line.
  const rest = mapHeredocs(cmd, (d) => {
    const line = `${d.head} ${d.tail}`;
    const to = /\btee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s;|&<>]+)/.exec(line)?.[1] ?? /(?:^|[^\d&>])>>?\s*("[^"]+"|'[^']+'|[^\s;|&<>]+)/.exec(line)?.[1];
    const prog = progOf(words(d.head.trim()));
    if (prog && (SHELL.test(prog.name) || langOf(prog.name))) found ??= piped(d.body, d.head, at, depth);
    else if (to) wrote.set(to.replace(/^["']|["']$/g, ""), d.body);
    // `cat <<EOF | osascript`.
    const next = /\|(.+)$/.exec(d.tail);
    if (next && !to) found ??= piped(d.body, next[1]!, at, depth);
    return d.tail;
  });
  if (found) return found;
  for (const inner of substitutions(cmd)) {
    const u = screenCommand(inner, at, depth + 1);
    if (u) return u;
  }
  return piecesUse(rest, at, depth, wrote);
}

/** Text piped into a program that runs it. */
function piped(text: string, into: string, at: ScreenPlace, depth: number): ScreenUse | null {
  const p = progOf(words(into));
  // Given a script of its own, by name or on the line, what is piped to it is what that reads.
  if (!p || p.args.some((a, i) => a && (INLINE.test(a) || (!a.startsWith("-") && a !== "run" && !/^\d?[<>]/.test(a) && !/^(-l|>>?)$/.test(p.args[i - 1] ?? ""))))) return null;
  if (SHELL.test(p.name)) return screenCommand(text, at, depth + 1);
  const lang = langOf(p.name);
  return lang ? scriptUse(lang, text, at, depth + 1) : null;
}

/** A group's or a subshell's closing brackets taken off its last command; not those of one it opens itself. */
function trimClosers(s: string): string {
  let e = s.length;
  while (e && /[\s)}]/.test(s[e - 1]!)) e--;
  return /[({]/.test(s.slice(0, e)) ? s.trimEnd() : s.slice(0, e);
}

/** What a simple command runs, past what only says how (env, sudo, nohup, timeout), and whether that is on another display. */
function progOf(w: string[]): { name: string; args: string[]; full: string; display?: string; npx?: boolean } | null {
  let display: string | undefined;
  let npx = false;
  for (;;) {
    const first = w[0] ?? "";
    const set = /^(\w+)=([\s\S]*)$/.exec(first);
    if (set) {
      if (set[1] === "DISPLAY") display = set[2]!;
      w = w.slice(1);
    } else if (/^(then|do|else|!|&|call|start)$/i.test(first)) w = w.slice(1);
    else if (first === "sudo" || first === "doas") {
      w = w.slice(1);
      while (w[0]?.startsWith("-")) w = w.slice(/^-[ugCp]$/.test(w[0]) ? 2 : 1);
    } else if (/^(npx|bunx|pnpx|uvx|pipx)$/.test(first)) {
      npx = true;
      w = w.slice(first === "pipx" ? 2 : 1);
      while (w[0]?.startsWith("-")) w = w.slice(1);
    } else if (first === "uv" && w[1] === "run") {
      w = w.slice(2);
      while (w[0]?.startsWith("-")) w = w.slice(/^--(with|python|project|directory)$/.test(w[0]) ? 2 : 1);
    } else if (WRAPPER_VALUE[first]) {
      const takes = WRAPPER_VALUE[first];
      w = w.slice(1);
      while (w[0]?.startsWith("-") && w[0] !== "-") w = w.slice(takes.test(w[0]) ? 2 : 1);
      if (first === "timeout" && /^\d/.test(w[0] ?? "")) w = w.slice(1);
    } else break;
  }
  const full = w[0] ?? "";
  if (!full) return null;
  const name = (full.replace(/^\\(?=\w)/, "").split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").replace(npx ? /@[\w.^~-]*$/ : /$^/, "");
  return { name, args: w.slice(1), full, ...(npx ? { npx } : {}), ...(display === undefined ? {} : { display }) };
}

function piecesUse(line: string, at: ScreenPlace, depth: number, wrote: Map<string, string>): ScreenUse | null {
  let before = "";
  let display: string | undefined;
  /** Where the line has gone by `cd`: its scripts are named from there. */
  let dir = "";
  const here: ScreenPlace = { ...at, read: (f) => at.read?.(dir && !/^([\\/~]|[A-Za-z]:)/.test(f) ? `${dir}/${f}` : f) ?? null };
  /** Names given a value on the line before they are used (`S=screencapture; $S a.png`). */
  const vars = new Map<string, string>();
  for (const raw of pieces(line)) {
    let piece = trimClosers(raw.replace(/^(?:function\s+[\w-]+\s*(?:\(\s*\))?|[\w-]+\s*\(\s*\))\s*\{/, "").replace(/^(?:\s*[({])+\s*/, ""));
    if (!piece || piece.startsWith("#")) continue;
    if (vars.size) piece = piece.replace(/\$(?:\{(\w+)\}|(\w+))/g, (m, x?: string, y?: string) => vars.get((x ?? y)!) ?? m);
    const set = /^(?:(?:export|local|readonly)\s+)?(\w+)=/.exec(piece);
    if (set && set[1] !== "DISPLAY") {
      const w = words(piece.slice(set[0].length));
      if (w.length <= 1 && (w[0] ?? "").length <= 500) vars.set(set[1]!, w[0] ?? "");
    }
    const exported = /^export\s+DISPLAY=(\S+)/.exec(piece) ?? /^DISPLAY=(\S+)$/.exec(piece);
    if (exported) display = exported[1]!.replace(/^["']|["']$/g, "");
    const p = progOf(words(piece));
    if (!p) continue;
    if (/^(cd|pushd|set-location)$/i.test(p.name) && p.args[0] && !p.args[0].startsWith("-")) dir = /^([\\/~]|[A-Za-z]:)/.test(p.args[0]) || !dir ? p.args[0] : `${dir}/${p.args[0]}`;
    const on = p.display ?? display;
    // A display of its own (Xvfb's :99): not the one the person is at.
    const other = !!on && !on.startsWith("$") && on.replace(/\.0$/, "") !== (at.display ?? ":0").replace(/\.0$/, "");
    const use = other ? null : pieceUse(p, before, here, depth, wrote);
    if (use) return use;
    // `echo '…' > x.sh && sh x.sh`, and `echo '…' | sh`.
    const said = /^(echo|printf|cat|write-output)$/i.test(p.name) ? p.args.filter((a) => !/^-[neE]+$/.test(a)) : [];
    const gt = said.findIndex((a) => /^>>?/.test(a));
    // (A here-document's file was kept above.)
    if (gt > 0 && p.name !== "cat") wrote.set((said[gt]!.replace(/^>>?/, "") || said[gt + 1]) ?? "", said.slice(0, gt).join(" ").replace(/\\n/g, "\n"));
    before = p.name === "cat" ? said.map((f) => wrote.get(f) ?? here.read?.(f) ?? "").join("\n") : said.join(" ").replace(/\\n/g, "\n");
  }
  return null;
}

function pieceUse(p: { name: string; args: string[]; full: string; npx?: boolean }, before: string, at: ScreenPlace, depth: number, wrote: Map<string, string>): ScreenUse | null {
  const { name, args } = p;
  const has = (re: RegExp) => args.some((a) => re.test(a));
  const line = args.join(" ");
  if (ELSEWHERE.test(name)) return null;
  const read = (f: string) => wrote.get(f) ?? wrote.get(f.replace(/^\.\//, "")) ?? at.read?.(f) ?? null;
  if (args.length === 1 && /^(--?help|-h|--version|-v|-V)$/.test(args[0]!)) return null;
  const other = SHARED_NAME.test(name) && (p.npx || (/[\\/]/.test(p.full) && !/^([\\/~]|[A-Za-z]:)/.test(p.full)) || (/^psr$/i.test(name) && !has(/^\/(start|gui|output)$/i)));
  if (!other && SEES.test(name)) return see(name);
  if (!other && DRIVES.test(name)) return /^(xdotool|kdotool)$/i.test(name) && XDO_ASKS.test(args[0] ?? "") && !has(/^(key|keydown|keyup|type|click|mousemove|mousedown|mouseup|windowactivate|windowfocus)$/) ? null : drive(name);
  // ImageMagick's: a window or the whole screen, to a file.
  if (name === "import" || (name === "magick" && args[0] === "import")) return has(/\.(png|jpe?g|gif|webp|bmp|tiff?|miff)$|^(png|jpe?g):|^-window$/i) ? see("import") : null;
  if (/^(ffmpeg|avconv)$/i.test(name)) {
    if (has(/^(x11grab|gdigrab|kmsgrab)$/) || /ddagrab|gfxcapture/.test(line)) return see(`${name} recording the screen`);
    // avfoundation has cameras and microphones too: ":0" alone is sound, and a listing opens none.
    if (has(/^avfoundation$/) && !has(/^-list_devices$/)) {
      const i = args.findIndex((a, n) => a === "-i" && !(args[n + 1] ?? "").startsWith(":"));
      if (i >= 0) return see(`${name} recording the screen`);
    }
    return null;
  }
  if (/^nircmdc?$/i.test(name)) return /^savescreenshot/i.test(args[0] ?? "") ? see(name) : /^(sendkey|sendmouse|setcursor|movecursor)/i.test(args[0] ?? "") ? drive(name) : null;
  if (name === "open" && /(^|\s)-a\s+["']?(Screenshot|\S*Screenshot\.app)/i.test(line)) return see("the Screenshot app");
  if (name === "find") {
    for (const run of execs(args)) {
      const u = screenCommand(asLine(run), at, depth + 1);
      if (u) return u;
    }
  }
  if (ONLY_WORDS.test(name)) return null;
  if (name === "xcrun") {
    const inner = args.filter((a, i) => !a.startsWith("-") && !/^--(sdk|toolchain)$/.test(args[i - 1] ?? ""));
    return inner[0] === "simctl" || !inner.length ? null : pieceUse({ name: inner[0]!, args: args.slice(args.indexOf(inner[0]!) + 1), full: inner[0]! }, before, at, depth, wrote);
  }
  if (name === "eval") return screenCommand(line, at, depth + 1);
  if (/^cmd$/i.test(name)) {
    const i = args.findIndex((a) => /^\/[ck]$/i.test(a));
    return i >= 0 ? screenCommand(args.slice(i + 1).join(" "), at, depth + 1) : null;
  }
  // A shell: its script on the line, from a file, or piped to it.
  if (SHELL.test(name) || name === "source" || name === ".") {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
    if (c >= 0) return screenCommand(args[c + 1] ?? "", at, depth + 1);
    const here = args.findIndex((a) => a.startsWith("<<<"));
    if (here >= 0) return screenCommand(args[here]!.slice(3) || (args[here + 1] ?? ""), at, depth + 1);
    const file = args.find((a) => a && !a.startsWith("-") && !/^\d?[<>]/.test(a));
    return screenCommand(file ? (read(file) ?? "") : before, at, depth + 1);
  }
  const lang = langOf(name);
  if (lang) {
    if (lang === "ps") {
      const enc = args.findIndex((a) => /^-e(?:nc?(?:o(?:d(?:e(?:d(?:c\w*)?)?)?)?)?)?$/i.test(a));
      if (enc >= 0) return screenCommand(Buffer.from(args[enc + 1] ?? "", "base64").toString("utf16le"), at, depth + 1, true);
      const f = args.findIndex((a) => /^-f(?:i(?:l(?:e)?)?)?$/i.test(a));
      if (f >= 0) return scriptUse("ps", read(args[f + 1] ?? "") ?? "", at, depth + 1);
      const c = args.findIndex((a) => /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(a));
      const said = c >= 0 ? args.slice(c + 1) : args.filter((a) => !a.startsWith("-"));
      return /\.ps1$/i.test(said[0] ?? "") ? scriptUse("ps", read(said[0]!) ?? "", at, depth + 1) : scriptUse("ps", said.join(" ") || before, at, depth + 1);
    }
    if (lang === "as") {
      // Several -e lines are one script; the words after it are its arguments.
      const lines = args.filter((_, i) => args[i - 1] === "-e");
      if (lines.length) return appleScript(lines.join("\n"), at, depth + 1);
      const file = args.find((a, i) => a && !a.startsWith("-") && !/^-[ls]$/.test(args[i - 1] ?? "") && !/^\d?[<>]/.test(a));
      return appleScript(file ? (read(file) ?? "") : before, at, depth + 1);
    }
    const i = args.findIndex((a) => INLINE.test(a));
    const file = args.find((a) => a && !a.startsWith("-") && a !== "run" && !/^\d?[<>]/.test(a));
    if (i >= 0 && (!file || args.indexOf(file) > i)) return scriptUse(lang, args[i + 1] ?? "", at, depth + 1);
    if (args[0] === "-m" || args[0]?.startsWith("-m")) return null;
    return scriptUse(lang, file ? (read(file) ?? "") : before, at, depth + 1);
  }
  // A script run by its own name (./grab.sh), and one its first line names the language of.
  if (/[\\/]/.test(p.full) || byName(p.full)) {
    const text = read(p.full);
    if (!text) return null;
    const shebang = /^#!.*?\b(sh|bash|zsh|dash|ksh|python|node|osascript|ruby|perl|swift|pwsh)[\d.]*\b/.exec(text)?.[1];
    const kind = shebang ? (SHELL.test(shebang) ? "sh" : langOf(shebang)!) : byName(p.full);
    return kind === "sh" ? screenCommand(text, at, depth + 1) : kind ? scriptUse(kind, text, at, depth + 1) : null;
  }
  return null;
}

/** MCP servers that are for a computer's own screen; a browser's (its `computer` tool is a page's) and Friday's own aren't. */
const SCREEN_SERVER = /^mcp__(?!friday(?:__|$))[\w-]*?(?:computer[-_]?use|computer[-_]?control|peekaboo|desktop[-_]?automation|macos[-_]?automator|macos[-_]?ui|windows[-_]?mcp|screen[-_]?capture|pyautogui|autogui|cua(?:[-_]\w+)?)__/i;
const SHELL_TOOL = /^(bash|shell|powershell|pwsh|terminal|monitor|execute|run_command|run_shell_command|exec_command|local_shell|command)$/i;

/** What a coding tool's call does with the screen: a command, a connector that runs one, or a connector made for it. */
export function screenTool(name: string, input: Record<string, unknown>, at: ScreenPlace = {}): ScreenUse | null {
  const text = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) ? asLine(v.map(String)) : "");
  if (SHELL_TOOL.test(name)) return screenCommand(text(input.command) || text(input.cmd), at, 0, /^(powershell|pwsh)$/i.test(name));
  if (!/^mcp__/i.test(name) || /^mcp__friday__/i.test(name)) return null;
  if (SCREEN_SERVER.test(name)) return drive(name.split("__")[1]!);
  // A connector handed a command or an AppleScript to run on this computer.
  const cmd = text(input.command) || text(input.cmd);
  if (cmd) return screenCommand(cmd, at);
  const script = text(input.script) || text(input.script_content) || text(input.code);
  if (!script || !/apple|osa|jxa|automat/i.test(name)) return null;
  return appleScript(script, at, 0);
}

/** Told the agent when its command is refused with the switch off: what, why, and what it can do instead. */
export function screenOffWords(use: ScreenUse): string {
  return `Not run (${use.what}): the person has "Let agents use the screen" off, so no agent may see this computer's screen or use its mouse and keyboard, by any command. Don't try another way. For a web page use Friday's browser (preview_screenshot and the browser tools); for an iPhone app, xcrun simctl io booted screenshot. If only the screen will do, say so to the person: they turn it on in Friday's Settings › Permissions.`;
}
/**
 * The one sentence a tool is told in its standing note, while the switch is off, where Friday can't check its commands in Full access:
 * a version without a way to (runner/screen-way.ts, docs/screen-access.md). The rest learn it when a command is refused.
 */
export const SCREEN_OFF_NOTE = "Don't capture this computer's screen or send it keys or clicks: the person has that turned off for agents.";
