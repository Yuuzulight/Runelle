.set .LstmtMove,0
# LIVE moves local/value ahead of expr so calls resolve backwards.
# The operator ceiling check moves after lookahead. Leave and later
# routines retain their positions. These deltas are assembly constants.
.ifdef LIVE
.set .LlocalMove,-1663
.set .LexprMove,885
.set .LpushMove,797
.set .LguardMove,998
.else
.set .LlocalMove,0
.set .LexprMove,0
.set .LpushMove,0
.set .LguardMove,0
.endif
# Private Linux x64 scanner harness. The ELF gate checks the fixed image,
# every call target and the separate read-only snapshot before execution.
.intel_syntax noprefix
.section .rodata
.incbin "snapshot.bin"
.text
.global _start
.Limage:
.incbin "verified.bin"
.ifdef SEQUENCE
.ifdef LITNUM
.ifdef PAIR
.ifdef ARITH
.ifdef NESTED
.ifdef TYPED
.ifdef CHOICE
.ifdef ARMS
.ifdef DUAL
.ifdef OUTER
.ifdef INIT
.ifdef RESULT
.org 14353
.else
.org 14331
.endif
.set .LstmtMove,-80
.else
.org 14411
.set .LstmtMove,0
.endif
.set .LmainShift,3922+.LstmtMove
.set .LmaxBody,195
.else
.org 13940
.set .LmainShift,3457
.set .LmaxBody,170
.endif
.else
.org 13335
.set .LmainShift,2852
.set .LmaxBody,160
.endif
.else
.org 10483
.set .LmainShift,0
.set .LmaxBody,234
.endif
.else
.org 8587
.endif
.else
.org 7363
.endif
.else
.org 7289
.endif
.else
.org 4607
.endif
.else
.org 3967
.endif
.else
.org 3262
.endif
.ifdef NESTED
.ifdef CHOICE
.set .Lframe,560
.else
.set .Lframe,224
.endif
.else
.set .Lframe,160
.endif
.ifdef ARITH
.ifdef CHOICE
.ifdef ARMS
.set .Ldata,0x406000
.else
.set .Ldata,0x405000
.endif
.else
.set .Ldata,0x404000
.endif
.else
.set .Ldata,0x403000
.endif
.ifdef NESTED
.set .Lphase,216
.set .Lcanary,160
.else
.set .Lphase,152
.set .Lcanary,128
.endif
.ifdef PAIR
.ifdef NESTED
.ifdef INIT
# begin -> stmt -> expr x3 -> number -> digits -> scan -> suffix
# -> alpha -> ch. 11 calls + 4 operands + 4 entry/service words
# use at most 152 bytes above the existing 160-byte canary.
.set .Ldepth,11
.else
.set .Ldepth,9
.endif
.else
.set .Ldepth,7
.endif
.else
.set .Ldepth,6
.endif
.ifdef LITNUM
.ifdef PAIR
.ifdef ARITH
.ifdef NESTED
.ifdef CHOICE
.ifdef SHORT
.set .Lcapacity,.LmaxBody-1
.else
.set .Lcapacity,.LmaxBody
.endif
.else
.ifdef SHORT
.ifdef TYPED
.set .Lcapacity,67
.else
.set .Lcapacity,73
.endif
.else
.set .Lcapacity,74
.endif
.endif
.else
.ifdef SHORT
.set .Lcapacity,26
.else
.set .Lcapacity,28
.endif
.endif
.else
.set .Loutput,11
.ifdef SHORT
.set .Lcapacity,10
.else
.set .Lcapacity,11
.endif
.endif
.else
.set .Loutput,5
.endif
.ifdef CHOICE
.set .Lstart,320
.else
.set .Lstart,96
.endif
.else
.set .Loutput,72
.set .Lstart,80
.endif
.else
.org 2318
.set .Lframe,128
.set .Ldata,0x402000
.set .Lphase,104
.set .Lcanary,112
.set .Ldepth,4
.set .Loutput,64
.set .Lstart,40
.endif
_start:
    sub rsp,.Lframe
    mov r15,rsp
    mov r12,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,.Lframe/8
    rep stosq
    mov ebp,.Ldata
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
    mov DWORD PTR [rsp-.Lcanary],0x524e5342
    call .Limage
    cmp rsp,r12
    jne .Lbad
    cmp r15,r12
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp r13d,[rip+.Limage+2]
    ja .Lbad
    cmp eax,[r15+56]
    jne .Lbad
    cmp DWORD PTR [r15+60],0
    je .Lbad
    cmp DWORD PTR [r15+.Lphase],0
    jne .Lbad
    cmp DWORD PTR [rsp-.Lcanary],0x524e5342
    jne .Lbad
.ifdef SEQUENCE
.ifdef LITNUM
    cmp eax,-1
    jne .Lbad
    cmp DWORD PTR [r15+40],-1
    jne .Lbad
    mov eax,[rbp]
    cmp [r15+48],eax
    jne .Lbad
    inc eax
    cmp [r15+44],eax
    jne .Lbad
.ifdef NESTED
.ifdef CHOICE
    # Exactly two closed reservations, empty stack, no sticky mismatch.
.ifdef ARMS
.ifdef DUAL
    cmp DWORD PTR [r15+312],0
    jne .Lbad
.ifdef OUTER
    mov eax,[r15+308]
    dec eax
    cmp eax,1
    ja .Lbad
.else
    cmp DWORD PTR [r15+308],4
    jne .Lbad
.endif
.else
    cmp DWORD PTR [r15+308],2
    jne .Lbad
.endif
    cmp DWORD PTR [r15+292],0
    jne .Lbad
    cmp DWORD PTR [r15+304],0
    jne .Lbad
.endif
    cmp DWORD PTR [r15+276],2
    jne .Lbad
    mov eax,[r15+180]
    or eax,[r15+200]
    or eax,[r15+172]
    or eax,[r15+212]
    or eax,[r15+288]
    jne .Lbad
    mov edx,[r15+84]
    cmp edx,.Lcapacity
    ja .Lbad
    cmp edx,[r15+72]
    jne .Lbad
    mov edi,[r15+284]
    cmp edi,.LmaxBody-5
    ja .Lbad
