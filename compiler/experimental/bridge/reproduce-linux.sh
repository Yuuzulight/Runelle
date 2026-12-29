# Private test body. The harness supplies a fresh directory with only input/.
set -eu
test "$#" -eq 0
umask 077
ulimit -c 0
ulimit -t 15
ulimit -f 512
mkdir out
cd out
export TMPDIR="$PWD"

check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
# This manifest includes the seed, three sources, runtime, entry and every
# fixed input. Raw root and ELF negative fixtures only reach the rejection test.
sha256sum ../input/* > inputs.sha256
check efdce9b4e566c3bded19a30ba4bbf298cf09a0294cf72b69051ac4f247aeb40e inputs.sha256

# Retain the private bootstrap ABI, adapting Darwin assembler spelling.
sed 's/^\.endmacro$/.endm/' ../input/entry.S > entry.S
cc -c entry.S -D__exit=_exit -D_runelle_start=runelle_start \
    -D_runelle_read=runelle_read -D_runelle_write=runelle_write \
    -D_runelle_get=runelle_get -D_runelle_put=runelle_put \
    -D_runelle_abort=runelle_abort -o entry.o
cc -O2 -c ../input/runtime.c -o runtime.o
printf '%s\n' '.section .runelle,"ax",@progbits' '.globl _blobcode' \
    '_blobcode:' '.incbin "code.bin"' > blob.s
package() {
    check "$2" "$1.bin"
    cp "$1.bin" code.bin
    cc runtime.o entry.o blob.s -Wl,-z,noexecstack -o "$1"
    objcopy -O binary -j .runelle "$1" "$1.text"
    cmp "$1.bin" "$1.text"
}

cp ../input/seed.bin stage1.bin
package stage1 71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5
compiler=718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895
timeout 5 ./stage1 < ../input/compiler.runelle > stage2.bin
package stage2 "$compiler"
timeout 5 ./stage2 < ../input/compiler.runelle > stage3.bin
package stage3 "$compiler"
cmp stage2.bin stage3.bin
cmp stage2 stage3

for component in parse root; do
    for stage in stage1 stage2 stage3; do
        timeout 5 "./$stage" < "../input/$component.runelle" > "$component.$stage"
    done
    cmp "$component.stage1" "$component.stage2"
    cmp "$component.stage2" "$component.stage3"
    cp "$component.stage3" "$component.bin"
done
package parse 198961459839e59b215474c730e497afc225a60443a83f9af991aa59f5e79e3a
package root 93caef2a128b871bb8fe3a8b1adf7e19b73e528f7a906a35c3af1087d25cce93

for source in ../input/good-*; do
    id=${source##*/}
    timeout 5 ./parse < "$source" > "$id.tree"
    timeout 5 ./root < "$id.tree" > "$id.o"
done
reject() {
    status=0
    timeout 5 "$1" < "$2" > rejected || status=$?
    test "$status" -eq 2 && test ! -s rejected || exit 1
}
# Data only. Distinct files, never packaged, linked or run.
for source in ../input/scope-*; do
    timeout 5 ./parse < "$source" > "${source##*/}.tree"
done
for source in ../input/direct-*; do
    timeout 5 ./stage2 < "$source" > "${source##*/}.raw"
    timeout 5 ./stage3 < "$source" > "${source##*/}.check"
    cmp "${source##*/}.raw" "${source##*/}.check"
done
for source in ../input/bad-*; do reject ./parse "$source"; done
for prefix in ../input/invalid-*; do reject ./root "$prefix"; done

# Capability boundary: the arithmetic frontend still rejects both compiler sources.
reject ./parse ../input/parse.runelle
reject ./parse ../input/root.runelle
