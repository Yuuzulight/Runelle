art named()->Int { return bad() }
art formal()->Int {
  if lt(get(80),4) {} else { arity() }
  if lt(tok(),257) { bad() } else {}
  put(8,tok()) push()
  if slot() { bad() } else {}
  if add(add(eq(top(),550),eq(top(),24389253)),eq(top(),609900366)) { bad() } else {}
  pop()
  put(add(84,get(80)),tok())
  put(80,add(get(80),1))
  scan()
  if eq(tok(),58) { scan() } else { bad() }
  if eq(tok(),255) { put(63,0) scan() } else { named() }
  put(add(65,get(80)),get(63))
  put(70,add(mul(get(70),64),get(63)))
  return 0
}
art params()->Int {
  put(70,0)
  put(80,0)
  if eq(tok(),41) {} else {
    formal()
    while eq(tok(),44) { scan() formal() }
    if eq(get(12),427566) { arity() } else {}
    put(4,85) emit() put(4,72) emit() put(4,137) emit() put(4,229) emit()
  }
  return put(add(2499,get(11)),add(mul(get(70),8),get(80)))
}
art finish()->Int {
  if get(80) {
    put(4,93) emit() put(4,194) emit()
    put(4,mul(8,get(80))) emit() put(4,0) emit()
  } else { put(4,195) emit() }
  return put(80,0)
}
art expr()->Int {
  put(60,0)
  if lt(256,tok()) {} else { bad() }
  put(8,tok()) push() scan()
  if eq(tok(),40) { bad() } else { value() }
  pop()
  if eq(tok(),46) { bad() } else {}
  return 0
}
art stmt()->Int {
  if eq(tok(),75460) {
    scan()
    while space() { bump() }
    if band(lt(256,tok()),eq(ch(),61)) {
      if eq(get(17),1876) {} else { bad() }
      if lt(get(40),16) {} else { bad() }
      put(8,tok()) push()
      if add(add(eq(top(),550),eq(top(),24389253)),eq(top(),609900366)) { bad() } else {}
      if add(local(),slot()) { bad() } else {}
      scan() if eq(tok(),61) { scan() } else { bad() }
      expr() scalar()
      if add(get(40),get(80)) {} else {
        put(4,85) emit() put(4,72) emit() put(4,137) emit() put(4,229) emit()
      }
      put(4,80) emit()
      put(add(3700,get(40)),top()) pop()
      put(40,add(get(40),1))
    } else { bad() }
  } else { expr() }
  return 0
}
art arg()->Int {
  put(60,0)
  if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
  if eq(tok(),46) { bad() } else {}
  return 0
}
art caller()->Int {
  put(60,0)
  if lt(256,tok()) {} else { bad() }
  put(8,tok()) push() scan()
  if eq(tok(),40) { scan() } else { bad() }
  put(12,top())
  if lookup() {} else { bad() }
  put(add(99,sp()),shr(get(65),3))
  put(8,get(13)) push()
  put(8,get(83)) push()
  while top() {
    if eq(tok(),41) { arity() } else {}
    arg()
    put(64,shr(get(add(97,sp())),mul(6,sub(top(),1))))
    if eq(get(60),band(get(64),63)) {} else { bad() }
    put(4,80) emit()
    put(add(99,sp()),sub(top(),1))
    if top() {
      if eq(tok(),44) { scan() } else { arity() }
    } else {}
  }
  if eq(tok(),41) {} else { arity() }
  pop()
  guard() put(4,232) emit()
  put(6,sub(band(top(),16777215),add(pc(),4))) imm()
  put(60,shr(top(),24))
  put(4,65) emit() put(4,255) emit() put(4,198) emit()
  pop()
  if eq(tok(),41) { scan() } else { bad() }
  pop()
  return 0
}
art main()->Int {
  bump() scan()
  if eq(tok(),664392109) { scan() } else { bad() }
  put(17,1876)
  if eq(tok(),get(17)) { scan() } else { bad() }
  if eq(tok(),262) {} else { bad() }
  put(4,65) emit() put(4,190) emit() put(6,512) imm()
  put(4,233) emit() put(19,pc()) put(6,0) imm()
  put(12,tok())
  put(300,tok()) put(1400,pc()) put(11,1)
  scan()
  if eq(tok(),40) { scan() } else { bad() }
  params()
  if get(80) {} else { bad() }
  if eq(tok(),41) { scan() } else { bad() }
  if eq(tok(),45) { scan() } else { bad() }
  if eq(tok(),62) { scan() } else { bad() }
  if eq(tok(),255) { scan() } else { bad() }
  if eq(tok(),123) { scan() } else { bad() }
  put(add(3800,sp()),get(40))
  if eq(tok(),75460) { stmt() } else {}
  if eq(tok(),609900366) { scan() } else { bad() }
  expr() scalar()
  leave() finish()
  if eq(tok(),125) { scan() } else { bad() }
  if eq(tok(),609900366) { scan() } else { bad() }
  put(5,get(19)) put(6,sub(pc(),add(get(19),4))) word()
  caller() scalar()
  put(4,195) emit()
  if eq(tok(),-1) {} else { bad() }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