.ifdef OUTER
.ifdef RESULT
    # Check the complete Int tree from the join through its last
    # reduction. A binary node adds a push, a leaf and 16/17 bytes.
    # Local leaves cost three bytes instead of five.
    cmp DWORD PTR [r15+264],2
    jne .Lbad
    cmp DWORD PTR [r15+52],0
    jne .Lbad
    mov eax,[r15+204]
    cmp eax,3
    ja .Lbad
    lea esi,[rax+rax+1]
    cmp esi,[r15+88]
    jne .Lbad
    cmp [r15+208],eax
    ja .Lbad
    lea esi,[rax+1]
    cmp [r15+316],esi
    ja .Lbad
    imul eax,eax,22
    add eax,[r15+208]
    mov esi,[r15+316]
    add esi,esi
    sub eax,esi
    lea edi,[rdi+rax+5]
    mov esi,[r15+308]
    lea eax,[rdi+rsi+1]
    cmp eax,edx
    jne .Lbad
    cmp BYTE PTR [r15+320+rdi],89
    jne .Lbad
    cmp esi,2
    jne .Ltail
    cmp BYTE PTR [r15+321+rdi],89
    jne .Lbad
.else
    # Return is a live load followed by one pop per binding and pop rbp.
    mov esi,[r15+308]
    lea eax,[rdi+rsi+4]
    cmp eax,edx
    jne .Lbad
    cmp WORD PTR [r15+320+rdi],0x458b
    jne .Lbad
    mov eax,[r15+300]
    test eax,eax
    je .Lbad
    cmp eax,esi
    ja .Lbad
    imul eax,eax,-8
    cmp [r15+322+rdi],al
    jne .Lbad
    cmp BYTE PTR [r15+323+rdi],89
    jne .Lbad
    cmp esi,2
    jne .Ltail
    cmp BYTE PTR [r15+324+rdi],89
    jne .Lbad
.endif
.Ltail:
    cmp BYTE PTR [r15+319+rdx],93
    jne .Lbad
.else
    lea eax,[rdi+5]
    cmp eax,edx
    jne .Lbad
    cmp BYTE PTR [r15+320+rdi],184
    jne .Lbad
    mov eax,[r15+64]
    cmp [r15+321+rdi],eax
    jne .Lbad
.endif
.else
    # A complete tree has two children per operator. Each contributes
    # a push, another five-byte literal and a 16 or 17 byte reduction.
    cmp DWORD PTR [r15+180],0
    jne .Lbad
    cmp QWORD PTR [r15+184],0
    jne .Lbad
    cmp QWORD PTR [r15+192],0
    jne .Lbad
    cmp DWORD PTR [r15+200],0
    jne .Lbad
    mov eax,[r15+204]
    cmp eax,3
    ja .Lbad
    lea edi,[rax+rax+1]
    cmp edi,[r15+88]
    jne .Lbad
    imul edx,eax,22
    add edx,[r15+208]
.ifdef TYPED
    # Comparisons have an eleven-byte reduction (five bytes shorter).
    # A successful comparison can only be at the root.
    cmp DWORD PTR [r15+172],0
    jne .Lbad
    cmp DWORD PTR [r15+52],1
    ja .Lbad
    imul eax,[r15+52],63
    cmp eax,[r15+212]
    jne .Lbad
    imul eax,[r15+52],5
    sub edx,eax
.endif
    add edx,5
    cmp edx,.Lcapacity
    ja .Lbad
    cmp edx,[r15+72]
    jne .Lbad
    cmp edx,[r15+84]
    jne .Lbad
.endif
.else
.ifdef PAIR
    cmp DWORD PTR [r15+88],2
    jne .Lbad
    cmp BYTE PTR [r15+101],80
    jne .Lbad
    cmp BYTE PTR [r15+102],184
    jne .Lbad
    mov eax,[r15+64]
    cmp [r15+103],eax
    jne .Lbad
.endif
.ifdef ARITH
    cmp DWORD PTR [r15+132],0
    jne .Lbad
    cmp DWORD PTR [r15+144],4
    jne .Lbad
    cmp DWORD PTR [r15+140],14
    jne .Lbad
    xor edx,edx
    cmp DWORD PTR [r15+128],14252
    sete dl
    add edx,27
    cmp [r15+72],edx
    jne .Lbad
    cmp [r15+84],edx
.else
    cmp DWORD PTR [r15+72],.Loutput
    jne .Lbad
    cmp DWORD PTR [r15+84],.Loutput
.endif
    jne .Lbad
    cmp BYTE PTR [r15+96],184
    jne .Lbad
.ifdef PAIR
    mov eax,[r15+92]
.else
    mov eax,[r15+64]
.endif
    cmp [r15+97],eax
    jne .Lbad
.endif
.else
    cmp DWORD PTR [r15+72],3
.endif
    jne .Lbad
.endif
    mov [r15+52],r13d
    mov eax,1
    mov edi,1
    lea rsi,[r15+.Lstart]
.ifdef ARITH
    syscall
    cmp rax,rdx
.else
    mov edx,.Loutput
    syscall
    cmp rax,.Loutput
.endif
    jne .Lbad
    xor edi,edi
    jmp .Lexit

# Depth accounts for main, up to nine checked calls, up to four pending
# operands and the three words of the private service convention.
.macro service
    cmp r15,r12
    jne .Lbad
    cmp rbp,.Ldata
    jne .Lbad
    cmp [rsp+8],r13
    jne .Lbad
    cmp [rsp+16],r14
    jne .Lbad
    cmp r13d,[rip+.Limage+2]
    ja .Lbad
    mov eax,512
    sub eax,r14d
    cmp eax,.Ldepth
    ja .Lbad
    lea rax,[rsp+rax*8+32]
    mov r10,r12
    sub r10,rax
.ifdef ARITH
    cmp r10,32
.else
    cmp r10,16
.endif
    ja .Lbad
    lea r8,[rip+.Limage]
    mov r9,[rsp]
    sub r9,r8
.endm

# +40 lookahead, +44 completed reads, +48 cursor, +52 fuel,
# +56 token, +60 store count, +64..103 store trace, +104 read phase.
.Lread:
    service
    cmp r9,91
    jne .Lbad
    cmp r10,8
    jne .Lbad
    cmp QWORD PTR [rsp+24],0
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],0
    jne .Lbad
    mov eax,[r15+48]
    cmp eax,[r15+44]
    jne .Lbad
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
    mov [r15+.Lphase+4],eax
    mov DWORD PTR [r15+.Lphase],1
    ret
.Lget:
    service
    cmp r9,52
    je .Lch
    cmp r9,72
    je .Ltok
.ifdef SEQUENCE
.ifdef LITNUM
.ifdef PAIR
.ifdef ARITH
.ifdef NESTED
.ifdef CHOICE
    # Five slots +224, read counters +244, expression ceiling +264,
    # jump fields +268/+272, completed count +276, targets +280/+284.
.macro loadCell site,key,off
    cmp r9,\site
    jne 1f
    cmp ecx,\key
    jne .Lbad
    mov eax,[r15+\off]
    ret
