// Native Windows file dialogs and a web link opener, without <windows.h>, whose MSVC intrinsics headers contain inline
// assembly that Blood's C front end rejects. The few Win32 declarations needed are written out
// below for the x64 ABI, and the layout is checked at compile time. All text is UTF-8 outside.
#include <stddef.h>
#include <stdint.h>

typedef struct OpenFileNameW {
    uint32_t struct_size;
    void *owner;
    void *instance;
    const uint16_t *filter;
    uint16_t *custom_filter;
    uint32_t custom_filter_cap;
    uint32_t filter_index;
    uint16_t *file;
    uint32_t file_cap;
    uint16_t *file_title;
    uint32_t file_title_cap;
    const uint16_t *initial_dir;
    const uint16_t *title;
    uint32_t flags;
    uint16_t file_offset;
    uint16_t file_extension;
    const uint16_t *default_ext;
    intptr_t custom_data;
    void *hook;
    const uint16_t *template_name;
    void *reserved_ptr;
    uint32_t reserved;
    uint32_t flags_ex;
} OpenFileNameW;

_Static_assert(sizeof(void *) == 8, "x64 only");
_Static_assert(sizeof(OpenFileNameW) == 152, "OPENFILENAMEW size");
_Static_assert(offsetof(OpenFileNameW, owner) == 8, "hwndOwner");
_Static_assert(offsetof(OpenFileNameW, filter) == 24, "lpstrFilter");
_Static_assert(offsetof(OpenFileNameW, file) == 48, "lpstrFile");
_Static_assert(offsetof(OpenFileNameW, file_cap) == 56, "nMaxFile");
_Static_assert(offsetof(OpenFileNameW, file_title) == 64, "lpstrFileTitle");
_Static_assert(offsetof(OpenFileNameW, initial_dir) == 80, "lpstrInitialDir");
_Static_assert(offsetof(OpenFileNameW, title) == 88, "lpstrTitle");
_Static_assert(offsetof(OpenFileNameW, flags) == 96, "Flags");
_Static_assert(offsetof(OpenFileNameW, file_offset) == 100, "nFileOffset");
_Static_assert(offsetof(OpenFileNameW, default_ext) == 104, "lpstrDefExt");
_Static_assert(offsetof(OpenFileNameW, template_name) == 128, "lpTemplateName");
_Static_assert(offsetof(OpenFileNameW, flags_ex) == 148, "FlagsEx");

__declspec(dllimport) int __stdcall GetOpenFileNameW(OpenFileNameW *ofn);
__declspec(dllimport) int __stdcall GetSaveFileNameW(OpenFileNameW *ofn);
__declspec(dllimport) uint32_t __stdcall CommDlgExtendedError(void);
// The dialog is modal to this window, so the sheet cannot change while it is open.
__declspec(dllimport) void *__stdcall GetActiveWindow(void);
// Above 32 is success. Anything lower is an error code.
__declspec(dllimport) intptr_t __stdcall ShellExecuteW(void *hwnd, const uint16_t *op, const uint16_t *file,
                                                       const uint16_t *params, const uint16_t *dir,
                                                       int32_t show_cmd);

#define OFN_OVERWRITEPROMPT 0x00000002u
#define OFN_HIDEREADONLY 0x00000004u
#define OFN_NOCHANGEDIR 0x00000008u
#define OFN_PATHMUSTEXIST 0x00000800u
#define OFN_FILEMUSTEXIST 0x00001000u
#define OFN_EXPLORER 0x00080000u

#define BS_ERR_TEXT (-1) // Input is not UTF-8, or the chosen path is not UTF-16
#define BS_ERR_SPACE (-2) // A buffer is too small
// Other failures give -(code + 1000), with the code of CommDlgExtendedError() or ShellExecuteW()
#define BS_ERR_NATIVE_BASE 1000

#define PATH_CAP 32768u
#define TITLE_CAP 256u
#define URL_CAP 8192u

#define SW_SHOWNORMAL 1

