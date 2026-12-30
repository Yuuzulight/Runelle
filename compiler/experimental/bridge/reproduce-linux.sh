# Private test body. The harness supplies a fresh directory with input/ and pinned pass and probe sources.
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

# One scalar parser closure, plus the bootstrap scanner's own predicate
# and while statement under exactly the same bounded bump contract.
sed -n '1,11p;16,22p' ../input/parse.runelle > skip.runelle
{
    sed -n '1,11p' ../input/parse.runelle
    sed -n '13p' ../input/compiler.runelle
    sed -n '19p' ../input/parse.runelle
    sed -n '30p' ../input/compiler.runelle
    sed -n '21,22p' ../input/parse.runelle
} > scan.runelle
for probe in skip scan; do
    sed -n '316,318p;319s/ header()//p' ../input/parse.runelle >> "$probe.runelle"
    printf '%s\n' ' return 0' '}' >> "$probe.runelle"
done
check c13354f95698b76ca083e032051d680079e360a28c85f32c1fc76c377db7e1a0 skip.runelle
check 859954c9c679f088f1492026778120b2e8291a6c16fbf374705aa781b6245835 scan.runelle
check d712d6f1da6c10019df1047e68821c996430d21a406012089e2918d6e3fb27fa ../spaces.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../spaces.runelle > "spaces.$stage"
    timeout 5 "./$stage" < skip.runelle > "skip.$stage"
    timeout 5 "./$stage" < scan.runelle > "scan.$stage"
    check 016d26610622e8b44f686331a34c62b127fb6a4bb9fa132b79790c710ad8816c "skip.$stage"
    check 4b7de87915683b41d5c775621f63fec51ae10a9aab5f94069b26bcd230877bf6 "scan.$stage"
done
cmp spaces.stage2 spaces.stage3
cp spaces.stage3 spaces.bin
package spaces 35d6a4e414e732ad1a6cd77cb41ed8ddf2f3ac53504533fa6134ae8c6042ed9c
for stage in stage2 stage3; do
    timeout 5 ./spaces < "skip.$stage" > "skip.out.$stage"
    timeout 5 ./spaces < "scan.$stage" > "scan.out.$stage"
    check 566c0992ebcc660c19cea4be926b2c5593c856a01fc1f5acc5542f8172ad633b "skip.out.$stage"
    check af54dff990c5aa06919b1223b5651fc9c23b556ef5c1efe3330f0df46ddc0608 "scan.out.$stage"
done

# Exact bootstrap scanner through scan(), with a single invocation.
sed -n '1,55p' ../input/compiler.runelle > token.runelle
printf '%s\n' 'art main()->Int{ bump() scan() return 0 }' >> token.runelle
check 2e613c683a89805125cfaeec72bec691e9396934c14b92a96184ce1c0ecdac1b token.runelle
check 4f77cde79f42e02a190ce78c67d28bd4dd14589eaa5a7239a3e77d8b44b5fb34 ../tokens.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../tokens.runelle > "tokens.$stage"
    timeout 5 "./$stage" < token.runelle > "token.$stage"
    check 056a8d36c1d5fedaeac7e946eb12a3f8c559735facd3f31d51cb9a4a34204aff "token.$stage"
done
cmp tokens.stage2 tokens.stage3
cp tokens.stage3 tokens.bin
package tokens 4eac3ff990376f6768aa26576e1d19aecaffeba4ca46ff0bc0d7b10a16cb6ade
for stage in stage2 stage3; do
    timeout 5 ./tokens < "token.$stage" > "token.out.$stage"
    check 6dbf40ef9a21f8dc79447c005585731130fbca050c9011e1ed55d7a62e6cfe50 "token.out.$stage"
done

# Record field guard and field() itself. Omit record table writes.
{
    sed -n '1,55p;208,213p' ../input/compiler.runelle
    printf '%s\n' 'art main()->Int{ bump() scan()'
    sed -n '221p;223p' ../input/compiler.runelle
    printf '%s\n' ' return 0 }'
} > field.runelle
check 41890841b4244d30153a3ad5394d63396f7afa9821321af18b9eddabd4f6c9cb field.runelle
check 4bade7c4d2654bc087a8d99b7b51687c20a02f4260ebd8d8886418b1f8ea1074 ../fields.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../fields.runelle > "fields.$stage"
    timeout 5 "./$stage" < field.runelle > "field.$stage"
    check e87c07d615c6dd5802b3e8a3aaec298383c5287b2ebad7b7fc775b203f7cfeb9 "field.$stage"
done
cmp fields.stage2 fields.stage3
cp fields.stage3 fields.bin
package fields 2ff5622ae457ae70e362d0b545a1dfc4defdabb343d61d84ebd84691f7e0c9d1
for stage in stage2 stage3; do
    timeout 5 ./fields < "field.$stage" > "field.out.$stage"
    check 2319e606fb125d09d44439dd487cf2832be6771399613671efa59f197b8868de "field.out.$stage"
done

