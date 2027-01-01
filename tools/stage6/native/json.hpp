// Bounded, strict JSON for the Stage-6 command line tools. UTF-8 internally.
#pragma once
#include <charconv>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace runelle_json {
inline void require(bool b) {
    if (!b) throw std::runtime_error("Invalid JSON");
}

// Read exactly one Unicode scalar, rejecting overlong encodings and surrogates.
inline unsigned scalar(const std::string &s, size_t &i) {
    require(i < s.size());
    unsigned c = (unsigned char)s[i++];
    if (c < 128) return c;
    require(c >= 0xc2 && c <= 0xf4);
    int n = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
    unsigned u = c & (0x3f >> n);
    for (int j = 0; j < n; ++j) {
        require(i < s.size());
        unsigned b = (unsigned char)s[i++];
        require((b & 0xc0) == 0x80);
        u = u * 64 + (b & 63);
    }
    require(u >= (n == 1 ? 128u : n == 2 ? 2048u : 65536u));
    require(u <= 0x10ffff && (u < 0xd800 || u > 0xdfff));
    return u;
}

inline void append(std::string &s, unsigned u) {
    if (u < 128) {
        s += char(u);
        return;
    }
    int n = u < 2048 ? 1 : u < 65536 ? 2 : 3;
    s += char((n == 1 ? 0xc0 : n == 2 ? 0xe0 : 0xf0) | (u >> (6 * n)));
    while (n--) s += char(128 | ((u >> (6 * n)) & 63));
}

inline void quote(std::string &s, const std::string &value) {
    const char *hex = "0123456789abcdef";
    s += '"';
    for (unsigned char c : value) {
        if (c == '"' || c == '\\') s += '\\';
        if (c < 32) {
            s += "\\u00";
            s += hex[c >> 4];
            s += hex[c & 15];
        } else s += char(c);
    }
    s += '"';
}
}

struct J {
    char tag = 'z';
    std::string str;
    std::map<std::string, J> obj;
    std::vector<J> arr;
    std::vector<std::string> keys; // input order for parsed objects only

    J() = default;
    J(std::string s) : tag('s'), str(std::move(s)) {}
    J(const char *s) : J(std::string(s)) {}
    J(int i) : tag('n'), str(std::to_string(i)) {}
    J(bool b) : tag('b'), str(b ? "true" : "false") {}
    J(std::initializer_list<std::pair<const std::string, J>> fields) : tag('o'), obj(fields) {}
    static J array(std::initializer_list<J> rows = {}) {
        J j;
        j.tag = 'a';
        j.arr = rows;
        return j;
    }
    static J object() {
        J j;
        j.tag = 'o';
        return j;
    }
    const J &operator[](const std::string &key) const {
        static const J empty;
        auto it = obj.find(key);
        return it == obj.end() ? empty : it->second;
    }
    J &operator[](const std::string &key) {
        if (tag == 'z') tag = 'o';
        runelle_json::require(tag == 'o');
        return obj[key];
    }
    int integer(int fallback = -1) const {
        if (tag != 'n') return fallback;
        int n;
        auto end = str.data() + str.size();
        auto r = std::from_chars(str.data(), end, n);
        return r.ec == std::errc{} && r.ptr == end ? n : fallback;
    }
    void write(std::string &out) const {
        using runelle_json::quote;
        if (tag == 's') quote(out, str);
        else if (tag == 'z') out += "null";
        else if (tag == 'o' || tag == 'a') {
            out += tag == 'o' ? '{' : '[';
            bool first = true;
            for (auto &entry : obj) {
                if (!first) out += ',';
                first = false;
                quote(out, entry.first);
                out += ':';
                entry.second.write(out);
            }
            for (auto &row : arr) {
                if (!first) out += ',';
                first = false;
                row.write(out);
            }
            out += tag == 'o' ? '}' : ']';
        } else out += str;
    }
    std::string dump() const {
        std::string out;
        write(out);
        return out;
    }
    static J parse(const std::string &s);
};

namespace runelle_json {
struct Parser {
    const std::string &s;
    size_t i = 0, count = 0;
    bool take(char c) {
        if (i == s.size() || s[i] != c) return false;
        ++i;
        return true;
    }
    void ws() {
        while (take(' ') || take('\t') || take('\n') || take('\r')) {}
    }
    unsigned hex4() {
        require(s.size() - i >= 4);
        unsigned u = 0;
        for (int j = 0; j < 4; ++j) {
            char c = s[i++];
            int h = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 :
                c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
            require(h >= 0);
            u = u * 16 + h;
        }
        return u;
    }
    std::string string() {
        require(take('"'));
        std::string out;
        while (!take('"')) {
            if (!take('\\')) {
                unsigned c = scalar(s, i);
                require(c >= 32);
                append(out, c);
            } else if (take('u')) {
                unsigned u = hex4();
                if (u >= 0xd800 && u < 0xdc00) {
                    require(take('\\') && take('u'));
                    unsigned v = hex4();
                    require(v >= 0xdc00 && v <= 0xdfff);
                    u = 0x10000 + (u - 0xd800) * 1024 + v - 0xdc00;
                } else require(u < 0xdc00 || u > 0xdfff);
                append(out, u);
            } else {
                require(i < s.size());
                constexpr std::string_view escapes = "\"\\/bfnrt";
                size_t j = escapes.find(s[i++]);
                require(j != escapes.npos);
                out += "\"\\/\b\f\n\r\t"[j];
            }
        }
        return out;
    }
    void digits() {
        size_t start = i;
        while (i < s.size() && s[i] >= '0' && s[i] <= '9') ++i;
        require(i > start);
    }
    J value(int depth) {
        require(depth < 64 && ++count <= 131072);
        ws();
        require(i < s.size());
        if (s[i] == '"') return string();
        if (take('{')) {
            J j = J::object();
            ws();
            if (!take('}')) {
                do {
                    ws();
                    auto key = string();
                    ws();
                    require(take(':'));
                    require(j.obj.emplace(key, value(depth + 1)).second);
                    j.keys.push_back(std::move(key));
                    ws();
                } while (take(','));
                require(take('}'));
            }
            return j;
        }
        if (take('[')) {
            J j = J::array();
            ws();
            if (!take(']')) {
                do {
                    j.arr.push_back(value(depth + 1));
                    ws();
                } while (take(','));
                require(take(']'));
            }
            return j;
        }
        for (std::string_view word : {"true", "false", "null"}) {
            if (s.compare(i, word.size(), word) == 0) {
                i += word.size();
                return word == "null" ? J() : J(word == "true");
            }
        }
        size_t start = i;
        take('-');
        if (!take('0')) digits();
        if (take('.')) digits();
        if (take('e') || take('E')) {
            if (!take('-')) take('+');
            digits();
        }
        J j(0);
        j.str = s.substr(start, i - start);
        return j;
    }
};
}

inline J J::parse(const std::string &s) {
    runelle_json::Parser p{s};
    J j = p.value(0);
    p.ws();
    runelle_json::require(p.i == s.size());
    return j;
}
