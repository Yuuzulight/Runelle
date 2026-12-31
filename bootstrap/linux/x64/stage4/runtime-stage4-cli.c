/*
 * Runelle Stage-4 CLI Process Companion Runtime (Pure C11, POSIX + Win32)
 *
 * Kept separate from runtime-stage4-agent-portable.c so the agent runtime
 * preserves its exact 38-symbol 1:1 parity with runtime-stage4-agent.c.
 *
 * Provides zero-shell direct exec with file-based stdin/stdout redirection:
 *   - r4_proc_run(argv_packed_h, stdin_path_or_neg1, stdout_path_or_neg1) -> exit_code | -1
 *   - r4_proc_unlink(path_h) -> 0 | -1
 *
 * Uses only public r4_len / r4_get8 accessors from runtime-stage4.c
 * (or runtime-stage4-portable.c). Links with libc.so.6 only on Linux.
 */

#if defined(_WIN32)
#ifndef _CRT_SECURE_NO_WARNINGS
#define _CRT_SECURE_NO_WARNINGS
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#else
#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

extern int32_t r4_len(int32_t h);
extern int32_t r4_get8(int32_t h, int32_t idx);

static uint8_t *cli_handle_to_bytes(int32_t h, size_t *out_len) {
    if (h <= 0) return NULL;
    int32_t len = r4_len(h);
    if (len < 0) return NULL;
    size_t n = (size_t)len;
    uint8_t *buf = (uint8_t *)malloc(n + 1);
    if (!buf) return NULL;
    for (int32_t i = 0; i < len; i++) {
        buf[i] = (uint8_t)(r4_get8(h, i) & 0xff);
    }
    buf[n] = '\0';
    if (out_len) *out_len = n;
    return buf;
}

static char *cli_handle_to_cstr(int32_t h) {
    size_t len = 0;
    uint8_t *raw = cli_handle_to_bytes(h, &len);
    if (!raw) return NULL;
    for (size_t i = 0; i < len; i++) {
        if (raw[i] == 0) {
            free(raw);
            return NULL;
        }
    }
    return (char *)raw;
}

#if defined(_WIN32)

static int cli_win32_buf_append(char **dst, size_t *len, size_t *cap, char ch) {
    if (*len + 2 > *cap) {
        size_t ncap = (*cap == 0) ? 128 : (*cap * 2);
        char *nb = (char *)realloc(*dst, ncap);
        if (!nb) return -1;
        *dst = nb;
        *cap = ncap;
    }
    (*dst)[(*len)++] = ch;
    (*dst)[*len] = '\0';
    return 0;
}

