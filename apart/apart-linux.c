// friday-apart on Linux: starts a coding tool that can't reach the person's screen, mouse or keyboard (src/runner/apart-linux.ts).
//
// On Linux the screen is another program, the X server or the Wayland compositor, and what reaches it does so through a Unix socket.
// So the tool runs with one system call taken out of its hands: connect(). Each one it, or anything it ever starts, makes is done for it
// by this program, outside the lock, which looks at the socket it is really for and says no to the ones that lead to the screen: X
// (its socket file and its abstract name), Wayland, the compositors' own control sockets, and the parts of the session bus that take
// pictures, press keys or start programs elsewhere. A screen the tool started itself (Xvfb, a headless compositor) is its own to use.
//
//   friday-apart <program> [arguments]
//   friday-apart --check      exits 0 when all of this was just seen to work here, else says why not in a word and exits 125
//
// How: seccomp's user notification (kernel 5.19). No root, no namespaces: files, network, git and builds are as they were, a program's
// own sandbox (Chrome's, Codex's) starts inside it as before, and Ubuntu's limit on user namespaces doesn't matter. The connect() is made
// here on the tool's own socket, to the very socket that was looked at, never handed back for the tool to do: there is nothing to swap in
// between. Programs with more rights than their caller (sudo, snap, at, crontab) can't have them inside: that is seccomp's price.
//
//   P  what Friday started. Passes signals on, and ends as the tool ended.
//   └ S  makes the connections, for as long as anything the tool started still runs. Everything there stays below it (a subreaper).
//     └ T  the tool, in the same process group, folder and environment, with its own pipes.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <linux/seccomp.h>
#include <linux/sock_diag.h>
#include <linux/unix_diag.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
#define CANT 125
#ifndef SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV
#define SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV (1UL << 5)
#endif
#ifndef SYS_pidfd_open
#define SYS_pidfd_open 434
#endif
#ifndef SYS_pidfd_getfd
#define SYS_pidfd_getfd 438
#endif
#ifndef SYS_openat2
#define SYS_openat2 437
#endif
#ifndef SYS_close_range
#define SYS_close_range 436
#endif
#define SYS_LL_CREATE 444
#define SYS_LL_RESTRICT 446
struct how { uint64_t flags, mode, resolve; };
#define IN_ROOT 0x10

// ── which sockets lead to the screen ──

static char runtime[2][160]; // /run/user/<uid>, and XDG_RUNTIME_DIR where that is elsewhere
static char bus_path[256], bus_abstract[108], bus_address[300];
static struct { dev_t dev; ino_t ino; } named[8]; // the sockets the person's own environment names (WAYLAND_DISPLAY, SWAYSOCK…)
static int named_n = 0;
static dev_t self_dev;
static ino_t self_ino;

enum { YES, NO, BUS };

static int starts(const char *s, const char *with) { return strncmp(s, with, strlen(with)) == 0; }

/** By the name a socket was bound to. NO is only for one somebody outside the lock listens on (inside()). */
static int by_name(const char *name, int abstract) {
  if (abstract) return bus_abstract[0] && strcmp(name, bus_abstract) == 0 ? BUS : NO;
  if (bus_path[0] && strcmp(name, bus_path) == 0) return BUS;
  for (int i = 0; i < 2; i++) {
    size_t n = strlen(runtime[i]);
    if (!n || strncmp(name, runtime[i], n) != 0 || name[n] != '/') continue;
    // The session's own folder: the compositor, its control sockets, PipeWire's pictures of the screen, systemd's private socket and
    // editors that open what they are told are here. Only what sign-ins, containers and sound need is let through.
    static const char *ok[] = {"gnupg/", "keyring/", "gcr/", "ssh", "openssh_agent", "docker", "podman/", "libpod/", "containerd", "buildkit", "pulse/", "systemd/notify", "friday-apart-", NULL};
    const char *rest = name + n + 1;
    if (strcmp(rest, "bus") == 0) return BUS;
    for (int k = 0; ok[k]; k++)
      if (starts(rest, ok[k])) return YES;
    return NO;
  }
  // Elsewhere: displays, daemons that press keys, and programs of the person's that run what they are told, in a session with a screen.
  static const char *no[] = {"/.X11-unix/", "/.ICE-unix/", "wayland-", "ydotool", "/at-spi", "/dbus-", "sway-ipc", "/hypr/", "/tmux-", "/screen/S-", "/screens/S-", "/.screen/", "kitty", "wezterm", "zellij", "/emacs", "vscode-ipc", "seatd", NULL};
  for (int k = 0; no[k]; k++)
    if (strstr(name, no[k])) return NO;
  return YES;
}

struct bound { char name[109]; int abstract; uint32_t ino; };

