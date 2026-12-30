# Private SIG2 continuation. The only code input is the pinned build.
.intel_syntax noprefix
.text
.global _start
.ifndef LOOP
.set .Lkeyword,550
.endif
.ifdef LOOP
.set .LhasLoop,1
.endif
.ifdef WALK
.set .LhasLoop,1
.ifdef CLASSIFY
.set .Ldelta,144
.else
.set .Ldelta,80
.endif
.else
.set .Ldelta,0
.endif
.ifdef LIVE
.ifdef WALK
.ifdef CLASSIFY
.set cells,432
.else
.set cells,368
.endif
.else
.set cells,320
.endif
# Finished descriptors are three parallel arrays of 32-bit words.
.ifdef PREDICATE
.ifdef WALK
.ifdef CLASSIFY
.set .Lslots,6
.else
.set .Lslots,5
.endif
.set table,cells+4*(100+128)
.else
.set .Lslots,3
.set table,1232
.endif
.else
.set .Lslots,2
.set table,1248
.endif
.set .Loffsets,table+4*.Lslots
.set .Lsignatures,.Loffsets+4*.Lslots
.set .Lfinished,.Lsignatures+4*.Lslots
.set .Lentrybytes,.Lfinished+4
.if (cells+4*(100+128)>table) || (.Lentrybytes+4>1280+.Ldelta)
.error "declarations overlap expression stack or report"
.endif
.set report,1280+.Ldelta
.set image,2064+.Ldelta
.ifdef SCOPED
.ifdef BLOCK
.set size,3232+.Ldelta
.set phase,3204+.Ldelta
.set first,3208+.Ldelta
.set second,3212+.Ldelta
.set floor,3216+.Ldelta
.set level,3220+.Ldelta
.set patched,3224+.Ldelta
.ifdef PAIR
.set priorjoin,3228+.Ldelta
.ifdef SERIES
# Last word split into two unsigned 16-bit fields (PC <= 1024).
.set completed,3230+.Ldelta
.set branchcap,8
.ifdef DEEP
# One suspended outer branch between the output buffer and local names.
.set parent,image+1024
.set base,parent+16
.set savedCount,parent+20
.set savedJoin,parent+24
.if savedJoin+4 > 3136+.Ldelta
.error "branch state overlaps locals"
.endif
.endif
.endif
.endif
.else
.set size,3216+.Ldelta
.endif
.set locals,3136+.Ldelta
.set active,3200+.Ldelta
.else
.set size,3136+.Ldelta
.endif
.ifdef LOADS
.ifdef SCOPED
.ifdef BLOCK
.ifdef HEADER
.ifdef LOOP
.ifdef STATE
.ifdef CURSOR
.set endcode,22018
.else
.set endcode,21714
.endif
.else
.set endcode,18649
.endif
.set headpc,savedJoin+4
.if headpc+4 > locals
.error "loop head overlaps locals"
.endif
.set .Lkeyword,24389253
.else
.ifdef GUARD
.ifdef PREDICATE
.ifdef WALK
.ifdef CLASSIFY
.set endcode,22323
.else
.set endcode,22123
.endif
.set headpc,savedJoin+4
.set .LguardDone,headpc+4
.if (image-report!=784) || (image+1024>headpc) || (locals+64>active) || (completed+2>size) || (size%16!=0)
.error "invalid walk frame layout"
.endif
.if .LguardDone+4>locals
.error "loop head overlaps locals"
.endif
.else
.set endcode,22017
.endif
.else
.set endcode,22260
.endif
.else
.set endcode,18284
.endif
.endif
.else
.set endcode,17830
.endif
.else
.set endcode,16160
.endif
.else
.set endcode,13632
.endif
.else
.set endcode,13228
.endif
.ifdef WALK
.ifdef CLASSIFY
.set .Lbytes,411
.else
.set .Lbytes,349
.endif
.else
.set .Lbytes,256
.endif
.set frame,8+.Lbytes
.set length,4
.set source,8
.set capacity,.Lbytes
.if frame+1>cells
.error "input excess byte overlaps cells"
.endif
.set origin,0
.set startreport,table
.else
.set cells,192
.set report,1120
.set image,1904
.set size,2944
.set endcode,7078
.set frame,164
.set length,32
.set source,36
.set capacity,128
.set origin,32
.set startreport,report
.endif
.Lprobe:
.incbin "direct.bin"
.org endcode+0,0x90
    jmp .Lread
.org endcode+8,0x90
    jmp .Linvalid
.org endcode+16,0x90
    jmp .Lget
.org endcode+24,0x90
    jmp .Lput
.org endcode+32,0x90
    cmp ecx,2
    jne .Linvalid
    jmp .Lreject

.macro caller
    lea rax,[rip+.Lprobe+5]
    mov r8,[rsp]
    sub r8,rax
    cmp r8,endcode
    jae .Linvalid
    mov r10d,[r15+cells+28]
.ifdef LOADS
.ifdef SCOPED
.ifdef BLOCK
.ifdef HEADER
.ifdef LOOP
.ifdef STATE
.ifdef CURSOR
    # The read arm emits four opcode bytes and restores the Int type.
    # Only those five put sites are new. Keep older service keys intact.
    cmp r8d,10060
    jbe 5f
    cmp r8d,10364
    ja 6f
    add r8d,80000
    jmp 9f
6:  sub r8d,304
5:
.endif
    # New intrinsic helpers, then the original expr prologue, inserted
    # Int dispatch, ordinary call arm and the old declaration suffix.
    cmp r8d,6587
    jb 5f
    cmp r8d,8827
    jb 6f
    cmp r8d,8998
    ja 7f
    sub r8d,2240
    jmp 5f
7:  cmp r8d,10060
    jbe 6f
    cmp r8d,11476
    ja 7f
    sub r8d,3194
    jmp 5f
7:  sub r8d,3065
    jmp 5f
6:  add r8d,70000
    jmp 9f
5:
.endif
    # Map the unchanged body prefix and leave sequence to their BLOCK
    # sites. Isolate tick and the loop-specific stack accesses.
    cmp r8d,10895
    jb 5f
    cmp r8d,12826
    jae 6f
    cmp r8d,11443
    jb 7f
    cmp r8d,11936
    ja 8f
    sub r8d,512
    jmp 9f
8:  cmp r8d,12425
    jb 7f
    cmp r8d,12462
    ja 7f
    sub r8d,639
    jmp 9f
7:  add r8d,50000
    jmp 9f
6:  sub r8d,365
5:
.endif
.ifdef GUARD
.ifdef PREDICATE
.ifdef WALK
.ifdef CLASSIFY
    # The band arm adds two emit sites. Adjust the suffix for its
    # 144 bytes and the additional 56 bytes of expression dispatch.
    cmp r8d,8772
    jbe 5f
    cmp r8d,9816
    ja 6f
    sub r8d,144
    jmp 5f
