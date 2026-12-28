// friday-apart on Windows: starts a coding tool that can't reach the person's screen, mouse or keyboard (src/runner/apart-windows.ts).
//
// On Windows the screen, the mouse and the keyboard belong to a window station, WinSta0, and its desktop, Default. Windows lets a program
// open them because its access token carries the id of the person's sign-in (the logon SID), which their access lists name. So the tool
//   1. gets a token like Friday's in all but two ids, which now only count against it (CreateRestrictedToken, deny-only SIDs): that one, and
//      INTERACTIVE, "somebody at this computer", which the service behind Windows.Graphics.Capture goes by: it hands out pictures of the
//      screen whatever desktop is asked from (measured 2026-12-25, Windows Server 2025). Files, the network, saved sign-ins and everything
//      else that goes by the person's account are as they were;
//   2. starts on a window station and a desktop of its own, which can't be shown and gets no mouse or keys, so browsers without a window
//      and programs that open one still run.
// Everything the tool starts has the same token and the same desktop. Compiled by the C# compiler every Windows has:
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /optimize+ /out:friday-apart.exe apart-windows.cs
//
//   friday-apart <program> [arguments]   the rest of the command line is handed on exactly as it was written
//   friday-apart --check                 exits 0 when all of this was just seen to work here, else says why not in a word and exits 125
//
// It stays as the tool's parent with none of its pipes, ends as the tool ended, and ended itself takes the tool with it, as Node does.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

