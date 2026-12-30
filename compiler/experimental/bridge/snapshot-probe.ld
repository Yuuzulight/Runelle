ENTRY(_start)
PHDRS {
  code PT_LOAD FLAGS(5);
  frame PT_LOAD FLAGS(4);
  stack PT_GNU_STACK FLAGS(6);
}
SECTIONS {
  .text 0x401000 : { *(.text) } :code
  .rodata 0x402000 : { *(.rodata) } :frame
}
