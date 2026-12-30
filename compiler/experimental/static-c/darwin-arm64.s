.text
.p2align 2
.globl _runelle_demo_offset
_runelle_demo_offset:
  sxtw x8,w1
  asr x9,x0,#32
  smull x8,w9,w8
  cmp x8,w8,sxtw
  b.eq Ladd
  mov w0,#1
  ret
Ladd:
  adds w8,w0,w8
  cset w9,vs
  mov w10,#1
  lsl x8,x8,#32
  tst w9,#1
  csel x0,x10,x8,ne
  ret