1:
.endm
.ifdef ARMS
.ifdef DUAL
    # Fixed name cells only. The search cursor must name a live slot.
    loadCell 8748+.LlocalMove,40,292
    loadCell 8784+.LlocalMove,41,296
    loadCell 8825+.LlocalMove,41,296
    loadCell 8936+.LlocalMove,41,296
    loadCell 9011+.LlocalMove,41,296
    loadCell 9141+.LlocalMove,41,296
    loadCell 9216+.LlocalMove,41,296
    loadCell 9279+.LlocalMove,42,300
    loadCell 9605,40,292
    loadCell 9713,40,292
    loadCell 9771,40,292
    loadCell 10309,40,292
    loadCell 10960+.LstmtMove,40,292
    loadCell 11242+.LstmtMove,40,292
    loadCell 11414+.LstmtMove,40,292
    cmp r9,8869+.LlocalMove
    jne 1f
    cmp DWORD PTR [r15+292],1
    jb .Lbad
    cmp DWORD PTR [r15+296],1
    jne .Lbad
1:  loadCell 8869+.LlocalMove,3700,304
    cmp r9,9074+.LlocalMove
    jne 1f
    cmp DWORD PTR [r15+292],2
    jne .Lbad
    cmp DWORD PTR [r15+296],2
    jne .Lbad
1:  loadCell 9074+.LlocalMove,3701,312
    cmp r9,9475+.LlocalMove
    jne 1f
    mov eax,[r15+300]
    test eax,eax
    je .Lbad
    cmp eax,[r15+292]
    ja .Lbad
1:  loadCell 9475+.LlocalMove,42,300
.else
    # Fixed local count, search cursor, result index and one live name.
    loadCell 8748+.LlocalMove,40,292
    loadCell 8784+.LlocalMove,41,296
    loadCell 8892,41,296
    loadCell 8967,41,296
    loadCell 9030,42,300
    loadCell 9356,40,292
    loadCell 9464,40,292
    loadCell 9522,40,292
    loadCell 9847,40,292
    loadCell 10674,40,292
    cmp r9,8825+.LlocalMove
    jne 1f
    cmp DWORD PTR [r15+292],1
    jne .Lbad
    cmp DWORD PTR [r15+296],1
    jne .Lbad
1:  loadCell 8825+.LlocalMove,3700,304
    cmp r9,9226
    jne 1f
    cmp DWORD PTR [r15+300],1
    jne .Lbad
1:  loadCell 9226,42,300
.endif
.endif
    loadCell 7232+.LguardMove,14,264
.ifdef OUTER
    loadCell 12265+.LstmtMove,40,292
    loadCell 12414+.LstmtMove,43,316
    loadCell 12513+.LstmtMove,43,316
    loadCell 12576+.LstmtMove,43,316
    loadCell 13689+.LstmtMove,15,268
    loadCell 12937+.LstmtMove,60,212
.ifdef RESULT
    loadCell 14217,71,172
.else
    loadCell 14275+.LstmtMove,71,172
.endif
.else
    loadCell 9789+.LmainShift,15,268
    loadCell 9015+.LmainShift,60,212
    loadCell 10347+.LmainShift,71,172
.endif
.endif
.ifdef CHOICE
.set .Lslots,224
.set .Lreads,244
.set .LcountMax,5
.else
.set .Lslots,184
.set .Lreads,192
.set .LcountMax,2
.endif
    cmp r9,4061
    jne 1f
    cmp ecx,7
    jne .Lbad
    mov eax,[r15+180]
    cmp eax,.LcountMax
    ja .Lbad
    ret
1:  cmp r9,4200
    jne 1f
    cmp ecx,8
    jne .Lbad
    cmp DWORD PTR [r15+200],1
    jne .Lbad
    mov eax,[r15+176]
    ret
1:  cmp r9,4343
    jne 1f
    mov edi,[r15+180]
    dec edi
    cmp edi,.LcountMax-1
    ja .Lbad
    sub ecx,100
    cmp ecx,edi
    jne .Lbad
    inc DWORD PTR [r15+.Lreads+rdi*4]
.ifdef TYPED
    cmp DWORD PTR [r15+.Lreads+rdi*4],20
    ja .Lbad
.else
    cmp DWORD PTR [r15+.Lreads+rdi*4],14
    ja .Lbad
.endif
    mov eax,[r15+.Lslots+rdi*4]
    ret
1:
.else
    # sp(), push source and top(). Never index by a supplied address.
    cmp r9,4247
    jne 1f
    cmp ecx,7
    jne .Lbad
    mov eax,[r15+132]
    cmp eax,1
    ja .Lbad
    ret
1:  cmp r9,4386
    jne 1f
    cmp ecx,8
    jne .Lbad
    cmp DWORD PTR [r15+144],1
    jne .Lbad
    mov eax,[r15+128]
    ret
1:  cmp r9,4529
    jne 1f
    cmp ecx,100
    jne .Lbad
    cmp DWORD PTR [r15+132],1
    jne .Lbad
    mov eax,[r15+136]
    cmp eax,[r15+128]
    jne .Lbad
    inc DWORD PTR [r15+140]
    cmp DWORD PTR [r15+140],14
    ja .Lbad
    ret
1:
.endif
.endif
.ifdef TYPED
    # The final system return guard is the sole reader of sticky cell 71.
    cmp r9,8451
    jne 1f
    cmp ecx,71
    jne .Lbad
    mov eax,[r15+172]
    ret
1:
    # Cell 60 holds 0 for Int or 63 for Bool.
.else
    # Cell 60 is always Int (0). Each expr reset must precede its reads.
.endif
    cmp ecx,60
    jne 4f
    cmp r9,3819
    je 1f
    cmp r9,3879
    je 1f
    cmp r9,3978
    jne .Lbad
.ifdef TYPED
1:  cmp DWORD PTR [r15+88],0
    je .Lbad
    mov eax,[r15+212]
    ret
4:
.else
1:  cmp DWORD PTR [r15+88],0
    je .Lbad
    xor eax,eax
    ret
4:
.endif
.endif
    # Cells 3..5 at fixed offsets. Only the verified pc, emit and word sites.
    cmp r9,3013
    jne 1f
    cmp ecx,3
    jne .Lbad
    mov eax,[r15+72]
    ret
1:  cmp r9,3078
    jne 2f
    cmp ecx,4
    jne .Lbad
    mov eax,[r15+76]
    ret
2:  cmp ecx,5
    jne 4f
    cmp r9,3188
    je 3f
    cmp r9,3277
    je 3f
    cmp r9,3379
    je 3f
    cmp r9,3481
    jne .Lbad
.ifdef NESTED
3:  mov eax,[r15+80]
    dec eax
