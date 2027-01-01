// The Windows CRT can inherit a text-mode stdout pipe even with binmode.obj.
// Only this example's binary exporter needs to change the open descriptor.
#undef main
#include <fcntl.h>
#include <io.h>
#include <stdio.h>

extern int scope_runtime_main(int argc, char **argv);

int main(int argc, char **argv) {
    if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 3;
    return scope_runtime_main(argc, argv);
}
