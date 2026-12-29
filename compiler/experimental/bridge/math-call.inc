art op()->Int {
  return add(eq(tok(),1412),add(eq(tok(),20386),eq(tok(),14252)))
}
art branch()->Int {
  return add(op(),add(eq(tok(),get(300)),eq(tok(),get(301))))
}
art enter()->Int {
  if lt(get(21),4) {} else { bad() }
  put(21,add(get(21),1))
  if op() {
    put(8,0) push()
    put(8,tok()) push()
    put(8,2) push()
    scan()
    if eq(tok(),40) { scan() } else { bad() }
  } else {
    put(8,tok()) push() scan()
    if eq(tok(),40) { scan() } else { bad() }
    put(12,top())
    if lookup() {} else { bad() }
    put(add(99,sp()),shr(get(65),3))
    put(8,get(13)) push()
    put(8,get(83)) push()
  }
  return 0
}
art caller()->Int {
  if get(21) { bad() } else {}
  put(20,1)
  put(22,0)
  enter()
  while get(21) {
    if top() {
      if lt(get(20),7) {} else { bad() }
      put(20,add(get(20),1))
      put(60,0)
      if add(eq(tok(),0),eq(tok(),45)) { number() } else {
        if get(80) {} else { bad() }
        if branch() { enter() put(22,1) } else { atom() }
      }
    } else {
      if eq(tok(),41) {} else { arity() }
      pop()
      if lt(33,top()) {
        binary() put(60,0)
      } else {
        guard() put(4,232) emit()
        put(6,sub(band(top(),16777215),add(pc(),4))) imm()
        put(60,shr(top(),24))
        put(4,65) emit() put(4,255) emit() put(4,198) emit()
      }
      pop() scan() pop()
      put(21,sub(get(21),1))
    }
    if get(21) {
      if get(22) { put(22,0) } else {
        if lt(33,get(add(98,sp()))) {
          numarg()
          if eq(top(),2) {
            if eq(tok(),44) {} else { bad() }
            put(4,80) emit()
          } else {}
        } else {
          put(64,shr(get(add(97,sp())),mul(6,sub(top(),1))))
          if eq(get(60),band(get(64),63)) {} else { bad() }
          put(4,80) emit()
        }
        put(add(99,sp()),sub(top(),1))
        if top() {
          if eq(tok(),44) { scan() } else { arity() }
        } else {}
      }
    } else {}
  }
  return 0
}