6:  sub r8d,200
5:
.endif
    # Normalize unchanged regions to predicate positions. Extra lt,
    # tick and while services have separate keys. The linked image
    # verifier checks the exact service schedule before execution.
    cmp r8d,8306
    jb 5f
    cmp r8d,8726
    jae 6f
    add r8d,130000
    jmp 9f
6:  cmp r8d,9672
    ja 6f
    sub r8d,420
    jmp 5f
6:  cmp r8d,12863
    ja 6f
    sub r8d,476
    jmp 5f
6:  cmp r8d,13946
    ja 6f
    add r8d,856
    jmp 5f
6:  cmp r8d,14475
    ja 6f
    add r8d,46880
    jmp 9f
6:  cmp r8d,14576
    ja 6f
    add r8d,344
    jmp 5f
6:  cmp r8d,15112
    ja 6f
    add r8d,288
    jmp 5f
6:  cmp r8d,15226
    jbe 7f
    cmp r8d,15638
    ja 6f
    add r8d,161
    jmp 5f
6:  cmp r8d,15834
    ja 6f
7:  add r8d,46824
    jmp 9f
6:  sub r8d,106
5:
.endif
    # Main resolves the completed descriptor instead of appending
    # a top-level expression. Only five services follow lookup.
    cmp r8d,21741
    jbe 5f
    add r8d,100000
    jmp 9f
5:
.endif
    # Guard-only intrinsic sites have private keys. Translate the
    # ordinary call arm and stmt/body suffix back to HEADER offsets.
    cmp r8d,6587
    jb 5f
    cmp r8d,11017
    jae 6f
    add r8d,90000
    jmp 9f
6:  cmp r8d,12387
    ja 7f
    sub r8d,4105
    jmp 5f
7:  sub r8d,3976
5:
.endif
    # main() now includes the pinned limit arm. Give the new service
    # sites disjoint keys and translate only the unchanged suffix.
    cmp r8d,16821
    jb 5f
    cmp r8d,17275
    jae 6f
    jmp 9f
6:  sub r8d,454
5:
.endif
    cmp r8d,10500
    jb 5f
    cmp r8d,12461
    jae 6f
    jmp 9f
6:  sub r8d,1670
5:
.endif
    # Normalize the unchanged LOADS regions around local/value/leave,
    # stmt/body, the call to body and the call to leave.
    cmp r8d,5689
    jb 5f
    cmp r8d,6587
    jb 6f
    cmp r8d,9423
    jae 1f
    sub r8d,898
    jmp 5f
1:  cmp r8d,10791
    jb 6f
    cmp r8d,14807
    jae 1f
    sub r8d,2484
    jmp 5f
1:  cmp r8d,15156
    jae 1f
    sub r8d,2506
    jmp 5f
1:  sub r8d,2528
    jmp 5f
6:  add r8d,30000
    jmp 9f
5:
.endif
    # Translate only the pinned shifted regions to their LIVE sites.
    # slot moved before expr. param sites occupy a disjoint key range.
    cmp r8d,4950
    jb 9f
    cmp r8d,5260
    ja 1f
    add r8d,2498
    jmp 9f
1:  cmp r8d,5637
    ja 1f
    add r8d,20000
    jmp 9f
1:  cmp r8d,7384
    ja 1f
    sub r8d,739
    jmp 9f
1:  sub r8d,404
9:
.endif
.endm
.macro checkKeyword pos
.ifdef WALK
    cmp DWORD PTR [r15+headpc],0
    je .Lif\@
    cmp DWORD PTR [r15+cells+\pos],24389253
    jmp .Lchecked\@
.Lif\@:
.endif
    cmp DWORD PTR [r15+cells+\pos],.Lkeyword
.ifdef WALK
.Lchecked\@:
.endif
.endm
.macro fixed cell,sites:vararg
    .irp pos,\sites
    cmp r8d,\pos
    jne 9f
    cmp ecx,\cell
    jne .Linvalid
    jmp 8f
9:
    .endr
.endm
.Lread:
    caller
    cmp r8d,65
    jne .Linvalid
    mov eax,-1
    cmp r12d,[r15+length]
    jae 1f
    movzx eax,BYTE PTR [r15+r12+source]
    inc r12d
1:  ret

.Lget:
    caller
.ifdef PREDICATE
    fixed 19,121806,121856
    fixed 13,121840
.endif
    fixed 0,34
    fixed 1,50
    fixed 2,99,155
    fixed 3,2152
    fixed 4,2213
    fixed 5,2311,2388,2478,2568
    fixed 6,2343,2420,2510,2600,3351,3418,3575,3754
    fixed 7,2769
    fixed 8,2904
    fixed 9,3173,3464,3714
    fixed 10,3941,3997,4085,4151,4295
    fixed 11,3957,4256
.ifdef LIVE
.ifdef LOADS
.ifdef SCOPED
.ifdef BLOCK
.ifdef HEADER
    fixed 18,16875
.ifdef GUARD
    fixed 18,97182,97308
    fixed 60,98628,98684,98779
    fixed 6,98950,98983,100472
.endif
.ifdef .LhasLoop
.ifdef STATE
    fixed 18,77182,77308
    fixed 60,78374,78430,78525
    fixed 6,78696,78729
.endif
    fixed 18,61995
    fixed 14,62499
    cmp r8d,62050
    jne 1f
    cmp ecx,101
    jne .Linvalid
    cmp r10d,3
    jne .Linvalid
    checkKeyword 404
    jne .Linvalid
    jmp 8f
1:  cmp r8d,62584
    jne 1f
    cmp ecx,100
    jne .Linvalid
    cmp r10d,3
    jne .Linvalid
    mov eax,[r15+headpc]
    cmp eax,[r15+cells+400]
    jne .Linvalid
    jmp 8f
1:
.endif
.endif
    fixed 40,10931
    fixed 15,12019
    cmp r8d,11786
    jne 1f
.ifdef DEEP
    mov eax,[r15+base]
    cmp eax,3
    ja .Linvalid
    lea edi,[rax+101]
    cmp ecx,edi
    jne .Linvalid
    add eax,3
    cmp r10d,eax
    jne .Linvalid
    checkKeyword rcx*4
.else
    cmp ecx,101
    jne .Linvalid
    cmp r10d,3
    jne .Linvalid
    cmp DWORD PTR [r15+cells+404],550
.endif
    jne .Linvalid
    jmp 8f
1:
.endif
    fixed 40,35710,36325,36411,36461,39490,40064,40360,40455,40610
    fixed 41,35738,35767,35856,35919
    fixed 42,35974,36154
    fixed 80,36477,40080
    fixed 17,39423
    cmp r8d,35793
    jne 1f
    mov edi,[r15+cells+164]
    cmp edi,[r15+cells+160]
    ja .Linvalid
    dec edi
    cmp edi,15
    ja .Linvalid
    lea eax,[rdi+3700]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+locals+rdi*4]
    ret
