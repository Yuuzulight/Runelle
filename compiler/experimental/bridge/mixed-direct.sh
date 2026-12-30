# Only called after independent verification of the pinned pass and raw probe.
set -eu
umask 077
ulimit -c 0
ulimit -t 10
ulimit -f 512
check() {
    printf '%s  %s\n' "$1" "$2" | sha256sum --check --strict --status
}
check 7cc229c6cfe3619aa48cb473aa98e0c1121717be52b4361553857ae72c157a3b ../mixed-direct.S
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

cd ../decl
for stage in stage2 stage3; do
    check a91329e0b9ca7384feae1d81a4ce7080d6ce8a5ab98737a34c4a5329695325ff "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 6a83550d6c3eb309389133ce0d0334fd25d022650d43654502257d2f256455b5 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym DECL=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check a5fbfb428432fb09e3316e443bca9f55c3981563f9621a903402cef8304543be direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../entry
for stage in stage2 stage3; do
    check 0f0226fabdd27d3f26935931a1f7013fecb5e22e1d1637a28b42246aa9943ee7 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check f3f4cf7f7074851a930afd46b9f2d345939b0fdc3b1750e13d1a146bca2a2192 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym ENTRY=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 2eccf7831536d055ca21b798003be586d9dc15e9fe175c2dddefb4466f4476b2 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../top
for stage in stage2 stage3; do
    check 1c4f0d902ed230cc6054d5c469537c93f61c8933df8773b768cabae0b84aa717 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 2e5c385761a5a21429147ba80a2ab23ece1259f3181e699625e851c379fdcd32 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym TOP=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check f571147e18a0d38e2be266cd810e1c09c7be792ff89345ce9864da3d3d08ba59 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../graph
for stage in stage2 stage3; do
    check f6d551359293f82c228baf9992c8e2ac0e5cea8d400ebb82b10acfc5e5c1cb3b "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 9aad8df7fa12ca17530eceb1b5bbc6d03e8899269bc2a41fe578f57e0f013564 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym GRAPH=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check cab5dec9d843008f25628ddb9f54b2d6cb0fae89128ab4f5502a80f1fcc27ee1 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../nest
for stage in stage2 stage3; do
    check 146ace80fd8b36e1dff92fc0d99d946e4d17f364c2116cb458918daecaa71bf4 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check dd78d7bafbbc428c0558b134862cd1dc7e25e6c6afd2c651bc9036911d758af2 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym NEST=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 24f496c2bf257bec16ec0996338563a717ff956db791327891326e8d6f8f03b5 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../tree
for stage in stage2 stage3; do
    check fc8ae36ccba55d8ee5c301e6e5ee121f0fb55ef66c28809ee2c29c218ebf9ecb "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 9af05441399135e2a2dbb1649d43e8d8abf514ccef971341bf07dc81eb11a9df "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym TREE=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 8250dd255f399e51dadeee69507a9c4c8ec301ff3879ab1e85bdc1d2be8826fc direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../math
for stage in stage2 stage3; do
    check cda17bbc430055970084e882227962bb850231e1a56e3bc0e8bcdf6abfca2a0f "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 91149f1fabf96be79ba371c6e27d8b1153d46997213cf51c97712f34dc40f98c "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym MATH=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 03d5b488b57f7e960de2659ac099c22e2d57a90eeb8b5d7dd737f4fa96c343f0 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../wide
ln ../math/special special
for stage in stage2 stage3; do
    check 57ae1b47480eccd0d289b46552708c4081280ea75aae3bbc7afe404ff3a73dec "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 3ff45aed94d05965e3a8e7f9116d363d602e222302d2325ff7ec518f1538c117 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym WIDE=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 5a64760ff7826a0e4b491313eab1457765f6baa002faf3e880ea689bbb01d19e direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../shift
for stage in stage2 stage3; do
    check 755e762e55957a803327946caf02c517050b2ff1c05982d0e6da02379a9c0fd6 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check e78c12c0663f3399bcf6ac787bbc8fead2ccee12e4b5cd2ee46ed51ef8b406d0 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