# Actual bootstrap digits with number()'s trailing scan, without output.
sed -n '1,55p;88,103p' ../input/compiler.runelle > decimal.runelle
printf '%s\n' 'art main()->Int{ bump() scan() digits() return scan() }' >> decimal.runelle
check 5bae405eddef68c4d584e4b38e4bcd4e9e9e66035f1155e672db3dc16fbf7fe3 decimal.runelle
check 1cece546a674627c58659cc7048f7f8897da928e5184b067679c781662695d62 ../decimals.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../decimals.runelle > "decimals.$stage"
    timeout 5 "./$stage" < decimal.runelle > "decimal.$stage"
    check 9bc77aff8ac94835ea050299d3e4e03a8cb2891deb6f36a712cd822062eaba20 "decimal.$stage"
done
cmp decimals.stage2 decimals.stage3
cp decimals.stage3 decimals.bin
package decimals a2c2bfc69cc002f27bf222c51574d7f701d7e70395e7a26a729c3252139c86dc
for stage in stage2 stage3; do
    timeout 5 ./decimals < "decimal.$stage" > "decimal.out.$stage"
    check 133b79b885c7d968b9d815d1d9d3a40aded015df4ed05110ea186695a6b04165 "decimal.out.$stage"
done

# First complete number(), including its real emit/word/imm closure.
sed -n '1,71p;88,109p' ../input/compiler.runelle > number.runelle
printf '%s\n' 'art main()->Int{ bump() scan() return number() }' >> number.runelle
check 1680a7a705d0d8769b83ab2ae4d2263b4278d8d6a25793d2d42907ff24c9c061 number.runelle
check b295d02bd6eb32f7114bf8229db2913982bcddaf425ef27d05560c5267aa8905 ../numbers.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../numbers.runelle > "numbers.$stage"
    timeout 5 "./$stage" < number.runelle > "number.$stage"
    check 83374ae92d247e0c135d8a30bca5f370430bf128baf3a765540469716bbe2ef6 "number.$stage"
done
cmp numbers.stage2 numbers.stage3
cp numbers.stage3 numbers.bin
package numbers b0e0cb89e13119e6a1e18a4185ab2203567afea8da6e897e6ab8cdfc01a0376e
for stage in stage2 stage3; do
    timeout 5 ./numbers < "number.$stage" > "number.out.$stage"
    check 87a3d2fcbbf846823dd0726a233c0287075b98d2f5e27286b9d730a4fb44d440 "number.out.$stage"
done

# Input starts at the lookahead following the limit keyword.
{
    sed -n '1,71p;88,103p' ../input/compiler.runelle
    printf '%s\n' 'art main()->Int{ bump()'
    sed -n '496,502p' ../input/compiler.runelle
    printf '%s\n' ' return 0 }'
} > prefix.runelle
check 416832b70352a2faa25260774a97d6ca2943dc2b6b4342d47832c3425e87886b prefix.runelle
check 93d2c621ea45dfece7380483c208459db32c5880ffbfb7d4901b1de0e309ed61 ../prefixes.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../prefixes.runelle > "prefixes.$stage"
    timeout 5 "./$stage" < prefix.runelle > "prefix.$stage"
    check 383b3ac569f4409b18cf63937bbcf9c42caca2ade61b7ae238f8831c54d77306 "prefix.$stage"
done
cmp prefixes.stage2 prefixes.stage3
cp prefixes.stage3 prefixes.bin
package prefixes aebe5854d885fb3ace14fb77af19944ba071127c3fd8ab5f312f75546dfe2474
for stage in stage2 stage3; do
    timeout 5 ./prefixes < "prefix.$stage" > "prefix.out.$stage"
    check c44b7c6c13eab32135e2e4dbbb0e0b57e21eaf07cafac46b383238f76fefdcbc "prefix.out.$stage"
done

# Single entry jump. A fixed ret stands in for the skipped declaration.
{
    sed -n '1,71p' ../input/compiler.runelle
    printf '%s\n' 'art main()->Int{ bump() scan()'
    sed -n '505p;516p' ../input/compiler.runelle
    sed -n '510p;512,513p;516p' ../input/compiler.runelle
    printf '%s\n' ' } else { bad() }'
    sed -n '521p' ../input/compiler.runelle
    printf '%s\n' ' return 0 }'
} > fix.runelle
check 33646d048cccb261de21fc97a173deb5faf569bc65cd0eac163cebf7982ba5ee fix.runelle
check 9adec791a412ed5a02d57302e80f53ed2833dbd6abc7e3f6b781019566f1c869 ../fixes.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../fixes.runelle > "fixes.$stage"
    timeout 5 "./$stage" < fix.runelle > "fix.$stage"
    check 6e2a344a1e3e18a16fd1d4c9caeb1279508a3c726e149e3ecfe4b79cce411d7c "fix.$stage"
done
cmp fixes.stage2 fixes.stage3
cp fixes.stage3 fixes.bin
package fixes 5c27936735857fc5ddf21ea8e74520d33f77b65fcb384637905783f4eba1eee7
for stage in stage2 stage3; do
    timeout 5 ./fixes < "fix.$stage" > "fix.out.$stage"
    check 7f94d055edfe4b7d1973c3905632a19a656a263b988ce56cdae3734a86a109ed "fix.out.$stage"
