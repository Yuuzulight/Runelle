// Compile this wrapper only for installed Runelle tools. Preserve stdout bytes
// for migration previews, source literals and editor pipes. The runtime object
// installed for linking user applications keeps its original main and CRT mode.
#define main runelle_tool_main
#include "runtime.c"
#undef main
#include <fcntl.h>
#include <io.h>

int main(int argc, char **argv) {
    if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 1;
    return runelle_tool_main(argc, argv);
}
