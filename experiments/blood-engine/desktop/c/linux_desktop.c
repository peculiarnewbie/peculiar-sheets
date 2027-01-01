// Linux file dialogs, a web link opener and the window wake-up, under the names that win_dialog.c and
// the ui package's Windows host use, so the Blood side is the same on both. Dialogs are zenity's and
// links go to xdg-open: both are programs, so the app links no toolkit. All text is UTF-8.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

// Of the ui package's Linux host
void blood_linux_wake_ui(void);

#define BS_ERR_TEXT (-1) // Input is not UTF-8 or has a NUL
#define BS_ERR_SPACE (-2) // A buffer is too small
// Other failures give -(code + 1000), with an errno value
#define BS_ERR_NATIVE_BASE 1000

#define PATH_CAP 4096u
#define TITLE_CAP 256u
#define URL_CAP 8192u

void blood_win_wake_ui(void) { blood_linux_wake_ui(); }

static int32_t native_error(int code) { return -(int32_t)(code + BS_ERR_NATIVE_BASE); }

static int is_utf8(const uint8_t *in, size_t len) {
    static const uint32_t smallest[4] = {0u, 0x80u, 0x800u, 0x10000u};
    size_t i = 0;
    while (i < len) {
        uint32_t c = in[i];
        size_t more = c < 0x80u ? 0u : (c >> 5) == 6u ? 1u : (c >> 4) == 14u ? 2u : (c >> 3) == 30u ? 3u : 4u;
        if (more == 4u || more > len - i - 1u || c == 0u) return 0;
        if (more > 0u) c &= 0x3Fu >> more;
        for (size_t k = 1; k <= more; k++) {
            uint32_t b = in[i + k];
            if ((b & 0xC0u) != 0x80u) return 0;
            c = (c << 6) | (b & 0x3Fu);
        }
        if (c < smallest[more] || c > 0x10FFFFu || (c >= 0xD800u && c < 0xE000u)) return 0;
        i += more + 1u;
    }
    return 1;
}

// `prefix` and the text, NUL-terminated. Returns 0 or an error.
static int32_t make_arg(const char *prefix, const uint8_t *text, size_t len, char *out, size_t cap) {
    size_t start = strlen(prefix);
    if (!is_utf8(text, len)) return BS_ERR_TEXT;
    if (start >= cap || len >= cap - start) return BS_ERR_SPACE;
    memcpy(out, prefix, start);
    if (len > 0) memcpy(out + start, text, len);
    out[start + len] = 0;
    return 0;
}

// Run a program to its end. Returns its exit code or a negative error. With `out`, its standard output
// goes there and `out_len` is the whole length, which may be more than `cap`.
static int32_t run_program(const char *const *argv, char *out, size_t cap, size_t *out_len) {
    int fds[2] = {-1, -1};
    if (out != NULL && pipe2(fds, O_CLOEXEC) != 0) return native_error(errno);

    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attr;
    sigset_t none;
    sigset_t defaults;
    sigemptyset(&none);
    sigemptyset(&defaults);
    sigaddset(&defaults, SIGPIPE);
    int rc = posix_spawn_file_actions_init(&actions);
    if (rc == 0) {
        rc = posix_spawnattr_init(&attr);
        if (rc == 0) {
            if (out != NULL) rc = posix_spawn_file_actions_adddup2(&actions, fds[1], STDOUT_FILENO);
            // The app's threads may block signals, and a child would inherit that
            if (rc == 0) rc = posix_spawnattr_setsigmask(&attr, &none);
            if (rc == 0) rc = posix_spawnattr_setsigdefault(&attr, &defaults);
            if (rc == 0) rc = posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
            pid_t pid = 0;
            if (rc == 0) rc = posix_spawnp(&pid, argv[0], &actions, &attr, (char *const *)argv, environ);
            posix_spawnattr_destroy(&attr);
            if (rc == 0) {
                posix_spawn_file_actions_destroy(&actions);
                int read_error = 0;
                if (out != NULL) {
                    close(fds[1]);
                    size_t n = 0;
                    for (;;) {
                        char chunk[512];
                        ssize_t got = read(fds[0], chunk, sizeof(chunk));
                        if (got < 0 && errno == EINTR) continue;
                        if (got < 0) read_error = errno;
                        if (got <= 0) break;
                        size_t room = n < cap ? cap - n : 0u;
                        size_t keep = (size_t)got < room ? (size_t)got : room;
                        if (keep > 0) memcpy(out + n, chunk, keep);
                        n += (size_t)got;
                    }
                    close(fds[0]);
                    *out_len = n;
                }
                int status = 0;
                while (waitpid(pid, &status, 0) < 0) {
                    if (errno != EINTR) return native_error(errno);
                }
                if (read_error != 0) return native_error(read_error);
                return WIFEXITED(status) ? WEXITSTATUS(status) : native_error(EINTR);
            }
        }
        posix_spawn_file_actions_destroy(&actions);
    }
    if (out != NULL) {
        close(fds[0]);
        close(fds[1]);
    }
    return native_error(rc);
}