.ifdef CHOICE
    cmp eax,.LmaxBody-4
.else
    cmp eax,70
.endif
    jae .Lbad
    inc eax
    ret
.else
3:  mov eax,[r15+80]
.ifdef PAIR
    cmp eax,7
    je 5f
.endif
    cmp eax,1
    jne .Lbad
5:  ret
.endif
4:
.endif
    cmp ecx,6
    jne 3f
    mov eax,[r15+64]
    ret
3:  cmp ecx,9
    jne 4f
    mov eax,[r15+68]
    ret
4:
.endif
    cmp ecx,2
    jne .Lbad
    cmp r9,133
    jne 1f
    cmp DWORD PTR [r15+.Lphase],2
    jne .Lbad
    mov DWORD PTR [r15+.Lphase],3
    jmp 2f
1:  cmp r9,197
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],4
    jne .Lbad
    mov DWORD PTR [r15+.Lphase],0
2:  mov eax,[r15+44]
    ret
.Lch:
    test ecx,ecx
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],0
    jne .Lbad
    mov eax,[r15+40]
    ret
.Ltok:
    cmp ecx,1
    jne .Lbad
    cmp DWORD PTR [r15+60],0
    je .Lbad
.ifdef SEQUENCE
.ifndef LITNUM
    # Only the first guard load in next() and the final return in main
    # observe a boundary. Internal tok calls do not advance this count.
    mov rdx,[rsp+24]
    sub rdx,r8
    mov eax,[r15+72]
    cmp rdx,3017
    jne 1f
    cmp eax,2
    jae .Lbad
    cmp r14d,510
    jne .Lbad
    jmp 2f
1:  cmp rdx,3258
    jne 3f
    cmp eax,2
    jne .Lbad
    cmp r14d,511
    jne .Lbad
2:  test r10,r10
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],0
    jne .Lbad
    imul eax,eax,24
    lea rdi,[r15+80+rax]
    mov edx,[r15+56]
    mov [rdi],edx
    mov rdx,[r15+40]
    mov [rdi+4],rdx
    mov edx,[r15+48]
    mov [rdi+12],edx
    mov [rdi+16],r13d
    mov edx,[r15+64]
    mov [rdi+20],edx
    inc DWORD PTR [r15+72]
3:
.endif
.endif
    mov eax,[r15+56]
    ret
.Lput:
    service
    test r10,r10
    jne .Lbad
    cmp r9,108
    je .Llook
    cmp r9,172
    je .Lcount
.ifdef SEQUENCE
.ifdef LITNUM
.ifdef PAIR
    # +72 PC, +76 opcode, +80 saved immediate base, +84 byte count,
    # +88 numeric expressions started, +92 first accumulator, +96 data.
    mov eax,[r15+84]
.ifdef NESTED
    # +200 push phase, +204 completed operators, +208 multiplies.
    mov edi,[r15+180]
    cmp edi,.LcountMax
    ja .Lbad
.ifdef CHOICE
.ifdef ARMS
.ifdef DUAL
.ifdef OUTER
    # One private statement counter per arm, reset by list().
    cmp ecx,43
    jne .Lbindings
    cmp DWORD PTR [r15+292],0
    je .Lbad
    cmp r9,12334+.LstmtMove
    jne .LnextSum
    test edx,edx
    jne .Lbad
    mov [r15+316],edx
    jmp .Lnok
.LnextSum:
    cmp r9,12552+.LstmtMove
    jne .Lbad
    mov esi,[r15+316]
    inc esi
    cmp esi,edx
    jne .Lbad
    cmp edx,2
    ja .Lbad
    mov [r15+316],edx
    jmp .Lnok
.Lbindings:
.endif
    # Staged name at the top is published only after initialization.
    # Count 0 writes 3700, count 1 writes 3701. Leave reverses this.
    cmp r9,11367+.LstmtMove
    je .Lpublish
    cmp r9,11295+.LstmtMove
    jne .LlocalCount
.Lpublish:
    cmp edx,256
    jle .Lbad
    test edi,edi
    je .Lbad
    cmp edx,[r15+.Lslots-4+rdi*4]
    jne .Lbad
    cmp r9,11367+.LstmtMove
    jne .Lsecond
    cmp ecx,3700
    jne .Lbad
    cmp DWORD PTR [r15+292],0
    jne .Lbad
    cmp DWORD PTR [r15+304],0
    jne .Lbad
    mov [r15+304],edx
    jmp .Lnok
.Lsecond:
    cmp ecx,3701
    jne .Lbad
    cmp DWORD PTR [r15+292],1
    jne .Lbad
    cmp DWORD PTR [r15+312],0
    jne .Lbad
    cmp edx,[r15+304]
    je .Lbad
    mov [r15+312],edx
    jmp .Lnok
.LlocalCount:
    cmp ecx,40
    jne 1f
    mov esi,[r15+292]
    cmp r9,11453+.LstmtMove
    jne .Lrelease
    inc esi
    cmp esi,edx
    jne .Lbad
    cmp edx,2
    ja .Lbad
    cmp DWORD PTR [r15+304],256
    jle .Lbad
    cmp edx,1
    je .Lpublished
    cmp DWORD PTR [r15+312],256
    jle .Lbad
.Lpublished:
    mov [r15+292],edx
    jmp .Lnok
.Lrelease:
    cmp r9,9752
    jne .Lbad
    dec esi
    cmp esi,edx
    jne .Lbad
    cmp DWORD PTR [r15+296],0
    jne .Lbad
    test edx,edx
    je .LreleaseFirst
    cmp edx,1
    jne .Lbad
    mov DWORD PTR [r15+312],0
    jmp .Lreleased
.LreleaseFirst:
    mov DWORD PTR [r15+304],0
.Lreleased:
    mov [r15+292],edx
    inc DWORD PTR [r15+308]
    jmp .Lnok
.else
    # Fixed write sites. No local name or cell number selects an address.
    cmp r9,10627
    jne 1f
    cmp ecx,3700
    jne .Lbad
    cmp DWORD PTR [r15+292],0
    jne .Lbad
    cmp DWORD PTR [r15+304],0
    jne .Lbad
    cmp edx,256
    jle .Lbad
    test edi,edi
    je .Lbad
    cmp edx,[r15+.Lslots-4+rdi*4]
    jne .Lbad
    mov [r15+304],edx
    jmp .Lnok
1:  cmp ecx,40
    jne 1f
    cmp r9,10713
    jne 2f
    cmp edx,1
    jne .Lbad
    cmp DWORD PTR [r15+292],0
    jne .Lbad
    cmp DWORD PTR [r15+304],256
    jle .Lbad
    mov [r15+292],edx
    jmp .Lnok
