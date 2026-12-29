# GNU as oracle for the original single slot and shared-budget loop.
.intel_syntax noprefix
.text
.ifdef BATCH
push r12
push r13
push r14
mov r12,rdi
mov r13,rsi
xor r14d,r14d
.endif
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
.ifdef BATCH
cmp DWORD PTR [rdi+4],4
{disp32} ja refuse
mov [rsi+8],dx
slot:
cmp r14d,[r12+4]
{disp32} jae finish
movzx r8d,WORD PTR [r12+r14*2+8]
.else
cmp DWORD PTR [rdi+4],1
{disp32} jne refuse
movzx r8d,WORD PTR [rdi+8]
.endif
xor r9d,r9d
xor r11d,r11d
cmp r8d,65535
{disp32} je absent
cmp r8d,128
{disp32} ja refuse
.ifdef BATCH
lea rax,[rdi+r8*2]
lea r10,[r12+512]
cmp rax,r10
{disp32} ja refuse
.endif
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
.ifdef BATCH
xor r8d,r8d
.endif
mov BYTE PTR [rsi+16],1
{disp32} jmp complete
invalid:
.ifdef BATCH
movdqu [rsi+16],xmm0
movdqu [rsi+28],xmm0
mov BYTE PTR [rsi+16],2
complete:
sub edx,r9d
lea rdi,[rdi+r8*2]
add rsi,28
inc r14d
{disp32} jmp slot
finish:
mov rsi,r13
mov BYTE PTR [rsi+4],1
mov [rsi+5],r14b
movzx r9d,WORD PTR [rsi+8]
sub r9d,edx
{disp32} jmp done
limit:
mov rsi,r13
.irp offset,16,32,48,64,80,96,112
  movdqu [rsi+\offset],xmm0
.endr
mov BYTE PTR [rsi+4],2
mov [rsi+12],r14b
mov [rsi+13],r9b
movzx r9d,WORD PTR [rsi+8]
done:
mov DWORD PTR [rsi],0x31305245
mov [rsi+6],cl
mov [rsi+10],r9w
xor eax,eax
{disp32} jmp restore
refuse:
mov rsi,r13
.irp offset,0,16,32,48,64,80,96,112
  movdqu [rsi+\offset],xmm0
.endr
mov eax,1
restore:
pop r14
pop r13
pop r12
ret
.else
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
.endif