1:  cmp r8d,36309
    jne 1f
.ifdef BLOCK
    cmp DWORD PTR [r15+active],1
    jne .Linvalid
    cmp r10d,[r15+level]
    jne .Linvalid
    lea eax,[r10+3800]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+floor]
    cmp eax,[r15+cells+160]
    ja .Linvalid
.else
    cmp ecx,3800
    jne .Linvalid
    test r10d,r10d
    jne .Linvalid
    cmp DWORD PTR [r15+active],1
    jne .Linvalid
    xor eax,eax
.endif
    ret
1:
.endif
    fixed 80,25345
    fixed 82,25361,25591
    fixed 60,25431
    cmp r8d,25403
    jne 1f
    # Only an active, unfinished Int declaration owns these slots.
    mov edi,[r15+.Lfinished]
    cmp edi,.Lslots-1
    ja .Linvalid
    lea eax,[rdi+1]
    cmp eax,[r15+cells+44]
    jne .Linvalid
    mov eax,[r15+cells+320]
    cmp eax,[r15+.Lsignatures+rdi*4]
    jne .Linvalid
    mov edi,[r15+cells+328]
    test edi,edi
    jz .Linvalid
    sub eax,edi
    cmp eax,3
    ja .Linvalid
    lea edi,[rax+66]
    cmp ecx,edi
    jne .Linvalid
    cmp DWORD PTR [r15+cells+rcx*4],0
    jne .Linvalid
    test r10d,r10d
    jz .Linvalid
    mov edi,[r15+cells+336+rax*4]
    cmp edi,[r15+cells+396+r10*4]
    jne .Linvalid
    jmp 8f
1:
.endif
    fixed 12,4039,9118
    fixed 11,9375,10890,11037,11110,11183,11969,12543,12637
    fixed 17,10154,12509
    fixed 19,12843,12900
    fixed 60,7774,7830,11947
    fixed 63,8777,8850
    fixed 70,8811,9407
    fixed 71,13032
    fixed 72,11897
    fixed 80,7503,7632,7903,8378,8451,8745,9446,9491,9618
    fixed 81,7487,7543,7648,7703
    fixed 82,7758
    cmp r8d,7569
    jne 1f
    mov edi,[r15+cells+324]
    cmp edi,3
    ja .Linvalid
    cmp edi,[r15+cells+320]
    jae .Linvalid
    add edi,84
    cmp ecx,edi
    jne .Linvalid
    jmp 8f
1:  cmp r8d,11995
    jne 1f
    mov edi,[r15+cells+44]
    dec edi
    cmp edi,.Lslots-1
    ja .Linvalid
    lea eax,[rdi+1400]
    cmp ecx,eax
    jne .Linvalid
    mov eax,[r15+.Loffsets+rdi*4]
    ret
1:
.else
    fixed 12,4039,6922
.endif
    fixed 13,4350,5439
    fixed 65,4211,5392
    fixed 83,5495
    fixed 60,5819
    cmp r8d,5835
    je .Lobserve
    cmp r8d,3035
    jne 1f
    cmp r10d,r13d
    jbe .Linvalid
    lea eax,[r10+99]
    cmp ecx,eax
    jne .Linvalid
    jmp 8f
1:  cmp r8d,5716
    jne 2f
    lea eax,[r13+3]
    cmp r10d,eax
    jb .Linvalid
    lea eax,[r10+97]
    cmp ecx,eax
    jne .Linvalid
8:  mov eax,[r15+cells+rcx*4]
    ret
2:  mov edi,[r15+cells+40]
.ifdef LIVE
    cmp edi,.Lslots-1
.else
    cmp edi,1
.endif
    ja .Linvalid
.ifdef LIVE
    cmp edi,[r15+cells+44]
    jae .Linvalid
    cmp r8d,4023
    jne 3f
    lea eax,[rdi+300]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+table+rdi*4]
    ret
3:  mov eax,[r15+table+rdi*4]
    cmp eax,[r15+cells+48]
    jne .Linvalid
    # Names are visible for duplicate checks. Only finished bodies
    # may provide a callable descriptor.
    cmp edi,[r15+.Lfinished]
    jae .Lreject
    cmp r8d,4111
    jne 4f
    lea eax,[rdi+1400]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+.Loffsets+rdi*4]
    ret
4:  cmp r8d,4177
    jne .Linvalid
    lea eax,[rdi+2500]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+.Lsignatures+rdi*4]
    ret
.else
    cmp r8d,4023
    jne 3f
    lea eax,[rdi+300]
    cmp eax,ecx
    jne .Linvalid
    lea eax,[rdi+262]
    ret
3:  lea eax,[rdi+262]
    cmp eax,[r15+cells+48]
    jne .Linvalid
    cmp r8d,4111
    jne 4f
    lea eax,[rdi+1400]
    cmp eax,ecx
    jne .Linvalid
    movzx eax,BYTE PTR [r15+rdi+28]
    shl eax,24
    imul edi,edi,11
    lea eax,[rax+rdi+11]
    ret
4:  cmp r8d,4177
    jne .Linvalid
    lea eax,[rdi+2500]
    cmp eax,ecx
    jne .Linvalid
    mov eax,[r15+rdi*4+16]
    ret
.endif

# At the comparison, prove all three entries are live. Recompute the
# shifted prefix and capture only complete comparisons for later replay.
.Lobserve:
    cmp ecx,64
    jne .Linvalid
    lea eax,[r13+3]
    cmp r10d,eax
    jb .Linvalid
    mov ecx,[r15+cells+396+r10*4]
    dec ecx
    cmp ecx,3
    ja .Linvalid
    imul ecx,ecx,6
    mov eax,[r15+cells+388+r10*4]
    shr eax,cl
    cmp eax,[r15+cells+256]
    jne .Linvalid
    mov edi,[r15+report+12]
    cmp edi,48
    jae .Lreject
    inc DWORD PTR [r15+report+12]
    shl edi,4
    lea rdi,[r15+report+16+rdi]
    mov [rdi],r10b
    mov ecx,[r15+cells+396+r10*4]
    mov [rdi+1],cl
    mov ecx,[r15+cells+240]
    mov [rdi+2],cl
    mov ecx,[r15+cells+4]
    mov [rdi+3],cl
    mov ecx,[r15+cells+388+r10*4]
    mov [rdi+4],ecx
    mov ecx,[r15+cells+392+r10*4]
    mov [rdi+8],ecx
    mov ecx,[r15+cells+12]
    mov [rdi+12],ecx
    ret

.Lput:
    caller
.ifdef PREDICATE
.ifdef WALK
    fixed 4,138306,138352,138398,138444,138490,138536,138582,138628
.endif
    fixed 5,121819
    fixed 6,121907