done

# The fixed stack witness runs through the original bootstrap service
# table. Its stdout is test data, never input to a tool or a linker.
check 1774a236a6d0bbf8cd03857a1bb6c52ffa67024ab0821e90481cd8f644574885 ../stack.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../stack.runelle > "stack.$stage"
done
cmp stack.stage2 stack.stage3
cp stack.stage3 stack.bin
package stack c88056ce59e40503a0c84d3e18b65248d4d02eb70c0778cf3900b70d4b19ffb1

# Separate service binding for the immutable RNSB fixture. Do not run
# here. The verifier inspects the linked probe before starting any case.
check 8577de3e65b357d1ee13c03ac0a4ae4895e68ac26ae4fd7d95de60c0ac965d45 ../mixed.runelle
check 086b822db558fa50bd887c72e66be0d47b4b71914ca637fa7d1578f33cc1fc0c ../mixed-runtime.c
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../mixed.runelle > "mixed.$stage"
done
cmp mixed.stage2 mixed.stage3
cp mixed.stage3 mixed.bin
check 94118b5174e5f5f76cff9e62dcc38935668ff4e3ed20fe9f3c784636887d6cc5 mixed.bin
cp mixed.bin code.bin
cc -c entry.S -D__exit=mixed_done -D_runelle_start=runelle_start \
    -D_runelle_read=runelle_read -D_runelle_write=runelle_write \
    -D_runelle_get=runelle_get -D_runelle_put=runelle_put \
    -D_runelle_abort=runelle_abort -o mixed-entry.o
cc -O2 ../mixed-runtime.c mixed-entry.o blob.s -Wl,-z,noexecstack -o mixed
objcopy -O binary -j .runelle mixed mixed.text
cmp mixed.bin mixed.text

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

check 01149000586acbab3ee68c74ff00399f9f9c347db155de9297493d46c676fe9c ../mixed-lower.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../mixed-lower.runelle > "special.$stage"
done
cmp special.stage2 special.stage3
cp special.stage3 special.bin
package special 8979aee414a0deaf621702f76c77eeebb1f7c86dc7bbaeed703320ac31f4a57e

check ee3ef351740195d604e1ad29ed385a27cd26625a686be06fd134536a454c23ca ../bind.runelle
check 0358b0159060bc5581e4acb57c2437159a6b29c7379e8ce9198419c3860c9baa ../bind-lower.runelle
mkdir bind
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../bind.runelle > "bind/body.$stage"
    timeout 5 "./$stage" < ../bind-lower.runelle > "bind/special.$stage"
done
cmp bind/special.stage2 bind/special.stage3
cmp bind/body.stage2 bind/body.stage3
cp bind/special.stage3 bind/special.bin
package bind/special 4bde7d72e7c51a4b6fa5d283c72ca1f5111b2a62667ba8e2426b351a9b0a97f6

check 4e210f25a2b2798c42df3e2ffe80234d851a9650b373a08f434d56efee7900c6 ../value.runelle
check 08e744a55a61c6aafbbb11b1cfc59bfa0e5a9186e9cf91c049288a9c5d58802d ../value-lower.runelle
mkdir value
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../value.runelle > "value/body.$stage"
    timeout 5 "./$stage" < ../value-lower.runelle > "value/special.$stage"
done
cmp value/special.stage2 value/special.stage3
cmp value/body.stage2 value/body.stage3
cp value/special.stage3 value/special.bin
package value/special 46e7d1a3d38cb8c134a70f38faf50e0f5ea0b4a0b8ad2660b180883c01b66b47

check cc34a013f89c523671c77a3320aa4b76f8697dd30ada3628be7d93f0acfccf5d ../param.runelle
check 2b4cf7d03f1a244f00a4c46d0b961fa52e52bf70e94f678b49425be6575bcb37 ../param-lower.runelle
mkdir param
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../param.runelle > "param/body.$stage"
    timeout 5 "./$stage" < ../param-lower.runelle > "param/special.$stage"
done
cmp param/special.stage2 param/special.stage3
cmp param/body.stage2 param/body.stage3
cp param/special.stage3 param/special.bin
package param/special 8e04429224b250d191cff5d5877a0ebee8ed17fb8f29fd948466fd66f6e9e476

check 015647b85b338219e974033ee7c800ef1c509d480ced275e1b61f3bd0c148cf3 ../call.runelle
check 8c1d7eff14e8b6b2ee9682767b168a8b29641e14f9e2b943429ac5671a435b65 ../call-lower.runelle
mkdir call
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../call.runelle > "call/body.$stage"
    timeout 5 "./$stage" < ../call-lower.runelle > "call/special.$stage"
done
cmp call/special.stage2 call/special.stage3
cmp call/body.stage2 call/body.stage3
cp call/special.stage3 call/special.bin
package call/special 45fac0755c1302adff897c6b5afe9d0d958ae3014f32073a1fa89f39eca68df0

