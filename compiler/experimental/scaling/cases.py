"""Fixed closed-source parameter sweep based on sum.runelle."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
# Number of conditional contributions, contributions per function, iterations.
SHAPES = {'sum': (1, 1, 10), 'small': (8, 1, 10), 'medium': (32, 1, 10),
          'wide': (64, 1, 10), 'dense': (256, 32, 3)}


def balanced(items, combine):
    if len(items) == 1:
        return items[0]
    n = len(items)//2
    return combine(balanced(items[:n], combine), balanced(items[n:], combine))


def generate(name, fault=None):
    width, group, count = SHAPES[name]
    seed = 2147483647 if fault == 'Overflow' else 0
    if fault == 'Limit':
        count = 10000
    # The first threshold is the one in the repository fixture.
    thresholds = [5 if j == 0 else 1 + j%9 for j in range(width)]
    expected = fault or str(sum(i for i in range(count) for t in thresholds if i < t))
    funcs = []

    def fn(body):
        label = f'f{len(funcs)}'
        funcs.append((label, body))
        return (label, 'i')

    def add(a,b):
        return ('add',a,b)

    leaves = [('choose', ('lt','i',str(t)), 'i', '0') for t in thresholds]
    if name == 'sum':
        term = leaves[0]
    else:
        groups = [fn(balanced(leaves[j:j+group],add)) for j in range(0,width,group)]
        term = balanced(groups, lambda a,b: fn(add(a,b)))
    step = add('sum',term)

    def show(e):
        return e if isinstance(e,str) else e[0]+'('+','.join(map(show,e[1:]))+')'

    original = (ROOT/'sum.runelle').read_text()
    if name == 'sum':
        src = original.replace('repeat(10, 0,', f'repeat({count}, {seed},')
    else:
        src = original.split('fn step')[0]
        src += ''.join(f'fn {label}(i:Int)->Int{{return {show(body)}}}\n'
                       for label,body in funcs)
        src += f'fn step(sum:Int,i:Int)->Int{{return {show(step)}}}\n'
        src += f'return repeat({count},{seed},step)\n'
    assert len(src.encode('ascii')) <= 8192
    return src, control(funcs,step,count,seed,False), control(funcs,step,count,seed,True), expected


def control(funcs, step, count, seed, rust):
    # Straight-line temporaries enforce left-to-right operand evaluation.
    # The only conditional is choose, with two trivial parameter arms.
    if rust:
        out = ['''type R = Result<i32,i64>;
const LIMIT:i64 = 2147483650;
fn tick(f:&mut u32)->Result<(),i64>{*f=f.checked_sub(1).ok_or(LIMIT)?; Ok(())}
fn choose(f:&mut u32,flag:bool,a:i32,b:i32)->R{
    tick(f)?; tick(f)?; tick(f)?; Ok(if flag {a} else {b})
}''']
    else:
        out = ['''#include <stdint.h>
#include <stdbool.h>
#define LIMIT 2147483650LL
#define TICK() do {if (!*f) return LIMIT; --*f;} while (0)
static int64_t choose(uint32_t *f, bool flag, int32_t a, int32_t b){
    TICK(); TICK(); TICK(); return flag ? a : b;
}''']
    tick = 'tick(f)?;' if rust else 'TICK();'
    for label,body in funcs+[('step',step)]:
        acc = label == 'step'
        if rust:
            out.append(f'fn {label}(f:&mut u32,'+('sum:i32,' if acc else '')+'i:i32)->R{')
        else:
            out.append(f'static int64_t {label}(uint32_t *f,'+('int32_t sum,' if acc else '')+'int32_t i){')

        def emit(e):
            out.append(tick)
            if isinstance(e,str):
                return e
            args = [emit(x) for x in e[1:]]
            tmp = f'v{len(out)}'
            if e[0] == 'lt':
                expr = args[0]+' < '+args[1]
                out.append(('let ' if rust else 'bool ')+tmp+' = '+expr+';')
            elif e[0] == 'add':
                a,b = args
                if rust:
                    out.append(f'let {tmp} = {a}.checked_add({b}).ok_or(2147483648i64)?;')
                else:
                    out.append(f'int32_t {tmp}; if (__builtin_add_overflow({a},{b},&{tmp})) return 2147483648LL;')
            else:
                expr = e[0]+'(f,'+','.join(args)+')'
                if rust:
                    out.append(f'let {tmp} = {expr}?;')
                else:
                    out.append(f'int64_t r{tmp} = {expr}; if (r{tmp} > INT32_MAX) return r{tmp}; int32_t {tmp} = (int32_t)r{tmp};')
            return tmp

        result = emit(body)
        out.append(('Ok('+result+')' if rust else 'return '+result+';')+'}')
    if rust:
        out.append('''fn fold(f:&mut u32)->R{
    tick(f)?; tick(f)?; let n:i32=COUNT;
    tick(f)?; let mut x:i32=SEED;
    if !(0..=10000).contains(&n){return Err(LIMIT)}
    for i in 0..n {x=step(f,x,i)?;}
    Ok(x)
}
#[no_mangle] pub extern "C" fn execute()->i64{
    fold(&mut 10000).map(i64::from).unwrap_or_else(|v|v)
}''')
        host = (Path(__file__).parent/'../build-study/fold.rs').read_text()
        out.append('fn main()'+host.split('fn main()')[1])
    else:
        out.append('''int64_t execute(void){
    uint32_t fuel=10000, *f=&fuel;
    TICK(); TICK(); int32_t n=COUNT;
    TICK(); int32_t x=SEED;
    if ((uint32_t)n>10000) return LIMIT;
    for(int32_t i=0;i<n;i++){
        int64_t y=step(f,x,i);
        if(y>INT32_MAX) return y;
        x=(int32_t)y;
    }
    return x;
}''')
    return '\n'.join(out).replace('COUNT',str(count)).replace('SEED',str(seed))
