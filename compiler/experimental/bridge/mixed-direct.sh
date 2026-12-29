# Only called after independent verification of the pinned pass and raw probe.
set -eu
umask 077
ulimit -c 0
ulimit -t 10
ulimit -f 512
check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
check 488b16b9ea2dc6dec66c5313b33353a4a1eaabdba8cf8f11324c0febe774cc96 ../mixed-direct.S
for stage in stage2 stage3; do
    check 94118b5174e5f5f76cff9e62dcc38935668ff4e3ed20fe9f3c784636887d6cc5 "mixed.$stage"
    timeout 5 ./special < "mixed.$stage" > "direct.$stage"
    check 0373d3d6b988dd8c5f81d1d7f6bc673bc5826d002fafe7ed553d3e5745deeb4a "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 -o direct.o ../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check f8b09ed5d902a7ffa14eecccf5e951322dbafbee99ff4d65bb57e87cf98db063 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd bind
for stage in stage2 stage3; do
    check 910121f280e390826061b0521eece5057dd5e880d834ca78fd38fc92a01c7ec9 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check cee4ef2b45d515b9243ae637e6aff4c608c43dbdcfeafd90646ff37c40d35b6b "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym BIND=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 046b90eddadaa28c546adc1b742a5cb71234277e2c6a4667ad4dacafeaa011ec direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../value
for stage in stage2 stage3; do
    check ed39f4e72e57aa4d0a579e0e4e1e62d440549a967f39fc072462daa71e232aaf "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check eb8cdba9a0ea289a1011d19e02b5ad5f559f82826903dc81d749f8dc9b69b12f "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym VALUE=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 309e43d2007b9f5ee126020a566a9fddd3e1a6351f042f172163ba4e729dfdb1 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../param
for stage in stage2 stage3; do
    check 6984a0c0a97ca019b2215c407ce03e4668baeeaa3eb14dd93f6870290aaa466d "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check d59412edca34426627c730e36661ff65a7851d415863edf64ef6e48b321e4d10 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym PARAM=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 34964e584a60607afe36dc043ad9231ab425fb7d090a32d2657633ffb82bdb2a direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text