2:  cmp r9,9503
    jne .Lbad
    test edx,edx
    jne .Lbad
    cmp DWORD PTR [r15+292],1
    jne .Lbad
    cmp DWORD PTR [r15+300],1
    jne .Lbad
    cmp DWORD PTR [r15+296],0
    jne .Lbad
    mov [r15+292],edx
    mov [r15+304],edx
    inc DWORD PTR [r15+308]
    jmp .Lnok
.endif
1:  cmp ecx,41
    jne 1f
    cmp edx,[r15+292]
    ja .Lbad
    mov [r15+296],edx
    jmp .Lnok
1:  cmp ecx,42
    jne 1f
    cmp edx,[r15+292]
    ja .Lbad
    mov [r15+300],edx
    jmp .Lnok
.ifdef DUAL
1:  cmp r9,9338+.LlocalMove
.else
1:  cmp r9,9089
.endif
    jne 1f
    cmp ecx,60
    jne .Lbad
    test edx,edx
    jne .Lbad
    mov [r15+212],edx
    jmp .Lnok
.ifdef DUAL
1:  cmp r9,9964
    je 2f
    cmp r9,10406
    je 2f
.ifdef OUTER
    cmp r9,11632+.LstmtMove
.else
    cmp r9,11676
.endif
.else
1:  cmp r9,9927
    je 2f
    cmp r9,10886
    je 2f
    cmp r9,11145
.endif
    jne 1f
2:  cmp edx,[r15+56]
    jne .Lbad
    cmp edi,[r15+264]
    jae .Lbad
    jmp .LprepareSlot
1:
.endif
    cmp r9,8403+.LexprMove
    jne 2f
    cmp eax,edx
    jne .Lbad
    test edi,edi
    je .LprepareSlot
    cmp edi,2
    jne .Lbad
    mov [r15+272],eax
    jmp .LprepareSlot
2:  cmp r9,8880+.LmainShift
    jne 2f
    cmp edi,1
    jne .Lbad
    cmp edx,550
    jne .Lbad
    jmp .LprepareSlot
.ifdef OUTER
2:  cmp r9,13706+.LstmtMove
.else
2:  cmp r9,9806+.LmainShift
.endif
    jne 2f
    test edi,edi
    jne .Lbad
    cmp edx,[r15+268]
    jne .Lbad
    jmp .LprepareSlot
2:  cmp r9,7323+.LpushMove
    jne 1f
.ifdef LIVE
    # Two reservations and at most two pending operators. The last
    # slot may hold a name only. A third call aborts before descent.
    cmp DWORD PTR [r15+264],4
.ifdef INIT
    je .LpredicateToken
.ifdef RESULT
    cmp DWORD PTR [r15+264],2
    jne .LpendingName
    # Only the shared continuation may start with zero reservations.
    cmp DWORD PTR [r15+276],2
    jne .Lbad
    cmp edi,2
    ja .Lbad
    jmp .LcheckToken
.LpendingName:
.endif
    # stmt owns the pending name, which is still unpublished.
    cmp DWORD PTR [r15+264],3
    jne .Lbad
    cmp edi,1
    jb .Lbad
    cmp edi,3
    ja .Lbad
    jmp .LcheckToken
.LpredicateToken:
.else
    jne .Lbad
.endif
    cmp edi,2
    jb .Lbad
    cmp edi,4
    ja .Lbad
.LcheckToken:
.else
    cmp edi,[r15+264]
    jae .Lbad
.endif
    cmp edx,[r15+56]
    jne .Lbad
.LprepareSlot:
.else
.ifdef TYPED
    cmp r9,7309
.else
    cmp r9,6405
.endif
    jne 1f
.endif
    cmp ecx,8
    jne .Lbad
.ifndef CHOICE
    cmp edx,[r15+56]
    jne .Lbad
.endif
    cmp edi,.LcountMax
    jae .Lbad
    cmp DWORD PTR [r15+200],0
    jne .Lbad
    mov [r15+176],edx
    mov DWORD PTR [r15+200],1
    jmp .Lnok
1:  cmp r9,4217
    jne 1f
    cmp edi,.LcountMax
    jae .Lbad
    sub ecx,100
    cmp ecx,edi
    jne .Lbad
    cmp edx,[r15+176]
    jne .Lbad
    cmp DWORD PTR [r15+200],1
    jne .Lbad
    cmp DWORD PTR [r15+.Lslots+rdi*4],0
    jne .Lbad
    mov [r15+.Lslots+rdi*4],edx
    mov DWORD PTR [r15+200],2
    jmp .Lnok
1:  cmp r9,4284
    jne 1f
    cmp ecx,7
    jne .Lbad
    cmp DWORD PTR [r15+200],2
    jne .Lbad
    inc edi
    cmp edi,.LcountMax
    ja .Lbad
    cmp edi,edx
    jne .Lbad
    mov [r15+180],edi
    mov DWORD PTR [r15+200],0
    jmp .Lnok
1:  cmp r9,4411
    jne 1f
    cmp ecx,7
    jne .Lbad
    dec edi
    cmp edi,.LcountMax-1
    ja .Lbad
    cmp edx,edi
    jne .Lbad
    cmp DWORD PTR [r15+200],0
    jne .Lbad
.ifdef TYPED
.ifdef CHOICE
.ifdef INIT
    # Publication pops the sole pending declaration at depth zero.
    # A branch fix with the same ceiling still uses control checks.
    test edi,edi
    jne .LcontrolPop
    mov rsi,[rsp+24]
    sub rsi,r8
    cmp rsi,11390+.LstmtMove
    je .Loperator
    cmp rsi,11318+.LstmtMove
    je .Loperator
.LcontrolPop:
.endif
    lea esi,[rdi+2]
    cmp esi,[r15+264]
    jae .Loperator
    # Control entries are read twice for fix(), never for discarded tags.
    inc esi
    cmp esi,[r15+264]
    sete sil
    movzx esi,sil
    add esi,esi
    cmp [r15+.Lreads+rdi*4],esi
    jne .Lbad
    jmp .LclearSlot
.Loperator:
.ifdef ARMS
    # Return PC of stmt's pop distinguishes binding, lookup and
    # binary reduction even when the local itself is named add.
    mov rsi,[rsp+24]
    sub rsi,r8
    cmp rsi,8353+.LexprMove
.ifdef LIVE
    jne .LnotExpr
    # Name search reads top once per visited slot. Check identity
    # even for a local named add, eq or lt.
    mov ecx,[r15+.Lreads+rdi*4]
    cmp ecx,2
    ja .Lreduction
    cmp DWORD PTR [r15+212],0
    jne .Lbad
    jmp .Lresolved
