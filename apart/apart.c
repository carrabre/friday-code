// friday-apart: starts a coding tool that macOS doesn't count as Friday (src/runner/apart.ts).
//
// macOS gives a program the permissions of the app responsible for it, and a child's responsible app is its parent's. So a coding
// tool Friday starts has the Screen Recording and Accessibility the person gave Friday. This program gives that up, then starts the
// tool, which is then counted as this program's: whatever the person allowed Friday, it hasn't got.
//
//   friday-apart <program> [arguments]
//
// It starts itself again in place (POSIX_SPAWN_SETEXEC keeps the process) with responsibility_spawnattrs_setdisclaim, as LLDB,
// Chromium, Firefox and iTerm2 do for what they start, and stays for as long as the tool runs: responsibility goes with the process
// that has it. The tool keeps its folder, environment, input and output, and its process group (spawn-cli.ts ends the group). A
// signal sent to this program alone (Ctrl-C) goes on to the tool, and its exit is the tool's.
//
// The call isn't in Apple's documentation. Where it is missing, or refuses, nothing is started and it exits 125: src/runner/apart.ts
// checks with --check first, and starts the tool the usual way.
#include <dlfcn.h>
#include <errno.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
#define CANT 125
#define MARK "FRIDAY_APART_PID"

static pid_t tool = 0;
static void pass(int sig) {
  if (tool > 0) kill(tool, sig);
}

typedef int (*disclaim_fn)(posix_spawnattr_t *, int);
typedef pid_t (*responsible_fn)(pid_t);

int main(int argc, char **argv) {
  disclaim_fn disclaim = (disclaim_fn)dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
  responsible_fn responsible = (responsible_fn)dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  if (argc < 2) return 64;
  if (!disclaim || !responsible) return CANT;

  // The mark names this process, so one left in the environment by a friday-apart further up means nothing here.
  char me[32];
  snprintf(me, sizeof me, "%d", getpid());
  const char *mark = getenv(MARK);
  if (!mark || strcmp(mark, me) != 0) {
    char self[4096];
    uint32_t size = sizeof self;
    if (_NSGetExecutablePath(self, &size) != 0) return CANT;
    posix_spawnattr_t attr;
    if (posix_spawnattr_init(&attr) != 0) return CANT;
    if (posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC) != 0 || disclaim(&attr, 1) != 0) return CANT;
    setenv(MARK, me, 1);
    posix_spawn(NULL, self, NULL, &attr, argv, environ);
    return CANT;
  }
  unsetenv(MARK);
  // Said to have worked only when the system agrees that this process answers for itself.
  if (responsible(getpid()) != getpid()) return CANT;
  if (strcmp(argv[1], "--check") == 0) return 0;

  int sigs[] = {SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2, SIGWINCH};
  int n = sizeof sigs / sizeof sigs[0];
  // Held until the tool is there to have them, and given to it as they were.
  sigset_t held, was;
  sigemptyset(&held);
  for (int i = 0; i < n; i++) sigaddset(&held, sigs[i]);
  sigprocmask(SIG_BLOCK, &held, &was);

  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK);
  posix_spawnattr_setsigmask(&attr, &was);
  int e = posix_spawnp(&tool, argv[1], NULL, &attr, argv + 1, environ);
  if (e != 0) {
    fprintf(stderr, "%s: %s\n", argv[1], strerror(e));
    return e == ENOENT ? 127 : 126;
  }
  // The tool's own copies are its business: held here, they would keep its input open after it closed it, and its output after it ended.
  close(0);
  close(1);
  close(2);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = pass;
  sa.sa_flags = SA_RESTART;
  for (int i = 0; i < n; i++) sigaction(sigs[i], &sa, NULL);
  sigprocmask(SIG_SETMASK, &was, NULL);

  int status = 0;
  while (waitpid(tool, &status, 0) < 0)
    if (errno != EINTR) return CANT;
  if (WIFSIGNALED(status)) {
    // Ended by a signal: so does this, for whoever asks how it ended.
    signal(WTERMSIG(status), SIG_DFL);
    kill(getpid(), WTERMSIG(status));
    return 128 + WTERMSIG(status);
  }
  return WEXITSTATUS(status);
}
