art main()->Int {
  bump() scan()
  if eq(tok(),664392109) { scan() } else { bad() }
  put(17,1876)
  put(4,65) emit() put(4,190) emit() put(6,512) imm()
  put(4,233) emit() put(19,pc()) put(6,0) imm()
  decl() decl()
  put(12,427566)
  if eq(tok(),609900366) {} else { bad() }
  if lookup() { bad() } else {}
  scan()
  put(5,get(19)) put(6,sub(pc(),add(get(19),4))) word()
  put(60,0)
  if eq(tok(),0) {} else { bad() }
  if eq(ch(),48) { bump() } else { bad() }
  if digit() { bad() } else {}
  put(6,0) put(4,184) emit() imm()
  scan()
  truth()
  if get(71) { bad() } else {}
  put(4,195) emit()
  if eq(tok(),-1) {} else { bad() }
  put(16,0)
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