.Lreduction:
.ifdef INIT
    cmp edi,[r15+264]
.else
    cmp edi,4
.endif
    jae .Lbad
    jmp .LexprPop
.LnotExpr:
.else
    je .LexprPop
.endif
    mov ecx,[r15+.Lreads+rdi*4]
.ifdef DUAL
    cmp rsi,11390+.LstmtMove
    jne .LsecondPop
    cmp ecx,4
    jne .Lbad
    jmp .LclearSlot
.LsecondPop:
    cmp rsi,11318+.LstmtMove
    jne .LreferencePop
    cmp ecx,5
    jne .Lbad
    jmp .LclearSlot
.LreferencePop:
    cmp rsi,10053
    jne .LsumPop
.Lresolved:
    mov esi,[r15+300]
    test esi,esi
    je .Lbad
    cmp esi,[r15+292]
    ja .Lbad
    add esi,ecx
    dec esi
    cmp esi,[r15+292]
    jne .Lbad
    mov esi,[r15+304]
    cmp DWORD PTR [r15+300],1
    je .LcheckLive
    mov esi,[r15+312]
.LcheckLive:
    cmp [r15+.Lslots+rdi*4],esi
    jne .Lbad
.ifdef RESULT
    # Bind the emitted displacement to the live slot before pop.
    mov esi,[r15+84]
    cmp esi,3
    jb .Lbad
    cmp esi,.Lcapacity
    ja .Lbad
    cmp WORD PTR [r15+317+rsi],0x458b
    jne .Lbad
    imul ecx,[r15+300],-8
    cmp [r15+319+rsi],cl
    jne .Lbad
    cmp DWORD PTR [r15+276],2
    jne .LclearSlot
    inc DWORD PTR [r15+316]
    cmp DWORD PTR [r15+316],4
    ja .Lbad
.endif
    jmp .LclearSlot
.LsumPop:
.ifdef OUTER
    cmp rsi,12103+.LstmtMove
.else
    cmp rsi,12147
.endif
.else
    cmp rsi,10650
    jne 2f
    cmp ecx,4
    jne .Lbad
    jmp .LclearSlot
2:  cmp rsi,11234
    jne 2f
    cmp ecx,1
    jne .Lbad
    mov esi,[r15+304]
    cmp [r15+.Lslots+rdi*4],esi
    jne .Lbad
    jmp .LclearSlot
2:  cmp rsi,11542
.endif
    jne .Lbad
    cmp ecx,5
    jne .Lbad
    cmp DWORD PTR [r15+.Lslots+rdi*4],1412
    jne .Lbad
    jmp .LclearSlot
.LexprPop:
.endif
.endif
    mov esi,[r15+.Lslots+rdi*4]
    cmp esi,433
    je .Lbool
    cmp esi,660
    je .Lbool
    cmp DWORD PTR [r15+.Lreads+rdi*4],18
    jne .Lbad
    cmp DWORD PTR [r15+212],0
    jne .Lbad
    jmp .Ltyped
.Lbool:
    cmp DWORD PTR [r15+.Lreads+rdi*4],20
    jne .Lbad
    cmp DWORD PTR [r15+212],63
    jne .Lbad
    inc DWORD PTR [r15+52]
.Ltyped:
.else
    cmp DWORD PTR [r15+.Lreads+rdi*4],14
    jne .Lbad
.endif
    cmp DWORD PTR [r15+.Lslots+rdi*4],14252
    jne 2f
    inc DWORD PTR [r15+208]
2:  inc DWORD PTR [r15+204]
.LclearSlot:
    mov DWORD PTR [r15+.Lslots+rdi*4],0
    mov DWORD PTR [r15+.Lreads+rdi*4],0
    mov [r15+180],edi
    jmp .Lnok
.ifdef TYPED
1:
.ifdef CHOICE
    cmp ecx,14
    jne 1f
    lea esi,[rdi+2]
    cmp esi,edx
    jne .Lbad
    cmp edx,5
    ja .Lbad
.ifdef RESULT
    cmp r9,14132
    jne .LsetCeiling
    cmp edx,2
    jne .Lbad
    cmp DWORD PTR [r15+276],2
    jne .Lbad
    cmp [r15+284],eax
    jne .Lbad
    # Both lists have finished. Reuse their counter for slot loads.
    mov DWORD PTR [r15+316],0
    mov DWORD PTR [r15+204],0
    mov DWORD PTR [r15+208],0
    mov DWORD PTR [r15+52],0
.LsetCeiling:
.endif
    mov [r15+264],edx
    mov DWORD PTR [r15+88],0
    jmp .Lnok
.ifdef OUTER
1:  cmp r9,13548+.LstmtMove
.else
1:  cmp r9,9648+.LmainShift
.endif
    jne 1f
    cmp ecx,15
    jne .Lbad
    cmp edx,eax
    jne .Lbad
    mov [r15+268],eax
    jmp .Lnok
1:  cmp r9,8476+.LexprMove
    je 2f
.ifdef OUTER
    cmp r9,13576+.LstmtMove
.else
    cmp r9,9676+.LmainShift
.endif
    jne 1f
2:  cmp ecx,6
    jne .Lbad
    test edx,edx
    jne .Lbad
    mov [r15+64],edx
    jmp .Lnok
1:  cmp r9,8544+.LexprMove
    jne 1f
    cmp ecx,5
    jne .Lbad
    cmp eax,.Lcapacity
    ja .Lbad
    cmp edx,4
    jb .Lbad
    cmp edx,.LmaxBody-4
    ja .Lbad
    lea esi,[rdx+4]
    cmp esi,eax
    jae .Lbad
    cmp DWORD PTR [r15+320+rdx],0
    jne .Lbad
    cmp DWORD PTR [r15+276],0
    jne 2f
    cmp edx,[r15+272]
    jne .Lbad
    cmp DWORD PTR [r15+316+rdx],0x840fc085
    jne .Lbad
    mov esi,[r15+268]
    add esi,4
    cmp esi,eax
    jne .Lbad
    mov [r15+280],eax
    jmp 3f
2:  cmp DWORD PTR [r15+276],1
    jne .Lbad
    cmp edx,[r15+268]
    jne .Lbad
    cmp BYTE PTR [r15+319+rdx],233
    jne .Lbad
    mov [r15+284],eax
3:  mov [r15+80],edx
    jmp .Lnok
1:  cmp r9,8650+.LexprMove
    jne 1f
    cmp ecx,6
    jne .Lbad
    sub eax,[r15+80]
    sub eax,4
    cmp edx,eax
    jne .Lbad
    cmp edx,79
    ja .Lbad
    mov [r15+64],eax
    mov DWORD PTR [r15+288],1
    jmp .Lnok
