#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_BYTES 256

static volatile uint64_t g_sink = 0;

static void scan_bytes(const uint8_t *buf, size_t len, int32_t *out_digits, int32_t *out_sum) {
    int32_t digits = 0;
    int32_t sum = 0;
    for (size_t i = 0; i < len; i++) {
        uint8_t b = buf[i];
        if (b >= 48 && b <= 57) {
            digits += 1;
            sum += (int32_t)(b - 48);
        }
    }
    *out_digits = digits;
    *out_sum = sum;
}

int main(int argc, char **argv) {
    const char *input_path = NULL;
    long repeat = 1;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--input") == 0 && i + 1 < argc) {
            input_path = argv[++i];
        } else if (strcmp(argv[i], "--repeat") == 0 && i + 1 < argc) {
            char *end = NULL;
            repeat = strtol(argv[++i], &end, 10);
            if (!end || *end != '\0' || repeat < 1) {
                fprintf(stderr, "Invalid --repeat\n");
                return 1;
            }
        } else {
            fprintf(stderr, "Unknown argument: %s\n", argv[i]);
            return 1;
        }
    }

    if (!input_path) {
        fprintf(stderr, "Missing --input FILE\n");
        return 1;
    }

    int fd = open(input_path, O_RDONLY);
    if (fd < 0) {
        fprintf(stderr, "File\n");
        return 1;
    }

    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        fprintf(stderr, "File\n");
        return 1;
    }

    uint8_t buf[MAX_BYTES + 1];
    size_t total = 0;
    while (total < sizeof(buf)) {
        ssize_t n = read(fd, buf + total, sizeof(buf) - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            fprintf(stderr, "ReadError\n");
            return 1;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);

    if (total > MAX_BYTES) {
        fprintf(stderr, "InputLimit\n");
        return 1;
    }

    int32_t digits = 0;
    int32_t sum = 0;
    char formatted[64];
    formatted[0] = '\0';
    for (long r = 0; r < repeat; r++) {
        scan_bytes(buf, total, &digits, &sum);
        int written = snprintf(
            formatted,
            sizeof(formatted),
            "bytes=%zu digits=%d digitSum=%d",
            total,
            digits,
            sum
        );
        if (written < 0 || (size_t)written >= sizeof(formatted)) {
            fprintf(stderr, "FormatError\n");
            return 1;
        }
        uint64_t acc = 0;
        for (int k = 0; k < written; k++) {
            acc = (acc * 131u) + (unsigned char)formatted[k];
        }
        g_sink = acc;
    }

    printf("%s\n", formatted);
    return 0;
}