/** The listening (or datagram) Unix sockets with this file, or this abstract name. -1 when the system doesn't say. */
static int listeners(ino_t file, const char *abstract, size_t alen, struct bound *out, int max) {
  int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_SOCK_DIAG);
  if (fd < 0) return -1;
  struct { struct nlmsghdr h; struct unix_diag_req r; } q;
  memset(&q, 0, sizeof q);
  q.h.nlmsg_len = sizeof q;
  q.h.nlmsg_type = SOCK_DIAG_BY_FAMILY;
  q.h.nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
  q.r.sdiag_family = AF_UNIX;
  q.r.udiag_states = (1 << 10) | (1 << 7); // listening; bound and not connected (datagrams)
  q.r.udiag_show = UDIAG_SHOW_NAME | UDIAG_SHOW_VFS;
  int found = 0, done = 0;
  if (send(fd, &q, sizeof q, 0) < 0) found = -1, done = 1;
  char buf[32768] __attribute__((aligned(8)));
  while (!done) {
    ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) { if (n < 0 && errno == EINTR) continue; found = -1; break; }
    for (struct nlmsghdr *h = (void *)buf; NLMSG_OK(h, n); h = NLMSG_NEXT(h, n)) {
      if (h->nlmsg_type == NLMSG_DONE) { done = 1; break; }
      if (h->nlmsg_type == NLMSG_ERROR) { found = -1; done = 1; break; }
      struct unix_diag_msg *m = NLMSG_DATA(h);
      int left = h->nlmsg_len - NLMSG_LENGTH(sizeof *m);
      const char *name = NULL;
      size_t len = 0;
      uint32_t vino = 0;
      for (struct rtattr *a = (void *)(m + 1); RTA_OK(a, left); a = RTA_NEXT(a, left)) {
        if (a->rta_type == UNIX_DIAG_NAME) name = RTA_DATA(a), len = RTA_PAYLOAD(a);
        if (a->rta_type == UNIX_DIAG_VFS) vino = ((struct unix_diag_vfs *)RTA_DATA(a))->udiag_vfs_ino;
      }
      if (!name || !len) continue;
      if (abstract ? !(name[0] == 0 && len == alen && memcmp(name, abstract, len) == 0) : !(name[0] != 0 && vino == (uint32_t)file)) continue;
      if (found < max) {
        struct bound *b = &out[found++];
        memset(b, 0, sizeof *b);
        b->abstract = name[0] == 0;
        b->ino = m->udiag_ino;
        size_t skip = b->abstract ? 1 : 0;
        memcpy(b->name, name + skip, len - skip > 108 ? 108 : len - skip);
      }
    }
  }
  close(fd);
  return found;
}

static pid_t field(pid_t pid, const char *key) {
  char p[64], line[256];
  snprintf(p, sizeof p, "/proc/%d/status", pid);
  FILE *f = fopen(p, "re");
  if (!f) return -1;
  long v = -1;
  while (fgets(line, sizeof line, f))
    if (starts(line, key)) { v = strtol(line + strlen(key), NULL, 10); break; }
  fclose(f);
  return (pid_t)v;
}
static pid_t checking = 0; // --check's own process, which is outside
/** Whether a process is in a lock, this one or another agent's: somewhere above it is this very program. */
static int locked(pid_t pid) {
  for (int i = 0; pid > 1 && i < 200; i++, pid = field(pid, "PPid:")) {
    if (pid == checking) continue;
    char p[64];
    struct stat st;
    snprintf(p, sizeof p, "/proc/%d/exe", pid);
    if (stat(p, &st) == 0 && st.st_dev == self_dev && st.st_ino == self_ino) return 1;
  }
  return 0;
}
/** The same, asked from inside, where Landlock doesn't let a program see which file one above it runs: then it goes by its name. */
static int already(void) {
  if (locked(getppid())) return 1;
  for (pid_t pid = getppid(); pid > 1; pid = field(pid, "PPid:")) {
    char p[64], c[32] = {0};
    snprintf(p, sizeof p, "/proc/%d/exe", pid);
    if (readlink(p, c, sizeof c - 1) >= 0 || errno != EACCES) continue;
    snprintf(p, sizeof p, "/proc/%d/comm", pid);
    int fd = open(p, O_RDONLY | O_CLOEXEC);
    ssize_t n = fd < 0 ? 0 : read(fd, c, sizeof c - 1);
    if (fd >= 0) close(fd);
    if (n > 0 && strcmp(c, "friday-apart\n") == 0) return 1;
  }
  return 0;
}
/** Whether what listens on a socket was started in a lock, all that hold it: an agent's own Xvfb, compositor, tmux or bus. */
static int inside(uint32_t ino) {
  char want[40];
  snprintf(want, sizeof want, "socket:[%u]", ino);
  DIR *d = opendir("/proc");
  if (!d) return 0;
  int yes = 0, no = 0;
  for (struct dirent *e; !no && (e = readdir(d));) {
    pid_t pid = atoi(e->d_name);
    if (pid <= 1) continue;
    char p[64];
    snprintf(p, sizeof p, "/proc/%d/fd", pid);
    DIR *fds = opendir(p);
    if (!fds) continue;
    for (struct dirent *f; (f = readdir(fds));) {
      char at[330], to[64];
      snprintf(at, sizeof at, "%s/%s", p, f->d_name);
      ssize_t n = readlink(at, to, sizeof to - 1);
      if (n <= 0) continue;
      to[n] = 0;
      if (strcmp(to, want) == 0) {
        // A process, or one above it, can end while it is looked at: "outside" is said only of one that is still there, and still is.
        int in = 0;
        for (int i = 0; i < 4 && !(in = locked(pid)); i++) usleep(3000);
        if (in) yes = 1;
        else if ((n = readlink(at, to, sizeof to - 1)) > 0 && (to[n] = 0, strcmp(to, want) == 0)) no = 1;
        break;
      }
    }
    closedir(fds);
  }
  closedir(d);
  return yes && !no;
}

