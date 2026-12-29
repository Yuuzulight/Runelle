# Private test body. The harness supplies a fresh directory with input/ and lower.runelle.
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
check df1e2c7267e830609ad9907bac50781107d0458ebe2cdbc0171c5c120ec3c940 inputs.sha256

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
package parse dc2c9675f72273d402415e70286d0d656cbe5d5d903fe940ba512e4891c6abc3
package root fa638f426061b68f8c925027f75282f5937f5431413a1da877aac3b400bd911a

# Extract the pinned bad, ch, bump and real mode reset. The fixed suffix
# drains the same reader and observes one repeated EOF. No raw probe runs.
sed -n '1,11p;316,318p' ../input/parse.runelle > reader.runelle
printf '%s\n' ' while lt(-1,ch()){bump()}' ' bump()' ' return 0' '}' >> reader.runelle
check 75640e62fbb3e965288935a88f917c2473f83c23b5d46344ac24856b718dc81d reader.runelle
check 89eac0a5ad7279339c0158ca4f624e589f424ae4590d6de47f71aed6a48f9c8e ../lower.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < reader.runelle > "reader.$stage"
    timeout 5 "./$stage" < ../lower.runelle > "lower.$stage"
    check 743d28ab030d33f8f913fb483330d04b5d0c26dcc2407f069e59a9fa3b5b47b4 "reader.$stage"
    check 30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504 "lower.$stage"
done
cmp reader.stage2 reader.stage3
cmp lower.stage2 lower.stage3

# The pass is identical in both stages. Package that one verified program
# using the existing bootstrap service table. The probe is only stdin data.
cp lower.stage3 lower.bin
package lower 30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504
for stage in stage2 stage3; do
    timeout 5 ./lower < "reader.$stage" > "specialized.$stage"
    check 72d14528c9ffbdde661ea5d6398e63d75ff85db6e3a17258839886ffd60bc3f9 "specialized.$stage"
done
cmp specialized.stage2 specialized.stage3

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