// Convert and NUL-terminate. Returns the unit count without the NUL, or an error.
static int32_t utf8_to_utf16(const uint8_t *in, size_t len, uint16_t *out, size_t cap) {
    size_t n = 0;
    size_t i = 0;
    while (i < len) {
        uint32_t c = in[i];
        size_t more = c < 0x80u ? 0u : (c >> 5) == 6u ? 1u : (c >> 4) == 14u ? 2u : (c >> 3) == 30u ? 3u : 4u;
        if (more == 4u || more > len - i - 1u || c == 0u) return BS_ERR_TEXT;
        if (more > 0u) c &= 0x3Fu >> more;
        for (size_t k = 1; k <= more; k++) {
            uint32_t b = in[i + k];
            if ((b & 0xC0u) != 0x80u) return BS_ERR_TEXT;
            c = (c << 6) | (b & 0x3Fu);
        }
        static const uint32_t smallest[4] = {0u, 0x80u, 0x800u, 0x10000u};
        if (c < smallest[more] || c > 0x10FFFFu || (c >= 0xD800u && c < 0xE000u)) return BS_ERR_TEXT;
        i += more + 1u;
        size_t units = c >= 0x10000u ? 2u : 1u;
        if (n + units + 1u > cap) return BS_ERR_SPACE;
        if (units == 2u) {
            c -= 0x10000u;
            out[n++] = (uint16_t)(0xD800u + (c >> 10));
            out[n++] = (uint16_t)(0xDC00u + (c & 0x3FFu));
        } else {
            out[n++] = (uint16_t)c;
        }
    }
    if (n >= cap) return BS_ERR_SPACE;
    out[n] = 0;
    return (int32_t)n;
}

// Convert up to the NUL. Returns the byte count, or an error. Nothing is terminated.
static int32_t utf16_to_utf8(const uint16_t *in, size_t in_cap, uint8_t *out, size_t cap) {
    size_t n = 0;
    for (size_t i = 0; i < in_cap && in[i] != 0; i++) {
        uint32_t c = in[i];
        if (c >= 0xD800u && c < 0xE000u) {
            if (c >= 0xDC00u || i + 1u >= in_cap) return BS_ERR_TEXT;
            uint32_t low = in[i + 1u];
            if (low < 0xDC00u || low >= 0xE000u) return BS_ERR_TEXT;
            c = 0x10000u + ((c - 0xD800u) << 10) + (low - 0xDC00u);
            i++;
        }
        size_t bytes = c < 0x80u ? 1u : c < 0x800u ? 2u : c < 0x10000u ? 3u : 4u;
        if (bytes > cap - n) return BS_ERR_SPACE;
        if (bytes == 1u) {
            out[n++] = (uint8_t)c;
            continue;
        }
        static const uint8_t lead[5] = {0u, 0u, 0xC0u, 0xE0u, 0xF0u};
        for (size_t k = bytes - 1u; k > 0u; k--) {
            out[n + k] = (uint8_t)(0x80u | (c & 0x3Fu));
            c >>= 6;
        }
        out[n] = (uint8_t)(lead[bytes] | c);
        n += bytes;
    }
    return (int32_t)n;
}

static int32_t run_dialog(int save, const uint16_t *filter, const uint16_t *default_ext, const uint8_t *title,
                          size_t title_len, const uint8_t *name, size_t name_len, uint32_t flags,
                          uint8_t *out_path, size_t out_cap) {
    uint16_t wide_title[TITLE_CAP];
    uint16_t path[PATH_CAP];
    int32_t rc = utf8_to_utf16(title, title_len, wide_title, TITLE_CAP);
    if (rc < 0) return rc;
    rc = utf8_to_utf16(name, name_len, path, PATH_CAP);
    if (rc < 0) return rc;

    OpenFileNameW ofn = {0};
    ofn.struct_size = (uint32_t)sizeof(ofn);
    ofn.owner = GetActiveWindow();
    ofn.filter = filter;
    ofn.filter_index = 1;
    ofn.file = path;
    ofn.file_cap = PATH_CAP;
    ofn.title = title_len > 0 ? wide_title : NULL;
    ofn.default_ext = default_ext;
    ofn.flags = flags | OFN_EXPLORER | OFN_HIDEREADONLY | OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST;

    if ((save ? GetSaveFileNameW(&ofn) : GetOpenFileNameW(&ofn)) == 0) {
        uint32_t code = CommDlgExtendedError();
        return code == 0u ? 0 : -(int32_t)(code + BS_ERR_NATIVE_BASE);
    }
    return utf16_to_utf8(path, PATH_CAP, out_path, out_cap);
}