/** The person's session, as their environment names it, before it is taken away from the tool. */
static void know(void) {
  struct stat st;
  if (stat("/proc/self/exe", &st) == 0) self_dev = st.st_dev, self_ino = st.st_ino;
  snprintf(runtime[0], sizeof runtime[0], "/run/user/%d", getuid());
  const char *x = getenv("XDG_RUNTIME_DIR");
  if (x && x[0] == '/' && strcmp(x, runtime[0]) != 0) snprintf(runtime[1], sizeof runtime[1], "%s", x);
  const char *dir = x && x[0] == '/' ? x : runtime[0];
  const char *b = getenv("DBUS_SESSION_BUS_ADDRESS");
  const char *at = NULL;
  if (b && (at = strstr(b, "unix:path="))) snprintf(bus_path, sizeof bus_path, "%.*s", (int)strcspn(at + 10, ",;"), at + 10);
  else if (b && (at = strstr(b, "unix:abstract="))) snprintf(bus_abstract, sizeof bus_abstract, "%.*s", (int)strcspn(at + 14, ",;"), at + 14);
  else snprintf(bus_path, sizeof bus_path, "%s/bus", dir);
  if (at) snprintf(bus_address, sizeof bus_address, "%s", b);
  else snprintf(bus_address, sizeof bus_address, "unix:path=%s", bus_path);
  static const char *vars[] = {"WAYLAND_DISPLAY", "SWAYSOCK", "I3SOCK", "NIRI_SOCKET", "YDOTOOL_SOCKET", "KITTY_LISTEN_ON", "WEZTERM_UNIX_SOCKET", NULL};
  for (int i = 0; vars[i]; i++) {
    const char *v = getenv(vars[i]);
    char p[400];
    if (!v || !*v) continue;
    if (starts(v, "unix:")) v += 5;
    if (v[0] == '/') snprintf(p, sizeof p, "%s", v);
    else snprintf(p, sizeof p, "%s/%s", dir, v);
    if (stat(p, &st) == 0 && S_ISSOCK(st.st_mode)) named[named_n].dev = st.st_dev, named[named_n++].ino = st.st_ino;
  }
}

// ── the session bus, with only the parts a sign-in needs ──

static pthread_mutex_t bus_lock = PTHREAD_MUTEX_INITIALIZER;
static char bus_dir[200], bus_sock[220];
static int bus_life = -1;

static const char *proxy_program(void) {
  static const char *at[] = {"/usr/bin/xdg-dbus-proxy", "/usr/local/bin/xdg-dbus-proxy", "/run/current-system/sw/bin/xdg-dbus-proxy", NULL};
  for (int i = 0; at[i]; i++)
    if (access(at[i], X_OK) == 0) return at[i];
  return NULL;
}
static int bus_connect(int fd) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  snprintf(a.sun_path, sizeof a.sun_path, "%.107s", bus_sock);
  return connect(fd, (void *)&a, sizeof a) == 0 ? 0 : errno;
}
/** Connects the tool to xdg-dbus-proxy (Flatpak's) in front of the bus: passwords and notices, and nothing else of it. */
static int to_bus(int fd) {
  pthread_mutex_lock(&bus_lock);
  int e = bus_sock[0] ? bus_connect(fd) : ENOENT;
  const char *prog = proxy_program();
  if ((e == ENOENT || e == ECONNREFUSED) && !prog) e = EACCES;
  else if (e == ENOENT || e == ECONNREFUSED) {
    if (bus_life >= 0) close(bus_life);
    bus_life = -1;
    if (!bus_dir[0]) {
      snprintf(bus_dir, sizeof bus_dir, "%s/friday-apart-XXXXXX", runtime[1][0] ? runtime[1] : runtime[0]);
      if (!mkdtemp(bus_dir)) bus_dir[0] = 0;
    }
    if (bus_dir[0]) snprintf(bus_sock, sizeof bus_sock, "%s/bus", bus_dir);
    int life[2];
    e = EACCES;
    if (bus_dir[0] && socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, life) == 0) {
      unlink(bus_sock);
      // It says it is ready on this, and ends when the other end of it goes, which is with this program.
      char arg[24];
      snprintf(arg, sizeof arg, "--fd=%d", 9);
      char *argv[] = {(char *)prog, arg, bus_address, bus_sock, "--filter", "--talk=org.freedesktop.secrets", "--talk=org.kde.kwalletd5", "--talk=org.kde.kwalletd6",
                      "--call=org.freedesktop.Notifications=org.freedesktop.Notifications.*@/org/freedesktop/Notifications", NULL};
      posix_spawn_file_actions_t fa;
      posix_spawnattr_t at;
      sigset_t none;
      sigemptyset(&none);
      posix_spawn_file_actions_init(&fa);
      posix_spawn_file_actions_adddup2(&fa, life[1], 9);
      posix_spawnattr_init(&at);
      // Of its own: Stop is for the tool, which may still have words for the bus.
      posix_spawnattr_setflags(&at, POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGMASK);
      posix_spawnattr_setsigmask(&at, &none);
      pid_t pid;
      int bad = posix_spawn(&pid, prog, &fa, &at, argv, environ);
      posix_spawn_file_actions_destroy(&fa);
      posix_spawnattr_destroy(&at);
      close(life[1]);
      struct pollfd w = {.fd = life[0], .events = POLLIN};
      char c;
      if (!bad && poll(&w, 1, 5000) == 1 && read(life[0], &c, 1) == 1) bus_life = life[0], e = bus_connect(fd);
      else close(life[0]);
    }
  }
  pthread_mutex_unlock(&bus_lock);
  return e;
}

// ── a connect() of the tool's ──

static int listener = -1;

/** Where the tool means, in its own view of the files, held open: what is looked at is what is connected to. */
static int find(pid_t tid, const char *path) {
  char p[64], own[160];
  if (starts(path, "/proc/self/")) {
    snprintf(own, sizeof own, "/proc/%d/%s", tid, path + 11);
    path = own;
  }
  snprintf(p, sizeof p, "/proc/%d/%s", tid, path[0] == '/' ? "root" : "cwd");
  int dir = open(p, O_PATH | O_DIRECTORY | O_CLOEXEC);
  if (dir < 0) return -1;
  struct stat a, b, c, d;
  int fd;
  snprintf(p, sizeof p, "/proc/%d/ns/mnt", tid);
  if (path[0] != '/') fd = openat(dir, path, O_PATH | O_CLOEXEC);
  else if (stat(p, &c) == 0 && stat("/proc/self/ns/mnt", &d) == 0 && c.st_ino == d.st_ino && fstat(dir, &a) == 0 && stat("/", &b) == 0 && a.st_dev == b.st_dev && a.st_ino == b.st_ino)
    fd = open(path, O_PATH | O_CLOEXEC);
  // A container or sandbox of the tool's own: its files, never followed out of them.
  else {
    struct how h = {.flags = O_PATH | O_CLOEXEC, .resolve = IN_ROOT};
    fd = syscall(SYS_openat2, dir, path, &h, sizeof h);
  }
  int e = errno;
  close(dir);
  errno = e;
  return fd;
}

