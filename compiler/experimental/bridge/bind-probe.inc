art expr()->Int {
  put(60,0)
  if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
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
  } else { bad() }
  return 0
}
art main()->Int {
  put(17,1876)
  bump() scan()
  if eq(tok(),123) { scan() } else { bad() }
  put(add(3800,sp()),get(40))
  stmt()
  while eq(add(eq(tok(),125),eq(tok(),609900366)),0) { stmt() }
  leave()
  if eq(tok(),125) { scan() } else { bad() }
  if eq(tok(),-1) {} else { bad() }
  if get(40) { bad() } else {}
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
