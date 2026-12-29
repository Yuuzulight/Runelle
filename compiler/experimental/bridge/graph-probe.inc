art prior()->Int {
  if add(eq(tok(),get(300)),eq(tok(),get(301))) {} else { bad() }
  return caller()
}
art decl()->Int {
  if eq(tok(),get(17)) { scan() } else { bad() }
  if eq(tok(),add(262,get(11))) {} else { bad() }
  put(12,tok())
  if lookup() { bad() } else {}
  put(add(300,get(11)),tok()) put(add(1400,get(11)),pc())
  put(11,add(get(11),1))
  scan() if eq(tok(),40) { scan() } else { bad() }
  params()
  if eq(get(80),add(1,eq(get(11),1))) {} else { arity() }
  if eq(tok(),41) { scan() } else { bad() }
  if eq(tok(),45) { scan() } else { bad() }
  if eq(tok(),62) { scan() } else { bad() }
  if eq(tok(),255) { scan() } else { bad() }
  if eq(tok(),123) { scan() } else { bad() }
  put(add(3800,sp()),get(40))
  if eq(get(11),3) {
    if eq(tok(),75460) { stmt() } else { bad() }
    prior()
    if eq(tok(),609900366) { scan() } else { bad() }
    if eq(tok(),get(12)) { bad() } else {}
    prior()
  } else {
    if eq(tok(),609900366) { scan() } else { bad() }
    expr()
  }
  scalar()
  leave() finish()
  if eq(tok(),125) { scan() } else { bad() }
  return 0
}
art main()->Int {
  bump() scan()
  if eq(tok(),664392109) { scan() } else { bad() }
  put(17,1876)
  put(4,65) emit() put(4,190) emit() put(6,512) imm()
  put(4,233) emit() put(19,pc()) put(6,0) imm()
  decl() decl() decl()
  put(12,427566)
  if eq(tok(),609900366) {} else { bad() }
  if lookup() { bad() } else {}
  scan()
  put(5,get(19)) put(6,sub(pc(),add(get(19),4))) word()
  if eq(tok(),get(302)) {} else { bad() }
  caller() truth()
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
