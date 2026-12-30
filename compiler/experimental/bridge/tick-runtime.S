# Private scanner probe. Immutable verified direct image, no service pointers.
.intel_syntax noprefix
.text
.global _start
.Lcode:
.incbin "scan.bin"
.org 629,0x90
    jmp .Lread
.org 637,0x90
    jmp .Lbad
.org 645,0x90
    jmp .Lget
.org 653,0x90
    jmp .Lput
.org 661,0x90
    # The only reachable trap is exhaustion in skip(), before bump().
    cmp ecx,6
    jne .Lbad
    cmp r13d,-1
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    lea rax,[rsp+16]
    cmp rax,r15
    jne .Lbad
    mov edi,6
    jmp .Lexit
.Lget:
    test ecx,ecx
    jz 1f
    cmp ecx,2
    jne .Lbad
    mov eax,[r15+272]
    ret
1:  mov eax,[r15+268]
    ret
.Lput:
    test ecx,ecx
    jz 1f
    cmp ecx,2
    jne .Lbad
    mov eax,[r15+272]
    inc eax
    cmp eax,edx
    jne .Lbad
    cmp edx,258
    ja .Lbad
    mov [r15+272],edx
    xor eax,eax
    ret
1:  lea eax,[rdx+1]
    cmp eax,256
    ja .Lbad
    mov [r15+268],edx
    xor eax,eax
    ret
.Lread:
    mov eax,[r15+276]
    cmp eax,[r15]
    ja .Lbad
    je .Lterminal
    movzx eax,BYTE PTR [r15+rax+8]
    inc DWORD PTR [r15+276]
    ret
.Lterminal:
    cmp DWORD PTR [r15+4],0
    jne .Lfailure
    mov eax,-1
    ret
.Lfailure:
    mov edi,3
    jmp .Lexit
_start:
    sub rsp,288
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,36
    rep stosq
    mov DWORD PTR [rsp-128],0x524e5342
    xor r12d,r12d
.Linput:
    xor eax,eax
    xor edi,edi
    lea rsi,[r15+r12]
    mov edx,265
    sub edx,r12d
    syscall
    test rax,rax
    js .Lbad
    jz .Lcheck
    add r12d,eax
    cmp r12d,264
    ja .Lreject
    jmp .Linput
.Lcheck:
    cmp r12d,264
    jne .Lreject
    cmp DWORD PTR [r15+4],1
    ja .Lreject
    mov eax,[r15]
    cmp eax,256
    ja .Lreject
1:  cmp eax,256
    je .Lrun
    cmp BYTE PTR [r15+rax+8],0
    jne .Lreject
    inc eax
    jmp 1b
.Lrun:
    call .Lcode
    cmp rsp,r15
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp eax,[r15+268]
    jne .Lbad
    test r13d,r13d
    js .Lbad
    mov [r15+280],r13d
    lea rsi,[r15+268]
    mov edi,1
    mov eax,1
    mov edx,16
    syscall
    cmp rax,16
    jne .Lbad
    xor edi,edi
    jmp .Lexit
.Lreject:
    mov edi,2
.Lexit:
    cmp DWORD PTR [r15-128],0x524e5342
    jne .Lbad
    mov eax,60
    syscall
    ud2
.Lbad:
    mov edi,99
    mov eax,60
    syscall
    ud2