check 9b45f1b7097b5fc63fd6107d68bb45352df402b5144defcd3d30057ad712c727 ../args.runelle
check 59a986a8d802d03596cd7b6dbb1d938f3296d1edebd29fc5fae253d2e0d08c89 ../args-lower.runelle
mkdir args
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../args.runelle > "args/body.$stage"
    timeout 5 "./$stage" < ../args-lower.runelle > "args/special.$stage"
done
cmp args/special.stage2 args/special.stage3
cmp args/body.stage2 args/body.stage3
cp args/special.stage3 args/special.bin
package args/special 47911275f16afb24e068ed5122a34646b447a688f34969deb7cf25e44aac7c4c

check 346513a05e2c03015ebee3640d3927ad7cbb1aeb68d974a07c94728c0af42e9e ../decl.runelle
check 7f2e4e246ac2e81e9eadc2200c609f8a92408fa1fe0fe9ac4eaaf51541a185f5 ../decl-lower.runelle
mkdir decl
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../decl.runelle > "decl/body.$stage"
    timeout 5 "./$stage" < ../decl-lower.runelle > "decl/special.$stage"
done
cmp decl/special.stage2 decl/special.stage3
cmp decl/body.stage2 decl/body.stage3
cp decl/special.stage3 decl/special.bin
package decl/special 3b59d071c77925245c3eee7604d65f5adb847087f86a9300f928e140d53c9c8c

check f683d653475351d983c5876e905bbbf2cd07dcbad493299c58a3911fb1110ae1 ../entry.runelle
check 7a4461d835011ea39f17a0bdb6699e79714cb84831f46bc069d5006eac9d5c6d ../entry-lower.runelle
mkdir entry
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../entry.runelle > "entry/body.$stage"
    timeout 5 "./$stage" < ../entry-lower.runelle > "entry/special.$stage"
done
cmp entry/special.stage2 entry/special.stage3
cmp entry/body.stage2 entry/body.stage3
cp entry/special.stage3 entry/special.bin
package entry/special 665e02cd537963103bb131c6f673335d2045d61426ed01c9d4ca192c0e96c94c

check a7c339a6ce7ed51c1ac89e6025fedde5e17f4f473bae0bd24cf5f640ffe4fa42 ../top.runelle
check 959955ead803c50de7f3896eedb74b1404f898ee36535ab57fb25c5e933bda70 ../top-lower.runelle
mkdir top
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../top.runelle > "top/body.$stage"
    timeout 5 "./$stage" < ../top-lower.runelle > "top/special.$stage"
done
cmp top/special.stage2 top/special.stage3
cmp top/body.stage2 top/body.stage3
cp top/special.stage3 top/special.bin
package top/special e6d3941d1b2489f3a74e7332586d9854e25847a85e0fc548a39a95fb808f5c4a

check 7252476d912ceddf796a0ec07c1ec577c73ae730330eb320ffbc208f66f3cf42 ../graph.runelle
check 10789e5619de927e70d7504c167c04b8444a6777266cd581aeada77fc8694eda ../graph-lower.runelle
mkdir graph
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../graph.runelle > "graph/body.$stage"
    timeout 5 "./$stage" < ../graph-lower.runelle > "graph/special.$stage"
done
cmp graph/special.stage2 graph/special.stage3
cmp graph/body.stage2 graph/body.stage3
cp graph/special.stage3 graph/special.bin
package graph/special f51919f1d51745f239f9ca36cc7458ab81b9e36f41cef6971da4f0c078cd8ceb

check 506ac08448d37a228b7df184a3d768816935bd303cea5906ecb1fef0372f0a61 ../nest.runelle
check 45ec44a6403c145e5252d9b9fda3c41486f5bfa9624c7b93e10e5d54530848fc ../nest-lower.runelle
mkdir nest
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../nest.runelle > "nest/body.$stage"
    timeout 5 "./$stage" < ../nest-lower.runelle > "nest/special.$stage"
done
cmp nest/special.stage2 nest/special.stage3
cmp nest/body.stage2 nest/body.stage3
cp nest/special.stage3 nest/special.bin
package nest/special 5b0910b84dccc0fdbbe66ead5d601c0c742725e9b8fb1839413fa9fa2d0360cb

check 6e62cafcc5c455ff5337356090c109ebeca42204c9013a0a9ddd108868b61ead ../tree.runelle
check 22c8c7fbc2387e4caf887c5570be1fe0985410b1f55c75ee693c33dcf66ae434 ../tree-lower.runelle
mkdir tree
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../tree.runelle > "tree/body.$stage"
    timeout 5 "./$stage" < ../tree-lower.runelle > "tree/special.$stage"
done
cmp tree/special.stage2 tree/special.stage3
cmp tree/body.stage2 tree/body.stage3
cp tree/special.stage3 tree/special.bin
package tree/special 4889a21517efc7a99b4cc166a3f54111010d1f499c9af9a0b10ff09c2dc7208f

