# Private Linux x64 test. The native pass emits the prefix. All service
# transfers have fixed direct targets, with no function table or libc.
.intel_syntax noprefix
.text
.global _start
.ifdef CALLER
.set PARAM,1
.endif
.Lprobe:
.incbin "direct.bin"
.ifdef SHIFT
.set WIDE,1
.endif
.ifdef WIDE
.set MATH,1
.endif
.ifdef MATH
.set TREE,1
.endif
.ifdef TREE
.set GRAPH,1
.endif
.ifdef NEST
.set GRAPH,1
.endif
.ifdef GRAPH
.set TOP,1
.endif
.ifdef TOP
.set ENTRY,1
.endif
.ifdef ENTRY
.set DECL,1
.endif
.ifdef DECL
.set ARGS,1
.endif
.ifdef ARGS
.ifdef DECL
.ifdef ENTRY
.ifdef TOP
.ifdef GRAPH
.ifdef TREE
.ifdef MATH
.ifdef SHIFT
.set endcode,19422
.else
.set endcode,19130
.endif
.else
.set endcode,18974
.endif
.set capacity,248
.set origin,0
.ifdef WIDE
.set observations,244
.else
.set observations,212
.endif
.else
.ifdef NEST
.set endcode,20642
.set capacity,172
.set origin,0
.set observations,128
.else
.set endcode,18741
.set capacity,197
.set origin,0
.set observations,116
.endif
.endif
.else
.set endcode,18456
.set capacity,138
.set origin,0
.set observations,100
.endif
.else
.set endcode,18409
.set capacity,115
.set origin,0
.set observations,96
.endif
.else
.set endcode,17696
.set capacity,98
.set origin,11
.set observations,80
.endif
.else
.set endcode,12416
.set capacity,79
.set origin,30
.set observations,48
.endif
.ifdef TOP
.ifdef GRAPH
.ifdef TREE
.set meta,17408
.else
.set meta,17184
.endif
.else
.set meta,16944
.endif
.else
.set meta,16864
.endif
.set produced,meta+24+capacity+observations
.set frame,18944
.set alloc,27200
.else
.ifdef PARAM
.set VALUE,1
.endif
.ifdef VALUE
.set BIND,1
.ifdef PARAM
.ifdef CALLER
.set endcode,15265
.set capacity,74
.else
.set endcode,11138
.set capacity,16
.endif
.else
.set endcode,8635
.set capacity,120
.endif
.set meta,16864
.set frame,18944
.set alloc,27200
.else
.ifdef BIND
.set endcode,7685
.set capacity,117
.set meta,16856
.set frame,18048
.set alloc,26400
.else
.set endcode,6975
.set capacity,18
.set meta,16456
.set frame,16704
.set alloc,25088
.endif
.endif
.endif
.org endcode,0x90
    jmp .Lread
.org endcode+8,0x90
    jmp .Lwrite
.org endcode+16,0x90
    jmp .Lget
.org endcode+24,0x90
    jmp .Lput
.org endcode+32,0x90
    mov edi,ecx
    jmp .Lexit

# r15 owns 4114 (BIND 4213, VALUE 4216) int32 cells followed by bounded bookkeeping. rbx
# holds the immutable envelope, r12d the base and r13d the capacity.
# r14d remains the bootstrap depth counter. ecx and edx are arguments.
.set cursor,meta
.set attempts,meta+4
.set length,meta+8
.set pending,meta+12
.set steps,meta+16
.set writes,meta+20
.set record,meta+24
.set trace,record+capacity
.ifdef VALUE
.set lifetime,trace+1536
.set slots,lifetime+256
.set refs,slots+64
.set changes,refs+4
.else
.set lifetime,trace+768
.set changes,lifetime+256
.endif
.Lread:
    inc DWORD PTR [r15+attempts]
    cmp DWORD PTR [r15+attempts],8195
    ja .Lbad
    mov eax,[r15+cursor]
    cmp eax,[r15+length]
    jae .Leof
    inc DWORD PTR [r15+cursor]
    movzx eax,BYTE PTR [rbx+rax+14]
.ifdef WIDE
    # Preserve the extra byte in RNSB. Detect excess on read, never
    # by treating a truncated snapshot as EOF.
    cmp DWORD PTR [r15+cursor],8192
    ja .Lbad
.endif
    ret
.Leof:
    cmp BYTE PTR [rbx+8],0
    jne .Lio
    mov eax,-1
    ret

.Lwrite:
    cmp ecx,255
    ja .Lbad
    cmp [r15+28],r12d
    jne .Lbad
    mov eax,[r15+writes]
    cmp eax,capacity
    jae .Lbad
    mov [r15+rax+record],cl
    inc DWORD PTR [r15+writes]
    xor eax,eax
    ret

.ifdef ARGS
# ARGS. The pre-bound suffix owns one live local and one parameter.
# Each result records the resolved token, remaining arity, pc, scanner
# count, delimiter and lookahead. No prefix bytes are addressable.
.Lscalar:
.ifdef TREE
    lea eax,[rcx-20]
    cmp eax,2
    jbe .Lok
.endif
.ifdef GRAPH
    .irp idx,302,1402,2502
    cmp ecx,\idx
    je .Lok
    .endr
.endif
.ifdef ENTRY
    cmp ecx,19
    je .Lok
    cmp ecx,71
    je .Lok
.endif
.ifdef DECL
    .irp idx,17,63,67,70,85,301,1401,2501
    cmp ecx,\idx
    je .Lok
    .endr