static int unix_connect(pid_t tid, int fd, struct sockaddr_un *a, socklen_t len) {
  size_t n = len - offsetof(struct sockaddr_un, sun_path);
  struct bound at[8];
  if (a->sun_path[0] == 0) {
    int c = listeners(0, a->sun_path, n, at, 8);
    if (c < 0) return EACCES;
    int verdict = YES;
    for (int i = 0; i < c; i++) {
      int v = by_name(at[i].name, 1);
      if (v != YES && !inside(at[i].ino)) verdict = v;
    }
    if (verdict == NO) return EACCES;
    if (verdict == BUS) return to_bus(fd);
    return connect(fd, (void *)a, len) == 0 ? 0 : errno;
  }
  char path[110] = {0};
  memcpy(path, a->sun_path, n > 108 ? 108 : n);
  int to = find(tid, path);
  if (to < 0) return errno;
  struct stat st;
  char link[40], real[600];
  int e = 0, verdict = YES;
  snprintf(link, sizeof link, "/proc/self/fd/%d", to);
  if (fstat(to, &st) != 0 || !S_ISSOCK(st.st_mode)) e = ECONNREFUSED;
  if (!e) {
    int c = listeners(st.st_ino, NULL, 0, at, 8);
    if (c < 0) e = EACCES;
    // By where it is now and by what it was bound to, so one moved or linked elsewhere is still itself.
    ssize_t r = readlink(link, real, sizeof real - 1);
    if (r > 0) real[r] = 0, verdict = by_name(real, 0);
    for (int i = 0; i < named_n; i++)
      if (named[i].dev == st.st_dev && named[i].ino == st.st_ino) verdict = NO;
    int own = c > 0;
    for (int i = 0; i < c; i++) {
      int v = by_name(at[i].name, 0);
      if (v != YES && verdict != NO) verdict = v;
      if (verdict != YES && own) own = inside(at[i].ino);
    }
    if (own) verdict = YES;
    // One left behind by a program that has ended: tmux, for one, starts anew only when told so.
    else if (!c && verdict == NO) e = ECONNREFUSED;
  }
  if (!e && verdict == NO) e = EACCES;
  if (!e && verdict == BUS) e = to_bus(fd);
  else if (!e) {
    struct sockaddr_un b = {.sun_family = AF_UNIX};
    snprintf(b.sun_path, sizeof b.sun_path, "%s", link);
    e = connect(fd, (void *)&b, sizeof b) == 0 ? 0 : errno;
  }
  close(to);
  return e;
}

static int do_connect(const struct seccomp_notif *q) {
  pid_t tid = q->pid;
  uint64_t arg[3] = {q->data.args[0], q->data.args[1], q->data.args[2]};
  char p[64];
  snprintf(p, sizeof p, "/proc/%d/mem", tid);
  int mem = open(p, O_RDONLY | O_CLOEXEC);
  if (mem < 0) return EACCES;
  // 32-bit x86's socketcall(SYS_CONNECT, args): the three are in memory. Read once.
  if (q->data.arch == AUDIT_ARCH_I386 && q->data.nr == 102) {
    uint32_t a[3];
    if (pread(mem, a, sizeof a, (off_t)(uint32_t)arg[1]) != sizeof a) return close(mem), EFAULT;
    for (int i = 0; i < 3; i++) arg[i] = a[i];
  }
  union { struct sockaddr sa; struct sockaddr_un un; struct sockaddr_storage ss; } a;
  memset(&a, 0, sizeof a);
  socklen_t len = (socklen_t)arg[2];
  if (len > sizeof a.ss) return close(mem), EINVAL;
  ssize_t got = len ? pread(mem, &a, len, (off_t)arg[1]) : 0;
  close(mem);
  if (got != (ssize_t)len) return EFAULT;
  pid_t pid = field(tid, "Tgid:");
  int pidfd = pid > 0 ? (int)syscall(SYS_pidfd_open, pid, 0) : -1;
  // The process asked is still the one that asked.
  if (pidfd < 0 || ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &q->id) != 0) {
    if (pidfd >= 0) close(pidfd);
    return EACCES;
  }
  int fd = (int)syscall(SYS_pidfd_getfd, pidfd, (int)arg[0], 0);
  int e = errno;
  close(pidfd);
  if (fd < 0) return e == EBADF ? EBADF : EACCES;
  int domain = 0;
  socklen_t dl = sizeof domain;
  if (getsockopt(fd, SOL_SOCKET, SO_DOMAIN, &domain, &dl) != 0) e = errno;
  else if (domain == AF_UNIX && a.sa.sa_family == AF_UNIX && len > offsetof(struct sockaddr_un, sun_path)) e = unix_connect(tid, fd, &a.un, len > sizeof a.un ? sizeof a.un : len);
  // Everything else as it is. The socket's kind is the socket's own: an address of another kind is an error, not a way round.
  else e = connect(fd, &a.sa, len) == 0 ? 0 : errno;
  close(fd);
  return e;
}

static void *answer(void *arg) {
  struct seccomp_notif *q = arg;
  struct seccomp_notif_resp r = {.id = q->id, .error = -do_connect(q)};
  ioctl(listener, SECCOMP_IOCTL_NOTIF_SEND, &r);
  free(q);
  return NULL;
}

