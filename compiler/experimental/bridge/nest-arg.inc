art arg()->Int {
  if get(80) {
    if eq(tok(),get(301)) {
      if eq(get(12),get(300)) {} else { bad() }
      unary()
    } else { inner() }
  } else {
    put(60,0)
    if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
    if eq(tok(),46) { bad() } else {}
  }
  return 0
}