.endif
    cmp ecx,13
    jbe .Lok
    cmp ecx,16
    je .Lok
    lea eax,[rcx-40]
    cmp eax,2
    jbe .Lok
    cmp ecx,60
    je .Lok
    lea eax,[rcx-64]
    cmp eax,2
    jbe .Lok
    lea eax,[rcx-80]
    cmp eax,4
    jbe .Lok
    lea eax,[r12+3800]
    cmp ecx,eax
    je .Lok
    cmp ecx,300
    je .Lok
    cmp ecx,1400
    je .Lok
    cmp ecx,2500
    je .Lok
    cmp ecx,3700
    jne .Lbad
.Lok:
    ret
.Lget:
    cmp ecx,4096+origin
    jae .LbyteRead
    lea eax,[rcx-100]
    cmp eax,128
    jae .LscalarRead
    cmp eax,r12d
    jb .Lbad
    cmp eax,[r15+28]
    jae .Lbad
    jmp .Lload
.LscalarRead:
.ifdef DECL
    # The second formal of f cannot survive the switch to g.
    cmp ecx,85
    jne 1f
    cmp DWORD PTR [r15+320],2
    jne .Lbad
1:
    cmp ecx,84
    jne 1f
    cmp DWORD PTR [r15+320],0
    je .Lbad
1:
    cmp ecx,3700
    jne 1f
    cmp DWORD PTR [r15+160],1
    jne .Lbad
1:
.endif
    call .Lscalar
    jmp .Lload
.LbyteRead:
    lea eax,[rcx-4096]
    cmp eax,[r15+12]
    jae .Lbad
.Lload:
    mov eax,[r15+rcx*4]
    ret
.Lput:
    cmp ecx,4096+origin
    jae .LbyteWrite
    lea eax,[rcx-100]
    cmp eax,128
    jb .LstackWrite
    call .Lscalar
    cmp ecx,7
    je .Ldepth
    cmp ecx,3
    je .Ladvance
    cmp ecx,42
    je .Lmatch
    cmp ecx,82
    je .Lmatch
    cmp ecx,3800
    jae .Lzero
    .macro fixed index,val
    cmp ecx,\index
    jne 1f
    cmp edx,\val
    jne .Lbad
    jmp .Lstore
1:
    .endm
.ifdef ENTRY
    fixed 71,0
    cmp ecx,19
    jne 1f
    cmp edx,7
    jne .Lbad
    cmp DWORD PTR [r15+76],0
    jne .Lbad
    cmp DWORD PTR [r15+12],7
    jne .Lbad
    jmp .Lstore
1:
.endif
    fixed 300,262
    fixed 1400,11
    fixed 2500,2
.ifdef DECL
.ifdef GRAPH
    fixed 302,264
    fixed 1402,33
    fixed 2502,1
.endif
    fixed 301,263
    fixed 1401,22
    fixed 2501,1
    fixed 67,0
    fixed 70,0
    fixed 63,0
    cmp ecx,11
    jne 1f
    mov eax,[r15+44]
    inc eax
.ifdef GRAPH
    cmp eax,3
.else
    cmp eax,2
.endif
    ja .Lbad
    cmp eax,edx
    jne .Lbad
    jmp .Lstore
1:
    cmp ecx,80
    jne 1f
    test edx,edx
    je .Lstore
.ifdef GRAPH
    xor eax,eax
    cmp DWORD PTR [r15+44],1
    sete al
    inc eax
.else
    mov eax,3
    sub eax,[r15+44]
.endif
    cmp edx,eax
    ja .Lbad
    mov eax,[r15+320]
    inc eax
    cmp edx,eax
    jne .Lbad
    jmp .Lstore
1:
    cmp ecx,84
    je .Lformal
    cmp ecx,85
    jne 2f
.Lformal:
    cmp edx,257
    jb .Lbad
    mov eax,[r15+320]
    add eax,84
    cmp ecx,eax
    jne .Lbad
    sub eax,84
    cmp DWORD PTR [r15+44],1
    je 1f
    test eax,eax
    jne .Lbad
.ifdef GRAPH
    cmp DWORD PTR [r15+44],2
    jne .LthirdFormal
    mov [r15+trace+100],edx
    jmp .Lstore
.LthirdFormal:
.endif
    mov eax,2
1:
    mov [r15+rax*4+trace+48],edx
    jmp .Lstore
2:
    cmp ecx,3700
    jne 1f
.ifdef GRAPH
    cmp DWORD PTR [r15+12],41
.else
    cmp DWORD PTR [r15+12],30
.endif
    jne .Lbad
    cmp DWORD PTR [r15+160],0
    jne .Lbad
    cmp edx,257
    jb .Lbad
    cmp edx,[r15+336]
    je .Lbad
    mov [r15+trace+60],edx
    jmp .Lstore
1:
.else
    fixed 11,1
    fixed 3700,281
    fixed 84,280
.endif
    fixed 66,0
    cmp ecx,40
    je .Lscope
    cmp ecx,80
    jne .Lstore
.Lscope:
.ifdef DECL
    cmp edx,1
    jne 1f
    cmp DWORD PTR [r15+trace+60],0
    je .Lbad
    mov eax,[r15+8]
    mov [r15+trace+72],eax
    jmp 2f
1:
    mov eax,[r15+12]
    mov [r15+trace+76],eax
2:
.endif
    mov eax,[r15+rcx*4]
    xor eax,1
    cmp eax,edx
    jne .Lbad
    jmp .Lstore
.Lzero:
    test edx,edx
    jne .Lbad
    jmp .Lstore
.Ladvance:
.ifndef ENTRY
    mov eax,[r15+12]
    test eax,eax
    jnz 1f
    cmp edx,origin
    jne .Lbad
1:
.endif
    cmp edx,r13d
    ja .Lbad
    mov eax,[r15+produced]
    add eax,origin
    cmp edx,eax
    jne .Lbad
    jmp .Lstore
.LbyteWrite:
    lea eax,[rcx-4096]
    cmp eax,r13d
    jae .Lbad