check 07edba0ff0026552a48ce60de0db90f0cc60ae2535dd52548319ca9b8fcbbd9f ../math.runelle
check 1b6aac40f7b1c15acb8facdef2d85b96e2fffdc0674616cc8602ef53cb3e11c1 ../math-lower.runelle
mkdir math
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../math.runelle > "math/body.$stage"
    timeout 5 "./$stage" < ../math-lower.runelle > "math/special.$stage"
done
cmp math/special.stage2 math/special.stage3
cmp math/body.stage2 math/body.stage3
cp math/special.stage3 math/special.bin
package math/special 6fdbeea8f3abcf6250d3b8f0709655e3a42aebacf34f3f91f928f9675839f9c4

# Only two immediates differ. Reuse the independently checked MATH pass.
check c409f2f8755bb2a4e3d43e1225c8cc83254ddc8ed1aa20778d2d68569507fc4f ../wide.runelle
mkdir wide
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../wide.runelle > "wide/body.$stage"
    ln "math/special.$stage" "wide/special.$stage"
done
cmp wide/body.stage2 wide/body.stage3

check 38685aea83f396d9817e42a75487e0efa9287742e9f30891a712606d4d2f88b2 ../shift.runelle
check 1f1ed62222c3ab5c8475b82302b16eb60963441f3bb88ed3ffcf9d54be9635f1 ../shift-lower.runelle
mkdir shift
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../shift.runelle > "shift/body.$stage"
    timeout 5 "./$stage" < ../shift-lower.runelle > "shift/special.$stage"
done
cmp shift/special.stage2 shift/special.stage3
cmp shift/body.stage2 shift/body.stage3
cp shift/special.stage3 shift/special.bin
package shift/special b03e289d6323ffd9210755509f641b73e34da549718fa442ab643f2d1ac38a9d

check 13055ee5edf5fec79f8de55df70fb4b7dc88b6b700695db7f010a36c81842a35 ../signature.runelle
check 276ee444ada996ae3843fa99f30251a11a84a6e9b351e043a4886c498659d0bf ../signature-lower.runelle
mkdir signature
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../signature.runelle > "signature/body.$stage"
    timeout 5 "./$stage" < ../signature-lower.runelle > "signature/special.$stage"
done
cmp signature/special.stage2 signature/special.stage3
cmp signature/body.stage2 signature/body.stage3
cp signature/special.stage3 signature/special.bin
package signature/special b3262dc71f59d1f4db5b9488e2a07148201efa21cd2dfbb17b5cc80d2850de9c

check f95277cf3138cb0cdc153aa635e233e2633eb9cabf810609190559918b53e00b ../pushes.runelle
check 361667670f43e8335081fabc1b54c96c994f8b5096a64d5650ae8d0b8ae117a3 ../pushes-lower.runelle
mkdir pushes
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../pushes.runelle > "pushes/body.$stage"
    timeout 5 "./$stage" < ../pushes-lower.runelle > "pushes/special.$stage"
done
cmp pushes/special.stage2 pushes/special.stage3
cmp pushes/body.stage2 pushes/body.stage3
cp pushes/special.stage3 pushes/special.bin
package pushes/special a21134b95b34e1632e6206be7e47de099053132bfd490727e312e7190a752a25

check a362d78e05c323b290ebf236315d58986dc1e275d990cd9732b578f66d469c5d ../traversal.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../traversal.runelle > "traversal.$stage"
done
cmp traversal.stage2 traversal.stage3
cp traversal.stage3 traversal.bin
package traversal 7cd28e486c57d3cf00a0afb5b225fbdb36269444e438cd425eae45eb4e374e4a

check 6f933ba02f4a3da9bebb3420454d4d6d475be0dd7b7c13dca9e9a984fb34f13a ../recur.runelle
check 03d374c7390d7e03e8f2186c1ec5200fdc9e89a274a7c68e86ca7be2444c26f0 ../recur-lower.runelle
mkdir recur
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../recur.runelle > "recur/body.$stage"
    timeout 5 "./$stage" < ../recur-lower.runelle > "recur/special.$stage"
done
cmp recur/special.stage2 recur/special.stage3
cmp recur/body.stage2 recur/body.stage3
cp recur/special.stage3 recur/special.bin
package recur/special 14b66546f50e2647b1c48b63d8a41c983f0f9c63c53dcab2caf6af62a1bf636d

check ff46b38d2186f63e8b0f4bee78f3aaacc24148d986c6787776ae41a6120074da ../live.runelle
check a811baa541d68e41c35b857778ee35eafcdd31f01aa4d0e772d6aac6874b645e ../live-lower.runelle
mkdir live
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../live.runelle > "live/body.$stage"
    timeout 5 "./$stage" < ../live-lower.runelle > "live/special.$stage"
done
cmp live/special.stage2 live/special.stage3
cmp live/body.stage2 live/body.stage3
cp live/special.stage3 live/special.bin
package live/special f8e1cc787db4009c3364133305286ef70df612514c226170a1cde00325721aa0