static int cli_win32_append_arg(char **dst, size_t *len, size_t *cap, const char *arg, int add_space) {
    if (add_space && cli_win32_buf_append(dst, len, cap, ' ') != 0) return -1;
    if (cli_win32_buf_append(dst, len, cap, '"') != 0) return -1;
    for (const char *p = arg; *p != '\0'; p++) {
        size_t bs = 0;
        while (*p == '\\') { bs++; p++; }
        if (*p == '\0') {
            for (size_t i = 0; i < bs * 2; i++) {
                if (cli_win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            break;
        }
        if (*p == '"') {
            for (size_t i = 0; i < bs * 2 + 1; i++) {
                if (cli_win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            if (cli_win32_buf_append(dst, len, cap, '"') != 0) return -1;
        } else {
            for (size_t i = 0; i < bs; i++) {
                if (cli_win32_buf_append(dst, len, cap, '\\') != 0) return -1;
            }
            if (cli_win32_buf_append(dst, len, cap, *p) != 0) return -1;
        }
    }
    return cli_win32_buf_append(dst, len, cap, '"');
}

int32_t r4_proc_run(int32_t argv_packed_h, int32_t stdin_path_or_neg1, int32_t stdout_path_or_neg1) {
    size_t packed_len = 0;
    uint8_t *packed = cli_handle_to_bytes(argv_packed_h, &packed_len);
    if (!packed || packed_len == 0) {
        free(packed);
        return -1;
    }

    char *cmdline = NULL;
    size_t clen = 0, ccap = 0;
    int argc = 0;
    size_t pos = 0;
    while (pos < packed_len && argc < 128) {
        const char *arg = (const char *)(packed + pos);
        size_t alen = strlen(arg);
        if (cli_win32_append_arg(&cmdline, &clen, &ccap, arg, argc > 0) != 0) {
            free(packed);
            free(cmdline);
            return -1;
        }
        argc++;
        pos += alen + 1;
    }
    free(packed);
    if (argc == 0 || !cmdline) {
        free(cmdline);
        return -1;
    }

    char *in_path = (stdin_path_or_neg1 > 0) ? cli_handle_to_cstr(stdin_path_or_neg1) : NULL;
    char *out_path = (stdout_path_or_neg1 > 0) ? cli_handle_to_cstr(stdout_path_or_neg1) : NULL;

    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = (DWORD)sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE in_h = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE out_h = GetStdHandle(STD_OUTPUT_HANDLE);
    int own_in = 0, own_out = 0;

    if (in_path) {
        in_h = CreateFileA(in_path, GENERIC_READ, FILE_SHARE_READ, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        free(in_path);
        in_path = NULL;
        if (in_h == INVALID_HANDLE_VALUE) {
            free(out_path);
            free(cmdline);
            return -1;
        }
        own_in = 1;
    }
    if (out_path) {
        out_h = CreateFileA(out_path, GENERIC_WRITE, FILE_SHARE_READ, &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
        free(out_path);
        out_path = NULL;
        if (out_h == INVALID_HANDLE_VALUE) {
            if (own_in) (void)CloseHandle(in_h);
            free(cmdline);
            return -1;
        }
        own_out = 1;
    }

    STARTUPINFOA si;
    memset(&si, 0, sizeof(si));
    si.cb = (DWORD)sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in_h;
    si.hStdOutput = out_h;
    si.hStdError = GetStdHandle(STD_ERROR_HANDLE);

    PROCESS_INFORMATION pi;
    memset(&pi, 0, sizeof(pi));
    BOOL ok = CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi);
    free(cmdline);
    if (own_in) (void)CloseHandle(in_h);
    if (own_out) (void)CloseHandle(out_h);
    if (!ok) return -1;

    (void)CloseHandle(pi.hThread);
    (void)WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD exit_code = 1;
    (void)GetExitCodeProcess(pi.hProcess, &exit_code);
    (void)CloseHandle(pi.hProcess);
    return (int32_t)exit_code;
}

int32_t r4_proc_unlink(int32_t path_h) {
    char *path = cli_handle_to_cstr(path_h);
    if (!path || path[0] == '\0') {
        free(path);
        return -1;
    }
    BOOL ok = DeleteFileA(path);
    free(path);
    return ok ? 0 : -1;
}

#else /* POSIX */

int32_t r4_proc_run(int32_t argv_packed_h, int32_t stdin_path_or_neg1, int32_t stdout_path_or_neg1) {
    size_t packed_len = 0;
    uint8_t *packed = cli_handle_to_bytes(argv_packed_h, &packed_len);
    if (!packed || packed_len == 0) {
        free(packed);
        return -1;
    }

    char *argv[129];
    int argc = 0;
    size_t pos = 0;
    while (pos < packed_len && argc < 128) {
        argv[argc++] = (char *)(packed + pos);
        pos += strlen((const char *)(packed + pos)) + 1;
    }
    argv[argc] = NULL;
    if (argc == 0 || argv[0][0] == '\0') {
        free(packed);
        return -1;
    }

    char *in_path = (stdin_path_or_neg1 > 0) ? cli_handle_to_cstr(stdin_path_or_neg1) : NULL;
    char *out_path = (stdout_path_or_neg1 > 0) ? cli_handle_to_cstr(stdout_path_or_neg1) : NULL;

    int in_fd = -1;
    int out_fd = -1;
    if (in_path) {
        in_fd = open(in_path, O_RDONLY);
        free(in_path);
        in_path = NULL;
        if (in_fd < 0) {
            free(out_path);
            free(packed);
            return -1;
        }
    }
    if (out_path) {
        out_fd = open(out_path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
        free(out_path);
        out_path = NULL;
        if (out_fd < 0) {
            if (in_fd >= 0) (void)close(in_fd);
            free(packed);
            return -1;
        }
    }

    pid_t pid = fork();
    if (pid < 0) {
        if (in_fd >= 0) (void)close(in_fd);
        if (out_fd >= 0) (void)close(out_fd);
        free(packed);
        return -1;
    }
    if (pid == 0) {
        if (in_fd >= 0) {
            if (dup2(in_fd, STDIN_FILENO) < 0) _exit(126);
            (void)close(in_fd);
        }
        if (out_fd >= 0) {
            if (dup2(out_fd, STDOUT_FILENO) < 0) _exit(126);
            (void)close(out_fd);
        }
        (void)signal(SIGPIPE, SIG_DFL);
        execvp(argv[0], argv);
        _exit(127);
    }

    if (in_fd >= 0) (void)close(in_fd);
    if (out_fd >= 0) (void)close(out_fd);
    free(packed);

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    if (WIFEXITED(status)) return (int32_t)WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return (int32_t)(128 + WTERMSIG(status));
    return 1;
}

int32_t r4_proc_unlink(int32_t path_h) {
    char *path = cli_handle_to_cstr(path_h);
    if (!path || path[0] == '\0') {
        free(path);
        return -1;
    }
    int rc = unlink(path);
    free(path);
    return rc == 0 ? 0 : -1;
}

#endif