.ifdef ENTRY
    # The sole overwrite is word() at the E9 placeholder. Require the
    # completed declarations, exact target and four ordered byte stores.
    cmp eax,[r15+produced]
    jb .Lpatch
    cmp eax,7
    jb 1f
    cmp eax,11
    jae 1f
    cmp DWORD PTR [r15+76],7
    jne .Lbad
    test edx,edx
    jne .Lbad
1:
.endif
    sub eax,origin
    cmp eax,[r15+produced]
    jne .Lbad
    cmp edx,255
    ja .Lbad
    inc DWORD PTR [r15+produced]
    jmp .Lstore
.ifdef ENTRY
.Lpatch:
    mov esi,[r15+trace+88]
    cmp esi,4
    jae .Lbad
    lea edi,[rsi+7]
    cmp eax,edi
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4],0
    jne .Lbad
    cmp DWORD PTR [r15+20],7
    jne .Lbad
    cmp DWORD PTR [r15+76],7
    jne .Lbad
.ifdef TREE
    mov edi,[r15+steps]
    inc edi
    cmp edi,[r15+80]
    jne .Lbad
    mov [r15+trace+112],edi
    cmp DWORD PTR [r15+84],0
    jne .Lbad
.else
.ifdef GRAPH
    cmp DWORD PTR [r15+steps],3
.else
    cmp DWORD PTR [r15+steps],2
.endif
    jne .Lbad
.endif
    cmp [r15+28],r12d
    jne .Lbad
    cmp DWORD PTR [r15+160],0
    jne .Lbad
    cmp DWORD PTR [r15+320],0
    jne .Lbad
    mov eax,[r15+12]
    cmp eax,[r15+produced]
    jne .Lbad
    mov edi,[r15+trace+76]
    add edi,4
    cmp eax,edi
    jne .Lbad
.ifdef TREE
.ifdef MATH
.ifdef SHIFT
    cmp eax,60
.else
    cmp eax,69
.endif
.else
    cmp eax,72
.endif
    jb .Lbad
    cmp eax,capacity-29
    ja .Lbad
.else
.ifdef NEST
    cmp eax,99
    je 1f
    cmp eax,121
    je 1f
    cmp eax,143
.else
.ifdef GRAPH
    cmp eax,102
    je 1f
    cmp eax,124
    je 1f
    cmp eax,146
    je 1f
    cmp eax,168
.else
    cmp eax,65
    je 1f
    cmp eax,87
    je 1f
    cmp eax,109
.endif
.endif
    jne .Lbad
1:
.endif
    mov [r15+trace+80],eax
    sub eax,11
    cmp eax,[r15+24]
    jne .Lbad
    mov [r15+trace+84],eax
    test esi,esi
    jz 2f
    xor eax,eax
2:
    cmp edx,eax
    jne .Lbad
    mov eax,[r15+8]
    mov [r15+trace+92],eax
    inc DWORD PTR [r15+trace+88]
    jmp .Lstore
.endif
.Lmatch:
    test edx,edx
    jz .Lstore
.ifdef DECL
    # Pre-call lookups resolve leaf returns and the caller initializer.
.ifdef GRAPH
    cmp DWORD PTR [r15+12],41
.else
    cmp DWORD PTR [r15+12],30
.endif
    jae 2f
    cmp ecx,82
    jne .Lbad
    test edx,edx
    jle .Lbad
    mov eax,[r15+320]
    sub eax,edx
    jb .Lbad
    cmp eax,1
    ja .Lbad
    mov esi,[r15+rax*4+336]
    mov eax,[r15+28]
    sub eax,r12d
    cmp DWORD PTR [r15+12],15
    jne 1f
    cmp eax,1
    jne .Lbad
    mov [r15+trace+64],esi
    jmp .Lstore
1:
.ifdef GRAPH
    cmp DWORD PTR [r15+12],26
    jne 1f
    cmp eax,1
    jne .Lbad
    mov [r15+trace+104],esi
    jmp .Lstore
1:
    cmp DWORD PTR [r15+12],37
.else
    cmp DWORD PTR [r15+12],26
.endif
    jne .Lbad
    cmp eax,2
    jne .Lbad
    cmp DWORD PTR [r15+160],0
    jne .Lbad
    mov [r15+trace+68],esi
    jmp .Lstore
2:
.endif
    cmp edx,1
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4-8],1
    jne .Lbad
    mov eax,[r15+28]
    sub eax,r12d
    cmp eax,4
    jb .Lbad
    mov eax,[r15+28]
    mov esi,[r15+rax*4+396]
.ifdef DECL
    mov edi,[r15+14800]
    cmp ecx,42
    je 1f
    mov edi,[r15+336]
.else
    mov edi,281
    cmp ecx,42
    je 1f
    dec edi
.endif
1:
    cmp esi,edi
    jne .Lbad
.ifdef TREE
    # Live x/y only. Every completed edge records its emitted PC below.
    cmp DWORD PTR [r15+84],0
    je .Lbad
.else
    mov eax,[r15+steps]
.ifdef GRAPH
    cmp eax,3
    jae .Lbad
    imul eax,eax,16
.else
    cmp eax,2
    jae .Lbad
    imul eax,eax,24
.endif
    cmp DWORD PTR [r15+rax+trace],0
    jne .Lbad
    mov [r15+rax+trace],esi
.endif
    jmp .Lstore
.LstackWrite:
    cmp eax,r12d
    jb .Lbad
    cmp eax,[r15+28]
    je .Lpush
    inc eax
    cmp eax,[r15+28]
    jne .Lbad
    sub eax,r12d
.ifdef TREE
    # Only the signature and the remaining arity of the live frame
    # can be replaced. A frame owns exactly three consecutive cells.
    mov esi,[r15+84]
    dec esi
.ifdef WIDE
    cmp esi,4
.else
    cmp esi,3
