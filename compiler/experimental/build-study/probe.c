// Linux only. Measure one verified child with no descendants, or time
// rustc's existing cc invocation in a separate diagnostic build.
#define _GNU_SOURCE
#include <spawn.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <string.h>
static long ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t)) _exit(2);
    return t.tv_sec * 1000000000L + t.tv_nsec;
}
int main(int argc, char **argv) {
    int linkmode = argc > 1 && !strcmp(argv[1], "-m64");
    if (!linkmode && argc != 1) return 2;
    char *app[] = {"./app", NULL};
    argv[0] = "/usr/bin/cc";
    pid_t pid;
    long start = ns();
    if (posix_spawn(&pid, linkmode ? argv[0] : app[0], NULL, NULL,
                    linkmode ? argv : app, environ)) return 3;
    struct rusage usage;
    int status;
    if (wait4(pid, &status, 0, &usage) != pid || status) return 4;
    long elapsed = ns()-start;
    if (linkmode) {
        FILE *out = fopen("link.ns","wx");
        if (!out) return 5;
        fprintf(out,"%ld\n",elapsed);
        return fclose(out) != 0;
    }
    fprintf(stderr,"%ld\n",usage.ru_maxrss);
}
