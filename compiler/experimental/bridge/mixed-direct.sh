# Only called after independent verification of the pinned pass and raw probe.
set -eu
umask 077
ulimit -c 0
ulimit -t 10
ulimit -f 512
check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
check 71d8d6d495c40ba4f1b0d03f316ebfb6af04a111537dae1473c5d27c1833720e ../mixed-direct.S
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

cd ../call
for stage in stage2 stage3; do
    check dc839646a5c2402afb62689c98ee030769d7daadff0fbddd50f2e56f24a4366b "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 8060bc08ab68e96bb6d299b230a714ad878e46597888c300a73e4120d1307adc "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym CALLER=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 49165365658731846ccae0b52db50074d4968b44d826e63b1d69dfcd7ce7b3b5 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../args
for stage in stage2 stage3; do
    check 69c35a58da7bf2e369c1d425381c09245bd9ffd7460013042e26ff348e8c5e46 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check f7b55a3af7b979af7b5aa375ca1a21333b747f7a42fa77715084a5a7d222282e "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym ARGS=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check fde238a6acc904ef97c4dec5e815a1a60267dc8a3964f445782591bac145b570 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text