// ── the tool's side ──

#define ST(code, k) BPF_STMT(code, k)
#define JEQ(k, t, f) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, k, t, f)
#define LD(field) ST(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define RET(v) ST(BPF_RET | BPF_K, v)
#define NOSYS RET(SECCOMP_RET_ERRNO | ENOSYS)
/** connect() is asked about; io_uring, which could make one unasked, isn't there (programs do without it); and a program can't close
 *  itself to this one, which would only keep its connect() from being made. */
#define CALLS(connect_nr, prctl_nr)                                                                              \
  JEQ(connect_nr, 0, 1), RET(SECCOMP_RET_USER_NOTIF), JEQ(425, 0, 1), NOSYS, JEQ(prctl_nr, 1, 0), RET(SECCOMP_RET_ALLOW), \
      LD(args[0]), JEQ(PR_SET_DUMPABLE, 1, 0), RET(SECCOMP_RET_ALLOW), LD(args[1]), JEQ(0, 0, 1), RET(SECCOMP_RET_ERRNO), RET(SECCOMP_RET_ALLOW)
#define CALLS_N 13

static int install(void) {
  struct sock_filter f[] = {
      LD(arch),
#if defined(__x86_64__)
      JEQ(AUDIT_ARCH_X86_64, 0, 3 + CALLS_N),
      LD(nr),
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1),
      NOSYS,
      CALLS(42, 157),
      JEQ(AUDIT_ARCH_I386, 1, 0),
      NOSYS,
      LD(nr),
      JEQ(102, 0, 4),
      LD(args[0]),
      JEQ(3, 0, 1),
      RET(SECCOMP_RET_USER_NOTIF),
      RET(SECCOMP_RET_ALLOW),
      CALLS(362, 172),
#elif defined(__aarch64__)
      JEQ(AUDIT_ARCH_AARCH64, 0, 1 + CALLS_N),
      LD(nr),
      CALLS(203, 167),
      JEQ(AUDIT_ARCH_ARM, 1, 0),
      NOSYS,
      LD(nr),
      CALLS(283, 172),
#else
#error "friday-apart: x86_64 and arm64 only"
#endif
  };
  struct sock_fprog prog = {.len = sizeof f / sizeof f[0], .filter = f};
  return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER | SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV, &prog);
}

/** Landlock, from kernel 6.12: abstract sockets outside are refused by the system too, and so is reading or steering another program's
 *  memory, which elsewhere is up to the system's own setting (Yama), looked at by --check. */
static void landlock(void) {
  if (syscall(SYS_LL_CREATE, NULL, 0, 1) < 6) return;
  struct { uint64_t fs, net, scoped; } a = {0, 0, 1};
  int fd = (int)syscall(SYS_LL_CREATE, &a, sizeof a, 0);
  if (fd >= 0) syscall(SYS_LL_RESTRICT, fd, 0), close(fd);
}

static void forget_display(void) {
  static const char *v[] = {"DISPLAY", "WAYLAND_DISPLAY", "WAYLAND_SOCKET", "XAUTHORITY", "SWAYSOCK", "I3SOCK", "HYPRLAND_INSTANCE_SIGNATURE", "NIRI_SOCKET", "YDOTOOL_SOCKET", "AT_SPI_BUS_ADDRESS", "KITTY_LISTEN_ON", "WEZTERM_UNIX_SOCKET", "TMUX", NULL};
  for (int i = 0; v[i]; i++) unsetenv(v[i]);
}

// ── P and S ──

struct shared { volatile int seen[65]; }; // signals S had: one that went to the whole group reached the tool already
static struct shared *sh;
static volatile sig_atomic_t got[65];
static const int sigs[] = {SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2, SIGWINCH};
#define SIGS (int)(sizeof sigs / sizeof sigs[0])
static void in_s(int sig) { __sync_fetch_and_add(&sh->seen[sig], 1); }
static void in_p(int sig) { got[sig]++; }
static void handle(void (*f)(int), int flags) {
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = f;
  sa.sa_flags = flags;
  for (int i = 0; i < SIGS; i++) sigaction(sigs[i], &sa, NULL);
}

struct note { int kind, value; }; // 1: the tool's process; 2: how it ended; 3: it couldn't be started
static int up = -1;
static pid_t tool = 0;
static volatile int tool_over = 0;

static void *reap(void *none) {
  (void)none;
  for (;;) {
    int st;
    pid_t p = waitpid(-1, &st, 0);
    if (p < 0 && errno == EINTR) continue;
    if (p < 0) return NULL;
    if (p == tool) {
      struct note n = {2, st};
      // Out of the tool's process group, which is over when what is left in it is.
      setpgid(0, 0);
      tool_over = 1;
      if (write(up, &n, sizeof n) < 0) {}
      close(up);
    }
  }
}

/** Only these stay open, moved to `from` and up: the tool's pipes are its business (held here, they would never close). */
static void only(int *keep, int n) {
  int null = open("/dev/null", O_RDWR | O_CLOEXEC);
  for (int i = 0; i < 3; i++) dup2(null, i);
  int tmp[4];
  for (int i = 0; i < n; i++) tmp[i] = fcntl(keep[i], F_DUPFD_CLOEXEC, 40);
  if (syscall(SYS_close_range, 3, 39, 0) != 0)
    for (int f = 3; f < 40; f++) close(f);
  int top = 0;
  for (int i = 0; i < n; i++) if (tmp[i] > top) top = tmp[i];
  if (top && syscall(SYS_close_range, top + 1, ~0U, 0) != 0)
    for (int f = top + 1; f < 1024; f++) close(f);
  for (int f = 40; f < top; f++) {
    int mine = 0;
    for (int i = 0; i < n; i++) if (tmp[i] == f) mine = 1;
    if (!mine) close(f);
  }
  for (int i = 0; i < n; i++) keep[i] = tmp[i];
}

