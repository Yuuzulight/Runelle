#include <stdint.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <io.h>
#include <fcntl.h>

static int32_t checked(int64_t n) {
    if (n < INT32_MIN || n > INT32_MAX) exit(3);
    return (int32_t)n;
}
static int32_t nextbyte(void) {
    int b = fgetc(stdin);
    if (b == EOF) exit(4);
    return b;
}
static int32_t readtwo(void) {
    int32_t lo = nextbyte();
    int32_t hi = nextbyte();
    return checked((int64_t)lo + checked((int64_t)hi * 256));
}
int main(void) {
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 ||
        _setmode(_fileno(stdout), _O_BINARY) == -1) return 3;
    int32_t lo = readtwo();
    int32_t hi = nextbyte();
    int32_t n = checked((int64_t)lo + checked((int64_t)hi * 65536));
    int32_t x = readtwo();
    int32_t y = readtwo();
    if (n > 10000000 || fgetc(stdin) != EOF || ferror(stdin)) return 4;
    while (n > 0) {
        x = checked((int64_t)checked((int64_t)x * 25173) + 13849) & 65535;
        const int32_t red = checked((int64_t)((x >> 11) & 31) * 616);
        const int32_t green = checked((int64_t)((x >> 5) & 63) * 600);
        const int32_t blue = checked((int64_t)(x & 31) * 232);
        const int32_t luma = checked((int64_t)checked((int64_t)red + green) + blue) >> 8;
        y = checked((int64_t)y + luma) & 65535;
        n = checked((int64_t)n - 1);
    }
    const unsigned char out[] = {(unsigned char)(x & 255), (unsigned char)(x >> 8),
                                 (unsigned char)(y & 255), (unsigned char)(y >> 8)};
    if (fwrite(out, 1, sizeof out, stdout) != sizeof out || fflush(stdout) != 0) return 3;
    return 0;
}