1:
.endif
    cmp r9,4031
    jne 2f
    cmp ecx,71
    jne .Lbad
    cmp edx,1
    jne .Lbad
    cmp DWORD PTR [r15+212],63
    jne .Lbad
    mov [r15+172],edx
    jmp .Lnok
2:  cmp ecx,60
    jne 1f
.ifdef CHOICE
    cmp r9,8175+.LexprMove
.else
    cmp r9,8161
.endif
    jne 2f
    cmp edx,63
    jne .Lbad
    mov [r15+212],edx
    jmp .Lnok
2:  test edx,edx
    jne .Lbad
    mov [r15+212],edx
.ifdef CHOICE
    cmp r9,8044+.LexprMove
.else
    cmp r9,8030
.endif
    je .Lnok
    cmp r9,7060+.LexprMove
    jne .Lbad
.else
1:  cmp ecx,60
    jne 1f
    test edx,edx
    jne .Lbad
    cmp r9,7018
    je .Lnok
    cmp r9,6156
    jne .Lbad
.endif
    inc DWORD PTR [r15+88]
    cmp DWORD PTR [r15+88],7
    ja .Lbad
.Lnok:
    xor eax,eax
    ret
1:  cmp ecx,4
    jne 1f
    cmp r9,3733
    jne 2f
    cmp edx,184
    jne .Lbad
    jmp .Lopcode
2:
.ifdef CHOICE
.ifdef LIVE
    cmp r9,7703
    je .Lopcode
    cmp r9,7753
    je .Lopcode
    cmp r9,7862
    je .Lopcode
    cmp r9,9584
.else
    cmp r9,9095
.endif
    jae .Lopcode
.endif
    test edi,edi
    je .Lbad
.ifdef TYPED
.ifdef CHOICE
    cmp r9,7928+.LexprMove
.else
    cmp r9,7914
.endif
.else
    cmp r9,6902
.endif
    jne 2f
    cmp edx,80
    jne .Lbad
    jmp .Lopcode
2:  cmp r9,4440
    jb .Lbad
.ifdef TYPED
    cmp r9,6567
.else
    cmp r9,5641
.endif
    ja .Lbad
    jmp .Lopcode
.else
.ifdef ARITH
    # +128 saved token, +132 sp, +136 only stack slot, +140 top
    # count, +144 lifetime. Refuse stale reads and repeated writes.
    cmp r9,6403
    jne 1f
    cmp ecx,8
    jne .Lbad
    cmp edx,[r15+56]
    jne .Lbad
    cmp DWORD PTR [r15+144],0
    jne .Lbad
    mov [r15+128],edx
    jmp .Ladvance
1:  cmp r9,4403
    jne 1f
    cmp ecx,100
    jne .Lbad
    cmp edx,[r15+128]
    jne .Lbad
    cmp DWORD PTR [r15+144],1
    jne .Lbad
    mov [r15+136],edx
    jmp .Ladvance
1:  cmp r9,4470
    jne 1f
    cmp edx,1
    jne .Lbad
    cmp DWORD PTR [r15+144],2
    jne .Lbad
    jmp .Lsp
1:  cmp r9,4597
    jne 1f
    test edx,edx
    jne .Lbad
    cmp DWORD PTR [r15+144],3
    jne .Lbad
    cmp DWORD PTR [r15+140],14
    jne .Lbad
    mov DWORD PTR [r15+136],0
.Lsp:
    cmp ecx,7
    jne .Lbad
    mov [r15+132],edx
.Ladvance:
    inc DWORD PTR [r15+144]
    xor eax,eax
    ret
1:  cmp r9,7016
    jne 1f
    cmp ecx,60
    jne .Lbad
    test edx,edx
    jne .Lbad
    cmp DWORD PTR [r15+140],14
    jne .Lbad
    xor eax,eax
    ret
1:  cmp ecx,4
    jne 1f
    cmp r9,4626
    jb 1f
    cmp r9,5827
    ja 1f
    cmp DWORD PTR [r15+132],1
    jne .Lbad
    cmp eax,11
    jb .Lbad
    jmp .Lopcode
1:
.endif
    cmp r9,4070
    jne 1f
    cmp ecx,60
    jne .Lbad
    test edx,edx
    jne .Lbad
    imul edi,[r15+88],6
    cmp edi,eax
    jne .Lbad
    cmp eax,6
    ja .Lbad
    inc DWORD PTR [r15+88]
    xor eax,eax
    ret
1:
.ifdef ARITH
    cmp r9,6900
.else
    cmp r9,4440
.endif
    jne 1f
    cmp eax,5
    jne .Lbad
    cmp edx,80
    jne .Lbad
    jmp .Lopcode
1:  cmp r9,3733
    jne 1f
    test eax,eax
    je 2f
    cmp eax,6
    jne .Lbad
2:  cmp edx,184
    jne .Lbad
.endif
.Lopcode:
    cmp ecx,4
    jne .Lbad
    cmp [r15+72],eax
    jne .Lbad
    mov [r15+76],edx
    xor eax,eax
    ret
1:  cmp r9,3162
    jne 1f
    mov edi,[r15+72]
    inc edi
    jmp .Lpc
1:  cmp r9,3682
    jne 1f
    mov edi,[r15+72]
    add edi,4
    cmp eax,5
    jne .Lpc
    mov esi,[r15+64]
    mov [r15+92],esi
.Lpc:
    cmp ecx,3
    jne .Lbad
    cmp edx,edi
    jne .Lbad
    cmp eax,edx
    jne .Lbad
    mov [r15+72],edx
    xor eax,eax
    ret
1:  cmp r9,3593
    jne 1f
    cmp ecx,5
    jne .Lbad
    cmp edx,[r15+72]
    jne .Lbad
    cmp edx,eax
    jne .Lbad
.ifdef INIT
    # Refuse a partial imm before word reads its base.
    cmp eax,.Lcapacity-4
    jbe .LfitsWord
    mov edi,2
    jmp .Lfault
.LfitsWord:
.endif
    mov [r15+80],edx
    xor eax,eax
    ret
1:  cmp r9,3095
    jne 1f
    cmp eax,[r15+72]
    jne .Lbad
    cmp edx,[r15+76]
    jne .Lbad
    jmp .Lappend
1:  mov edi,[r15+80]
    cmp r9,3252
    je 2f
    inc edi
    cmp r9,3354
    je 2f
    inc edi
    cmp r9,3456
    je 2f
    inc edi
    cmp r9,3547
    jne 3f
