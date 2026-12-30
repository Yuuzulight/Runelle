# Private body run by package-check.js in a new directory. The only
# externally built code here is the pinned seed and bootstrap runtime.
set -eu
test "$#" -eq 0
umask 077
ulimit -c 0
ulimit -t 15
ulimit -f 512
export TMPDIR="$PWD"
check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
sha256sum --check --strict --status ../manifest
check 71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5 ../seed.bin
check aceba2e483da619c214e24b6da042adbc3ce4d99202b264d708ed424964c4296 ../package.runelle

# The system assembler wraps only the seed and its first raw result.
# Every subsequent object comes from Runelle source through native code.
wrap() {
    cp "$1" raw.bin
    printf '%s\n' '.section .runelle,"ax",@progbits' '.globl _blobcode' \
        '_blobcode:' '.incbin "raw.bin"' | as --64 -o "$2.o"
}
link() {
    cc ../runtime.o ../entry.o "$1.o" -Wl,-z,noexecstack -o "$1"
    check "$2" "$1"
    objcopy -O binary -j .runelle "$1" "$1.text"
    cmp "$1.text" "$3"
}
wrap ../seed.bin seed
check 8aab0a2313459f6bd7bb4598ee7b351ab8854f32d64d1948c3f317f8b707090d seed.o
link seed d0b01c8226858919f5513f2cfcfa9c80d81e1722bccfd59aa7929e51e66177db ../seed.bin
timeout 5 ./seed < ../package.runelle > first.bin
check d56f4efc605c27139af6f43b9ac2ae562098c8f6119f7d587e747dc35d1a37ff first.bin
wrap first.bin first
compiler() {
    check b2b5c3c5a6385e8195c808af46091874788a0eb4d3800d67510214d8c0f3880d "$1.o"
    cmp "$1.o" ../package.ref
    link "$1" a24b89f15e98c6a72fb29f06da4a6daf2236d974b21ae07cd526ad2b4b6e930e first.bin
    cmp "$1" ../package
}
compiler first
timeout 5 ./first < ../package.runelle > second.o
compiler second
timeout 5 ./second < ../package.runelle > third.o
compiler third

# The newer snapshot and the boundary fixtures are data only.
for source in ../*.runelle; do
    name=${source##*/}
    name=${name%.runelle}
    case "$name" in
        reject*)
            status=0
            timeout 5 ./third < "$source" > rejected || status=$?
            test "$status" -eq 2 && test ! -s rejected || exit 1
            ;;
        *)
            timeout 5 ./third < "$source" > "$name.o"
            cmp "$name.o" "../$name.ref"
            ;;
    esac
done
link historical 53ce039d5759345526627308573c8081f73921dd8b44e5f6e19f3008425702ca ../historical.bin
link recursive b29d41dfb298efadfcd935cd1d298130fec4c2addc81551a26f302634db9b0ae ../recursive.bin
link parse 97f8d624b412b1cbc5f3994fd548501d827e0cad427b7f380407b7fb58972ec0 ../parse.bin
link root 06f0bfecb2188e62a3f9deee836954678ec358bbc0600e2670db0235b8211efb ../root.bin
for tool in historical recursive; do
    timeout 5 "./$tool" < ../package.runelle > "$tool.back"
    cmp "$tool.back" first.bin
done
