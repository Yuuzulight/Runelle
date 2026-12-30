.ifdef DISPATCH
.set .Lsnapshot,0x403000
.else
.set .Lsnapshot,0x402000
.endif
# The linker maps the single verified snapshot read-only at .Lsnapshot.
# No stdin or caller-provided addresses. Slot 8 (write) is never installed.
.intel_syntax noprefix
.section .rodata
.incbin "snapshot.bin"
.text
.global _start
.Limage:
.incbin "verified.bin"
.ifdef DISPATCH
.set .Lextra,190
.set .Lstore,563
.else
.ifdef TOKCELL
.set .Lextra,20
.ifdef TOKCH
.set .Lstore,45
.else
.set .Lstore,28
.endif
.else
.ifdef CLASSIFY
.ifdef MASK
.set .Lextra,17
.else
.set .Lextra,85
.endif
.else
.set .Lextra,0
.endif
.set .Lstore,0
.endif
.endif
.org 557+.Lextra+.Lstore
_start:
.ifdef TOKCELL
    sub rsp,80
    mov DWORD PTR [rsp+64],0 # separate invocation-owned token word
.else
    sub rsp,64
.endif
    mov r15,rsp
    mov r12,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,8
    rep stosq
    mov ebp,.Lsnapshot
    mov ecx,[rbp]
    cmp ecx,256
    ja .Lbad
    cmp DWORD PTR [rbp+4],1
    ja .Lbad
1:  cmp ecx,256
    je 2f
    cmp BYTE PTR [rbp+rcx+8],0
    jne .Lbad
    inc ecx
    jmp 1b
2:  lea rax,[rip+.Lread]
    mov [r15],rax
    lea rax,[rip+.Lget]
    mov [r15+16],rax
    lea rax,[rip+.Lput]
    mov [r15+24],rax
    lea rax,[rip+.Ltrap]
    mov [r15+32],rax
    mov eax,[rip+.Limage+2]
    cmp eax,256
    ja .Lbad
    mov [r15+52],eax
    mov DWORD PTR [rsp-104],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
.ifdef TOKCELL
    cmp DWORD PTR [r15+56],11
    jne .Lbad
    cmp eax,[r15+64]
    jne .Lbad
    mov [r15+60],eax
    mov [r15+56],eax
.else
.ifdef CLASSIFY
.ifdef MASK
    cmp DWORD PTR [r15+56],9
.else
    cmp DWORD PTR [r15+56],11
.endif
    jne .Lbad
    mov [r15+60],eax
.else
    cmp eax,[r15+40]
    jne .Lbad
.endif
.endif
    cmp r14d,512
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
.ifndef TOKCELL
.ifdef CLASSIFY
    # Report the result after skipping and a separate raw classification.
    # A single input byte also exercises the four whitespace values
    # directly, using the same independently verified function at 441.
    mov DWORD PTR [r15+56],-1
.ifndef MASK
    cmp DWORD PTR [rbp],1
    jne .Lresult
    mov DWORD PTR [r15+56],12
    dec r14d
    js .Lbad
    push r12 # match the occupied driver return slot
    call .Limage+441
.LafterRaw:
    pop r12
    inc r14d
    cmp r14d,512
    jne .Lbad
    cmp rsp,r12
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    cmp DWORD PTR [r15+56],14
    jne .Lbad
    cmp eax,1
    ja .Lbad
    mov [r15+56],eax
.Lresult:
.endif
.else
    cmp DWORD PTR [r15+56],10
    jne .Lbad
.endif
.endif
    cmp DWORD PTR [rsp-104],0x524e5342
    jne .Lbad
    mov eax,1
    mov edi,1
    lea rsi,[r15+40]
.ifdef CLASSIFY
    mov edx,24
.else
    mov edx,16
.endif
    syscall
.ifdef CLASSIFY
    cmp rax,24
.else
    cmp rax,16
.endif
    jne .Lbad
    xor edi,edi
    jmp .Lexit

# Words +40 to +60 are ch, count, cursor, budget, phase and pending byte.
.macro service
    cmp r15,r12
    jne .Lbad
    cmp rbp,.Lsnapshot
    jne .Lbad
    cmp [rsp+8],r13
    jne .Lbad
    cmp [rsp+16],r14
    jne .Lbad
    lea r8,[rip+.Limage]
    mov r9,[rsp]
    sub r9,r8
    mov r10,r15
    sub r10,rsp
.endm
.macro at site,depth,level
    cmp r9,\site
    jne .Lbad
    cmp r10,\depth
    jne .Lbad
    cmp r14d,\level
    jne .Lbad
.endm
# Independent check of the driver decision before the next read,
# the final ch or a budget trap. No additional host service.
.macro decision expected
    cmp DWORD PTR [r15+56],9
    jne .Lbad
    mov eax,[r15+40]
    cmp eax,32
    je .Lyes\@
    cmp eax,13
    je .Lyes\@
    cmp eax,9
    je .Lyes\@
    cmp eax,10
    je .Lyes\@
    xor eax,eax
    jmp .Ltest\@
.Lyes\@: mov eax,1
.Ltest\@: cmp eax,\expected
    jne .Lbad
