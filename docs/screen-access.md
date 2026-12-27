# What agents can reach on your computer

What "Let agents use the screen" and the folders you give an agent cover today, and what they don't.

## Let agents use the screen (Settings › Agents › Permissions)

Off until you turn it on.

**On.** Your own agents and crew can see the screen and use the mouse and keyboard. Each session asks you once first, unless "Full
access to the screen" is on, and a bar with Stop shows while one does. A command that takes a picture of the screen or presses keys
waits for the same yes and shows the same bar.

On a Mac the question lets you allow everything, one app, one window, or the iOS Simulator. Held to one of those, an agent gets a
picture of that window only, on whichever display it is. Clicks outside it, clicks where another window lies over it, and keys while
another app has the keyboard are refused. Commands that use the screen are refused too, because a command can't be held to one
window. On Windows and Linux the choice is everything or nothing. "Full access to the screen" is always everything.

**Off.** Friday's own screen tool is gone. The usual commands that take a picture of the screen or send clicks and keys to other
apps are stopped before they run, and the agent is told why, wherever Friday can check a command first:

| Coding tool | With the switch off |
| --- | --- |
| Claude Code | Checked, at every access level |
| Codex on Mac | Its own sandbox can't reach the screen. A command that asks to leave the sandbox is checked |
| Codex on Windows and Linux | Checked |
| Copilot, Grok, Pi, Qwen, Droid, Cline and others that ask Friday before each command | Checked |
| Cursor (2026.12.15 or later) | Checked, by a hook of its own |
| Crush (0.63 or later), Muse (1.5.1 or later) | Checked, by a hook of its own |
| OpenCode (1.1 or later; of version 2, 2.6.7 or later), Kilo (7.0.33 or later) | Checked, by a plugin |
| Amp on Mac and Linux | Checked, by its permission rules |
| Goose (1.28 or later) | Checked: in Full access Friday has it ask, and says yes to everything else at once |
| Aider (0.60 or later) | Runs no command by itself |
| An older version of any of these, and Amp on Windows | Not checked in Full access: it is told not to (an older Aider isn't told) |

The hook, plugin or rules are given to Friday's own run of the tool. Nothing is written to your settings or your project, and your own
hooks, plugins and rules for the tool stay as they are, with one exception: in Full access Amp follows Friday's rules and not your own
permission list, as it always has here. With the switch on, none of this is used.

If the check itself fails, or takes more than ten seconds (five for Amp), the command runs: work never waits on it. A tool is told
instead of checked, too, where its own settings file can't be read, and Goose where you told it to always allow its shell.

**What off can't promise.** It is a check, not a lock. It reads the command, however it is quoted, and a script file the command
runs. These can get past it:

- a program an agent builds and runs, or an app that takes pictures by itself
- a script started by another script or a task runner (npm, make), and code a script imports from another file
- a command that hides what it does: put together from pieces, encoded, or downloaded as it runs
- a change to Friday's own settings file
- in Cursor's Full access, a connector (MCP server) that uses the screen: only its commands are checked
- in Amp, code it runs through a tool of its own other than its shell, and rules in the project's own `.amp/settings.json`

## Lock the screen

Under the switch, while it is off. This one is a block, not a check on words: every coding tool, and the project commands agents have
Friday run, is started with no way to your screen, mouse and keyboard, whatever it runs and however it hides it, in every tool and at
every access level. The switch shows only where the lock works on your computer. If it is on and can't be applied, nothing is started and
you are told why.

Turning it on or off counts from your next message to an agent. One already working keeps what it has until then.

Never stopped: Friday's browser, pictures of the iOS Simulator or an Android device, and browser test screenshots.

### Mac

macOS's own block: the tool is started without the permissions you gave Friday, so it has no Screen Recording and no Accessibility.

- macOS asks for Desktop, Documents and Downloads as you turn it on, for "Friday agents". Allow the ones your projects are in. It may
  ask later about an external disk, iCloud Drive, your local network, or an app an agent wants to control. Refuse the screen.
- An agent can still ask another app that has its own permission, such as a terminal you allowed, to do it. macOS asks you first.

### Linux

A small program of Friday's makes every connection a tool asks for, and makes none to your display: not to X, not to Wayland, not to the
desktop's own controls, and on the session bus only to your saved sign-ins and notifications. Files, the network, git, builds, saved
sign-ins and a server an agent leaves running work as before. So does a display an agent starts itself, such as Xvfb in a test.

The switch shows when Friday has just seen the lock work on your computer. It doesn't show when:

- there is no display, or the display takes connections over the network (as with SSH X forwarding)
- it is WSL, where Windows' own programs can be started past it
- the kernel is older than 5.19
- programs may read each other's memory (`kernel.yama.ptrace_scope` is 0) and the kernel is older than 6.12
- your account may open the keyboard and mouse devices itself (`/dev/uinput`, the `input` group), or `ydotoold` is running
- `xdg-dbus-proxy` isn't installed. Most desktops have it; else install it with your package manager

What changes for an agent: `sudo`, `at`, `crontab`, snap apps and other programs that take on more rights than yours don't work, and
neither does `systemctl --user`. A program that uses io_uring does without it.

What still gets through, for a program that sets out to: Docker, where your account may use it, can start one outside the lock, and so
can SSH to your own computer, or a file your desktop runs when you next sign in.

### Windows

A tool is started without the id of your sign-in, on a hidden desktop of its own. Windows then opens neither your desktop nor its mouse
and keyboard for it, and refuses it pictures of your screen. Files, the network, git, saved sign-ins, WSL, builds, terminals and a server
an agent leaves running work as before.

- In Manual and Plan, Codex asks you before each command while the lock is on. Its own Windows sandbox needs the desktop the lock
  closes, so if you turned that on in Codex, it isn't used until the lock is off again.
- A program an agent starts may refuse to open a dialog, because Windows tells it there is no screen. Some .NET programs do.
- It can't be used while Friday runs as administrator.

What still gets through, for a program that sets out to: it runs as you, so it can start another program in the name of one you have open,
and that one isn't locked. Windows can only stop this in a way that also breaks browsers inside the lock.

## The folders you give an agent

They are where it starts and what it is told to work in. They are not a lock.

| Where it runs | What holds it to its folders |
| --- | --- |
| Codex on Mac and Linux | Its own sandbox stops writes outside them. Reading isn't stopped. In Full access, a command that asks to leave the sandbox is allowed without asking you |
| Codex on Windows | Nothing |
| Every other tool in Full access | Nothing: it can read and change what your own account can |
| Any tool in Manual | It asks before it changes files or runs commands, or for the whole turn where the tool can only ask once, so you decide |
| A session in Friday's Docker sandbox | Docker: only its folders are there |

## A picture that shouldn't be in a session

Right-click it (or its ⋯ menu) and choose Delete picture. Friday names the exact file, deletes that one from this computer, and its
own copy of it. If the file has changed or moved since it was shown, nothing is deleted and you are told. If the same picture is also
saved somewhere else the session named, you are told where. It can't take back what the coding tool already sent to
its AI service, or remove it from that tool's own history.
