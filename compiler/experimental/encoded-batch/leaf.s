.intel_syntax noprefix
.text
# SysV RDI=owned EB01, RSI=exclusive ER01, EDX=budget, ECX=cap.
# Fixed witness domain. Complete output is initialized even on refusal.
pxor xmm0,xmm0
.irp offset,0,16,32,48,64,80,96,112
  movdqu [rsi+\offset],xmm0
.endr
cmp edx,256
ja refuse
cmp ecx,24
ja refuse
cmp DWORD PTR [rdi],0x31304245
jne refuse
cmp DWORD PTR [rdi+4],1
jne refuse
cmp WORD PTR [rdi+8],4
jne refuse
xor r8d,r8d
xor r9d,r9d
step:
cmp r9d,edx
jae limit
movzx eax,WORD PTR [rdi+r9*2+16]
inc r9d
cmp eax,33
je invalid
sub eax,65
cmp eax,25
ja refuse
shl r8d,6
or r8d,eax
cmp r9d,4
jb step
mov WORD PTR [rsi+16],0x303
test ecx,ecx
je complete
mov eax,r8d
shr eax,16
mov [rsi+20],al
mov BYTE PTR [rsi+18],1
cmp ecx,1
je complete
mov eax,r8d
shr eax,8
mov [rsi+21],al
mov BYTE PTR [rsi+18],2
cmp ecx,2
je complete
mov [rsi+22],r8b
mov BYTE PTR [rsi+18],3
jmp complete
invalid:
mov BYTE PTR [rsi+16],2
complete:
mov WORD PTR [rsi+4],0x101
jmp done
limit:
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
