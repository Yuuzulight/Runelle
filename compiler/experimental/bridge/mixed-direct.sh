# Only called after independent verification of the pinned pass and raw probe.
set -eu
umask 077
ulimit -c 0
ulimit -t 10
ulimit -f 512
check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
check 36574069a844f62e550424b6786d68cea9e29ac7968ae2325e6ec9d7be0f0716 ../mixed-direct.S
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