.endif
.ifdef GUARD
    fixed 4,96587,96633,96679,96725,96771,96817,96863,96909,96955
    fixed 4,97001,97047,97099,97145,97214,97260,97340,97386,97437
    fixed 4,97483,97535,97581,97627,97720,97766,97886,97932,97978
    fixed 4,98024,98070,98116,98162,98208,98306,98352,98420,98466
    fixed 4,98512,98558,99762,100182,100228,100296,100342,100388,100548
    fixed 4,100599,100765,100811,100857,100903
.ifdef PREDICATE
    cmp r8d,98828
    jne 1f
    cmp DWORD PTR [r15+cells+240],63
    jne .Linvalid
    cmp edx,1
    jne .Linvalid
1:
.endif
    fixed 71,98828
    fixed 60,99081,99874,100001,100667,100971
    fixed 8,99252
.endif
.ifdef LIVE
.ifdef LOADS
.ifdef SCOPED
.ifdef BLOCK
.ifdef HEADER
    fixed 4,17139,17185
    cmp r8d,16860
    jne 1f
    cmp ecx,18
    jne .Linvalid
    cmp DWORD PTR [r15+report+8],0
    jne .Linvalid
    xor eax,eax
    cmp DWORD PTR [r15+cells+4],12891700
    sete al
    cmp edx,eax
    jne .Linvalid
    jmp 8f
1:  cmp r8d,12425
    jne 1f
    # Entry reservation follows the optional budget and mandatory depth.
    cmp ecx,19
    jne .Linvalid
    cmp edx,[r15+report+8]
    jne .Linvalid
.ifdef GUARD
    # The guard has no loop-head service. Enforce the same mandatory
    # budget prefix and ceiling at entry reservation.
    cmp DWORD PTR [r15+cells+72],1
    jne .Lreject
    cmp DWORD PTR [r15+image+2],256
    ja .Lreject
.endif
    xor eax,eax
    cmp DWORD PTR [r15+cells+72],0
    je 2f
    cmp WORD PTR [r15+image],0xbd41
    jne .Linvalid
    cmp DWORD PTR [r15+image+2],0
    jl .Linvalid
    mov eax,6
2:  cmp WORD PTR [r15+image+rax],0xbe41
    jne .Linvalid
    cmp DWORD PTR [r15+image+rax+2],512
    jne .Linvalid
    cmp BYTE PTR [r15+image+rax+6],233
    jne .Linvalid
    add eax,7
    cmp edx,eax
    jne .Linvalid
    jmp 8f
1:
.endif
.ifdef .LhasLoop
.ifdef STATE
.ifdef CURSOR
    fixed 4,90158,90204,90250,90296
    fixed 60,90364
.endif
    fixed 4,76587,76633,76679,76725,76771,76817,76863,76909,76955,77001,77047
    fixed 4,77099,77145,77214,77260,77340,77386,77437,77483
    fixed 4,77535,77581,77627,77720,77766,77886,77932,78052,78098,78166,78212,78258,78304
    fixed 4,79508,79740,79786,79854,79900,79946,79992
    fixed 60,79620,80060
    # No Bool expressions in this slice. The optional numarg marker
    # may never be set.
    cmp r8d,78574
    je .Linvalid
.endif
    fixed 4,60895,60941,60987,61033,61079,61125,61217,61263,61309,61355
    fixed 6,61171
    cmp r8d,62658
    jne 1f
    # After leave and E9, imm() must append head - (pc + 4).
    cmp ecx,6
    jne .Linvalid
    cmp r10d,3
    jne .Linvalid
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    mov eax,[r15+floor]
    cmp eax,[r15+cells+160]
    jne .Linvalid
    mov eax,[r15+report+8]
    cmp eax,1020
    ja .Lreject
    cmp eax,[r15+first]
    jbe .Linvalid
    cmp BYTE PTR [r15+image+rax-1],233
    jne .Linvalid
    mov edi,[r15+headpc]
    cmp edi,[r15+first]
    jae .Linvalid
    mov [r15+second],eax
    add eax,4
    sub edi,eax
    cmp edi,edx
    jne .Linvalid
    jmp 8f
1:
.endif
    fixed 8,11174,12032
    fixed 4,11286,11332,11378,11424,11823
    fixed 14,11799
    fixed 6,10660,11910
    # save() may start one if per function, then hole() saves the JE field.
    cmp r8d,10591
    jne 2f
    cmp ecx,8
    jne .Linvalid
.ifdef DEEP
    cmp edx,[r15+report+8]
    jne .Linvalid
    cmp DWORD PTR [r15+phase],1
    je 1f
.ifdef .LhasLoop
    # One explicit, input-independent ceiling, one loop per image.
    cmp DWORD PTR [r15+cells+72],1
    jne .Lreject
    cmp DWORD PTR [r15+image+2],256
    ja .Lreject
    cmp DWORD PTR [r15+headpc],0
    jne .Lreject
    test r10d,r10d
    jne .Linvalid
    cmp edx,17
    jb .Linvalid
.ifdef WALK
    # Require bump's guard in the third declaration and main's
    # loop in the fifth. Both start at an empty scope floor.
    cmp DWORD PTR [r15+phase],0
    jne .Lreject
    cmp DWORD PTR [r15+cells+4],550
    jne 6f
    cmp DWORD PTR [r15+.Lfinished],2
    jne .Lreject
    jmp 7f
6:  cmp DWORD PTR [r15+cells+4],24389253
    jne .Lreject
    cmp DWORD PTR [r15+.Lfinished],.Lslots-1
    jne .Lreject
    cmp DWORD PTR [r15+.LguardDone],1
    jne .Lreject
.endif
    mov [r15+headpc],edx
7:
.endif
    test r10d,r10d
    jz .Louter
    # save() inside an arm. Reserve one completion for the parent.
    cmp DWORD PTR [r15+base],0
    jne .Lreject
    cmp WORD PTR [r15+completed],branchcap-1
    jae .Lreject
    cmp DWORD PTR [r15+patched],0
    jne .Linvalid
    cmp r10d,[r15+level]
    jne .Linvalid
    cmp r10d,3
    je .Lthen
    cmp r10d,1
    jne .Linvalid
    cmp DWORD PTR [r15+phase],3
    jne .Linvalid
    mov eax,[r15+second]
    jmp .Lsuspend
.Lthen:
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    mov eax,[r15+first]
.Lsuspend:
    cmp eax,[r15+cells+396+r10*4]
    jne .Linvalid
    add eax,4
    cmp eax,edx
    ja .Linvalid
    mov eax,[r15+cells+160]
    cmp eax,[r15+floor]
    jb .Linvalid
    cmp eax,16
    ja .Linvalid
    mov [r15+savedCount],eax
    movzx eax,WORD PTR [r15+priorjoin]
    mov [r15+savedJoin],eax
    mov rax,[r15+phase]
    mov [r15+parent],rax
    mov rax,[r15+second]
    mov [r15+parent+8],rax
    mov [r15+base],r10d
    mov QWORD PTR [r15+first],0
    mov [r15+priorjoin],dx
    jmp .Lbegin
