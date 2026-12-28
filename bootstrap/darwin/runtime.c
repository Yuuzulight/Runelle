#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <unistd.h>

enum { count = 1048576 };
static int32_t cells[count];

int32_t runelle_read(void) {
    unsigned char byte;
    ssize_t n;
    do {
        n = read(STDIN_FILENO, &byte, 1);
    } while (n < 0 && errno == EINTR);
    if (n < 0) _exit(3);
    return n ? byte : -1;
}

int32_t runelle_write(uint32_t value) {
    if (value > 255) _exit(2);
    unsigned char byte = value;
    ssize_t n;
    do {
        n = write(STDOUT_FILENO, &byte, 1);
    } while (n < 0 && errno == EINTR);
    if (n != 1) _exit(3);
    return 0;
}

int32_t runelle_get(uint32_t index) {
    if (index >= count) _exit(2);
    return cells[index];
}

int32_t runelle_put(uint32_t index, int32_t value) {
    if (index >= count) _exit(2);
    cells[index] = value;
    return 0;
}

_Noreturn void runelle_abort(int32_t status) {
    _exit(status ? status : 1);
}

extern _Noreturn void runelle_start(void);

int main(void) {
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) return 3;
    runelle_start();
}