// zenity exits with 0 for an answer and 1 for cancelled. Returns the path's length, 0 or an error.
static int32_t run_dialog(const char *const *argv, char *path, size_t cap) {
    size_t len = 0;
    int32_t rc = run_program(argv, path, cap, &len);
    if (rc < 0) return rc;
    if (rc == 1) return 0;
    if (rc != 0) return native_error(EIO);
    if (len > cap) return BS_ERR_SPACE;
    // It ends the path with one line break. A path may have others.
    if (len > 0 && path[len - 1u] == '\n') len--;
    return (int32_t)len;
}

static int32_t give_path(const char *path, size_t len, uint8_t *out_path, size_t out_cap) {
    if (len > out_cap) return BS_ERR_SPACE;
    if (len > 0) memcpy(out_path, path, len);
    return (int32_t)len;
}

// All dialogs return the byte length of the chosen path, 0 when the user cancelled, or a negative error.

int32_t bs_win_open_file(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    char title_arg[TITLE_CAP];
    char path[PATH_CAP];
    int32_t rc = make_arg("--title=", title, title_len, title_arg, sizeof(title_arg));
    if (rc < 0) return rc;
    const char *const argv[] = {
        "zenity", "--file-selection", title_arg,
        "--file-filter=Spreadsheets | *.xlsx *.ods *.pswb *.csv",
        "--file-filter=Excel Workbook | *.xlsx",
        "--file-filter=OpenDocument Spreadsheet | *.ods",
        "--file-filter=Blood Snapshot | *.pswb",
        "--file-filter=CSV | *.csv",
        "--file-filter=All Files | *",
        NULL,
    };
    rc = run_dialog(argv, path, sizeof(path));
    return rc <= 0 ? rc : give_path(path, (size_t)rc, out_path, out_cap);
}

int32_t bs_win_open_csv(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    char title_arg[TITLE_CAP];
    char path[PATH_CAP];
    int32_t rc = make_arg("--title=", title, title_len, title_arg, sizeof(title_arg));
    if (rc < 0) return rc;
    const char *const argv[] = {
        "zenity", "--file-selection", title_arg,
        "--file-filter=Text Files | *.csv *.tsv *.txt",
        "--file-filter=All Files | *",
        NULL,
    };
    rc = run_dialog(argv, path, sizeof(path));
    return rc <= 0 ? rc : give_path(path, (size_t)rc, out_path, out_cap);
}

int32_t bs_win_open_image(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    char title_arg[TITLE_CAP];
    char path[PATH_CAP];
    int32_t rc = make_arg("--title=", title, title_len, title_arg, sizeof(title_arg));
    if (rc < 0) return rc;
    const char *const argv[] = {
        "zenity", "--file-selection", title_arg,
        "--file-filter=Images | *.png *.jpg *.jpeg *.webp *.bmp *.gif",
        NULL,
    };
    rc = run_dialog(argv, path, sizeof(path));
    return rc <= 0 ? rc : give_path(path, (size_t)rc, out_path, out_cap);
}