.Louter:
.else
    cmp edx,[r15+report+8]
    jne .Linvalid
    test r10d,r10d
    jne 1f
.endif
.ifdef PAIR
    # A second statement can start only after both fields were patched.
    # Keep the old join as a lower bound until this function finishes.
    cmp DWORD PTR [r15+phase],4
    jne .Linitial
.ifdef SERIES
    cmp WORD PTR [r15+completed],branchcap
    jae .Lreject
.else
    cmp DWORD PTR [r15+priorjoin],0
    jne .Lreject
.endif
    mov eax,[r15+level]
    or eax,[r15+floor]
    or eax,[r15+patched]
    jne .Linvalid
    mov eax,[r15+second]
    cmp eax,16
    jb .Linvalid
    cmp eax,1020
    ja .Linvalid
    mov edi,[r15+image+rax]
    cmp edi,1024
    ja .Linvalid
    lea eax,[rax+rdi+4]
    cmp eax,edx
    ja .Linvalid
.ifdef SERIES
    # Only a completed JMP may advance the watermark, exactly to its target.
    movzx edi,WORD PTR [r15+priorjoin]
    cmp eax,edi
    jne .Linvalid
.else
    mov [r15+priorjoin],eax
.endif
    mov QWORD PTR [r15+first],0
    jmp .Lbegin
.Linitial:
.endif
    cmp DWORD PTR [r15+phase],0
    jne .Lreject
.Lbegin:
    mov DWORD PTR [r15+phase],1
    jmp 8f
.ifdef DEEP
1:  mov eax,[r15+base]
    add eax,2
    cmp eax,r10d
    jne .Linvalid
    checkKeyword 396+r10*4
.else
1:  cmp r10d,2
    jne .Lreject
    cmp DWORD PTR [r15+phase],1
    jne .Linvalid
    cmp DWORD PTR [r15+cells+404],550
.endif
    jne .Linvalid
    cmp edx,15
    jb .Linvalid
.ifdef PAIR
.ifdef SERIES
    movzx eax,WORD PTR [r15+priorjoin]
    cmp edx,eax
.else
    cmp edx,[r15+priorjoin]
.endif
    jbe .Linvalid
    cmp DWORD PTR [r15+first],0
    jne .Linvalid
.endif
    cmp DWORD PTR [r15+image+rdx-4],0x840fc085
    jne .Linvalid
    mov [r15+first],edx
    mov DWORD PTR [r15+phase],2
    jmp 8f
2:  cmp r8d,11886
    jne 2f
    cmp ecx,15
    jne .Linvalid
    cmp edx,[r15+report+8]
    jne .Linvalid
    cmp edx,16
    jb .Linvalid
.ifdef PAIR
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    mov eax,[r15+first]
    add eax,4
    cmp edx,eax
    jbe .Linvalid
    cmp DWORD PTR [r15+second],0
    jne .Linvalid
.endif
    cmp BYTE PTR [r15+image+rdx-1],233
    jne .Linvalid
    mov [r15+second],edx
    jmp 8f
2:  cmp r8d,10724
    jne 2f
.ifdef .LhasLoop
.ifdef WALK
    cmp DWORD PTR [r15+headpc],0
    je .Lforward
.endif
    # fix() still owns all three entries. Verify the signed
    # rel32 before the exit field is consumed and patched.
    cmp r10d,3
    jne .Linvalid
    mov eax,[r15+second]
    cmp eax,1020
    ja .Linvalid
    lea edi,[rax+4]
    cmp edi,[r15+report+8]
    jne .Linvalid
    mov eax,[r15+image+rax]
    test eax,eax
    jns .Linvalid
    add eax,edi
    cmp eax,[r15+headpc]
    jne .Linvalid
    cmp eax,[r15+cells+400]
    jne .Linvalid
    checkKeyword 404
    jne .Linvalid
.endif
.Lforward:
    # fix() consumes exactly the outstanding forward field after leave.
    cmp ecx,5
    jne .Linvalid
    cmp r10d,[r15+level]
    jne .Linvalid
    mov edi,[r15+floor]
    cmp edi,[r15+cells+160]
    jne .Linvalid
    mov edi,[r15+phase]
    sub edi,2
    cmp edi,1
    ja .Linvalid
    cmp edx,[r15+first+rdi*4]
    jne .Linvalid
    cmp edx,15
    jb .Linvalid
    cmp edx,1020
    ja .Linvalid
    cmp DWORD PTR [r15+image+rdx],0
    jne .Linvalid
    lea eax,[rdx+4]
    cmp eax,[r15+report+8]
    ja .Linvalid
    jmp 8f
2:  cmp r8d,10826
    jne 2f
    cmp ecx,6
    jne .Linvalid
    mov eax,[r15+report+8]
    sub eax,[r15+cells+20]
    sub eax,4
    cmp eax,edx
    jne .Linvalid
    jmp 8f
2:  cmp r8d,10944
    jne 3f
    test r10d,r10d
    jne 1f
    mov r8d,40623
    jmp 3f
1:  lea eax,[r10+3800]
    cmp ecx,eax
    jne .Linvalid
    cmp edx,[r15+cells+160]
    jne .Linvalid
    cmp DWORD PTR [r15+active],1
    jne .Linvalid
.ifdef DEEP
    mov eax,r10d
    sub eax,[r15+base]
    cmp eax,3
    jne 2f
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    jmp 1f
2:  cmp eax,1
.else
    cmp r10d,3
    jne 2f
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    jmp 1f
2:  cmp r10d,1
.endif
    jne .Linvalid
    cmp DWORD PTR [r15+phase],3
    jne .Linvalid
1:  mov [r15+level],r10d
    mov [r15+floor],edx
    xor eax,eax
    ret
3:
.endif
    fixed 41,35723,35893,35954
    fixed 42,35689,35869
    fixed 60,36029
    fixed 4,36053,36099,36368,36530,40133,40179,40225,40271,40317
    fixed 8,39583
    mov edi,[r15+cells+160]
    cmp r8d,40623
    jne 1f
    # A single declaration scope always enters at an empty floor.
    cmp ecx,3800
    jne .Linvalid
    or edi,r10d
    or edi,edx
    or edi,[r15+active]
    jne .Linvalid
    mov DWORD PTR [r15+active],1
    xor eax,eax
    ret
1:  cmp r8d,9791
    jne 1f
    test edi,edi
    jne .Linvalid
    cmp DWORD PTR [r15+active],1
    jne .Linvalid
.ifdef BLOCK
    cmp DWORD PTR [r15+level],0
    jne .Linvalid
.ifdef DEEP
    cmp DWORD PTR [r15+base],0
    jne .Linvalid
.endif
    test DWORD PTR [r15+phase],3
    jne .Linvalid
