/**
 * "Lock the screen" on Windows: how the command line is written for apart/apart-windows.cs, which starts a tool without the person's
 * sign-in id and on a desktop of its own, so their screen, mouse and keyboard don't open for it. It takes the program and its
 * arguments off its own command line exactly as they stand, so the tool reads the very one it would have without it.
 *
 * It holds for the tool and all that starts from it. What it doesn't stop is a program that sets out to have ANOTHER program of the
 * person's act for it (a scheduled task, code put into a running program): on Windows those are the person's account's to do, and
 * taking the account away would take their files and sign-ins too.
 */
export const WINDOWS_HELPER = "friday-apart.exe";

interface How {
  shell?: boolean | string;
  windowsVerbatimArguments?: boolean;
  argv0?: string;
}

/** A path as Windows reads a program's name: quoted when it has a space in it. A path can't have a quote. */
const named = (file: string): string => (/[\s]/.test(file) && !file.startsWith('"') ? `"${file}"` : file);

/**
 * `spawn(command, args, opts)` through the helper. Node writes a shell's line, and one marked as already written, without quoting it, so
 * the same is done here with the helper in front.
 */
export function windowsApart<T extends How>(helper: string, command: string, args: string[], opts: T, shell = process.env.comspec || process.env.ComSpec || "cmd.exe"): { command: string; args: string[]; opts: T } {
  // Written as it stands, the helper's own path is too, and one with a space would read as two words.
  const verbatim = { windowsVerbatimArguments: true, argv0: named(helper) };
  if (opts.shell) {
    const file = typeof opts.shell === "string" ? opts.shell : shell;
    const line = [command, ...args].join(" ");
    if (!/^(?:.*\\)?cmd(?:\.exe)?$/i.test(file)) return { command: helper, args: [file, "-c", line], opts: { ...opts, shell: false } };
    return { command: helper, args: [named(file), "/d", "/s", "/c", `"${line}"`], opts: { ...opts, shell: false, ...verbatim } };
  }
  if (opts.windowsVerbatimArguments) return { command: helper, args: [named(command), ...args], opts: { ...opts, ...verbatim } };
  return { command: helper, args: [command, ...args], opts };
}
