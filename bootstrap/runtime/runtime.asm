; Private synchronous ABI. The blob provides no home space or alignment.
option casemap:none
EXTERN blobcode:PROC
EXTERN GetStdHandle:PROC
EXTERN ReadFile:PROC
EXTERN WriteFile:PROC
EXTERN GetLastError:PROC
EXTERN ExitProcess:PROC
PUBLIC start

.const
ALIGN 8
services QWORD OFFSET readByte, OFFSET writeByte, OFFSET getCell, OFFSET putCell, OFFSET abortRun

.data?
ALIGN 16
cells DWORD 1048576 DUP (?)

.code
start PROC
    lea r15, services
    call blobcode
    mov ecx, eax
    jmp terminateRun
start ENDP

; Preserve the exact stack position across the transition to Windows x64.
; [rsp+32] is the fifth argument, [rsp+40] count and [rsp+44] byte.
readByte PROC
    push rbp
    mov rbp, rsp
    and rsp, -16
    sub rsp, 48
    mov ecx, -10
    call GetStdHandle
    mov rcx, rax
    lea rdx, [rsp+44]
    mov r8d, 1
    lea r9, [rsp+40]
    mov QWORD PTR [rsp+32], 0
    call ReadFile
    test eax, eax
    jz readFailed
    cmp DWORD PTR [rsp+40], 0
    je atEnd
    cmp DWORD PTR [rsp+40], 1
    jne ioError
    movzx eax, BYTE PTR [rsp+44]
    jmp readDone
readFailed:
    call GetLastError
    cmp eax, 109                 ; ERROR_BROKEN_PIPE on closed pipe input
    je atEnd
    cmp eax, 38                  ; ERROR_HANDLE_EOF
    jne ioError
atEnd:
    mov eax, -1
readDone:
    mov rsp, rbp
    pop rbp
    ret
readByte ENDP

writeByte PROC
    cmp ecx, 255
    ja rangeError
    push rbp
    mov rbp, rsp
    and rsp, -16
    sub rsp, 48
    mov BYTE PTR [rsp+44], cl
    mov ecx, -11
    call GetStdHandle
    mov rcx, rax
    lea rdx, [rsp+44]
    mov r8d, 1
    lea r9, [rsp+40]
    mov QWORD PTR [rsp+32], 0
    call WriteFile
    test eax, eax
    jz ioError
    cmp DWORD PTR [rsp+40], 1
    jne ioError
    xor eax, eax
    mov rsp, rbp
    pop rbp
    ret
writeByte ENDP

getCell PROC
    cmp ecx, 1048576
    jae rangeError
    mov ecx, ecx
    lea rax, cells
    mov eax, [rax+rcx*4]
    ret
getCell ENDP

putCell PROC
    cmp ecx, 1048576
    jae rangeError
    mov ecx, ecx
    lea rax, cells
    mov [rax+rcx*4], edx
    xor eax, eax
    ret
putCell ENDP

.code
rangeError:
    mov ecx, 2
    jmp terminateRun
ioError:
    mov ecx, 3
    jmp terminateRun
abortRun:
    test ecx, ecx
    jnz terminateRun
    mov ecx, 1
terminateRun:
    and rsp, -16
    sub rsp, 32
    call ExitProcess
    int 3
END