.endif
    ja .Lbad
    lea esi,[rsi+rsi*2+1]
    cmp eax,esi
    jne .Ledge
    mov edi,[r15+rcx*4]
    sub edi,262
    cmp DWORD PTR [r15+trace+88],0
    jne .LtreeRoot
    cmp edi,1
    ja .Lbad
    jmp .LresolveTree
.LtreeRoot:
    cmp edi,2
    jne .Lbad
    cmp esi,1
    jne .Lbad
.LresolveTree:
    imul eax,edi,11
    add eax,11
    cmp [r15+52],eax
    jne .Lbad
    cmp edi,1
    mov eax,1
    adc eax,0
    cmp eax,[r15+332]
    jne .Lbad
    jmp .Lzero
.Ledge:
    add esi,2
    cmp eax,esi
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4-8],0
    jne .Lbad
    mov esi,[r15+rcx*4-4]
    mov edi,[r15+rcx*4]
    dec edi
    cmp edi,edx
    jne .Lbad
    cmp DWORD PTR [r15+trace+88],4
    je .Lterminal
.ifdef MATH
    # Operator tokens only identify arithmetic edges. The two
    # direct call destinations still have their original arities.
.ifdef SHIFT
    cmp esi,19986
    je 1f
.endif
    cmp esi,1412
    je 1f
    cmp esi,20386
    je 1f
    cmp esi,14252
    je 1f
.endif
    cmp esi,11
    je 1f
    cmp esi,22
    jne .Lbad
    test edi,edi
    jne .Lbad
1:
    cmp edi,1
    ja .Lbad
    mov eax,[r15+steps]
.ifdef WIDE
    cmp eax,8
.else
    cmp eax,6
.endif
    jae .Lbad
    shl eax,4
    mov [r15+rax+trace+116],esi
    mov [r15+rax+trace+120],edi
    mov esi,[r15+12]
    mov [r15+rax+trace+124],esi
    mov esi,[r15+8]
    mov [r15+rax+trace+128],esi
    inc DWORD PTR [r15+steps]
    jmp .Lstore
.Lterminal:
    cmp esi,33
    jne .Lbad
    mov eax,[r15+trace+80]
    add eax,6
    cmp eax,[r15+12]
    jne .Lbad
    mov [r15+trace+96],eax
    jmp .Lzero
.else
.ifdef NEST
    # Depth is relative to this invocation's stack base. Name-to-type
    # substitution at 1 or 4. Remaining-arity stores at 3 or 6 only.
    cmp eax,1
    jne .LnestedName
    cmp DWORD PTR [r15+trace+88],4
    je .LrootName
    cmp DWORD PTR [r15+rcx*4],262
    jne .Lbad
    cmp DWORD PTR [r15+52],11
    jne .Lbad
    cmp DWORD PTR [r15+332],2
    jne .Lbad
    mov DWORD PTR [r15+trace+108],262
    jmp .Lzero
.LrootName:
    cmp DWORD PTR [r15+rcx*4],264
    jne .Lbad
    cmp DWORD PTR [r15+52],33
    jne .Lbad
    cmp DWORD PTR [r15+332],1
    jne .Lbad
    jmp .Lzero
.LnestedName:
    cmp eax,4
    jne .Lcountdown
    cmp DWORD PTR [r15+rcx*4],263
    jne .Lbad
    cmp DWORD PTR [r15+52],22
    jne .Lbad
    cmp DWORD PTR [r15+332],1
    jne .Lbad
    cmp DWORD PTR [r15+trace+112],0
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4-8],11
    jne .Lbad
    mov edi,2
    sub edi,[r15+steps]
    jbe .Lbad
    cmp [r15+rcx*4-4],edi
    jne .Lbad
    mov DWORD PTR [r15+trace+112],263
    mov [r15+trace+116],edi
    jmp .Lzero
.Lcountdown:
    mov esi,[r15+steps]
    cmp esi,3
    ja .Lbad
    cmp eax,6
    jne .LouterCount
    cmp esi,1
    ja .Lbad
    cmp DWORD PTR [r15+rcx*4-4],22
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4-16],11
    jne .Lbad
    mov edi,[r15+trace+116]
    cmp edi,[r15+rcx*4-12]
    jne .Lbad
    cmp DWORD PTR [r15+trace+120],0
    jne .Lbad
    mov edi,[r15+12]
    mov [r15+trace+120],edi
    mov edi,1
    jmp .LrecordArg
.LouterCount:
    cmp eax,3
    jne .Lbad
    cmp esi,3
    je .LrootCount
    cmp DWORD PTR [r15+rcx*4-4],11
    jne .Lbad
    mov edi,2
    sub edi,esi
    cmp DWORD PTR [r15+trace+120],0
    je .LrecordArg
    inc edi
    cmp edi,[r15+trace+116]
    jne .LrecordArg
    # Only the immediate result of g can fill this pending slot.
    mov eax,[r15+trace+120]
    add eax,23
    cmp eax,[r15+12]
    jne .Lbad
    mov eax,esi
    shl eax,4
    cmp DWORD PTR [r15+rax+trace],0
    jne .Lbad
    mov DWORD PTR [r15+rax+trace],263
    jmp .LrecordArg
.LrootCount:
    cmp DWORD PTR [r15+trace+88],4
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4-4],33
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4],1
    jne .Lbad
    mov eax,[r15+trace+80]
    add eax,6
    cmp eax,[r15+12]
    jne .Lbad
    mov [r15+trace+96],eax
    jmp .Lzero
.LrecordArg:
    mov eax,esi
.else
    cmp eax,1
    jne 1f
.ifdef TOP
    cmp DWORD PTR [r15+trace+88],4
    jne 2f
.ifdef GRAPH
    cmp DWORD PTR [r15+rcx*4],264
    jne .Lbad
    cmp DWORD PTR [r15+52],33
