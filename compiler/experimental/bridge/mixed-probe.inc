art empty()->Int {
  if eq(tok(),123) { scan() } else { bad() }
  put(add(3800,sp()),get(40))
  if eq(tok(),125) {} else { bad() }
  leave()
  if eq(tok(),125) { scan() } else { bad() }
  return 0
}
art main()->Int {
  bump() scan()
  put(add(3800,sp()),get(40))
  if add(eq(tok(),24389253),eq(tok(),550)) {} else { bad() }
  save() put(8,tok()) push() scan()
  put(60,0)
  if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
  truth() put(4,133) emit() put(4,192) emit() put(4,15) emit() put(4,132) emit() hole()
  empty()
  put(14,get(sub(add(99,sp()),1)))
  put(4,233) emit()
  if eq(get(14),24389253) {
    put(6,sub(get(add(97,sp())),add(pc(),4))) imm()
    fix() pop() pop()
  } else {
    put(15,pc()) put(6,0) imm()
    fix() pop() pop()
    put(8,get(15)) push()
    if eq(tok(),176997) { scan() } else { bad() }
    empty()
    fix()
  }
  if eq(tok(),125) {} else { bad() }
  if eq(ch(),-1) {} else { bad() }
  if eq(pc(),18) {} else { bad() }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