.endm
.Lread:
    service
    at 71,48,511
    mov rax,[rsp+32]
    sub rax,r8
    cmp DWORD PTR [r15+56],0
    jne 1f
    cmp rax,460+.Lextra
    jne .Lbad
    jmp 2f
1:  cmp rax,526+.Lextra
    jne .Lbad
    decision 1
    dec DWORD PTR [r15+52]
    js .Lbad
2:  mov eax,[r15+44]
    cmp eax,[r15+48]
    jne .Lbad
    cmp r13d,[r15+52]
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[rbp]
    ja .Lbad
    je .Lterminal
    movzx eax,BYTE PTR [rbp+rax+8]
    inc DWORD PTR [r15+48]
    jmp .Lpending
.Lterminal:
    cmp DWORD PTR [rbp+4],0
    jne .Lio
    mov eax,-1
.Lpending:
    mov [r15+60],eax
    mov DWORD PTR [r15+56],1
    ret
.Lput:
    service
    cmp r13d,[r15+52]
    jne .Lbad
.ifdef TOKCELL
    cmp ecx,1
    jne .LotherPut
.ifdef DISPATCH
    # The four decision levels lead to exactly five possible stores.
    cmp DWORD PTR [r15+64],0
    jne .Lbad
    mov eax,[r15+56]
    cmp eax,11
    jne 1f
    at 778,32,512
    jmp .Lzero
1:  cmp eax,13
    jne 2f
    at 841,32,512
.Lzero:
    test edx,edx
    jne .Lbad
    jmp .Lstored
2:  cmp eax,16
    jne 3f
    at 1005,32,512
    lea eax,[rdx-1]
    cmp eax,25
    ja .Lbad
    lea eax,[rdx+64]
    cmp eax,[r15+40]
    jne .Lbad
    jmp .Lstored
3:  cmp eax,17
    jne 4f
    at 1085,32,512
    cmp edx,-1
    jne .Lbad
    cmp edx,[r15+40]
    jne .Lbad
    jmp .Lstored
4:  cmp eax,20
    jne .Lbad
    at 1283,32,512
    cmp edx,[r15+40]
    jne .Lbad
.Lstored:
.else
    at 550+.Lstore,32,512
    cmp DWORD PTR [r15+64],0
    jne .Lbad
.ifdef TOKCH
    cmp DWORD PTR [r15+56],12
    jne .Lbad
    cmp edx,[r15+40]
    jne .Lbad
.else
    decision 0
    cmp edx,[r8+561]
    jne .Lbad
.endif
.endif
    mov [r15+64],edx
    mov DWORD PTR [r15+56],10
    xor eax,eax
    ret
.LotherPut:
.endif
    test ecx,ecx
    jne .Lcount
    at 88,40,511
    cmp DWORD PTR [r15+56],1
    jne .Lbad
    cmp edx,[r15+60]
    jne .Lbad
    lea eax,[rdx+1]
    cmp eax,256
    ja .Lbad
    # Validate the consumed byte by completed count.
    mov eax,[r15+44]
    cmp eax,[rbp]
    jae 1f
    cmp edx,255
    ja .Lbad
    cmp dl,[rbp+rax+8]
    jne .Lbad
    inc eax
    cmp eax,[r15+48]
    jne .Lbad
    jmp 2f
1:  cmp edx,-1
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[rbp]
    jne .Lbad
2:  mov [r15+40],edx
    mov DWORD PTR [r15+56],2
    xor eax,eax
    ret
.Lcount:
    at 152,40,511
    cmp ecx,2
    jne .Lbad
    cmp DWORD PTR [r15+56],3
    jne .Lbad
    mov eax,[r15+44]
    inc eax
    cmp eax,edx
    jne .Lbad
    cmp edx,257
    ja .Lbad
    mov [r15+44],edx
    mov DWORD PTR [r15+56],4
    xor eax,eax
    ret
.Lget:
    service
    cmp r13d,[r15+52]
    jne .Lbad
.ifdef TOKCELL
    cmp ecx,1
    jne .LotherGet
    at 456,40,511
.ifdef DISPATCH
    lea rax,[r8+1306]
.else
    lea rax,[r8+573+.Lstore]
.endif
    cmp [rsp+24],rax
    jne .Lbad
    cmp DWORD PTR [r15+56],10
    jne .Lbad
    inc DWORD PTR [r15+56]
    mov eax,[r15+64]
    ret
.LotherGet:
.endif
    test ecx,ecx
    je .Lch
    cmp ecx,2
    jne .Lbad
    mov eax,[r15+44]
    cmp r9,113
    jne 1f
    at 113,48,511
    cmp DWORD PTR [r15+56],2
    jne .Lbad
    mov DWORD PTR [r15+56],3
    ret
1:  at 177,48,511
    cmp DWORD PTR [r15+56],4
    jne .Lbad
    mov DWORD PTR [r15+56],5
    ret