.else
    cmp DWORD PTR [r15+rcx*4],263
    jne .Lbad
    cmp DWORD PTR [r15+52],22
.endif
    jne .Lbad
    jmp .Lzero
2:
.endif
.ifdef GRAPH
    # Name, lookup PC and arity must describe the same earlier art.
    mov edi,[r15+rcx*4]
    cmp edi,262
    jne 2f
    cmp DWORD PTR [r15+52],11
    jne .Lbad
    cmp DWORD PTR [r15+332],2
    jne .Lbad
    jmp 3f
2:
    cmp edi,263
    jne .Lbad
    cmp DWORD PTR [r15+52],22
    jne .Lbad
    cmp DWORD PTR [r15+332],1
    jne .Lbad
3:
    cmp DWORD PTR [r15+steps],0
    jne 2f
    mov [r15+trace+108],edi
    jmp .Lzero
2:
    cmp edi,[r15+trace+108]
    je .Lbad
    mov eax,[r15+steps]
    add eax,[r15+332]
    cmp eax,3
    jne .Lbad
    mov [r15+trace+112],edi
.else
    cmp DWORD PTR [r15+rcx*4],262
    jne .Lbad
.endif
    jmp .Lzero
1:
    cmp eax,3
    jne .Lbad
    mov eax,[r15+steps]
.ifdef GRAPH
    cmp eax,3
.else
    cmp eax,2
.endif
.ifdef TOP
    jne 2f
    # One signed literal at the outer call, after the fixup.
    cmp DWORD PTR [r15+trace+88],4
    jne .Lbad
    cmp DWORD PTR [r15+trace+96],0
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4],1
    jne .Lbad
.ifdef GRAPH
    cmp DWORD PTR [r15+rcx*4-4],33
.else
    cmp DWORD PTR [r15+rcx*4-4],22
.endif
    jne .Lbad
    mov eax,[r15+trace+80]
    add eax,6
    cmp eax,[r15+12]
    jne .Lbad
    mov [r15+trace+96],eax
    jmp .Lzero
2:
.endif
    jae .Lbad
.ifdef GRAPH
    mov edi,[r15+332]
    cmp DWORD PTR [r15+trace+112],0
    je 1f
    mov edi,3
1:
    sub edi,eax
    mov esi,[r15+52]
    cmp esi,[r15+rcx*4-4]
    jne .Lbad
.else
    mov edi,2
    sub edi,eax
.endif
.endif
    cmp edi,[r15+rcx*4]
    jne .Lbad
    dec edi
    cmp edi,edx
    jne .Lbad
.ifdef GRAPH
    imul eax,eax,16
.else
    imul eax,eax,24
.endif
    lea rdi,[r15+rax+trace]
    cmp DWORD PTR [rdi],0
    je .Lbad
    mov [rdi+4],edx
    mov esi,[r15+12]
    mov [rdi+8],esi
    mov esi,[r15+8]
    mov [rdi+12],esi
.ifndef GRAPH
    mov esi,[r15+4]
    mov [rdi+16],esi
    mov esi,[r15]
    mov [rdi+20],esi
.endif
    inc DWORD PTR [r15+steps]
    jmp .Lstore
.endif
.Lpush:
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    inc DWORD PTR [r15+pending]
    jmp .Lstore
.Ldepth:
    cmp edx,128
    ja .Lbad
    mov eax,edx
    sub eax,r12d
.ifdef TREE
.ifdef MATH
.ifdef WIDE
    cmp eax,16
.else
    cmp eax,13
.endif
.else
    cmp eax,14
.endif
    ja .Lbad
    cmp eax,[r15+trace+108]
    jbe 1f
    mov [r15+trace+108],eax
1:
.else
.ifdef NEST
    cmp eax,8
    ja .Lbad
    cmp eax,[r15+trace+124]
    jbe 1f
    mov [r15+trace+124],eax
1:
.else
    cmp eax,5
    ja .Lbad
.endif
.endif
    mov eax,[r15+pending]
    lea eax,[rax+rax-1]
    add eax,[r15+28]
    cmp edx,eax
    jne .Lbad
    mov DWORD PTR [r15+pending],0
.Lstore:
    mov [r15+rcx*4],edx
    xor eax,eax
    ret
.else
# Only the pinned scalar cells, scope snapshots and emitted bytes.
.ifdef CALLER
.set phase,changes+4
.set arguments,changes+8
.endif
.Lallowed:
.ifdef CALLER
    cmp ecx,10
    je .Lok
    cmp ecx,13
    je .Lok
    cmp ecx,19
    je .Lok
    lea eax,[rcx-64]
    cmp eax,1
    jbe .Lok
    cmp ecx,83
    je .Lok
.endif
.ifdef PARAM
    lea eax,[rcx-11]
    cmp eax,1
    jbe .Lok
    cmp ecx,63
    je .Lok
    cmp ecx,70
    je .Lok
.endif
    cmp ecx,9
    jbe .Lok
.ifdef BIND
    lea eax,[rcx-16]
    cmp eax,1
    jbe .Lok
    lea eax,[rcx-40]
    cmp eax,2
    jbe .Lok
    lea eax,[rcx-80]
    cmp eax,2
    jbe .Lok
    cmp ecx,60
    je .Lok
    lea eax,[r12+3800]
    cmp ecx,eax
    je .Lok
.else
    lea eax,[rcx-14]
    cmp eax,2
    jbe .Lok
    cmp ecx,40
    je .Lok
    cmp ecx,60
    je .Lok
    cmp ecx,80
    je .Lok
    lea eax,[rcx-3800]
    cmp eax,128
    ja .Loutput
    cmp eax,r12d
    jb .Lbad
    ret
