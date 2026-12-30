#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <time.h>

typedef struct {
  int64_t result;
  uint64_t remaining;
} observation;

extern observation runelle_bytes(uint32_t fuel, const uint8_t *frame);

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static uint64_t mix64(uint64_t h, int64_t res, uint64_t rem) {
  h ^= (uint64_t)res + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
  h ^= rem + 0xbf58476d1ce4e5b9ULL + (h << 6) + (h >> 2);
  return h;
}

static int validate_frame_v1(const uint8_t *f) {
  uint32_t ver = 0;
  int32_t len = 0;
  memcpy(&ver, f, 4);
  memcpy(&len, f + 4, 4);
  if (ver != 1 || len < 0 || len > 256) return 0;
  for (int i = 8 + len; i < 264; i++) {
    if (f[i] != 0) return 0;
  }
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 3 || argc > 4) {
    fprintf(stderr, "Usage: %s <batch.bin> <reps> [dump.bin]\n", argv[0]);
    return 2;
  }
  const char *batch_path = argv[1];
  uint32_t reps = (uint32_t)strtoul(argv[2], NULL, 10);
  const char *dump_path = argc == 4 ? argv[3] : NULL;
  if (reps == 0) return 3;

  FILE *fp = fopen(batch_path, "rb");
  if (!fp) return 4;
  uint32_t count = 0;
  if (fread(&count, 4, 1, fp) != 1 || count == 0) {
    fclose(fp);
    return 5;
  }

  uint32_t *fuels = malloc((size_t)count * sizeof(uint32_t));
  size_t frames_bytes = (size_t)count * 264;
  size_t mmap_bytes = (frames_bytes + 4095) & ~(size_t)4095;
  uint8_t *frames = mmap(NULL, mmap_bytes, PROT_READ | PROT_WRITE,
                         MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  observation *last_out = malloc((size_t)count * sizeof(observation));
  if (!fuels || frames == MAP_FAILED || !last_out) return 6;

  for (uint32_t i = 0; i < count; i++) {
    if (fread(&fuels[i], 4, 1, fp) != 1) return 7;
    if (fread(frames + (size_t)i * 264, 1, 264, fp) != 264) return 8;
    if (!validate_frame_v1(frames + (size_t)i * 264)) return 9;
  }
  fclose(fp);

  // Enforce hardware read-only frame storage once at boundary.
  if (mprotect(frames, mmap_bytes, PROT_READ) != 0) return 10;

  // Cold pass (first execution of the full batch).
  uint64_t t0 = now_ns();
  uint64_t checksum = 0;
  for (uint32_t i = 0; i < count; i++) {
    observation o = runelle_bytes(fuels[i], frames + (size_t)i * 264);
    last_out[i] = o;
    checksum = mix64(checksum, o.result, o.remaining);
  }
  uint64_t cold_ns = now_ns() - t0;

  // Warm passes.
  uint64_t warm_sum = 0;
  uint64_t w0 = now_ns();
  for (uint32_t r = 0; r < reps; r++) {
    for (uint32_t i = 0; i < count; i++) {
      observation o = runelle_bytes(fuels[i], frames + (size_t)i * 264);
      warm_sum = mix64(warm_sum, o.result, o.remaining);
    }
  }
  uint64_t warm_ns = now_ns() - w0;

  if (dump_path) {
    FILE *df = fopen(dump_path, "wb");
    if (!df) return 11;
    if (fwrite(last_out, sizeof(observation), count, df) != count) {
      fclose(df);
      return 12;
    }
    fclose(df);
  }

  FILE *sf = fopen("/proc/self/status", "r");
  long rss_kb = 0;
  if (sf) {
    char line[256];
    while (fgets(line, sizeof line, sf)) {
      if (strncmp(line, "VmHWM:", 6) == 0) {
        rss_kb = strtol(line + 6, NULL, 10);
        break;
      }
    }
    fclose(sf);
  }
  printf("{\"cold_ns\":%llu,\"warm_ns\":%llu,\"reps\":%u,\"count\":%u,"
         "\"checksum\":\"%016llx\",\"warm_checksum\":\"%016llx\",\"rss_kb\":%ld}\n",
         (unsigned long long)cold_ns,
         (unsigned long long)warm_ns,
         reps,
         count,
         (unsigned long long)checksum,
         (unsigned long long)warm_sum,
         rss_kb);

  munmap(frames, mmap_bytes);
  free(fuels);
  free(last_out);
  return 0;
}