// All dialogs return the byte length of the chosen path, 0 when the user cancelled, or a negative error.

int32_t bs_win_open_file(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    static const uint16_t filter[] =
        u"Spreadsheets (*.xlsx;*.ods;*.pswb;*.csv)\0*.xlsx;*.ods;*.pswb;*.csv\0"
        u"Excel Workbook (*.xlsx)\0*.xlsx\0"
        u"OpenDocument Spreadsheet (*.ods)\0*.ods\0"
        u"Blood Snapshot (*.pswb)\0*.pswb\0"
        u"CSV (*.csv)\0*.csv\0"
        u"All Files (*.*)\0*.*\0";
    return run_dialog(0, filter, NULL, title, title_len, NULL, 0, OFN_FILEMUSTEXIST, out_path, out_cap);
}

int32_t bs_win_open_csv(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    static const uint16_t filter[] =
        u"Text Files (*.csv;*.tsv;*.txt)\0*.csv;*.tsv;*.txt\0"
        u"All Files (*.*)\0*.*\0";
    return run_dialog(0, filter, NULL, title, title_len, NULL, 0, OFN_FILEMUSTEXIST, out_path, out_cap);
}

int32_t bs_win_open_image(const uint8_t *title, size_t title_len, uint8_t *out_path, size_t out_cap) {
    static const uint16_t filter[] =
        u"Images (*.png;*.jpg;*.jpeg;*.webp;*.bmp;*.gif)\0*.png;*.jpg;*.jpeg;*.webp;*.bmp;*.gif\0";
    return run_dialog(0, filter, NULL, title, title_len, NULL, 0, OFN_FILEMUSTEXIST, out_path, out_cap);
}

// `kind`: 0 = Excel workbook, 1 = snapshot, 2 = CSV, 3 = PDF.
int32_t bs_win_save_file(const uint8_t *title, size_t title_len, const uint8_t *default_name, size_t name_len,
                         int32_t kind, uint8_t *out_path, size_t out_cap) {
    static const uint16_t book_filter[] =
        u"Excel Workbook (*.xlsx)\0*.xlsx\0"
        u"Blood Snapshot (*.pswb)\0*.pswb\0"
        u"CSV (*.csv)\0*.csv\0";
    static const uint16_t snapshot_filter[] =
        u"Blood Snapshot (*.pswb)\0*.pswb\0"
        u"Excel Workbook (*.xlsx)\0*.xlsx\0";
    static const uint16_t csv_filter[] = u"CSV (*.csv)\0*.csv\0";
    static const uint16_t pdf_filter[] = u"PDF Document (*.pdf)\0*.pdf\0";
    const uint16_t *filter = kind == 3   ? pdf_filter
                             : kind == 2 ? csv_filter
                             : kind == 1 ? snapshot_filter
                                         : book_filter;
    const uint16_t *default_ext = kind == 3 ? u"pdf" : kind == 2 ? u"csv" : kind == 1 ? u"pswb" : u"xlsx";
    return run_dialog(1, filter, default_ext, title, title_len, default_name, name_len, OFN_OVERWRITEPROMPT,
                      out_path, out_cap);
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

// ShellExecuteW also runs programs and any registered protocol, so only web links get through: an
// http or https scheme and a host. A `"` could end the quoted URL on the browser's command line and
// add arguments. `is_safe_web_url` in file_io.blood has the same rules.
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
    if (!is_web_url(url, url_len)) return BS_ERR_TEXT;
    uint16_t wide_url[URL_CAP];
    int32_t units = utf8_to_utf16(url, url_len, wide_url, URL_CAP);
    if (units < 0) return units;
    intptr_t rc = ShellExecuteW(GetActiveWindow(), u"open", wide_url, NULL, NULL, SW_SHOWNORMAL);
    return rc > 32 ? 0 : -(int32_t)(rc + BS_ERR_NATIVE_BASE);
}