check 8b6d60bc30e4c4fc076235b2ea7ffbea3a34fb272f215fe393e0f7b3c6b29c7c ../loads.runelle
check c5609de7b6c34324016d61bb18c64f93d8f874c59d71262f56b22750541e0f65 ../loads-lower.runelle
mkdir loads
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../loads.runelle > "loads/body.$stage"
    timeout 5 "./$stage" < ../loads-lower.runelle > "loads/special.$stage"
done
cmp loads/special.stage2 loads/special.stage3
cmp loads/body.stage2 loads/body.stage3
cp loads/special.stage3 loads/special.bin
package loads/special fa23e97a2715bc67e621517dcb04dcacbc54c33dc5abfb7a592d92ff0125c66c

check 4e2ad3328e6f79595aa29beb2812040513b432fdb28db1ce66ebe8f3b21ab985 ../scoped.runelle
check 7fe6dfa5bbb93dd5d789d031e010813d928983c7e8f151d20fa12a835030a839 ../scoped-lower.runelle
mkdir scoped
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../scoped.runelle > "scoped/body.$stage"
    timeout 5 "./$stage" < ../scoped-lower.runelle > "scoped/special.$stage"
done
cmp scoped/special.stage2 scoped/special.stage3
cmp scoped/body.stage2 scoped/body.stage3
cp scoped/special.stage3 scoped/special.bin
package scoped/special 666a3cb16931edb930858eb92bc35fb35a00f25b4e7afa5eb432c3447df1c902

check 299390c5bf8e2ef16a14c1904f72b98326fe169e94fd53fcc2e02dc1b4c59626 ../block.runelle
check d26e1883385fe5c316ca72d786d4ae818b9d1540ad370ee4fd34fee37c7edcb5 ../block-lower.runelle
mkdir block
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../block.runelle > "block/body.$stage"
    timeout 5 "./$stage" < ../block-lower.runelle > "block/special.$stage"
done
cmp block/special.stage2 block/special.stage3
cmp block/body.stage2 block/body.stage3
cp block/special.stage3 block/special.bin
package block/special 70af3ef414ce5fda9822bd39dbedc46f4e41f0c8b2a4ac11e030a5a15792ee3b

check 686c216c2af149cba752e4201783527348c683a10437037e9fe1ec23d7ec86bf ../tick.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../tick.runelle > "tick.$stage"
done
cmp tick.stage2 tick.stage3
cp tick.stage3 tick.bin
package tick 29dccec3ae1dec5424737fcf7074174f705313650d417f5aac05404a41a931a0

check ad7dfd47717e163707c50974f1a002e6ce4038b49cea76a4e91466c508df96e5 ../header.runelle
check a1bcbbf75a7e0d9650e5a539aa4119d205aa7a42e048394044b456a66c71fd07 ../header-lower.runelle
mkdir header
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../header.runelle > "header/body.$stage"
    timeout 5 "./$stage" < ../header-lower.runelle > "header/special.$stage"
done
cmp header/special.stage2 header/special.stage3
cmp header/body.stage2 header/body.stage3
cp header/special.stage3 header/special.bin
package header/special ead50cebb42c33ab324b4b88395b4f64d9a76aa4cd1d92ca893a60834c63f72f

check f62d01fe53850f305cc1a2f4be515ef2d865167fa22ab7b602735d4754807b06 ../loop.runelle
check e6ea3dbc5a94adc42b985c629d65895a26600e295430c328942b61cea1bfdea4 ../loop-lower.runelle
mkdir loop
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../loop.runelle > "loop/body.$stage"
    timeout 5 "./$stage" < ../loop-lower.runelle > "loop/special.$stage"
done
cmp loop/special.stage2 loop/special.stage3
cmp loop/body.stage2 loop/body.stage3
cp loop/special.stage3 loop/special.bin
package loop/special b7bb331dcd3d8a56abab35d18b20405497818494381b23128d628d6dd5b70143

check ce3af5c0c0051b9394144fe05b829061b63b35d890a2709eaa17af8456d1c4b5 ../state.runelle
check 8466c736f2be1aeb68e75a9c54ca1e3889ce5f42a28747bde68a57526d7d979f ../state-lower.runelle
mkdir state
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../state.runelle > "state/body.$stage"
    timeout 5 "./$stage" < ../state-lower.runelle > "state/special.$stage"
done
cmp state/special.stage2 state/special.stage3
cmp state/body.stage2 state/body.stage3
cp state/special.stage3 state/special.bin
package state/special 8a4aa78e688616fa3c4e1bc19c694f69b3e2dcf7fca08953ac34893c547a11da

check 30c8c3c0b44112d96872a06e99af3d5e8beb9b1c48a1836948a073565f62f6b7 ../cursor.runelle
check 311b83c0910b9f5795a67e0bd1617c01b0f6f83250084684dd174460b2a3d427 ../cursor-lower.runelle
mkdir cursor
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../cursor.runelle > "cursor/body.$stage"
    timeout 5 "./$stage" < ../cursor-lower.runelle > "cursor/special.$stage"