.endif
.Loutput:
    lea eax,[rcx-4096]
    cmp eax,r13d
    jae .Lbad
.Lok:
    ret

.Lget:
    lea eax,[rcx-100]
    cmp eax,128
    jae .Lscalar
    cmp eax,r12d
    jb .Lbad
    cmp eax,[r15+28]
    jae .Lbad
    jmp .Lload
.Lscalar:
.ifdef CALLER
    cmp ecx,300
    je .Lload
    cmp ecx,1400
    je .Lload
    cmp ecx,2500
    je .Lload
.endif
.ifdef PARAM
    lea eax,[rcx-84]
    cmp eax,4
    jb .Lactive
    lea eax,[rcx-66]
    cmp eax,4
    jae .Lotherget
.Lactive:
    cmp eax,[r15+320]
    jae .Lbad
    jmp .Lload
.Lotherget:
.endif
.ifdef BIND
    lea eax,[rcx-3700]
    cmp eax,16
    jae .Lnormal
    cmp eax,[r15+160]
    jae .Lbad
    jmp .Lload
.Lnormal:
.endif
    call .Lallowed
.Lload:
    mov eax,[r15+rcx*4]
    ret

.Lput:
    lea eax,[rcx-100]
    cmp eax,128
    jae .Lother
    cmp eax,[r15+28]
.ifdef CALLER
    jb .Lupdate
.endif
    jne .Lbad
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    mov DWORD PTR [r15+pending],1
    jmp .Lstore
.ifdef CALLER
# Only two in-place operations: consume the known name as signature,
# or decrement the remaining count on the live third entry.
.Lupdate:
    mov edi,[r15+phase]
    test edi,edi
    je .Lbad
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    lea esi,[rax+1]
    cmp esi,[r15+28]
    jne .Lbad
    sub eax,r12d
    je .Lsignature
    cmp eax,2
    jne .Lbad
    add edi,3
    cmp edi,[r15+steps]
    jne .Lbad
    mov eax,[r15+arguments]
    cmp eax,4
    jae .Lbad
    mov esi,[r15+10000]
    sub esi,eax
    jbe .Lbad
    cmp [r15+rcx*4],esi
    jne .Lbad
    dec esi
    cmp esi,edx
    jne .Lbad
    imul eax,eax,12
    lea rdi,[r15+rax+slots+8]
    mov [rdi],edx
    mov eax,[r15+12]
    mov [rdi+4],eax
    mov eax,[r15+8]
    mov [rdi+8],eax
    inc DWORD PTR [r15+arguments]
    jmp .Lstore
.Lsignature:
    inc edi
    cmp edi,[r15+steps]
    jne .Lbad
    cmp DWORD PTR [r15+rcx*4],262
    jne .Lbad
    test edx,edx
    jne .Lbad
    jmp .Lstore
.endif
.Lother:
.ifdef CALLER
    cmp ecx,300
    jne .Laddr
    cmp edx,262
    jne .Lbad
    jmp .Lstore
.Laddr:
    cmp ecx,1400
    jne .Lmeta
    cmp edx,11
    jne .Lbad
    cmp edx,[r15+12]
    jne .Lbad
    jmp .Lstore
.Lmeta:
.endif
.ifdef PARAM
    # Exactly one signature. Slots and type words must be dense.
    cmp ecx,2500
    je .Lseal
    cmp ecx,80
    je .Larity
    cmp ecx,82
    je .Lmatch
    lea eax,[rcx-84]
    cmp eax,4
    jae .Ltype
    cmp DWORD PTR [r15+10000],0
    jne .Lbad
    cmp eax,[r15+320]
    jne .Lbad
    cmp edx,257
    jl .Lbad
    jmp .Lstore
.Ltype:
    lea eax,[rcx-66]
    cmp eax,4
    jae .Lotherput
    inc eax
    cmp eax,[r15+320]
    jne .Lbad
    test edx,edx
    jne .Lbad
    jmp .Lstore
.Larity:
.ifdef CALLER
    test edx,edx
    jnz .Lformal
    cmp DWORD PTR [r15+10000],0
    je .Lformal
    cmp DWORD PTR [r15+phase],0
    jne .Lbad
    mov eax,[r15+steps]
    mov [r15+phase],eax
.Lformal:
.endif
    cmp edx,4
    ja .Lbad
    test edx,edx
    jz .Lstore
    mov eax,[r15+320]
    inc eax
    cmp edx,eax
    jne .Lbad
    jmp .Lstore
.Lseal:
    cmp DWORD PTR [r15+10000],0
    jne .Lbad
    cmp edx,[r15+320]
    jne .Lbad
    jmp .Lstore
.Lmatch:
    test edx,edx
    jz .Lstore
    mov eax,[r15+320]
    sub eax,edx
    jb .Lbad
    cmp eax,[r15+324]
    jne .Lbad
    mov edi,[r15+28]
    cmp edi,r12d
    jbe .Lbad
    mov edi,[r15+rdi*4+396]
    cmp edi,[r15+rax*4+336]
    jne .Lbad
    # Negative trace tags distinguish parameter slots from local slots.
    mov eax,[r15+refs]
    cmp eax,2
    jae .Lbad
    mov edi,edx
    neg edi
    mov [r15+rax*4+slots],edi
    inc DWORD PTR [r15+refs]
    jmp .Lstore
.Lotherput:
.endif
.ifdef BIND
    lea eax,[rcx-3700]
    cmp eax,16
    jae .Lnotname
    cmp eax,[r15+160]
    jne .Lbad
    lea eax,[r12+1]
    cmp eax,[r15+28]
    jne .Lbad
    cmp edx,[r15+r12*4+400]
    jne .Lbad
    jmp .Lstore
.Lnotname:
.ifdef VALUE
    cmp ecx,42
    je .Lresolve
.endif
    cmp ecx,40
    je .Llife