as --64 --defsym SHIFT=1 -o direct.o ../../mixed-direct.S
objcopy -O binary -j .text direct.o direct.object
check 8dcd7cfd271239748743492d9daa1698f6ce1fad7f2ab36977481639303d9ada direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../signature
for stage in stage2 stage3; do
    check bd70009f40585467d9f4e15147cb5e81972ee071788d00dbf2ae24c73d052c88 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 0c570d87692bd38dc787cb5a6e24752b004d88e250147418ecc9cf4eeacf19af "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 55527df20dd5c5cf83d923dcc2dd5473d663cdf9f4495545d86e52426beb8d53 ../../signature-direct.S
as --64 -o direct.o ../../signature-direct.S
objcopy -O binary -j .text direct.o direct.object
check e6f4c0985bcb1ca969b8e80dad600e659b9c70b5796995ec6ed55a746e028e9c direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../pushes
for stage in stage2 stage3; do
    check 230659e9f0a0e9b76129fad2a26b88f739faa11cfa22330fb4b5d903ece83aa3 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check b77948c7071b1490aa486c15319bc3ecf75c8acdba85297210b88bb21388f2c7 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 55527df20dd5c5cf83d923dcc2dd5473d663cdf9f4495545d86e52426beb8d53 ../../signature-direct.S
as --64 --defsym PUSHES=1 -o direct.o ../../signature-direct.S
objcopy -O binary -j .text direct.o direct.object
check cb150ba44045dabfe45336eec34929ef17ff3509d32173588049a901391e43f8 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../recur
for stage in stage2 stage3; do
    check 1c4bd4ebea93f73b4083e1fa4f4ae25d8c3b4c560fd19e14907ea187eb4280fc "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 5e8d6e74842e51d5e02c03599a73e1c34d096de5277e6273c9c2efff4957f958 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check aabd1ddbfec893170dbf6410363e445b8bbe55f0da8bb6fb765ccf1821968e53 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../live
for stage in stage2 stage3; do
    check 1d6f04524d40cf2b38c788da2224745ac38c71e483eba96b0c18293a800261a0 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check ab31d3e4ccc8274fe649f3b5ffeb513bac7900ce2689f758ebb6d4f386a827a5 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check b127cea831c0d9542eaa8d062e39a6d16822a5d8e8dec061299c4d7bc579fcbb direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../loads
for stage in stage2 stage3; do
    check d6d68f4c264f806e0c961401a2ec34b4740b7a07ce62581d294592e649f6699d "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 99b38e54db170acbd8aeac08d621bd0017b94aead9bdc16775c2855c4f434d89 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 9a21a17b2ba1c1936789904353f4e929ea09e5ddde15f891aff423ac59500a06 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../scoped
for stage in stage2 stage3; do
    check 250b056d3f9316b4bf0a3e3c18f0d5041ede9ff36f1c44bbeea9f08ded8531c3 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 8280df06b1453be865f5891632922d00ac2a61f79eed38e98b6cc9f0f8d26172 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 8a44023d4f1dec3f6eec0ce9d796a3e8ff0f23f2dfa2c45694e4be3c8119db20 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../block
for stage in stage2 stage3; do
    check 7d317f633d2d619533d3a22780e1cd6e2608557b2f7b3af03dff0f38b2cc8701 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 7beede0df504d4f7d9064b44e723aef0530fef14c5786e909dfb9cffc9030ecf "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check a529a5b5a0419cc5e8230799ee5dfec65fab3be95ba8c105ab7dbad7b0d2382e direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

# Share the verified BLOCK pass and both identical generated stage bodies.
mkdir ../pair
cd ../pair
cp ../block/direct.bin direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 72a138c230e485e646e2000b9d7d704fb3807625c33c24170e8e341067d146ae direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

mkdir ../series
cd ../series
cp ../block/direct.bin direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 70023fb1e2bcf68787c81dd95455892ca69b4c6f3a2741adf8e2c098f2691aca direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

mkdir ../deep
cd ../deep
cp ../block/direct.bin direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 844a69188495c01b47ba442d71122103e85efb4dceafb60ecb0b2da2bef77137 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../header
for stage in stage2 stage3; do
    check 3448ade1c358911e93f9233c2ba501935c507b9c5d540da46f769d37e786a06f "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 29d8a095e78771cc69df70a0fa35ba4ed82cd7fb7ddfbf19636201c1e7ad6a1e "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check bacfecfb7bd6d45c6d16d7dbdee2516904a121a584adb474e2ef2522ac2c67d7 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../loop