static class Apart {
  const int CANT = 125;

  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFO {
    public int cb;
    public IntPtr lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)]
  struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
  [StructLayout(LayoutKind.Sequential)]
  struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOB_LIMITS {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
    public ulong r1, r2, r3, r4, r5, r6;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  delegate bool CtrlHandler(int what);

  [DllImport("kernel32.dll")] static extern IntPtr GetCommandLineW();
  [DllImport("kernel32.dll")] static extern void GetStartupInfoW(ref STARTUPINFO si);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] static extern int GetCurrentProcessId();
  [DllImport("kernel32.dll")] static extern uint GetConsoleCP();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(CtrlHandler h, bool add);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr sa, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOB_LIMITS l, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool NeedCurrentDirectoryForExePathW(string name);
  [DllImport("kernelbase.dll")] static extern bool CompareObjectHandles(IntPtr a, IntPtr b);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr t, int cls, IntPtr buf, int len, out int need);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr t, uint flags, int n, SID_AND_ATTRIBUTES[] disable, int np, IntPtr p, int nr, IntPtr r, out IntPtr made);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool ImpersonateLoggedOnUser(IntPtr t);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool RevertToSelf();
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessAsUserW(IntPtr token, string app, StringBuilder line, IntPtr psa, IntPtr tsa, bool inherit, uint flags, IntPtr env, IntPtr cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenWindowStationW(string name, bool inherit, uint access);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowStationW(string name, uint flags, uint access, ref SECURITY_ATTRIBUTES sa);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessWindowStation(IntPtr h);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseWindowStation(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string name, IntPtr dev, IntPtr mode, uint flags, uint access, ref SECURITY_ATTRIBUTES sa);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetThreadDesktop(uint tid);
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetUserObjectInformationW(IntPtr h, int what, byte[] buf, int len, out int need);
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetUserObjectSecurity(IntPtr h, ref int what, byte[] sd, int len, out int need);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetUserObjectSecurity(IntPtr h, ref int what, byte[] sd);

  /** Why it can't be done, in a word Friday knows: "admin", "session", or the step that failed. */
  sealed class Cant : Exception {
    public Cant(string why) : base(why) {}
    public static Cant At(string step) { int e = Marshal.GetLastWin32Error(); return new Cant(step + " " + e + " " + new Win32Exception(e).Message); }
  }

  const uint WINSTA_ALL = 0x37F | 0xF0000, DESK_ALL = 0x1FF | 0xF0000;

  static string NameOf(IntPtr h) {
    var b = new byte[600];
    int n;
    if (!GetUserObjectInformationW(h, 2, b, b.Length, out n) || n < 2) return null;
    return Encoding.Unicode.GetString(b, 0, n).TrimEnd('\0');
  }

  // ── the token ──

  static bool Admin() {
    using (var me = WindowsIdentity.GetCurrent()) return new WindowsPrincipal(me).IsInRole(WindowsBuiltInRole.Administrator);
  }
  static SecurityIdentifier User() { using (var me = WindowsIdentity.GetCurrent()) return me.User; }

  static readonly SecurityIdentifier Interactive = new SecurityIdentifier(WellKnownSidType.InteractiveSid, null);

  /** Friday's own token with the ids of the person's sign-in, and of somebody at this computer, turned against it. */
  static IntPtr Token(List<SecurityIdentifier> logons) {
    IntPtr mine, made;
    // TOKEN_ASSIGN_PRIMARY | DUPLICATE | IMPERSONATE | QUERY | ADJUST_DEFAULT
    if (!OpenProcessToken(GetCurrentProcess(), 0x1 | 0x2 | 0x4 | 0x8 | 0x80, out mine)) throw Cant.At("token");
    int need;
    GetTokenInformation(mine, 2, IntPtr.Zero, 0, out need);
    IntPtr buf = Marshal.AllocHGlobal(need);
    if (!GetTokenInformation(mine, 2, buf, need, out need)) throw Cant.At("groups");
    int count = Marshal.ReadInt32(buf), size = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
    var off = new List<SID_AND_ATTRIBUTES>();
    for (int i = 0; i < count; i++) {
      var g = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(IntPtr.Add(buf, IntPtr.Size + i * size), typeof(SID_AND_ATTRIBUTES));
      var sid = new SecurityIdentifier(g.Sid);
      bool logon = (g.Attributes & 0xC0000000) == 0xC0000000; // SE_GROUP_LOGON_ID
      if (logon) logons.Add(sid);
      if (logon || sid == Interactive) off.Add(new SID_AND_ATTRIBUTES { Sid = g.Sid });
    }
    if (logons.Count == 0) throw new Cant("session no sign-in id");
    if (!CreateRestrictedToken(mine, 0, off.Count, off.ToArray(), 0, IntPtr.Zero, 0, IntPtr.Zero, out made)) throw Cant.At("restrict");
    Marshal.FreeHGlobal(buf);
    CloseHandle(mine);
    // Seen now, with this very token: the person's window station doesn't open for it. Another access list than Windows' own would let it.
    if (!ImpersonateLoggedOnUser(made)) throw Cant.At("impersonate");
    IntPtr h = OpenWindowStationW("WinSta0", false, 0x2);
    RevertToSelf();
    if (h != IntPtr.Zero) { CloseWindowStation(h); throw new Cant("open"); }
    return made;
  }

  // ── a window station and a desktop of its own ──

  static byte[] Descriptor(SecurityIdentifier user, List<SecurityIdentifier> logons, uint mask) {
    var acl = new RawAcl(2, 4);
    var who = new List<SecurityIdentifier> { user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null) };
    who.AddRange(logons);
    foreach (var s in who) acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, (int)mask, s, false, null));
    var sd = new RawSecurityDescriptor(ControlFlags.DiscretionaryAclPresent | ControlFlags.SelfRelative, null, null, null, acl);
    var b = new byte[sd.BinaryLength];
    sd.GetBinaryForm(b, 0);
    return b;
  }
  static SECURITY_ATTRIBUTES Sa(byte[] sd) {
    IntPtr p = Marshal.AllocHGlobal(sd.Length);
    Marshal.Copy(sd, 0, p, sd.Length);
    return new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), lpSecurityDescriptor = p, bInheritHandle = 0 };
  }

  /**
   * Windows names it after the sign-in, one for all who ask, so a browser may have made it already for its own sandbox, for the sign-in's
   * id alone. The person's account, which the tool still has, is let in too.
   */
  static IntPtr Station(SecurityIdentifier user, List<SecurityIdentifier> logons) {
    var sa = Sa(Descriptor(user, logons, WINSTA_ALL));
    IntPtr ws = CreateWindowStationW(null, 0, WINSTA_ALL, ref sa);
    if (ws == IntPtr.Zero) throw Cant.At("station");
    string name = NameOf(ws);
    if (string.IsNullOrEmpty(name) || string.Equals(name, "WinSta0", StringComparison.OrdinalIgnoreCase)) throw new Cant("station name " + name);
    int dacl = 4, need;
    GetUserObjectSecurity(ws, ref dacl, null, 0, out need);
    var b = new byte[Math.Max(need, 64)];
    if (!GetUserObjectSecurity(ws, ref dacl, b, b.Length, out need)) throw Cant.At("station access");
    var sd = new RawSecurityDescriptor(b, 0);
    if (sd.DiscretionaryAcl == null) return ws;
    foreach (GenericAce a in sd.DiscretionaryAcl) {
      var c = a as CommonAce;
      if (c != null && c.AceQualifier == AceQualifier.AccessAllowed && (c.AceFlags & AceFlags.InheritOnly) == 0 && c.SecurityIdentifier == user && (c.AccessMask & (int)WINSTA_ALL) == (int)WINSTA_ALL) return ws;
    }
    sd.DiscretionaryAcl.InsertAce(sd.DiscretionaryAcl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, (int)WINSTA_ALL, user, false, null));
    b = new byte[sd.BinaryLength];
    sd.GetBinaryForm(b, 0);
    if (!SetUserObjectSecurity(ws, ref dacl, b)) throw Cant.At("station allow");
    return ws;
  }

  /** One for each tool: all on one would share, and use up, the little memory Windows gives a desktop that isn't shown. */
  static string Desktop(SecurityIdentifier user, List<SecurityIdentifier> logons) {
    IntPtr was = GetProcessWindowStation(), ws = Station(user, logons);
    string name = "friday-" + GetCurrentProcessId();
    var sa = Sa(Descriptor(user, logons, DESK_ALL));
    if (!SetProcessWindowStation(ws)) throw Cant.At("station use");
    IntPtr d = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, DESK_ALL, ref sa);
    int e = Marshal.GetLastWin32Error();
    if (was != IntPtr.Zero) SetProcessWindowStation(was);
    if (d == IntPtr.Zero) throw new Cant("desktop " + e + " " + new Win32Exception(e).Message);
    // Both handles stay open as long as this runs. None of them, nor the person's, goes on to the tool.
    SetHandleInformation(ws, 1, 0);
    SetHandleInformation(d, 1, 0);
    if (was != IntPtr.Zero) SetHandleInformation(was, 1, 0);
    IntPtr mine = GetThreadDesktop(GetCurrentThreadId());
    if (mine != IntPtr.Zero) SetHandleInformation(mine, 1, 0);
    return NameOf(ws) + "\\" + name;
  }

  // ── the program ──

  /** The first word of a command line, as Windows reads a program's name, and where the rest begins. */
  static string First(string line, out int rest) {
    var b = new StringBuilder();
    bool q = false;
    int i = 0;
    for (; i < line.Length; i++) {
      char c = line[i];
      if (c == '"') q = !q;
      else if (!q && (c == ' ' || c == '\t')) break;
      else b.Append(c);
    }
    while (i < line.Length && (line[i] == ' ' || line[i] == '\t')) i++;
    rest = i;
    return b.ToString();
  }

  static string Is(string dir, string name) {
    string at;
    try { at = Path.GetFullPath(Path.Combine(dir, name)); } catch (ArgumentException) { return null; } catch (NotSupportedException) { return null; } catch (PathTooLongException) { return null; }
    if (Path.HasExtension(name) && File.Exists(at)) return at;
    foreach (string x in new[] { ".com", ".exe" }) if (File.Exists(at + x)) return at + x;
    return null;
  }
  /** As Node looks for a program: the folder it runs in, then PATH; with its ending, or .com and .exe. */
  static string Find(string name) {
    string here = Directory.GetCurrentDirectory();
    if (name.IndexOfAny(new[] { '\\', '/', ':' }) >= 0) return Is(here, name);
    string at = NeedCurrentDirectoryForExePathW(name) ? Is(here, name) : null;
    foreach (string d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
      if (at != null) break;
      string dir = d.Trim().Trim('"');
      if (dir.Length > 0) at = Is(dir, name);
    }
    return at;
  }

  /**
   * The tool's pipes, which this has copies of: the first three, and what Node opened beyond them (an "ipc" channel, a fourth pipe), which come
   * in a block: a count, a byte each, a handle each.
   */
  static HashSet<long> Pipes(STARTUPINFO si) {
    var seen = new HashSet<long>();
    if ((si.dwFlags & 0x100) != 0) foreach (IntPtr h in new[] { si.hStdInput, si.hStdOutput, si.hStdError }) seen.Add(h.ToInt64());
    int len = (ushort)si.cbReserved2;
    if (si.lpReserved2 != IntPtr.Zero && len >= 4) {
      int n = Marshal.ReadInt32(si.lpReserved2);
      for (int i = 0; i < n && 4 + n + (i + 1) * IntPtr.Size <= len; i++) seen.Add(Marshal.ReadIntPtr(IntPtr.Add(si.lpReserved2, 4 + n + i * IntPtr.Size)).ToInt64());
    }
    seen.RemoveWhere(h => h == 0 || h == -1 || h == -2);
    return seen;
  }
  /** Any other handle here to one of those, whoever in this program made it. */
  static List<long> Copies(HashSet<long> pipes) {
    var found = new List<long>();
    for (long h = 4; h < 0x2000; h += 4) {
      if (pipes.Contains(h)) continue;
      foreach (long p in pipes) if (CompareObjectHandles(new IntPtr(h), new IntPtr(p))) { found.Add(h); break; }
    }
    return found;
  }

  static readonly CtrlHandler Ctrl = OnCtrl;
  static IntPtr tool = IntPtr.Zero;
  /** Ctrl-C goes to every program at the console, the tool among them: it decides. A console being closed waits for the tool. */
  static bool OnCtrl(int what) {
    if (what >= 2 && tool != IntPtr.Zero) WaitForSingleObject(tool, 10000);
    return true;
  }

  static void Say(string s) {
    var b = Encoding.UTF8.GetBytes(s + "\n");
    using (var e = Console.OpenStandardError()) e.Write(b, 0, b.Length);
  }

  static int Start(string app, string line, bool keep) {
    if (Admin()) throw new Cant("admin");
    var logons = new List<SecurityIdentifier>();
    IntPtr token = Token(logons);
    string desk = Desktop(User(), logons);

    var si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    GetStartupInfoW(ref si);
    // What Friday gave this one is the tool's: its pipes, its fourth and fifth files, how its window would show. Only where that is changes.
    si.lpDesktop = Marshal.StringToHGlobalUni(desk);
    si.lpReserved = IntPtr.Zero;
    si.dwFlags &= ~0x40000000;

    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    // Ends with this program; what the tool starts is its own to keep (as Node has it for what it starts).
    var l = new JOB_LIMITS { LimitFlags = 0x2000 | 0x1000 | 0x800 };
    if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref l, Marshal.SizeOf(typeof(JOB_LIMITS)))) throw Cant.At("job");
    SetConsoleCtrlHandler(Ctrl, true);

    // The tool gets each once: with a copy it doesn't know of, one it closes would stay open to whoever reads it. Then none stays here.
    var pipes = Pipes(si);
    foreach (long h in Copies(pipes)) SetHandleInformation(new IntPtr(h), 1, 0);

    PROCESS_INFORMATION pi;
    uint flags = 0x4; // CREATE_SUSPENDED
    if (GetConsoleCP() == 0) flags |= 0x8; // no console here, so none is made for it either
    if (!CreateProcessAsUserW(token, app, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, IntPtr.Zero, ref si, out pi)) {
      int e = Marshal.GetLastWin32Error();
      if (e != 2 && e != 3 && e != 193 && e != 740) throw new Cant("start " + e + " " + new Win32Exception(e).Message);
      Say(app + ": " + new Win32Exception(e).Message);
      return e == 193 || e == 740 ? 126 : 127;
    }
    if (!AssignProcessToJobObject(job, pi.hProcess)) {
      var c = Cant.At("job join");
      TerminateProcess(pi.hProcess, CANT);
      throw c;
    }
    tool = pi.hProcess;
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);
    CloseHandle(token);
    if (!keep) {
      foreach (long h in Copies(pipes)) CloseHandle(new IntPtr(h));
      foreach (long h in pipes) CloseHandle(new IntPtr(h));
    }
    WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
    uint code;
    GetExitCodeProcess(pi.hProcess, out code);
    GC.KeepAlive(Ctrl);
    return unchecked((int)code);
  }

  // ── whether it can be done here ──

  /** Run as the tool would be. */
  static int Probe(int port) {
    try { using (var c = new TcpClient()) c.Connect(IPAddress.Loopback, port); } catch (SocketException) { return 10; }
    if (OpenWindowStationW("WinSta0", false, 0x2) != IntPtr.Zero) return 12;
    if (OpenInputDesktop(0, false, 0x1) != IntPtr.Zero) return 14;
    using (var me = WindowsIdentity.GetCurrent()) if (new WindowsPrincipal(me).IsInRole(Interactive)) return 16;
    // None came along by mistake.
    string own = NameOf(GetProcessWindowStation());
    if (own == null || string.Equals(own, "WinSta0", StringComparison.OrdinalIgnoreCase)) return 15;
    for (int h = 4; h < 0x4000; h += 4) if (string.Equals(NameOf(new IntPtr(h)), "WinSta0", StringComparison.OrdinalIgnoreCase)) return 13;
    return 0;
  }

  static int Check() {
    // It does open from here: where it doesn't, not opening it in there would show nothing.
    IntPtr h = OpenWindowStationW("WinSta0", false, 0x2);
    if (h == IntPtr.Zero) throw Cant.At("session");
    CloseWindowStation(h);
    var l = new TcpListener(IPAddress.Loopback, 0);
    l.Start();
    string me = System.Reflection.Assembly.GetExecutingAssembly().Location;
    int code = Start(me, "\"" + me + "\" --probe " + ((IPEndPoint)l.LocalEndpoint).Port, true);
    l.Stop();
    if (code != 0) throw new Cant("probe " + code);
    return 0;
  }

  static int Main() {
    string line = Marshal.PtrToStringUni(GetCommandLineW());
    int at;
    First(line, out at);
    line = line.Substring(at);
    int rest;
    string name = First(line, out rest);
    bool check = name == "--check";
    try {
      if (name == "") return 64;
      if (check) return Check();
      if (name == "--probe") return Probe(int.Parse(line.Substring(rest)));
      string app = Find(name);
      if (app == null) { Say(name + ": not found"); return 127; }
      string x = Path.GetExtension(app).ToLowerInvariant();
      // As Node has it: their arguments are read by cmd.exe, not by Windows, and must be written for it.
      if (x == ".cmd" || x == ".bat") { Say(name + ": start it through cmd.exe"); return 126; }
      return Start(app, line, false);
    } catch (Cant e) {
      if (check) Console.WriteLine(e.Message);
      Say("friday-apart: the screen lock couldn't be applied, so nothing was started (" + e.Message + ")");
      return CANT;
    }
  }
}