.endif
    call .Lallowed
    cmp ecx,7
    je .Ltransition
    cmp ecx,3
    jne .Lstore
    cmp edx,r13d
    ja .Lbad
.Lstore:
    mov [r15+rcx*4],edx
    xor eax,eax
    ret

.Ltransition:
    cmp edx,r12d
    jb .Lbad
    cmp edx,128
    ja .Lbad
    mov esi,[r15+steps]
.ifdef BIND
.ifdef VALUE
    cmp esi,64
    jae .Lbad
    mov eax,[r15+28]
    cmp DWORD PTR [r15+pending],1
    je .Lpush
.else
    cmp esi,32
    jae .Lbad
    mov eax,[r15+28]
    test esi,1
    jz .Lpush
.endif
.else
    cmp esi,8
    jae .Lbad
    mov eax,[r15+28]
    cmp esi,3
    jb .Lpush
    cmp esi,6
    je .Lpush
.endif
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    dec eax
    cmp edx,eax
    jne .Lbad
    jmp .Lslot
.Lpush:
    cmp DWORD PTR [r15+pending],1
    jne .Lbad
    lea edi,[rax+1]
    cmp edx,edi
    jne .Lbad
.Lslot:
    # push uses old sp, pop uses next. Both are in [base,127].
    mov edi,[r15+rax*4+400]
.ifdef BIND
.ifdef VALUE
.ifdef CALLER
    mov r8d,[r15+phase]
    test r8d,r8d
    je .Ldecl
    mov r9d,esi
    sub r9d,r8d
    sub eax,r12d
    cmp r9d,5
    ja .Lbad
    cmp r9d,3
    jb .Lout
    mov r8d,5
    sub r8d,r9d
    cmp eax,r8d
    jne .Lbad
    cmp eax,1
    je .Ltarget
    test edi,edi
    jne .Lbad
    jmp .Lmark
.Lout:
    cmp eax,r9d
    jne .Lbad
    test eax,eax
    je .Lsymbol
    cmp eax,1
    je .Ltarget
    cmp edi,[r15+10000]
    jne .Lbad
    jmp .Lmark
.Lsymbol:
    cmp edi,257
    jl .Lbad
    jmp .Lmark
.Ltarget:
    cmp edi,11
    jne .Lbad
    jmp .Lmark
.Ldecl:
.endif
    # One declaration name and at most one initializer name above it.
    sub eax,r12d
    cmp eax,1
    ja .Lbad
.else
    cmp eax,r12d
    jne .Lbad
.endif
    cmp edi,257
    jl .Lbad
.else
    cmp esi,6
    jae .Lelse
    cmp esi,1
    je .Lkind
    cmp esi,4
    je .Lkind
    cmp esi,2
    je .Lhole
    cmp esi,3
    je .Lhole
    test edi,edi
    jne .Lbad
    jmp .Lmark
.Lelse:
    cmp DWORD PTR [r15+56],550
    jne .Lbad
    cmp edi,14
    jne .Lbad
    jmp .Lmark
.Lhole:
    cmp edi,9
    jne .Lbad
    jmp .Lmark
.Lkind:
    cmp edi,550
    je .Lmark
    cmp edi,24389253
    jne .Lbad
.endif
.Lmark:
    imul esi,esi,24
    lea rsi,[r15+rsi+trace]
    mov [rsi],edx
    mov [rsi+4],edi
    mov eax,[r15+12]
    mov [rsi+8],eax
    mov eax,[r15+4]
    mov [rsi+12],eax
    mov eax,[r15]
    mov [rsi+16],eax
    mov eax,[r15+8]
    mov [rsi+20],eax
    inc DWORD PTR [r15+steps]
    mov DWORD PTR [r15+pending],0
    jmp .Lstore

.ifdef BIND
.ifdef VALUE
# local() resets cell 42, then records the matched one-based slot.
# Fence the candidate against both the active count and the live top.
.Lresolve:
    test edx,edx
    jz .Lstore
    cmp edx,[r15+160]
    ja .Lbad
    mov eax,[r15+28]
    cmp eax,r12d
    jbe .Lbad
    mov edi,[r15+rax*4+396]
    cmp edi,[r15+rdx*4+14796]
    jne .Lbad
    mov eax,[r15+refs]
    cmp eax,16
    jae .Lbad
    mov [r15+rax*4+slots],edx
    inc DWORD PTR [r15+refs]
    jmp .Lstore
.endif
# Exactly one publish per matching push/pop, then only reverse releases.
.Llife:
    cmp edx,16
    ja .Lbad
    cmp [r15+28],r12d
    jne .Lbad
    mov eax,[r15+160]
    mov esi,[r15+steps]
.ifdef VALUE
    mov edi,[r15+refs]
.ifdef PARAM
    add edi,[r15+10000]
.endif
    add edi,edi
    sub esi,edi
    jb .Lbad
.endif
    test esi,1
    jnz .Lbad
    lea edi,[rax+1]
    cmp edx,edi
    jne .Lrelease
    add edi,edi
    cmp esi,edi
    jne .Lbad
    jmp .Llog
.Lrelease:
    dec eax
    cmp eax,edx
    jne .Lbad
.Llog:
    mov eax,[r15+changes]
    cmp eax,32
    jae .Lbad
    mov [r15+rax*8+lifetime],edx
    mov edi,[r15+12]
    mov [r15+rax*8+lifetime+4],edi
    inc DWORD PTR [r15+changes]
    jmp .Lstore
.endif

.endif
# Fixed stdin/stdout test transport only. The probe cannot access the
# transport. Stack and snapshot are disjoint from the downward call stack.
_start:
    sub rsp,alloc
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,alloc/8
    rep stosq
    lea rbx,[r15+frame]
    xor r8d,r8d
