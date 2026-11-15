// Legacy CLR enter/leave hooks require preserving volatile registers and flags.
// Windows x64 shadow space + 16-byte call alignment; unwind metadata is supplied.
.text
.macro HOOK name, destination
.globl \name
.def \name; .scl 2; .type 32; .endef
.seh_proc \name
\name:
    pushfq
    .seh_stackalloc 8
    pushq %rax
    .seh_pushreg %rax
    pushq %rcx
    .seh_pushreg %rcx
    pushq %rdx
    .seh_pushreg %rdx
    pushq %r8
    .seh_pushreg %r8
    pushq %r9
    .seh_pushreg %r9
    pushq %r10
    .seh_pushreg %r10
    pushq %r11
    .seh_pushreg %r11
    subq $136, %rsp
    .seh_stackalloc 136
    movdqu %xmm0, 32(%rsp)
    movdqu %xmm1, 48(%rsp)
    movdqu %xmm2, 64(%rsp)
    movdqu %xmm3, 80(%rsp)
    movdqu %xmm4, 96(%rsp)
    movdqu %xmm5, 112(%rsp)
    .seh_endprologue
    call \destination
    movdqu 32(%rsp), %xmm0
    movdqu 48(%rsp), %xmm1
    movdqu 64(%rsp), %xmm2
    movdqu 80(%rsp), %xmm3
    movdqu 96(%rsp), %xmm4
    movdqu 112(%rsp), %xmm5
    addq $136, %rsp
    popq %r11
    popq %r10
    popq %r9
    popq %r8
    popq %rdx
    popq %rcx
    popq %rax
    popfq
    ret
.seh_endproc
.endm
HOOK EnterHook, NativeEnter
HOOK LeaveHook, NativeLeave
HOOK TailHook, NativeTail
HOOK EnterHook2, NativeEnter2
HOOK LeaveHook2, NativeLeave2
HOOK TailHook2, NativeTail2