.ifdef WALK
    cmp DWORD PTR [r15+.Lfinished],2
    jne .LnotBump
    cmp DWORD PTR [r15+phase],4
    jne .Lreject
    cmp WORD PTR [r15+completed],1
    jne .Linvalid
    mov DWORD PTR [r15+.LguardDone],1
.LnotBump:
.endif
    mov DWORD PTR [r15+phase],0
.ifdef PAIR
    mov QWORD PTR [r15+first],0
    mov DWORD PTR [r15+priorjoin],0
.endif
.endif
    mov DWORD PTR [r15+active],0
    jmp 6f
1:  cmp r8d,40412
    jne 1f
    cmp DWORD PTR [r15+active],1
    jne .Linvalid
.ifdef BLOCK
    mov eax,[r15+level]
    inc eax
    cmp r10d,eax
    jne .Linvalid
    cmp edi,15
.else
    cmp r10d,1
    jne .Linvalid
    cmp edi,15
.endif
    ja .Linvalid
    lea eax,[rdi+3700]
    cmp ecx,eax
    jne .Linvalid
.ifdef BLOCK
    cmp edx,[r15+cells+396+r10*4]
.else
    cmp edx,[r15+cells+400]
.endif
    jne .Linvalid
    cmp DWORD PTR [r15+locals+rdi*4],0
    jne .Linvalid
    mov [r15+locals+rdi*4],edx
    xor eax,eax
    ret
1:  cmp r8d,40490
    jne 1f
    cmp ecx,40
    jne .Linvalid
    cmp edi,15
    ja .Linvalid
    cmp DWORD PTR [r15+locals+rdi*4],257
    jb .Linvalid
    inc edi
    cmp edi,edx
    jne .Linvalid
    jmp 8f
1:  cmp r8d,36446
    jne 1f
    cmp ecx,40
    jne .Linvalid
    dec edi
    cmp edi,15
    ja .Linvalid
    cmp edi,edx
    jne .Linvalid
.ifdef BLOCK
    cmp edi,[r15+floor]
    jb .Linvalid
.endif
    mov DWORD PTR [r15+locals+rdi*4],0
    jmp 8f
1:  cmp r8d,36200
    jne 6f
    # Independently check the live token and signed disp8 encoding.
    cmp ecx,4
    jne .Linvalid
    test r10d,r10d
    jz .Linvalid
    mov eax,[r15+cells+168]
    cmp eax,edi
    ja .Linvalid
    dec eax
    cmp eax,15
    ja .Linvalid
    mov edi,[r15+locals+rax*4]
    cmp edi,[r15+cells+396+r10*4]
    jne .Linvalid
    shl eax,3
    add eax,edx
    cmp eax,248
    jne .Linvalid
    jmp 8f
6:
.endif
    fixed 60,25416
    fixed 4,25490,25536
    cmp r8d,25637
    jne 1f
    cmp ecx,4
    jne .Linvalid
    mov edi,[r15+cells+328]
    dec edi
    cmp edi,3
    ja .Linvalid
    lea eax,[rdi*8+16]
    cmp eax,edx
    jne .Linvalid
    jmp 8f
1:
.endif
    fixed 4,9194,9240,9286,9332,9523,9569,9648,9694,9745,12224,12270,12362,13091
    fixed 5,12856
    fixed 6,12316,12449,12951
    fixed 8,8070,10493
    fixed 12,10395,12696
    fixed 17,9991
    fixed 19,12425
    fixed 63,8675
    fixed 70,8879,8909
    fixed 72,10354
    fixed 80,8486,8933
    fixed 81,7448,7738
    fixed 82,7472,7677
    mov edi,[r15+cells+320]
    cmp r8d,8430
    jne 1f
    cmp edi,3
    ja .Linvalid
    add edi,84
    cmp ecx,edi
    jne .Linvalid
    jmp 8f
1:  cmp r8d,8790
    jne 1f
    dec edi
    cmp edi,3
    ja .Linvalid
    add edi,66
    cmp ecx,edi
    jne .Linvalid
    test edx,edx
    jne .Linvalid
    jmp 8f
1:  mov edi,[r15+.Lfinished]
    cmp r8d,11218
    jne 1f
    cmp ecx,11
    jne .Linvalid
    inc edi
    cmp edi,.Lslots
    ja .Linvalid
    cmp edx,edi
    jne .Linvalid
    jmp 8f
1:  cmp r8d,9791
    jne 1f
    cmp ecx,80
    jne .Linvalid
    test edx,edx
    jne .Linvalid
    inc edi
    cmp edi,[r15+cells+44]
    jne .Linvalid
    mov [r15+.Lfinished],edi
    jmp 8f
1:  cmp r8d,11089
    jne 1f
    cmp edi,.Lslots-1
    ja .Linvalid
    lea eax,[rdi+300]
    cmp ecx,eax
    jne .Linvalid
    cmp edx,[r15+cells+4]
    jne .Linvalid
    mov [r15+table+rdi*4],edx
    xor eax,eax
    ret
1:  cmp r8d,11162
    jne 1f
    cmp edi,.Lslots-1
    ja .Linvalid
    lea eax,[rdi+1400]
    cmp ecx,eax
    jne .Linvalid
    cmp edx,[r15+report+8]
    jne .Linvalid
    mov [r15+.Loffsets+rdi*4],edx
    xor eax,eax
    ret
1:  cmp r8d,9475
    jne 1f
    cmp edi,.Lslots-1
    ja .Linvalid
    lea eax,[rdi+2500]
    cmp ecx,eax
    jne .Linvalid
    cmp edx,4
    ja .Linvalid
    cmp edx,[r15+cells+320]
    jne .Linvalid
    mov [r15+.Lsignatures+rdi*4],edx
    xor eax,eax
    ret
1:
.endif
    fixed 0,78
    fixed 1,935,1139,1229,1341,1422,1582,1697,1839,1915,2109
    fixed 2,134
    fixed 3,2289,2753
    fixed 4,3835,4422,4468,4514,4560,4606,4652,4744,4790,4836,4882,5916,6318,6553,6599,6645
    fixed 5,2668
    fixed 6,3306,3672,3783,4698,6453
    fixed 8,5121,5452,5508
    fixed 9,3158
    fixed 10,3926,4269,4330
    fixed 12,5275
    fixed 13,4124,4375
    fixed 60,4950,6529
    fixed 64,5804
    fixed 65,4190
    fixed 83,4235
    cmp r8d,2917
    jne 1f
    cmp r10d,128
    jae .Linvalid
    lea eax,[r10+100]
    cmp ecx,eax
    jne .Linvalid
    cmp edx,[r15+cells+32]
    jne .Linvalid
    jmp 8f
1:  cmp r8d,5418
    je 2f
    cmp r8d,6040
    jne 3f
2:  cmp r10d,r13d
    jbe .Linvalid
    lea eax,[r10+99]
    cmp ecx,eax
    jne .Linvalid
    jmp 8f
