art arg()->Int {
  if get(80) { inner() } else {
    put(60,0)
    if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
    if eq(tok(),46) { bad() } else {}
  }
  return 0
}
