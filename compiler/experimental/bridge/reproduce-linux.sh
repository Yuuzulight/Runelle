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
check ce3c597bc72b1bc4a15cd54b572029fa0acabf7e89ba0dd3ff8692daa39150c4 inputs.sha256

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
package parse 0f872c3f87a0e0e70852c971b42cbdc3291160d353285cd35f508880619496c0
package root 06d8b3ac8234a463b8c6aeb093c4065488505e39d9b630c82deed5c3e68c4f67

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