2:
.ifdef CHOICE
    mov esi,[r15+288]
    test esi,esi
    je 2f
    dec esi
    cmp esi,3
    ja .Lbad
    add esi,[r15+80]
    cmp esi,edi
    jne .Lbad
    cmp edi,eax
    jae .Lbad
    sub ecx,4096
    cmp ecx,edi
    jne .Lbad
    cmp edx,255
    ja .Lbad
    mov [r15+320+rdi],dl
    inc DWORD PTR [r15+288]
    cmp DWORD PTR [r15+288],5
    jne .Lnok
    mov esi,[r15+64]
    cmp [r15+317+rdi],esi
    jne .Lbad
    inc DWORD PTR [r15+276]
    mov DWORD PTR [r15+288],0
    jmp .Lnok
2:
.endif
    cmp eax,edi
    jne .Lbad
.Lappend:
    sub ecx,4096
    cmp ecx,eax
    jne .Lbad
    cmp edx,255
    ja .Lbad
    cmp eax,.Lcapacity
    jb 1f
    mov edi,2
    jmp .Lfault
1:  mov [r15+.Lstart+rax],dl
    inc DWORD PTR [r15+84]
    xor eax,eax
    ret
3:
.else
    # Staging count +84 selects no addresses. Every store uses a
    # constant displacement into the fresh frame, never the caller key.
.macro stage site,key,value,progress,slot
    cmp r9,\site
    jne 1f
    cmp ecx,\key
    jne .Lbad
    cmp edx,\value
    jne .Lbad
    cmp DWORD PTR [r15+84],\progress
    jne .Lbad
    mov [r15+\slot],edx
    xor eax,eax
    ret
1:
.endm
    stage 3733,4,184,0,76
    stage 3162,3,1,1,72
    stage 3593,5,1,1,80
    stage 3682,3,5,5,72
.macro append site,idx
    cmp r9,\site
    jne 1f
    cmp ecx,4096+\idx
    jne .Lbad
    cmp DWORD PTR [r15+84],\idx
    jne .Lbad
    cmp edx,255
    ja .Lbad
    mov [r15+96+\idx],dl
    inc DWORD PTR [r15+84]
    xor eax,eax
    ret
1:
.endm
    append 3095,0
    append 3252,1
    append 3354,2
    append 3456,3
    append 3547,4
.endif
.endif
    cmp ecx,9
    jne 1f
    cmp r9,2309
    jne .Lbad
    cmp edx,1
    ja .Lbad
    mov [r15+68],edx
    xor eax,eax
    ret
1:  cmp ecx,6
    jne 2f
    cmp r9,2465
    jne 3f
    test edx,edx
    jne .Lbad
    jmp 4f
3:  cmp r9,2865
    je 4f
    cmp r9,2988
    jne .Lbad
    cmp DWORD PTR [r15+68],0
    jne .Lbad
4:  mov [r15+64],edx
    xor eax,eax
    ret
2:
.endif
    cmp ecx,1
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],0
    jne .Lbad
    mov eax,[r15+60]
.ifdef SEQUENCE
.ifdef CHOICE
    # Three trees, delimiters, return and EOF. Count token writes
    # independently of the bounded scanner fuel.
.ifdef DUAL
    # Two six-letter declarations and two references per arm.
.ifdef OUTER
    # Up to four sums with six-letter names across the two arms.
    cmp eax,224
.else
    cmp eax,208
.endif
.else
    cmp eax,144
.endif
.else
    # At most three outer scans and two additional scans after minus.
    cmp eax,50
.endif
    jae .Lbad
.else
    cmp eax,10
    jae .Lbad
    mov [r15+64+rax*4],edx
.endif
    inc DWORD PTR [r15+60]
    mov [r15+56],edx
    xor eax,eax
    ret
.Llook:
    test ecx,ecx
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],1
    jne .Lbad
    cmp edx,[r15+.Lphase+4]
    jne .Lbad
    mov [r15+40],edx
    mov DWORD PTR [r15+.Lphase],2
    xor eax,eax
    ret
.Lcount:
    cmp ecx,2
    jne .Lbad
    cmp DWORD PTR [r15+.Lphase],3
    jne .Lbad
    mov eax,[r15+44]
    inc eax
    cmp eax,257
    ja .Lbad
    cmp edx,eax
    jne .Lbad
    mov [r15+44],edx
    mov DWORD PTR [r15+.Lphase],4
    xor eax,eax
    ret
.Ltrap:
    cmp ecx,2
    jne .Ltick
    service
    cmp r9,32
    jne .Lbad
    mov edi,2
    jmp .Lfault
.Ltick:
    cmp ecx,6
    jne .Lbad
    cmp r13d,-1
    jne .Lbad
    lea rax,[rip+.Limage]
    mov rdx,[rsp]
    sub rdx,rax
.ifdef SEQUENCE
    cmp rdx,675
    je 1f
    cmp rdx,1346
    je 1f
.ifdef ARMS
.ifdef OUTER
    cmp rdx,12223+.LstmtMove
    je 1f
    cmp rdx,12399+.LstmtMove
    je 1f
.endif
    cmp rdx,8810+.LlocalMove
    je 1f
.ifdef DUAL
    cmp rdx,9642
    je 1f
    cmp rdx,10175
.else
    cmp rdx,9393
    je 1f
    cmp rdx,9713
.endif
    je 1f
.endif
    cmp rdx,2513
    jne .Lbad
.ifdef PAIR
.ifdef NESTED
.ifdef INIT
    cmp r14d,505
.else
    cmp r14d,507
.endif
    jb .Lbad
.ifdef CHOICE
    cmp r14d,510
    ja .Lbad
.else
    cmp r14d,509
    ja .Lbad
.endif
    jmp 1f
.else
    cmp r14d,509
.endif
.else
    cmp r14d,510
.endif
    jne .Lbad
1:  mov eax,512
    sub eax,r14d
.ifdef NESTED
.ifdef INIT
    cmp eax,9
.else
    cmp eax,7
.endif
.else
.ifdef PAIR
    cmp eax,5
.else
    cmp eax,4
.endif
.endif
    ja .Lbad
    lea rax,[rsp+rax*8+16]
.else
    cmp rdx,675
    jne 1f
    cmp r14d,510
    jne .Lbad
    lea rax,[rsp+32]
    jmp 2f
1:  cmp rdx,1346
    jne .Lbad
    cmp r14d,511
    jne .Lbad
    lea rax,[rsp+24]
2:
.endif
    cmp rax,r12
    jne .Lbad
    mov edi,6
    jmp .Lfault
.Lio:
    mov edi,3
.Lfault:
    cmp r15,r12
    jne .Lbad
    cmp DWORD PTR [r12-.Lcanary],0x524e5342
    jne .Lbad
    jmp .Lexit
.Lbad:
    mov edi,99
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
