# Independent GNU as reference for the count=1 specialization.
.intel_syntax noprefix
.text
pxor xmm0,xmm0
.irp offset,0,16,32,48,64,80,96,112
  movdqu [rsi+\offset],xmm0
.endr
cmp edx,256
{disp32} ja refuse
cmp ecx,CAP
{disp32} jne refuse
cmp DWORD PTR [rdi],0x31304245
{disp32} jne refuse
cmp DWORD PTR [rdi+4],1
{disp32} jne refuse
movzx r8d,WORD PTR [rdi+8]
xor r9d,r9d
xor r11d,r11d
cmp r8d,65535
{disp32} je absent
cmp r8d,128
{disp32} ja refuse
test r8b,3
{disp32} jne invalid
group:
cmp r9d,r8d
{disp32} je valid
xor r10d,r10d
next:
cmp r9d,edx
{disp32} jae limit
movzx eax,WORD PTR [rdi+r9*2+16]
inc r9d
cmp eax,61
{disp32} je pad
cmp eax,43
{disp32} je plus
cmp eax,47
{disp32} je slash
cmp eax,48
{disp32} jb invalid
cmp eax,57
{disp32} jbe digit
cmp eax,65
{disp32} jb invalid
cmp eax,90
{disp32} jbe upper
cmp eax,97
{disp32} jb invalid
cmp eax,122
{disp32} ja invalid
sub eax,71
{disp32} jmp append
upper:
sub eax,65
{disp32} jmp append
digit:
add eax,4
{disp32} jmp append
plus:
mov eax,62
{disp32} jmp append
slash:
mov eax,63
append:
shl r10d,6
or r10d,eax
test r9b,3
{disp32} jne next
.macro send shift
cmp r11d,ecx
{disp32} jae 1f
mov eax,r10d
shr eax,\shift
mov [rsi+r11+20],al
1:
inc r11d
.endm
send 16
send 8
send 0
{disp32} jmp group
pad:
cmp r9d,r8d
{disp32} je onepad
lea eax,[r9+1]
cmp eax,r8d
{disp32} jne invalid
cmp r9d,edx
{disp32} jae limit
movzx eax,WORD PTR [rdi+r9*2+16]
inc r9d
cmp eax,61
{disp32} jne invalid
test r10b,15
{disp32} jne invalid
send 4
{disp32} jmp valid
onepad:
test r10b,3
{disp32} jne invalid
send 10
send 2
valid:
mov BYTE PTR [rsi+16],3
mov [rsi+17],r11b
cmp r11d,ecx
cmova r11d,ecx
mov [rsi+18],r11b
{disp32} jmp complete
absent:
mov BYTE PTR [rsi+16],1
{disp32} jmp complete
invalid:
movdqu [rsi+16],xmm0
movdqu [rsi+32],xmm0
mov BYTE PTR [rsi+16],2
complete:
mov WORD PTR [rsi+4],0x101
{disp32} jmp done
limit:
movdqu [rsi+16],xmm0
movdqu [rsi+32],xmm0
mov BYTE PTR [rsi+4],2
mov [rsi+13],r9b
done:
mov DWORD PTR [rsi],0x31305245
mov [rsi+6],cl
mov [rsi+8],dx
mov [rsi+10],r9w
xor eax,eax
ret
refuse:
mov eax,1
ret
