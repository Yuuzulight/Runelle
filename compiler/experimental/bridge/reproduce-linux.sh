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
check 5438323e4a22d4e2f7e517ae5649bf714c19e64615676d70ea8a4cd04c270c6b inputs.sha256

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
package parse 0821441d7dea427816389e4e0ff2f24a474c3607e35a3ad8a97e79ba00a3b6f8
package root 498fb6a866fb000b7ccb7931301d1ea2463253e731173be6152825bb865c283a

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
for source in ../input/bad-*; do reject ./parse "$source"; done
for prefix in ../input/invalid-*; do reject ./root "$prefix"; done

# Capability boundary: the arithmetic frontend still rejects both compiler sources.
reject ./parse ../input/parse.runelle
reject ./parse ../input/root.runelle