done
cmp cursor/special.stage2 cursor/special.stage3
cmp cursor/body.stage2 cursor/body.stage3
cp cursor/special.stage3 cursor/special.bin
package cursor/special 1bd8f0375d4c591d76e91833afd05ad7bb070947d12700efcf52fef6e9514607

check f289f14fbcaebafbf5883c8d9e372b6f4e27d37ae31dc7bf98729ad4557b6a0c ../guard.runelle
check e65aec61f8ab940f229524c0c048a705da06394fd51c835cb0b0dc81b3b0f666 ../guard-lower.runelle
mkdir guard
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../guard.runelle > "guard/body.$stage"
    timeout 5 "./$stage" < ../guard-lower.runelle > "guard/special.$stage"
done
cmp guard/special.stage2 guard/special.stage3
cmp guard/body.stage2 guard/body.stage3
cp guard/special.stage3 guard/special.bin
package guard/special 6cdc8bf8ae6912661ceac7f6b1a0f9fbdf795116b63104c0f206d506d8765fda

check 9c11fc98d1e3387ee26bdc2f32ea8046e4710b3993a5c9130130c588c2702957 ../predicate.runelle
check 2104a825e35ff75bde9d565f6d3e6fff8e7c79d55f3c0b3a5d4d5791d49a18c3 ../predicate-lower.runelle
mkdir predicate
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../predicate.runelle > "predicate/body.$stage"
    timeout 5 "./$stage" < ../predicate-lower.runelle > "predicate/special.$stage"
done
cmp predicate/special.stage2 predicate/special.stage3
cmp predicate/body.stage2 predicate/body.stage3
cp predicate/special.stage3 predicate/special.bin
package predicate/special 99747a1516d500d995c24f39db18b2e4e62ed3b1af836c5c17f8adc4cf59a8aa

check cd61469b72045d6e60dae0fa68efa50be926f96d54b5a9f0f6dce63d8cdbfd13 ../walk.runelle
check ac28f8588b9176884d546e5bb2c1c2bb6355549bf9de12c8ea68e32b42036f34 ../walk-lower.runelle
mkdir walk
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../walk.runelle > "walk/body.$stage"
    timeout 5 "./$stage" < ../walk-lower.runelle > "walk/special.$stage"
done
cmp walk/special.stage2 walk/special.stage3
cmp walk/body.stage2 walk/body.stage3
cp walk/special.stage3 walk/special.bin
package walk/special 1926ec9142b4ee723672e84754fd103e0b17d62205b3258c99db81773df3ddd6

check fca1bf77a156527e97cc645b19f20a7d71d116a41cbb7fa626fc7a63bf5e11cc ../classify.runelle
check 1320e1ee2fe759bef42a0a9e36463344738981477058122a1346e11ccda28f50 ../classify-lower.runelle
mkdir classify
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../classify.runelle > "classify/body.$stage"
    timeout 5 "./$stage" < ../classify-lower.runelle > "classify/special.$stage"
done
cmp classify/special.stage2 classify/special.stage3
cmp classify/body.stage2 classify/body.stage3
cp classify/special.stage3 classify/special.bin
package classify/special f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148

check f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0 ../tokcell.runelle
check 1320e1ee2fe759bef42a0a9e36463344738981477058122a1346e11ccda28f50 ../tokcell-lower.runelle
mkdir tokcell
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../tokcell.runelle > "tokcell/body.$stage"
    timeout 5 "./$stage" < ../tokcell-lower.runelle > "tokcell/special.$stage"
done
cmp tokcell/special.stage2 tokcell/special.stage3
cmp tokcell/body.stage2 tokcell/body.stage3
cp tokcell/special.stage3 tokcell/special.bin
package tokcell/special f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148

# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 30878759c07a072d8d7b99bb5037e822f2a12d1b660d4bbf763d24f60daaad1c ../dispatch.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../dispatch.runelle > "dispatch.$stage"
done
cmp dispatch.stage2 dispatch.stage3
cp dispatch.stage3 dispatch.bin
package dispatch cb4daef11433ffda2f57cf0d4ed7f1daa8eb9027c9c006229c1d9364f5bf0ad3
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 5e20b3c561d229d9db80aebf4a34de3f85ddea1e56783aab4c0354b806e37348 ../accumulate.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../accumulate.runelle > "accumulate.$stage"
done
cmp accumulate.stage2 accumulate.stage3
cp accumulate.stage3 accumulate.bin
package accumulate b9d09803cb4d6110ac0b556246acdd91ba3f1c309839f8d22504661c55f7e7f3
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check f17f74a67cb979b2420769a4c174b320e4c2251005389af9c9b7037beae5d65f ../sequence.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../sequence.runelle > "sequence.$stage"
done
cmp sequence.stage2 sequence.stage3
cp sequence.stage3 sequence.bin
package sequence 9b9d32f430c4f7f923725ecf7e02021023cf50410a11d6826910364c3121636b
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check f229bf762ab5df729ec5b13813ef0715c359f9ccc32799e63e16fac5176bb4b7 ../litnum.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../litnum.runelle > "litnum.$stage"
done
cmp litnum.stage2 litnum.stage3
cp litnum.stage3 litnum.bin
package litnum 865c84ea6616ed1167cf3a33e92be52cc804e00c5e3fb3d9057acb5119d76c7a
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 86f91f342417a44b52da01c4ce87c00d0568e43b2494c681af78b8a336a773f7 ../pair.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../pair.runelle > "pair.$stage"
done
cmp pair.stage2 pair.stage3
cp pair.stage3 operands.bin
package operands 730f246cb9b8588cb84217a65e255c107cf43f0c1e7142b55dc111b39bfa4e39
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check c313da3a8abf921800aaa3dfe762a44a9f59c3b4a81f9fab07f6de7e7706b417 ../arith.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../arith.runelle > "arith.$stage"
done
cmp arith.stage2 arith.stage3
cp arith.stage3 arith.bin
package arith f7adb9a407fcce99245f637938a6107bb36c1c3c6a8f9ed259b4a8ee30c4f623
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 05a086d2cffc5bb5fedefcf3bf2818c61eeee03a5a64a52f6f73882316928c24 ../nested.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../nested.runelle > "nested.$stage"
done
cmp nested.stage2 nested.stage3
cp nested.stage3 nested.bin
package nested e6811df72aff4f2711516175ea3b6bce8bc1b9212523104e22f0aeb5182fb0a7
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 0f29ab3eb3b8f1a79165416a8097d9da0cbd4b72331d3c434b3016b8742e50a2 ../typed.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../typed.runelle > "typed.$stage"
done
cmp typed.stage2 typed.stage3
cp typed.stage3 typed.bin
package typed 31ea363d7e33b53d72eb78777f8da061bfc8e2f0f574dc2394790b0c302d46da
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check d763bd3ffd2dc35e81218c46df00e66f2c000d560dd1f745a7c8dcfac882e461 ../choice.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../choice.runelle > "choice.$stage"
done
cmp choice.stage2 choice.stage3
cp choice.stage3 choice.bin
package choice d0bfb86f20ea678ecba531cee309edb5f284aa5d67752f68ae35c8f7cb0e685d
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 1f5d27624819d9d5f1f676f95b8a1578bf5384895ffcd5dba1e64960b889cf3f ../arms.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../arms.runelle > "arms.$stage"
done
cmp arms.stage2 arms.stage3
cp arms.stage3 arms.bin
package arms d83fefb74f205fa7434b02280f2bede01394fb64f83055303666991d247a4dfe
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check e85c870a47a93c573b2584216b76eac686abb95d5db3fcd345ded89f4d58879b ../dual.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../dual.runelle > "dual.$stage"
done
cmp dual.stage2 dual.stage3
cp dual.stage3 dual.bin
package dual b111d3d4e70229fc1eb0fce8f60b5d28259e773bfe5eea479edc36e88ecc83b8
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check e8097384d6f807373ce30415334eb4231ca49c961f8e5f62503d51a3d3a83877 ../outer.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../outer.runelle > "outer.$stage"
done
cmp outer.stage2 outer.stage3
cp outer.stage3 outer.bin
package outer ed41ee35e3dd082a4496403ac8b95d8eb6471a9ac6b1fad0e0be03af18ad27e1
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 9ca2ccbe05aa9a408846cb6afb28322963e7d986e8a002a1c28b5aefe8e976fd ../init.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../init.runelle > "init.$stage"
done
cmp init.stage2 init.stage3
cp init.stage3 init.bin
package init 9fc914e38b71acc6086277c3ab2ca87b86fe9b2022c07f2358432ea5932ccb56
# Fixed TKT6-derived compiler with the original bootstrap output loop.
check 1404b2eb963203e2aeb1021ba6eb33fe424cbce4ae6a4e609696b3fec2916467 ../result.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../result.runelle > "result.$stage"
done
cmp result.stage2 result.stage3
cp result.stage3 result.bin
package result 3788f12ddf21514dfee2a97f50fa5e690b2cd469339a06d482a9ac43e6642500

# Build the nullary compiler independently from both native stages.
# Its output only reaches a linker after the independent JS gate.
check e8f507609fe364123c5a2713ac53575800077bf32c69e977fc92d76bfcd46e0a ../readerpass.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../readerpass.runelle > "readerpass.$stage"
done
cmp readerpass.stage2 readerpass.stage3
cp readerpass.stage3 readerpass.bin
package readerpass 046b753bab01201c39920561b286866c93c89a39086feb69780bb0b098d5e026

# Bootstrap the standalone recursive profile. The harness checks both
# images and the linked executable before running the next generation.
check 7de27b8d7151362ca1dbe932d39f7c756daa6c39fc03ecfccdad75261fc4669a ../recursive.runelle
for stage in stage2 stage3; do
    timeout 5 "./$stage" < ../recursive.runelle > "recursive.$stage"
done
cmp recursive.stage2 recursive.stage3
cp recursive.stage3 recursive.bin
package recursive 90a1e499ceb769801511f5486cad70452aa07ed2e7045ee91cca0bd2305ed506