3:  cmp ecx,7
    jne .Loutput
    cmp r8d,2980
    jne 4f
    inc r10d
    cmp r10d,128
    ja .Linvalid
    jmp 5f
4:  cmp r8d,3099
    jne .Linvalid
    cmp r10d,r13d
    jbe .Linvalid
    mov DWORD PTR [r15+cells+396+r10*4],0
    dec r10d
5:  cmp edx,r10d
    jne .Linvalid
8:  mov [r15+cells+rcx*4],edx
    xor eax,eax
    ret
.Loutput:
    .irp pos,2226,2367,2457,2547,2626
    cmp r8d,\pos
    je 1f
    .endr
    jmp .Linvalid
1:  sub ecx,4096+origin
    cmp ecx,1024
    jae .Lreject
    cmp edx,255
    ja .Linvalid
.ifdef LIVE
    cmp ecx,[r15+report+8]
    je 1f
.ifdef BLOCK
.ifdef HEADER
    cmp ecx,17
    jb 2f
.else
    cmp ecx,11
    jb 2f
.endif
    mov edi,[r15+phase]
    sub edi,2
    cmp edi,1
    ja .Linvalid
    mov eax,[r15+first+rdi*4]
    cmp eax,[r15+cells+20]
    jne .Linvalid
    add eax,[r15+patched]
    cmp eax,ecx
    jne .Linvalid
    mov [r15+image+rcx],dl
    inc DWORD PTR [r15+patched]
    cmp DWORD PTR [r15+patched],4
    jne 3f
    mov eax,[r15+cells+20]
    mov edi,[r15+image+rax]
    cmp edi,[r15+cells+24]
    jne .Linvalid
.ifdef .LhasLoop
.ifdef WALK
    cmp DWORD PTR [r15+headpc],0
    jne .Lbackward
    inc DWORD PTR [r15+phase]
    jmp .Ljoined
.Lbackward:
.endif
    cmp DWORD PTR [r15+phase],2
    jne .Linvalid
    lea eax,[rax+rdi+4]
    cmp eax,[r15+report+8]
    jne .Linvalid
    mov DWORD PTR [r15+phase],4
    jmp .LclearPatch
.else
    inc DWORD PTR [r15+phase]
.endif
.Ljoined:
.ifdef SERIES
    cmp DWORD PTR [r15+phase],4
    jne .LclearPatch
    # Reconstruct the join after checking all four displacement bytes.
    cmp eax,[r15+second]
    jne .Linvalid
    cmp edi,1024
    ja .Linvalid
    lea eax,[rax+rdi+4]
    cmp eax,[r15+report+8]
    jne .Linvalid
    movzx edi,WORD PTR [r15+priorjoin]
    cmp eax,edi
    jbe .Linvalid
    cmp WORD PTR [r15+completed],branchcap
    jae .Linvalid
    mov [r15+priorjoin],ax
    inc WORD PTR [r15+completed]
.ifdef DEEP
    # fix() already popped the inner JMP. The outer reservation must
    # still occupy its original stack slot and be entirely unpatched.
    mov eax,[r15+base]
    cmp eax,r10d
    jne .Linvalid
    test eax,eax
    jz .LclearPatch
    mov edi,[r15+savedCount]
    cmp edi,[r15+cells+160]
    jne .Linvalid
    mov [r15+level],eax
    mov rdi,[r15+parent]
    mov [r15+phase],rdi
    mov rdi,[r15+parent+8]
    mov [r15+second],rdi
    mov edi,[r15+savedJoin]
    mov [r15+priorjoin],di
    mov edi,[r15+phase]
    sub edi,2
    cmp edi,1
    ja .Linvalid
    mov edi,[r15+first+rdi*4]
    cmp edi,[r15+cells+396+r10*4]
    jne .Linvalid
    cmp edi,1020
    ja .Linvalid
    cmp DWORD PTR [r15+image+rdi],0
    jne .Linvalid
    mov QWORD PTR [r15+parent],0
    mov QWORD PTR [r15+parent+8],0
    mov QWORD PTR [r15+base],0
    mov DWORD PTR [r15+savedJoin],0
    mov DWORD PTR [r15+patched],0
    jmp 3f
.endif
.LclearPatch:
.endif
    mov DWORD PTR [r15+patched],0
    mov DWORD PTR [r15+floor],0
    mov DWORD PTR [r15+level],0
3:  xor eax,eax
    ret
2:
.endif
    # Only the four consecutive entry displacement bytes, once.
    mov edi,[r15+.Lentrybytes]
    cmp edi,4
    jae .Linvalid
.ifdef HEADER
    # Only the reservation validated at put(19,pc()) may be filled.
    mov eax,[r15+cells+76]
    cmp eax,[r15+cells+20]
    jne .Linvalid
    lea r8d,[rax+rdi]
    cmp r8d,ecx
    jne .Linvalid
    cmp BYTE PTR [r15+image+rcx],0
    jne .Linvalid
    lea r8d,[rax+4]
.ifdef PREDICATE
    # Dispatch only to a completed, nullary main. Recheck identity,
    # offset and signature independently of the lookup result.
    mov eax,[r15+cells+52]
    cmp eax,[r15+report+8]
    jae .Linvalid
    xor r9d,r9d
.LmainSlot:
    cmp r9d,[r15+.Lfinished]
    jae .Linvalid
    cmp r9d,.Lslots
    jae .Linvalid
    cmp DWORD PTR [r15+table+r9*4],427566
    je .LmainFound
    inc r9d
    jmp .LmainSlot
.LmainFound:
    cmp DWORD PTR [r15+.Lsignatures+r9*4],0
    jne .Lreject
    cmp eax,[r15+.Loffsets+r9*4]
    jne .Linvalid
    sub eax,r8d
    jb .Linvalid
.else
    mov eax,[r15+report+8]
    sub eax,r8d
    jbe .Linvalid
.endif
.else
    lea eax,[rdi+7]
    cmp eax,ecx
    jne .Linvalid
    cmp DWORD PTR [r15+cells+20],7
    jne .Linvalid
    cmp DWORD PTR [r15+report+8],11
    jbe .Linvalid
    mov eax,[r15+report+8]
    sub eax,11
.endif
    cmp eax,[r15+cells+24]
    jne .Linvalid
    mov [r15+image+rcx],dl
    inc DWORD PTR [r15+.Lentrybytes]
    xor eax,eax
    ret
1:
.else
    cmp ecx,[r15+report+8]
    jne .Linvalid
.endif
    mov [r15+image+rcx],dl
    inc DWORD PTR [r15+report+8]
    xor eax,eax
    ret

.Lvalidate:
    mov ecx,eax
    and ecx,7
    cmp ecx,4
    ja .Lreject
    shr eax,3
1:  test ecx,ecx
    jz 2f
    mov edx,eax
    and edx,63
    cmp edx,[r15+12]
    ja .Lreject
    shr eax,6
    dec ecx
    jmp 1b
