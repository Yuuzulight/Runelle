// Private Linux socket supplied by the launcher. Never mix control bytes
// with the receipt. Each nonzero result goes through common SDL cleanup.
#include <poll.h>
#include <unistd.h>

static int checkpoint(void) {
    struct pollfd control = {.fd = 3, .events = POLLIN};
    char command;
    if (write(3, "R", 1) != 1) return 11;
    if (poll(&control, 1, 2500) != 1 || read(3, &command, 1) != 1) return 11;
#ifdef TEST_UNRESPONSIVE
    SDL_Delay(3000);
#endif
    switch (command) {
        case 'G': return 0;
        case 'C': return 9;
        case 'T': return 10;
        default: return 11;
    }
}
