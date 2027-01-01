"""Review-only admission pass for closed #433 step functions. No runtime API."""
import re


def checked_step(source):
    """Validate and re-emit from parsed values. No original source is spliced."""
    if type(source) is not str or len(source) > 8192 or not source.isascii():
        raise ValueError("source")
    tokens = iter(re.findall(r'[A-Za-z_][A-Za-z_0-9]*|[0-9]+|->|==|[^ \t\r\n]', source))
    token = next(tokens, None)

    def take(expected):
        nonlocal token
        if token != expected:
            raise ValueError(f"expected {expected}")
        token = next(tokens, None)

    def number(limit=2**63 - 1):
        if not token or len(token) > 19 or not re.fullmatch('0|[1-9][0-9]*', token):
            raise ValueError("decimal literal")
        value = int(token)
        if value > limit:
            raise ValueError("range")
        take(token)
        return value

    def terminal():
        take("return")
        status = number()
        if status == 1:
            raise ValueError("bare transition")
        return f"return {status}"

    for part in "fn step ( f : Handle ) -> i64 {".split():
        take(part)
    lines = ["fn step(f: Handle) -> i64 {"]
    pc = 0
    # Only forward edges. All conditional paths either exit or advance.
    while token == 'if':
        take('if')
        field = token
        if field not in ('task_pc', 'payload'):
            raise ValueError("borrowed frame")
        for part in (field, '(', 'f', ')', '=='):
            take(part)
        value = number()
        take('{')
        if field == 'payload':
            lines.append(f"  if payload(f) == {value} {{ {terminal()} }}")
            take('}')
            break
        if value != pc:
            raise ValueError("unreachable or duplicate state")
        take('return')
        op = token
        if op not in ('task_yield', 'task_sleep'):
            raise ValueError("transition")
        for part in (op, '(', 'f', ','):
            take(part)
        if number() != pc + 1:
            raise ValueError("edge")
        delay = ''
        if op == 'task_sleep':
            take(',')
            delay = f", {number(60000)}"
        take(')')
        take('}')
        lines.append(f"  if task_pc(f) == {pc} {{ return {op}(f, {pc+1}{delay}) }}")
        pc += 1
    lines.append('  ' + terminal())
    take('}')
    if token is not None:
        raise ValueError("extra declaration")
    return '\n'.join(lines + ['}'])


def program(source):
    # Closed driver. Only the two compiler-owned functions below can decode
    # the fresh context. The success arm of admit never touches it again.
    step = checked_step(source)
    return """program
import s6_taskloop
import s6_reactor
extern fn r6_alloc(n:u64)->Handle
extern fn r6_free(h:Handle)->i64
extern fn r6_get64(h:Handle,i:u64)->i64
extern fn r6_set64(h:Handle,i:u64,x:i64)->i64
extern fn r6_vheap_live_handles()->u64
extern fn r6_print_i64(n:i64)->i64

fn payload(f:Handle)->i64 {
  return r6_get64(Handle(u64(task_context(f))),0u64)
}
fn drop_payload(f:Handle)->i64 {
  r6_free(Handle(u64(task_context(f))))
  return 0
}
""" + step + """
fn admit(s:Handle,x:i64,ms:i64)->i64 {
  let h = r6_alloc(8u64)
  r6_set64(h,0u64,x)
  let index = loop_add(s,step,drop_payload,i64(u64(h)),ms)
  if index < 0 { r6_free(h) }
  return index
}
fn trial(mode:i64)->i64 {
  let before = r6_vheap_live_handles()
  let token = cancel_new()
  let s = loop_new(token,30000,1)
  geis u64(s) != 0u64
  if mode == 1 { cancel(token) }
  let ms = if mode == 2 { 0i64 } else { 30000i64 }
  let index = admit(s,mode,ms)
  if mode == 1 { geis index == -1 } else { geis index == 0 }
  if mode == 3 { cancel(token) }
  if mode == 4 {
    let mut i = 1
    while i < 64 {
      geis admit(s,i,ms) == i
      i = i + 1
    }
    geis admit(s,65,ms) == -1
  }
  let status = loop_run(s)
  cancel_free(token)
  geis r6_vheap_live_handles() == before
  return status
}
fn main()->i64 {
  let mut mode = 0
  while mode < 6 {
    r6_print_i64(trial(mode))
    mode = mode + 1
  }
  return 0
}
"""