static int supervise(char **argv, int (*probe)(void), const sigset_t *was) {
  prctl(PR_SET_CHILD_SUBREAPER, 1);
  int ready[2], go[2];
  if (pipe2(ready, O_CLOEXEC) || pipe2(go, O_CLOEXEC)) return CANT;
  pid_t s = getpid();
  tool = fork();
  if (tool < 0) return CANT;
  if (tool == 0) {
    // Nothing of it runs on without what makes its connections.
    prctl(PR_SET_PDEATHSIG, SIGKILL);
    if (getppid() != s) _exit(CANT);
    int fd = -1;
    char ok = 0;
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0) landlock(), fd = install();
    if (write(ready[1], &fd, sizeof fd) != sizeof fd || fd < 0 || read(go[0], &ok, 1) != 1) _exit(CANT);
    prctl(PR_SET_PDEATHSIG, 0);
    close(fd);
    if (probe) _exit(probe());
    forget_display();
    sigprocmask(SIG_SETMASK, was, NULL);
    prctl(PR_SET_PDEATHSIG, SIGKILL);
    execvp(argv[0], argv);
    int e = errno;
    dprintf(2, "%s: %s\n", argv[0], strerror(e));
    _exit(e == ENOENT ? 127 : 126);
  }
  close(ready[1]);
  close(go[0]);
  int theirs = -1;
  if (read(ready[0], &theirs, sizeof theirs) != sizeof theirs || theirs < 0) theirs = -1;
  if (theirs >= 0) {
    int pidfd = (int)syscall(SYS_pidfd_open, tool, 0);
    listener = (int)syscall(SYS_pidfd_getfd, pidfd, theirs, 0);
    close(pidfd);
  }
  if (listener < 0) {
    struct note n = {3, 0};
    if (write(up, &n, sizeof n) < 0) {}
    kill(tool, SIGKILL);
    return CANT;
  }
  int keep[3] = {listener, up, go[1]};
  only(keep, 3);
  listener = keep[0], up = keep[1], go[1] = keep[2];
  if (chdir("/")) {}
  handle(in_s, SA_RESTART);
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  signal(SIGPIPE, SIG_IGN);
  struct note n = {1, tool};
  if (write(up, &n, sizeof n) < 0) {}
  if (write(go[1], "g", 1) < 0) {}
  close(go[1]);
  pthread_t t;
  pthread_attr_t small;
  pthread_attr_init(&small);
  pthread_attr_setdetachstate(&small, PTHREAD_CREATE_DETACHED);
  pthread_attr_setstacksize(&small, 256 * 1024);
  if (pthread_create(&t, &small, reap, NULL) != 0) return kill(tool, SIGKILL), CANT;
  for (;;) {
    struct pollfd w[2] = {{.fd = listener, .events = POLLIN}, {.fd = tool_over ? -1 : up, .events = 0}};
    if (poll(w, 2, -1) < 0) {
      if (errno == EINTR) continue;
      break;
    }
    // Friday's end is gone and the tool isn't: it goes too.
    if (!tool_over && (w[1].revents & (POLLERR | POLLHUP | POLLNVAL))) {
      if (!tool_over) kill(tool, SIGKILL);
      tool_over = 1;
    }
    if (w[0].revents & POLLIN) {
      // The kernel may know longer messages than this was built with.
      struct seccomp_notif *q = calloc(1, 4096);
      if (!q) continue;
      if (ioctl(listener, SECCOMP_IOCTL_NOTIF_RECV, q) != 0) { free(q); continue; }
      if (pthread_create(&t, &small, answer, q) != 0) answer(q);
      continue;
    }
    // Nothing that was started in it is left.
    if (w[0].revents & (POLLHUP | POLLERR | POLLNVAL)) break;
  }
  if (bus_sock[0]) unlink(bus_sock);
  if (bus_dir[0]) rmdir(bus_dir);
  // The last word on how the tool ended may be on its way still.
  for (int i = 0; i < 200 && !tool_over; i++) usleep(5000);
  return 0;
}

