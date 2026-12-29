# Private Linux x64 test. The native pass emits the prefix. All service
# transfers have fixed direct targets, with no function table or libc.
.intel_syntax noprefix
.text
.global _start
.Lprobe:
.incbin "direct.bin"
.org 6975,0x90
    jmp .Lread
.org 6983,0x90
    jmp .Lwrite
.org 6991,0x90
    jmp .Lget
.org 6999,0x90
    jmp .Lput
.org 7007,0x90
    mov edi,ecx
    jmp .Lexit

# r15 owns 4114 int32 cells followed by bounded bookkeeping. rbx
# holds the immutable envelope, r12d the base and r13d the capacity.
# r14d remains the bootstrap depth counter. ecx and edx are arguments.
.set cursor,16456
.set attempts,16460
.set length,16464
.set pending,16468
.set steps,16472
.set writes,16476
.set record,16480
.set trace,record+18
.set frame,16704
.Lread:
    inc DWORD PTR [r15+attempts]
    cmp DWORD PTR [r15+attempts],8195
    ja .Lbad
    mov eax,[r15+cursor]
    cmp eax,[r15+length]
    jae .Leof
    inc DWORD PTR [r15+cursor]
    movzx eax,BYTE PTR [rbx+rax+14]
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
    cmp eax,18
    jae .Lbad
    mov [r15+rax+record],cl
    inc DWORD PTR [r15+writes]
    xor eax,eax
    ret

# Only the pinned scalar cells, scope snapshots and emitted bytes.
.Lallowed:
    cmp ecx,9
    jbe .Lok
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
    call .Lallowed
.Lload:
    mov eax,[r15+rcx*4]
    ret

.Lput:
    lea eax,[rcx-100]
    cmp eax,128
    jae .Lother
    cmp eax,[r15+28]
    jne .Lbad
    cmp DWORD PTR [r15+pending],0
    jne .Lbad
    mov DWORD PTR [r15+pending],1
    jmp .Lstore
.Lother:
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
    cmp esi,8
    jae .Lbad
    mov eax,[r15+28]
    cmp esi,3
    jb .Lpush
    cmp esi,6
    je .Lpush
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

# Fixed stdin/stdout test transport only. The probe cannot access the
# transport. Stack and snapshot are disjoint from the downward call stack.
_start:
    sub rsp,25088
    mov r15,rsp
    mov rdi,rsp
    xor eax,eax
    mov ecx,3136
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
    cmp r13d,18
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
    cmp DWORD PTR [r15+writes],18
    jne .Lbad
    mov eax,[r15+length]
    cmp [r15+cursor],eax
    jne .Lbad
    inc eax
    cmp [r15+attempts],eax
    jne .Lbad
    cmp [r15+8],eax
    jne .Lbad
    mov eax,6
    cmp DWORD PTR [r15+56],24389253
    je .Lfinish
    mov eax,8
.Lfinish:
    cmp [r15+steps],eax
    jne .Lbad
    imul edx,eax,24
    add edx,18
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
