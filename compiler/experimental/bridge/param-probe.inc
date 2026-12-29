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
art main()->Int {
  put(17,1876)
  put(11,1) put(12,262)
  bump() scan()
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
  if eq(tok(),-1) {} else { bad() }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