for stage in stage2 stage3; do
    check 9bd42d2e5a2bc3dec8772e53e6a81311de25f0d0b68eab4733b3a27f543d11a4 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 63bfa95534ced77776d7918ba77647a75e7f8b10ee0062c353c7b2619fc09b13 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym LOOP=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check ee615dd8d4b83d01ae043f230ca00ec65d3a77a884310d0c02a4a3aee3407a6c direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../state
for stage in stage2 stage3; do
    check 70904c97e2fc96d58521cb5a11d7ca82a64104de801cfa26aa2d7ffc0dd5b202 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 76121db874e3f0513b49bf4db268719d95b5bca87f4248e30c8689a89cc2ff12 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym LOOP=1 --defsym STATE=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 55ceca60ebcd620f29effff1bf8b7f0ad69cf776b9d97aa84a02e69653b4feca direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../cursor
for stage in stage2 stage3; do
    check cf7e921cabe0478308a76f257a71a818b7de96c2731b633487e042fc84e4b96e "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 9dc0091663321a6d249a2d1e15482063e16c013a4ea16a457a4bdd3d0272e84c "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym LOOP=1 --defsym STATE=1 --defsym CURSOR=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 0ae20ba713ec866f4fe4192e305635d3b4ca7ce32eb86706dd3b68ddb75c8f88 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../guard
for stage in stage2 stage3; do
    check 60cbe9d23e71f79945069aa1bacfac38353cc2ad53e4db5562b4d3a2d395c796 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check d459ccfc3c6d3b873a6fdbd76d8c6d6e87884627cc970a1888f84fac56e84d92 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym GUARD=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 231f4f1aeb5b47d0e9eb25a3e28da35b7d84008aad9f8e9eebfcc00b2fab4c06 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../predicate
for stage in stage2 stage3; do
    check d50f32b6d151feeb30a7d84acb75f588c7d3878a21cc2ad366722099784711f5 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check 768ea74eb2718cacac8c78ed9b58cfa97f6fae8d841619ac07cbad479fca6f1f "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym GUARD=1 --defsym PREDICATE=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 6a73dc639dd8aa85b03eba80835643885925f8ab8457b425eb22492bf711bef8 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../walk
for stage in stage2 stage3; do
    check 6a9437da0a70e74fe552cd6c17470433ebf2633d35106c0bb97c942d205aa37b "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check a2863a55355f96eb901599ade0d21c9e18dea3c3be0d03f8bea9a88cb17eee62 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym GUARD=1 --defsym PREDICATE=1 --defsym WALK=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 106dc85eb004c9c10ce394c8f10b86bbe53be26f2300f59ef2b3fa6d5f23411e direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../classify
for stage in stage2 stage3; do
    check d16edead4a2d4ddf2d130f9cae52e9308ecfba06e1e7ff0aa501b85b4648bd80 "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check f5af3125147b7e08473b9763ab2e97ca78546ec3ed1448c746c8ed002865067b "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym GUARD=1 --defsym PREDICATE=1 --defsym WALK=1 --defsym CLASSIFY=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 50147769586f3f4c5a936faaabffd57743e028fd250bc3fd2061a2b34ff3df81 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text

cd ../tokcell
for stage in stage2 stage3; do
    check 1f969529a6f4ee5d8bddd3d9515b0431e5e7979407525ab976607cf87ba0fdbd "body.$stage"
    timeout 5 ./special < "body.$stage" > "direct.$stage"
    check f851cd23119264ceee50991298ae35b75635e0e8654be8d511756817740ab113 "direct.$stage"
done
cmp direct.stage2 direct.stage3
cp direct.stage3 direct.bin
check 3a71c7405885d3d3844b5f9605d20f2733e01121879ada7cfffd47b3f1598002 ../../recur-direct.S
as --64 --defsym LIVE=1 --defsym LOADS=1 --defsym SCOPED=1 --defsym BLOCK=1 --defsym PAIR=1 --defsym SERIES=1 --defsym DEEP=1 --defsym HEADER=1 --defsym GUARD=1 --defsym PREDICATE=1 --defsym WALK=1 --defsym CLASSIFY=1 --defsym TOKCELL=1 -o direct.o ../../recur-direct.S
objcopy -O binary -j .text direct.o direct.object
check 59cd084fa5f8dd08d12a2a30ada21aaf5d27637311de32faf1ff4fe0005e9e16 direct.object
ld -z noexecstack -nostdlib -Ttext=0x401000 -o direct direct.o
objcopy -O binary -j .text direct direct.text
cmp direct.object direct.text
