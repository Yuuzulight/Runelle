# Private SIG2 continuation. The only code input is the pinned build.
.intel_syntax noprefix
.text
.global _start
.set cells,192
.set report,1120
.set image,1904
.set size,2944
.Lprobe:
.incbin "direct.bin"
.org 7078,0x90
    jmp .Lread
.org 7086,0x90
    jmp .Linvalid
.org 7094,0x90
    jmp .Lget
.org 7102,0x90
    jmp .Lput
.org 7110,0x90
    cmp ecx,2
    jne .Linvalid
    jmp .Lreject

.macro caller
    lea rax,[rip+.Lprobe+5]
    mov r8,[rsp]
    sub r8,rax
    cmp r8,7078
    jae .Linvalid
    mov r10d,[r15+cells+28]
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
    cmp r12d,[r15+32]
    jae 1f
    movzx eax,BYTE PTR [r15+r12+36]
    inc r12d
1:  ret

.Lget:
    caller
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
    fixed 12,4039,6922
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
    cmp edi,1
    ja .Linvalid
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
1:  sub ecx,4128
    cmp ecx,1024
    jae .Lreject
    cmp edx,255
    ja .Linvalid
    cmp ecx,[r15+report+8]
    jne .Linvalid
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
    mov edx,165
    sub edx,r12d
    syscall
    test rax,rax
    js .Lio
    jz .Lheader
    add r12d,eax
    cmp r12d,164
    ja .Lreject
    jmp .Linput
.Lheader:
    cmp r12d,164
    jne .Lreject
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
    mov ecx,[r15+32]
    cmp ecx,128
    ja .Lreject
1:  cmp ecx,128
    je 2f
    cmp BYTE PTR [r15+rcx+36],0
    jne .Lreject
    inc ecx
    jmp 1b
2:  xor r12d,r12d
    mov DWORD PTR [r15+cells+12],32
    mov [r15+cells+28],r13d
    mov DWORD PTR [r15+cells+44],2
    mov eax,[r15+8]
    mov [r15+cells+48],eax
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
    cmp r12d,[r15+32]
    jne .Linvalid
    cmp DWORD PTR [r15+cells],-1
    jne .Linvalid
    cmp DWORD PTR [r15+cells+4],-1
    jne .Linvalid
    cmp DWORD PTR [r15+cells+8],129
    ja .Linvalid
    mov [r15+report],r13d
    mov eax,[r15+cells+240]
    mov [r15+report+4],eax
    mov edx,[r15+report+8]
    lea eax,[rdx+32]
    cmp eax,[r15+cells+12]
    jne .Linvalid
    add edx,image-report
    lea rsi,[r15+report]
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
