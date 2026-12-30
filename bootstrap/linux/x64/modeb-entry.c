#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

typedef struct {
  int64_t result;
  uint64_t remaining;
} runelle_obs;

extern runelle_obs runelle_bytes(uint32_t fuel, const uint8_t *frame);

int main(int argc, char **argv) {
  uint32_t fuel = 10000u;
  if (argc == 3 && strcmp(argv[1], "--fuel") == 0) {
    char *end = NULL;
    unsigned long v = strtoul(argv[2], &end, 10);
    if (!end || *end != '\0' || v > 10000ul) {
      fprintf(stderr, "runelle: invalid --fuel value\n");
      return 2;
    }
    fuel = (uint32_t)v;
  } else if (argc != 1) {
    fprintf(stderr, "Usage: %s [--fuel N]\n", argv[0]);
    return 2;
  }

  uint8_t buf[257];
  size_t total = 0;
  while (total < sizeof(buf)) {
    ssize_t n = read(STDIN_FILENO, buf + total, sizeof(buf) - total);
    if (n < 0) {
      if (errno == EINTR) continue;
      return 3;
    }
    if (n == 0) break;
    total += (size_t)n;
  }
  if (total > 256) {
    fprintf(stderr, "FAULT:InputLimit\n");
    return 2;
  }

  uint8_t *frame = mmap(NULL, 4096, PROT_READ | PROT_WRITE,
                        MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (frame == MAP_FAILED) return 3;

  uint32_t ver = 1u;
  uint32_t len = (uint32_t)total;
  memcpy(frame, &ver, 4);
  memcpy(frame + 4, &len, 4);
  if (total > 0) memcpy(frame + 8, buf, total);

  if (mprotect(frame, 4096, PROT_READ) != 0) return 3;

  runelle_obs obs = runelle_bytes(fuel, frame);
  if (obs.result >= 2147483648LL) {
    const char *fault = "Fault";
    if (obs.result == 2147483648LL) fault = "Overflow";
    else if (obs.result == 2147483649LL) fault = "Division";
    else if (obs.result == 2147483650LL) fault = "Limit";
    else if (obs.result == 2147483651LL) fault = "Bounds";
    fprintf(stderr, "FAULT:%s\n", fault);
    return 2;
  }

  printf("%lld\n", (long long)obs.result);
  return 0;
}