.Linput:
    xor eax,eax
    xor edi,edi
    lea rsi,[rbx+r8]
    mov edx,8211
    sub edx,r8d
    syscall
    test rax,rax
    js .Lio
    jz .Lheader
    add r8d,eax
    cmp r8d,8210
    ja .Lbad
    jmp .Linput
.Lheader:
    cmp r8d,8210
    jne .Lbad
    movzx r12d,BYTE PTR [rbx]
    cmp r12d,128
    ja .Lbad
    mov [r15+28],r12d
    movzx r13d,BYTE PTR [rbx+1]
.ifdef ARGS
.ifdef ENTRY
    cmp r13d,capacity
.else
    cmp r13d,109
.endif
.else
    cmp r13d,capacity
.endif
    ja .Lbad
    cmp DWORD PTR [rbx+2],0x42534e52
    jne .Lbad
    cmp WORD PTR [rbx+6],257
    jne .Lbad
    cmp WORD PTR [rbx+12],0
    jne .Lbad
    movzx eax,WORD PTR [rbx+8]
    test eax,eax
    jz .Lsize
    cmp eax,3
    jne .Lbad
.Lsize:
    movzx edx,WORD PTR [rbx+10]
    movzx eax,BYTE PTR [rbx+14]
    dec eax
    cmp eax,3
    mov eax,8193
    adc eax,0
    cmp edx,eax
    ja .Lbad
    mov [r15+length],edx
    lea rdi,[rbx+rdx+14]
    mov ecx,8196
    sub ecx,edx
    xor eax,eax
    repe scasb
    jne .Lbad
    call .Lprobe
    test eax,eax
    jne .Lbad
    cmp r15,rsp
    jne .Lbad
    cmp r14d,512
    jne .Lbad
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    cmp [r15+28],r12d
    jne .Lbad
.ifdef ARGS
    cmp DWORD PTR [r15+160],0
    jne .Lbad
    cmp DWORD PTR [r15+320],0
    jne .Lbad
.ifdef TREE
    cmp DWORD PTR [r15+84],0
.else
.ifdef GRAPH
    cmp DWORD PTR [r15+steps],3
.else
    cmp DWORD PTR [r15+steps],2
.endif
 .endif
    jne .Lbad
.ifdef ENTRY
    cmp DWORD PTR [r15+trace+88],4
    jne .Lbad
    mov eax,[r15+trace+80]
    add eax,6
.ifdef TOP
    cmp eax,[r15+trace+96]
    jne .Lbad
    add eax,23
.endif
    cmp eax,[r15+produced]
    jne .Lbad
.endif
    mov eax,[r15+produced]
    cmp eax,[r15+writes]
    jne .Lbad
    add eax,origin
    cmp eax,[r15+12]
.else
.ifdef BIND
    cmp DWORD PTR [r15+160],0
    jne .Lbad
.ifdef PARAM
    cmp DWORD PTR [r15+320],0
    jne .Lbad
    mov edi,[r15+10000]
    test edi,edi
    je .Lbad
    cmp edi,4
    ja .Lbad
    add edi,edi
    mov eax,[r15+steps]
.ifdef CALLER
    sub eax,6
    jb .Lbad
    cmp eax,[r15+phase]
    jne .Lbad
.endif
    sub eax,edi
    jb .Lbad
    mov esi,[r15+refs]
    cmp esi,1
    je .Lonly
    cmp esi,2
    jne .Lbad
    cmp eax,6
    jne .Lbad
    cmp DWORD PTR [r15+changes],2
    jne .Lbad
    mov eax,16
    jmp .Lcount
.Lonly:
    cmp eax,2
    jne .Lbad
    cmp DWORD PTR [r15+changes],0
    jne .Lbad
    mov eax,11
.Lcount:
.ifdef CALLER
    mov edi,[r15+arguments]
    cmp edi,[r15+10000]
    jne .Lbad
    imul edi,edi,6
    lea eax,[rax+rdi+34]
.endif
.else
    mov eax,[r15+steps]
    test eax,eax
    jz .Lbad
.ifdef VALUE
    mov esi,[r15+refs]
    test esi,esi
    je .Lbad
    add esi,esi
    sub eax,esi
    jbe .Lbad
    test eax,1
    jnz .Lbad
    cmp esi,eax
    ja .Lbad
.endif
    cmp eax,[r15+changes]
    jne .Lbad
    shr eax,1
    imul eax,eax,7
.ifdef VALUE
    # Each named initializer shortens MOV by two. Last read adds three.
    add eax,10
    sub eax,esi
.else
    add eax,5
.endif
.endif
    cmp [r15+12],eax
    jne .Lbad
    cmp [r15+writes],eax
.else
    cmp DWORD PTR [r15+writes],18
.endif
.endif
    jne .Lbad
    mov eax,[r15+length]
    cmp [r15+cursor],eax
    jne .Lbad
    inc eax
    cmp [r15+attempts],eax
    jne .Lbad
    cmp [r15+8],eax
    jne .Lbad
.ifdef ARGS
    mov edx,capacity+observations
.else
.ifdef BIND
.ifdef VALUE
    mov edx,capacity+1536+256+64
.else
    mov edx,117+768+256
.endif
.else
    mov eax,6
    cmp DWORD PTR [r15+56],24389253
    je .Lfinish
    mov eax,8
.Lfinish:
    cmp [r15+steps],eax
    jne .Lbad
    imul edx,eax,24
    add edx,18
.endif
.endif
    lea rsi,[r15+record]
    mov edi,1
    mov eax,1
    syscall
    cmp rax,rdx
    jne .Lio
    xor edi,edi
    jmp .Lexit
.Lbad:
    mov edi,2
    jmp .Lexit
.Lio:
    mov edi,3
.Lexit:
    mov eax,60
    syscall
    ud2