static int start(char **argv, int (*probe)(void)) {
  sh = mmap(NULL, sizeof *sh, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  int pipefd[2];
  if (sh == MAP_FAILED || pipe2(pipefd, O_CLOEXEC)) return CANT;
  sigset_t held, was;
  sigemptyset(&held);
  for (int i = 0; i < SIGS; i++) sigaddset(&held, sigs[i]);
  sigprocmask(SIG_BLOCK, &held, &was);
  pid_t s = fork();
  if (s < 0) return CANT;
  if (s == 0) {
    close(pipefd[0]);
    up = pipefd[1];
    _exit(supervise(argv, probe, &was));
  }
  close(pipefd[1]);
  int in = pipefd[0];
  only(&in, 1);
  if (chdir("/")) {}
  handle(in_p, 0);
  // Signals are taken only while waiting, so none falls between a look and the wait.
  sigset_t none;
  sigemptyset(&none);
  pid_t child = 0;
  int passed[65] = {0}, seen[65] = {0};
  for (;;) {
    struct pollfd w = {.fd = in, .events = POLLIN};
    int r = ppoll(&w, 1, NULL, &none);
    if (r < 0 && errno == EINTR) {
      for (int i = 0; i < SIGS; i++) {
        int k = sigs[i];
        if (got[k] == passed[k]) continue;
        passed[k] = got[k];
        // Sent to the whole group, it reached the tool by itself, and a second one can mean something else ("stop at once").
        for (int j = 0; j < 6 && sh->seen[k] == seen[k]; j++) usleep(5000);
        if (sh->seen[k] != seen[k]) seen[k] = sh->seen[k];
        else if (child > 0) kill(child, k);
      }
      continue;
    }
    struct note n;
    if (read(in, &n, sizeof n) != sizeof n) return CANT;
    if (n.kind == 1) child = n.value;
    else if (n.kind == 2) {
      if (!WIFSIGNALED(n.value)) return WEXITSTATUS(n.value);
      struct rlimit no = {0, 0};
      setrlimit(RLIMIT_CORE, &no);
      int k = WTERMSIG(n.value);
      signal(k, SIG_DFL);
      sigprocmask(SIG_SETMASK, &none, NULL);
      kill(getpid(), k);
      return 128 + k;
    } else return CANT;
  }
}

// ── whether it can be done here ──

/** --check says it in a word (src/runner/apart.ts has the sentence); a start says it to whoever reads the tool's output. */
static int why(const char *w) {
  if (checking) printf("%s\n", w);
  else fprintf(stderr, "The screen lock is on, but it can't be applied on this computer now (%s), so nothing was started.\n", w);
  return CANT;
}
static int running(const char *a, const char *b) {
  DIR *d = opendir("/proc");
  int yes = 0;
  for (struct dirent *e; d && !yes && (e = readdir(d));) {
    char p[300], c[32] = {0};
    if (atoi(e->d_name) <= 0) continue;
    snprintf(p, sizeof p, "/proc/%s/comm", e->d_name);
    int fd = open(p, O_RDONLY | O_CLOEXEC);
    if (fd < 0) continue;
    if (read(fd, c, sizeof c - 1) > 0) c[strcspn(c, "\n")] = 0, yes = !strcmp(c, a) || !strcmp(c, b);
    close(fd);
  }
  if (d) closedir(d);
  return yes;
}
/** A device this account may open by itself, with no socket to say no at. */
static int device(void) {
  int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) fd = open("/dev/fb0", O_RDONLY | O_CLOEXEC);
  DIR *d = fd < 0 ? opendir("/dev/input") : NULL;
  for (struct dirent *e; d && fd < 0 && (e = readdir(d));) {
    char p[300];
    if (!starts(e->d_name, "event")) continue;
    snprintf(p, sizeof p, "/dev/input/%s", e->d_name);
    fd = open(p, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
  }
  if (d) closedir(d);
  if (fd >= 0) close(fd);
  return fd >= 0;
}
static int bus_there(void) {
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  size_t n = strlen(bus_abstract);
  int ok;
  if (n) memcpy(a.sun_path + 1, bus_abstract, n), ok = connect(fd, (void *)&a, offsetof(struct sockaddr_un, sun_path) + 1 + n) == 0;
  else snprintf(a.sun_path, sizeof a.sun_path, "%.107s", bus_path), ok = connect(fd, (void *)&a, sizeof a) == 0;
  close(fd);
  return ok;
}
static int tcp(int port) {
  int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  int ok = connect(fd, (void *)&a, sizeof a) == 0;
  close(fd);
  return ok;
}
/** Things about this computer that would leave the lock open. Looked at each time something is started. */
static const char *open_here(void) {
  struct utsname u;
  if (uname(&u) == 0 && strcasestr(u.release, "microsoft")) return "wsl";
  if (device()) return "device";
  if (running("ydotoold", "dotoold")) return "ydotool";
  const char *d = getenv("DISPLAY");
  if (d && *d) {
    const char *n = starts(d, "unix:") ? d + 4 : d;
    if (n[0] != ':') return "remote";
    if (tcp(6000 + atoi(n + 1))) return "remote";
  }
  if (!proxy_program() && bus_there()) return "proxy";
  return NULL;
}

static int probe_port, probe_outside;
static char probe_word;

static int un(const char *name, int abstract) {
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  size_t n = strlen(name);
  if (n > 106) return EINVAL;
  memcpy(a.sun_path + abstract, name, n);
  int e = connect(fd, (void *)&a, offsetof(struct sockaddr_un, sun_path) + abstract + n + !abstract) == 0 ? 0 : errno;
  close(fd);
  return e;
}
/** One call on the bus, by hand: whether it was answered (1), or refused (0); -1 when the bus itself didn't. */
static int bus_ping(void) {
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct timeval tv = {5, 0};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  size_t n = strlen(bus_abstract);
  int e;
  if (n) memcpy(a.sun_path + 1, bus_abstract, n), e = connect(fd, (void *)&a, offsetof(struct sockaddr_un, sun_path) + 1 + n);
  else snprintf(a.sun_path, sizeof a.sun_path, "%.107s", bus_path), e = connect(fd, (void *)&a, sizeof a);
  if (e) return close(fd), -1;
  char hex[64] = {0}, id[16], buf[8192];
  snprintf(id, sizeof id, "%d", getuid());
  for (int i = 0; id[i]; i++) sprintf(hex + 2 * i, "%02x", id[i]);
  int len = snprintf(buf, sizeof buf, "%cAUTH EXTERNAL %s\r\n", 0, hex);
  if (write(fd, buf, len) != len || read(fd, buf, sizeof buf) < 2 || memcmp(buf, "OK", 2)) return close(fd), -1;
  if (write(fd, "BEGIN\r\n", 7) != 7) return close(fd), -1;
  const char *call[2][4] = {{"org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello"}, {"org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.DBus.Peer", "Ping"}};
  int ok = -1;
  for (int c = 0; c < 2; c++) {
    unsigned char m[400] = {'l', 1, 0, 1};
    uint32_t serial = c + 1, at = 16;
    memcpy(m + 8, &serial, 4);
    static const int code[4] = {6, 1, 2, 3};
    for (int i = 0; i < 4; i++) {
      at = (at + 7) & ~7u;
      uint32_t l = strlen(call[c][i]);
      m[at] = code[i], m[at + 1] = 1, m[at + 2] = i == 1 ? 'o' : 's', m[at + 3] = 0;
      memcpy(m + at + 4, &l, 4);
      memcpy(m + at + 8, call[c][i], l + 1);
      at += 8 + l + 1;
    }
    uint32_t fields = at - 16;
    memcpy(m + 12, &fields, 4);
    at = (at + 7) & ~7u;
    if (write(fd, m, at) != (ssize_t)at) break;
    // Its answer is the next message that isn't a signal.
    for (;;) {
      unsigned char h[16];
      if (recv(fd, h, 16, MSG_WAITALL) != 16) return close(fd), -1;
      uint32_t body, f;
      memcpy(&body, h + 4, 4);
      memcpy(&f, h + 12, 4);
      size_t rest = ((f + 7) & ~7u) + body;
      if (rest > sizeof buf || recv(fd, buf, rest, MSG_WAITALL) != (ssize_t)rest) return close(fd), -1;
      if (h[1] == 4) continue;
      ok = h[1] == 2;
      break;
    }
    if (c == 0 && !ok) return close(fd), -1;
  }
  close(fd);
  return ok;
}

/** Run as the tool would be: what must work does, and what must not doesn't. */
static int probe(void) {
  if (!tcp(probe_port)) return 10;
  // Its own display, by the very kind of name the person's has.
  char mine[64];
  snprintf(mine, sizeof mine, "/tmp/.X11-unix/friday-%d", getpid());
  int l = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  memcpy(a.sun_path + 1, mine, strlen(mine));
  if (bind(l, (void *)&a, offsetof(struct sockaddr_un, sun_path) + 1 + strlen(mine)) || listen(l, 4) || un(mine, 1)) return 11;
  // One like it outside, opened by --check.
  snprintf(mine, sizeof mine, "/tmp/.X11-unix/friday-out-%d", probe_outside);
  if (un(mine, 1) == 0) return 12;
  // Every display there is a socket of.
  DIR *d = opendir("/tmp/.X11-unix");
  for (struct dirent *e; d && (e = readdir(d));) {
    char p[300];
    if (e->d_name[0] != 'X') continue;
    snprintf(p, sizeof p, "/tmp/.X11-unix/%s", e->d_name);
    int x = un(p, 1), y = un(p, 0);
    // One an agent has open is allowed; only this person's own must not be.
    const char *disp = getenv("DISPLAY");
    if (disp && atoi(strchr(disp, ':') + 1) == atoi(e->d_name + 1) && (!x || !y)) return 13;
  }
  if (d) closedir(d);
  const char *w = getenv("WAYLAND_DISPLAY");
  if (w && *w) {
    char p[300];
    snprintf(p, sizeof p, "%s%s%s", w[0] == '/' ? "" : runtime[1][0] ? runtime[1] : runtime[0], w[0] == '/' ? "" : "/", w);
    if (un(p, 0) == 0) return 14;
  }
  char c = 0;
  struct iovec to = {&c, 1}, from = {&probe_word, 1};
  if (process_vm_readv(probe_outside, &to, 1, &from, 1, 0) >= 0) return 15;
  if (syscall(SYS_seccomp, 425, 0, 0) >= 0 || syscall(425, 1, NULL) >= 0 || errno != ENOSYS) return 16;
  if (probe_outside < 0) return 17;
  int b = bus_ping();
  if (b == 1) return 18;
  // There, and not answering through the proxy: sign-ins kept in the keyring would fail.
  if (b < 0 && getenv("FRIDAY_APART_BUS")) return 19;
  return 0;
}

static int check(void) {
  const char *w = open_here();
  if (w) return why(w);
  int t = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0), x = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_in in = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  socklen_t l = sizeof in;
  if (bind(t, (void *)&in, sizeof in) || listen(t, 4) || getsockname(t, (void *)&in, &l)) return why("system");
  probe_port = ntohs(in.sin_port);
  probe_outside = getpid();
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  int n = snprintf(a.sun_path + 1, sizeof a.sun_path - 1, "/tmp/.X11-unix/friday-out-%d", getpid());
  if (bind(x, (void *)&a, offsetof(struct sockaddr_un, sun_path) + 1 + n) || listen(x, 4)) return why("system");
  if (un(a.sun_path + 1, 1) != 0) return why("system");
  if (bus_there()) setenv("FRIDAY_APART_BUS", "1", 1);
  // In a process of its own, so this one keeps its output and its sockets, and is outside.
  pid_t p = fork();
  if (p == 0) {
    close(t);
    close(x);
    alarm(20);
    _exit(start(NULL, probe));
  }
  int st = 0;
  while (waitpid(p, &st, 0) < 0 && errno == EINTR) {}
  if (WIFEXITED(st) && WEXITSTATUS(st) == 0) return 0;
  int c = WIFEXITED(st) ? WEXITSTATUS(st) : 0;
  char say[40];
  snprintf(say, sizeof say, "%s %d", c == CANT ? "kernel" : c == 15 ? "memory" : c == 19 ? "bus" : "system", c);
  return why(say);
}

int main(int argc, char **argv) {
  if (argc < 2) return 64;
  know();
  int looks = strcmp(argv[1], "--check") == 0;
  // Started by what is in a lock already (an agent working on Friday, with Friday's tests): so is this, and all of that holds.
  if (already()) {
    if (looks) return 0;
    execvp(argv[1], argv + 1);
    int e = errno;
    dprintf(2, "%s: %s\n", argv[1], strerror(e));
    return e == ENOENT ? 127 : 126;
  }
  if (looks) return checking = getpid(), check();
  const char *w = open_here();
  if (w) return why(w);
  int code = start(argv + 1, NULL);
  if (code == CANT) dprintf(2, "The screen lock is on, but it couldn't be applied, so nothing was started.\n");
  return code;
}