# Four ch calls in source order. The number of saved operands
# distinguishes the right child of each add from its left child.
.macro observe phase,pc,pending
    cmp DWORD PTR [r15+56],\phase
    jne 1f
    at 52,(48+\pending),510
    lea rax,[r8+\pc]
    cmp [rsp+24],rax
    jne .Lbad
    lea rax,[r8+482+.Lextra]
    cmp [rsp+32+\pending],rax
    jne .Lbad
    inc DWORD PTR [r15+56]
    mov eax,[r15+40]
    ret
1:
.endm
.Lch:
    observe 5,252,0
    observe 6,292,8
    observe 7,348,8
    observe 8,388,16
.ifdef DISPATCH
    # Only the pinned lookahead return PCs. Each row verifies the
    # predecessor phase, live operand depth and optional outer caller.
    cmp DWORD PTR [r15+56],9
    jne .Lstarted
    decision 0
.Lstarted:
    mov rax,[rsp+24]
    sub rax,r8
.macro loadch site,before,after,depth,outer=0
    cmp eax,\site
    jne 1f
    cmp DWORD PTR [r15+56],\before
    jne .Lbad
.if \outer
    at 52,\depth,510
    lea rdx,[r8+\outer]
    cmp [rsp+40],rdx
    jne .Lbad
.else
    at 52,\depth,511
.endif
    mov DWORD PTR [r15+56],\after
    mov eax,[r15+40]
    ret
1:
.endm
    loadch 486,9,10,56,743
    loadch 520,10,11,56,743
    loadch 571,11,12,56,806
    loadch 605,12,13,56,806
    loadch 875,13,14,48
    loadch 909,14,15,48
    loadch 967,15,16,48
    loadch 1033,15,17,40
    loadch 1113,17,18,40
    loadch 1193,18,19,48
    loadch 1267,19,20,48
    jmp .Lbad
.else
.ifdef TOKCELL
.ifdef TOKCH
    at 52,48,511
    lea rax,[r8+579]
    cmp [rsp+24],rax
    jne .Lbad
    cmp QWORD PTR [rsp+32],1
    jne .Lbad
    decision 0
    mov DWORD PTR [r15+56],12
    mov eax,[r15+40]
    ret
.else
    jmp .Lbad
.endif
.else
.ifdef CLASSIFY
.ifndef MASK
    # Each comparison has one saved operand. Check both calls and
    # the exact outer return site before exposing any lookahead.
    at 52,56,510
    mov eax,[r15+56]
    cmp eax,12
    jae .Lraw
    cmp eax,9
    je .Lfirst
    cmp eax,10
    jne .Lbad
    lea rax,[r8+500]
    jmp .Lnormal
.Lfirst:
    decision 0
    lea rax,[r8+466]
.Lnormal:
    cmp [rsp+24],rax
    jne .Lbad
    lea rax,[r8+638]
    cmp [rsp+40],rax
    jne .Lbad
    inc DWORD PTR [r15+56]
    mov eax,[r15+40]
    ret
.Lraw:
    cmp DWORD PTR [rbp],1
    jne .Lbad
    lea rdx,[r8+466]
    cmp eax,12
    je .LrawPC
    cmp eax,13
    jne .Lbad
    lea rdx,[r8+500]
.LrawPC:
    cmp [rsp+24],rdx
    jne .Lbad
    lea rax,[rip+.LafterRaw]
    cmp [rsp+40],rax
    jne .Lbad
    inc DWORD PTR [r15+56]
    movzx eax,BYTE PTR [rbp+8]
    ret
.else
    jmp .Lbad
.endif
.else
    at 52,40,511
    lea rax,[r8+553]
    cmp [rsp+24],rax
    jne .Lbad
    decision 0
    mov DWORD PTR [r15+56],10
    mov eax,[r15+40]
    ret
.endif
.endif
.endif
.Ltrap:
.ifdef DISPATCH
    cmp ecx,2
    jne .Ltick
    service
    at 32,40,511
    cmp r13d,[r15+52]
    jne .Lbad
    mov eax,[r15+40]
    cmp eax,33
    jae .Lhigh
    cmp DWORD PTR [r15+56],18
    jne .Lbad
    lea rax,[r8+1160]
    jmp .Lsyntax
.Lhigh:
    cmp eax,126
    jbe .Lbad
    cmp DWORD PTR [r15+56],19
    jne .Lbad
    lea rax,[r8+1234]
.Lsyntax:
    cmp [rsp+24],rax
    jne .Lbad
    mov edi,2
    jmp .Lcheck
.Ltick:
.endif
    # Remaining traps must come from tick. The depth is at most two
    # and the maximum bump count is 257.
    cmp ecx,6
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    lea rax,[rsp+16]
    cmp rax,r12
    jne .Lbad
    lea rax,[rip+.Limage+507+.Lextra]
    cmp [rsp],rax
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r13d,-1
    jne .Lbad
    cmp DWORD PTR [r15+52],0
    jne .Lbad
    decision 1
    mov edi,6
    jmp .Lcheck
.Lio:
    mov eax,[r15+48]
    cmp eax,[r15+44]
    jne .Lbad
    mov edi,3
.Lcheck:
.ifdef TOKCELL
    cmp DWORD PTR [r12+64],0
    jne .Lbad
.endif
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-104],0x524e5342
    jne .Lbad
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