// `kind`: 0 = Excel workbook, 1 = snapshot, 2 = CSV, 3 = PDF.
int32_t bs_win_save_file(const uint8_t *title, size_t title_len, const uint8_t *default_name, size_t name_len,
                         int32_t kind, uint8_t *out_path, size_t out_cap) {
    static const char book[] = "--file-filter=Excel Workbook | *.xlsx";
    static const char snapshot[] = "--file-filter=Blood Snapshot | *.pswb";
    static const char csv[] = "--file-filter=CSV | *.csv";
    static const char pdf[] = "--file-filter=PDF Document | *.pdf";
    char title_arg[TITLE_CAP];
    char name_arg[PATH_CAP];
    char path[PATH_CAP];
    int32_t rc = make_arg("--title=", title, title_len, title_arg, sizeof(title_arg));
    if (rc < 0) return rc;
    rc = make_arg("--filename=", default_name, name_len, name_arg, sizeof(name_arg));
    if (rc < 0) return rc;
    const char *argv[] = {"zenity", "--file-selection", "--save", title_arg, name_arg, NULL, NULL, NULL, NULL};
    size_t n = 5;
    if (kind == 3) {
        argv[n++] = pdf;
    } else if (kind == 2) {
        argv[n++] = csv;
    } else if (kind == 1) {
        argv[n++] = snapshot;
        argv[n++] = book;
    } else {
        argv[n++] = book;
        argv[n++] = snapshot;
        argv[n++] = csv;
    }
    rc = run_dialog(argv, path, sizeof(path));
    if (rc <= 0) return rc;

    // A name typed without an extension gets the default one, as on Windows
    size_t len = (size_t)rc;
    size_t base = len;
    while (base > 0 && path[base - 1u] != '/') base--;
    if (memchr(path + base, '.', len - base) == NULL) {
        const char *ext = kind == 3 ? ".pdf" : kind == 2 ? ".csv" : kind == 1 ? ".pswb" : ".xlsx";
        size_t ext_len = strlen(ext);
        if (ext_len >= sizeof(path) - len) return BS_ERR_SPACE;
        memcpy(path + len, ext, ext_len);
        len += ext_len;
        path[len] = 0;
        // The dialog asked about replacing the shorter name only
        if (access(path, F_OK) == 0) {
            static const char *const ask[] = {
                "zenity", "--question", "--title=Replace File", "--no-markup",
                "--text=A file with this name and extension already exists. Replace it?", NULL,
            };
            rc = run_program(ask, NULL, 0, NULL);
            if (rc < 0) return rc;
            if (rc != 0) return 0;
        }
    }
    return give_path(path, len, out_path, out_cap);
}

// Length of `prefix` (lower case ASCII) when `text` starts with it in any case, else 0.
static size_t match_prefix(const uint8_t *text, size_t len, const char *prefix) {
    size_t i = 0;
    for (; prefix[i] != 0; i++) {
        if (i >= len) return 0;
        uint8_t c = text[i];
        if (c >= 'A' && c <= 'Z') c = (uint8_t)(c + 32u);
        if (c != (uint8_t)prefix[i]) return 0;
    }
    return i;
}

// xdg-open also opens files and any registered protocol, so only web links get through.
// `is_web_url` in win_dialog.c and `is_safe_web_url` in file_io.blood have the same rules.
static int is_web_url(const uint8_t *url, size_t len) {
    size_t start = match_prefix(url, len, "https://");
    if (start == 0) start = match_prefix(url, len, "http://");
    if (start == 0) return 0;
    for (size_t i = 0; i < len; i++) {
        if (url[i] < 0x20u || url[i] == 0x7Fu || url[i] == '"') return 0;
    }
    size_t end = start;
    while (end < len && url[end] != '/' && url[end] != '\\' && url[end] != '?' && url[end] != '#') {
        if (url[end] == ' ') return 0;
        end++;
    }
    return end > start;
}

// Open a web link in the default browser. Returns 0, or a negative error: BS_ERR_TEXT for anything
// that is not a safe http(s) URL.
int32_t bs_win_open_url(const uint8_t *url, size_t url_len) {
    char link[URL_CAP];
    if (!is_web_url(url, url_len)) return BS_ERR_TEXT;
    int32_t rc = make_arg("", url, url_len, link, sizeof(link));
    if (rc < 0) return rc;
    // xdg-open can run as long as the browser does, so a shell leaves it in the background. The link is
    // an argument of the script and never part of its text.
    const char *const argv[] = {
        "/bin/sh", "-c",
        "command -v xdg-open >/dev/null || exit 127; xdg-open \"$1\" </dev/null >/dev/null 2>&1 &",
        "sh", link, NULL,
    };
    rc = run_program(argv, NULL, 0, NULL);
    if (rc < 0) return rc;
    return rc == 0 ? 0 : native_error(rc == 127 ? ENOENT : EIO);
}
