art room()->Int {
  if lt(get(31),add(pc(),get(32))) { bad() } else {}
  return 0
}
art byte()->Int {
  put(32,1) room()
  return emit()
}
art branch()->Int {
  put(4,133) byte() put(4,192) byte()
  put(4,15) byte() put(4,132) byte()
  put(32,4) room()
  return hole()
}
art mark()->Int {
  put(add(300,get(33)),pc())
  put(add(301,get(33)),sp())
  put(add(302,get(33)),get(5))
  put(add(303,get(33)),get(6))
  return put(33,add(get(33),4))
}
art close()->Int {
  if lt(get(30),sp()) {} else { bad() }
  if eq(get(34),0) {
    if eq(sp(),add(get(30),2)) {} else { bad() }
    if eq(top(),12) {} else { bad() }
    if eq(pc(),17) {} else { bad() }
  } else {
    if eq(get(34),1) {} else { bad() }
    if eq(sp(),add(get(30),1)) {} else { bad() }
    if eq(top(),4) {} else { bad() }
    if eq(pc(),18) {} else { bad() }
  }
  if lt(pc(),get(31)) {} else { bad() }
  if eq(get(add(4096,top())),0) {} else { bad() }
  if eq(get(add(4097,top())),0) {} else { bad() }
  if eq(get(add(4098,top())),0) {} else { bad() }
  if eq(get(add(4099,top())),0) {} else { bad() }
  fix()
  put(34,add(get(34),1))
  return mark()
}
art main()->Int {
  put(30,read()) put(31,read()) put(35,read())
  if eq(read(),-1) {} else { bad() }
  if lt(get(30),0) { bad() } else {}
  if lt(128,get(30)) { bad() } else {}
  if lt(get(31),0) { bad() } else {}
  if lt(19,get(31)) { bad() } else {}
  if lt(get(35),0) { bad() } else {}
  if lt(8,get(35)) { bad() } else {}
  put(7,get(30))
  if eq(get(35),1) { close() abort(99) } else {}
  branch() mark()
  if eq(get(35),2) { close() abort(99) } else {}
  branch() mark()
  if eq(get(35),3) { close() abort(99) } else {}
  put(4,195) byte()
  if eq(get(35),4) { put(add(99,sp()),4) } else {}
  if eq(get(35),5) { put(add(99,sp()),2147483647) } else {}
  if eq(get(35),6) { put(4111,1) } else {}
  close()
  if lt(3,get(35)) { if lt(get(35),7) { abort(99) } else {} } else {}
  if eq(get(35),7) { close() abort(99) } else {}
  put(4,195) byte()
  close()
  if eq(get(35),8) { close() abort(99) } else {}
  put(4,195) byte()
  if eq(sp(),get(30)) {} else { bad() }
  if eq(get(34),2) {} else { bad() }
  if eq(pc(),19) {} else { bad() }
  mark()
  while lt(get(36),20) {
    write(get(add(300,get(36))))
    put(36,add(get(36),1))
  }
  while lt(get(16),pc()) {
    write(get(add(4096,get(16))))
    put(16,add(get(16),1))
  }
  return 0
}