2:  test eax,eax
    jne .Lreject
    ret
_start:
    sub rsp,size
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,size/8
    rep stosq
    xor r12d,r12d
.Linput:
    xor eax,eax
    xor edi,edi
    lea rsi,[r15+r12]
    mov edx,frame+1
    sub edx,r12d
    syscall
    test rax,rax
    js .Lio
    jz .Lheader
    add r12d,eax
    cmp r12d,frame
    ja .Lreject
    jmp .Linput
.Lheader:
    cmp r12d,frame
    jne .Lreject
.ifdef LIVE
.ifdef LOADS
.ifdef SCOPED
.ifdef BLOCK
.ifdef PAIR
.ifdef SERIES
.ifdef DEEP
.ifdef HEADER
.ifdef LOOP
.ifdef STATE
.ifdef CURSOR
    cmp DWORD PTR [r15],0x3254534c
.else
    cmp DWORD PTR [r15],0x3154534c
.endif
.else
    cmp DWORD PTR [r15],0x3956494c
.endif
.else
.ifdef GUARD
.ifdef PREDICATE
.ifdef WALK
.ifdef CLASSIFY
.ifdef TOKCELL
    cmp DWORD PTR [r15],0x36544b54 # TKT6
.else
    cmp DWORD PTR [r15],0x3654534c
.endif
.else
    cmp DWORD PTR [r15],0x3554534c
.endif
.else
    cmp DWORD PTR [r15],0x3454534c
.endif
.else
    cmp DWORD PTR [r15],0x3354534c
.endif
.else
    cmp DWORD PTR [r15],0x3856494c
.endif
.endif
.else
    cmp DWORD PTR [r15],0x3756494c
.endif
.else
    cmp DWORD PTR [r15],0x3656494c
.endif
.else
    cmp DWORD PTR [r15],0x3556494c
.endif
.else
    cmp DWORD PTR [r15],0x3456494c
.endif
.else
    cmp DWORD PTR [r15],0x3356494c
.endif
.else
    cmp DWORD PTR [r15],0x3256494c
.endif
.else
    cmp DWORD PTR [r15],0x3156494c
.endif
    jne .Lreject
    xor r13d,r13d
.else
    cmp DWORD PTR [r15],0x32474953
    jne .Lreject
    mov r13d,[r15+4]
    dec r13d
    cmp r13d,127
    ja .Lreject
    mov eax,[r15+8]
    sub eax,262
    cmp eax,2
    ja .Lreject
    cmp DWORD PTR [r15+12],32
    ja .Lreject
    cmp DWORD PTR [r15+24],3
    jne .Lreject
    cmp WORD PTR [r15+30],0
    jne .Lreject
    .irp offset,28,29
    movzx eax,BYTE PTR [r15+\offset]
    cmp eax,[r15+12]
    ja .Lreject
    .endr
    mov eax,[r15+16]
    call .Lvalidate
    mov eax,[r15+20]
    call .Lvalidate
.endif
    mov ecx,[r15+length]
    cmp ecx,capacity
    ja .Lreject
1:  cmp ecx,capacity
    je 2f
    cmp BYTE PTR [r15+rcx+source],0
    jne .Lreject
    inc ecx
    jmp 1b
2:  xor r12d,r12d
.ifdef LIVE
    # Empty table, zero PC and no caller-supplied cells.
.else
    mov DWORD PTR [r15+cells+12],32
    mov [r15+cells+28],r13d
    mov DWORD PTR [r15+cells+44],2
    mov eax,[r15+8]
    mov [r15+cells+48],eax
.endif
    mov DWORD PTR [rsp-4096],0x32474953
    call .Lprobe
    cmp rsp,r15
    jne .Linvalid
    cmp DWORD PTR [rsp-4096],0x32474953
    jne .Linvalid
    cmp r14d,512
    jne .Linvalid
    test eax,eax
    jne .Linvalid
    cmp r13d,[r15+cells+28]
    jne .Linvalid
    cmp r12d,[r15+length]
    jne .Linvalid
    cmp DWORD PTR [r15+cells],-1
    jne .Linvalid
    cmp DWORD PTR [r15+cells+4],-1
    jne .Linvalid
    cmp DWORD PTR [r15+cells+8],capacity+1
    ja .Linvalid
.ifdef LIVE
.ifdef SCOPED
    cmp DWORD PTR [r15+active],0
    jne .Linvalid
    cmp DWORD PTR [r15+cells+160],0
    jne .Linvalid
.endif
.ifdef .LhasLoop
    cmp DWORD PTR [r15+headpc],0
    je .Lreject
.endif
.ifdef WALK
    cmp DWORD PTR [r15+.Lfinished],.Lslots
    jne .Lreject
    # Only the pinned names, in order, with nullary signatures.
    .irp pair,0,1,2,3,4
    cmp DWORD PTR [r15+.Lsignatures+4*\pair],0
    jne .Lreject
    .endr
    cmp DWORD PTR [r15+table],2340
    jne .Lreject
    cmp DWORD PTR [r15+table+4],360
    jne .Lreject
    cmp DWORD PTR [r15+table+8],87728
    jne .Lreject
    cmp DWORD PTR [r15+table+12],20448613
    jne .Lreject
.ifdef CLASSIFY
    cmp DWORD PTR [r15+.Lsignatures+20],0
    jne .Lreject
.ifdef TOKCELL
    cmp DWORD PTR [r15+table+16],21227 # tok
    jne .Lreject
.else
    cmp DWORD PTR [r15+table+16],1458689
    je .Lclassifier
    cmp DWORD PTR [r15+table+16],4496948
    jne .Lreject
.Lclassifier:
.endif
    cmp DWORD PTR [r15+table+20],427566
.else
    cmp DWORD PTR [r15+table+16],427566
.endif
    jne .Lreject
.endif
    cmp DWORD PTR [r15+.Lentrybytes],4
    jne .Linvalid
    mov eax,[r15+.Lfinished]
    cmp eax,[r15+cells+44]
    jne .Linvalid
    cmp DWORD PTR [r15+cells+320],0
    jne .Linvalid
.endif
    mov [r15+report],r13d
    mov eax,[r15+cells+240]
    mov [r15+report+4],eax
    mov edx,[r15+report+8]
    lea eax,[rdx+origin]
    cmp eax,[r15+cells+12]
    jne .Linvalid
    add edx,image-startreport
    lea rsi,[r15+startreport]
    mov edi,1
    mov eax,1
    syscall
    cmp rax,rdx
    jne .Lio
    xor edi,edi
    jmp .Lexit
.Linvalid:
    mov edi,99
    jmp .Lexit
.Lreject:
    mov edi,2
    jmp .Lexit
.Lio:
    mov edi,3
.Lexit:
    mov eax,60
    syscall
    ud2
.section .note.GNU-stack,"",@progbits
