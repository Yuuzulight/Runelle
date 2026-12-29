art atom()->Int {
  put(60,0)
  if lt(256,tok()) {} else { bad() }
  put(8,tok()) push() scan()
  if eq(tok(),40) { bad() } else { value() }
  pop()
  if eq(tok(),46) { bad() } else {}
  return 0
}
art arg()->Int {
  put(60,0)
  if lt(256,tok()) {} else { bad() }
  put(8,tok()) push() scan()
  if eq(tok(),40) {
    scan()
    if eq(top(),1412) {} else { bad() }
    atom() numarg()
    if eq(tok(),44) { scan() } else { bad() }
    put(4,80) emit()
    put(60,0)
    if add(eq(tok(),0),eq(tok(),45)) { number() } else { bad() }
    if eq(tok(),46) { bad() } else {}
    numarg()
    put(4,137) emit() put(4,194) emit() put(4,88) emit()
    if eq(top(),1412) { put(4,1) emit() put(4,208) emit() check() } else {}
    put(60,0)
    if eq(tok(),41) { scan() } else { bad() }
  } else { value() }
  pop()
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
art finish()->Int {
  if get(80) {
    put(4,93) emit() put(4,194) emit()
    put(4,mul(8,get(80))) emit() put(4,0) emit()
  } else { put(4,195) emit() }
  return put(80,0)
}
art main()->Int {
  put(300,262) put(1400,11) put(2500,2) put(11,1)
  put(84,280) put(80,1) put(66,0)
  put(add(3800,sp()),0) put(3700,281) put(40,1)
  put(3,30) put(16,30)
  bump() scan()
  caller() scalar()
  leave() finish()
  if eq(tok(),125) { scan() } else { bad() }
  if eq(tok(),-1) {} else { bad() }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
