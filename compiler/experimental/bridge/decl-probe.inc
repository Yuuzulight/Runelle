art decl()->Int {
  if eq(tok(),get(17)) { scan() } else { bad() }
  if eq(tok(),add(262,get(11))) {} else { bad() }
  put(12,tok())
  if lookup() { bad() } else {}
  put(add(300,get(11)),tok()) put(add(1400,get(11)),pc())
  put(11,add(get(11),1))
  scan() if eq(tok(),40) { scan() } else { bad() }
  params()
  if eq(get(80),sub(3,get(11))) {} else { arity() }
  if eq(tok(),41) { scan() } else { bad() }
  if eq(tok(),45) { scan() } else { bad() }
  if eq(tok(),62) { scan() } else { bad() }
  if eq(tok(),255) { scan() } else { bad() }
  if eq(tok(),123) { scan() } else { bad() }
  put(add(3800,sp()),get(40))
  if eq(get(11),2) {
    if eq(tok(),75460) { stmt() } else { bad() }
  } else {}
  if eq(tok(),609900366) { scan() } else { bad() }
  if eq(get(11),1) { expr() } else {
    if eq(tok(),get(300)) {} else { bad() }
    caller()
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
  put(3,11) put(16,11)
  decl() decl()
  if eq(tok(),609900366) { scan() } else { bad() }
  if eq(tok(),0) {} else { bad() }
  if eq(ch(),48) { bump() } else { bad() }
  if digit() { bad() } else {}
  scan()
  if eq(tok(),-1) {} else { bad() }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
