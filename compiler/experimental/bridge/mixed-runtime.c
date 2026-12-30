// Test-local Linux x64 binding of the five existing services. A fresh
// process owns one frame, one bounded stack suffix and one output record.
#include <stdint.h>
#include <unistd.h>
#include <string.h>

enum { extent=8208, size=18, loop=24389253, cond=550 };
static unsigned char frame[extent], output[size], base, capacity;
static int32_t cells[4096+size], trace[8][6];
static unsigned length, cursor, attempts, writes, step;
static int pending;
static void check(int ok) { if (!ok) _exit(2); }
_Noreturn void runelle_abort(int status) { _exit(status ? status : 1); }

int32_t runelle_read(void) {
    check(++attempts <= 8195);
    if (cursor < length) return frame[12+cursor++];
    if (frame[6]) _exit(3);
    return -1;
}
int32_t runelle_write(unsigned value) {
    check(writes < size && value <= 255 && cells[7] == base);
    output[writes++] = value;
    return 0;
}
static void allowed(unsigned i) {
    check(i <= 9 || i == 14 || i == 15 || i == 16 || i == 40 ||
          i == 60 || i == 80 || (i >= 3800+base && i <= 3928) ||
          (i >= 4096 && i < 4096+capacity));
}
int32_t runelle_get(unsigned i) {
    if (i >= 99 && i <= 228) {
        check(i >= 100+base && i < 100+cells[7]);
    } else allowed(i);
    return cells[i];
}
// Type the pinned transition sequence independently of the probe. A
// slot is unreadable before its matching sp increment or after its pop.
static void transition(int next) {
    int sp=cells[7];
    check(step < 8 && next >= base && next <= 128);
    int push=step < 3 || step == 6;
    check(pending == push && next == sp+(push ? 1 : -1));
    int slot=cells[100+(push ? sp : next)];
    if (step == 1 || step == 4) check(slot == loop || slot == cond);
    else if (step == 2 || step == 3) check(slot == 9);
    else if (step >= 6) check(cells[14] == cond && slot == 14);
    else check(slot == 0);
    int32_t event[]={next,slot,cells[3],cells[1],cells[0],cells[2]};
    memcpy(trace[step++],event,sizeof event);
    pending=0;
}
int32_t runelle_put(unsigned i,int32_t value) {
    if (i >= 100 && i < 228) {
        check(!pending && cells[7] < 128 && i == 100+cells[7]);
        pending=1;
    } else {
        allowed(i);
        if (i == 7) transition(value);
        if (i == 3) check(value >= 0 && value <= capacity);
    }
    cells[i]=value;
    return 0;
}
_Noreturn void mixed_done(int status) {
    check(status == 0 && !pending && cells[7] == base && writes == size);
    check(step == (cells[14] == loop ? 6 : 8));
    check(cursor == length && attempts == length+1 && cells[2] == (int)attempts);
    unsigned char record[size+sizeof trace];
    unsigned n=size+step*sizeof trace[0];
    memcpy(record,output,size);
    memcpy(record+size,trace,n-size);
    _exit(write(1,record,n) == n ? 0 : 3);
}
extern _Noreturn void runelle_start(void);
int main(void) {
    unsigned char wire[extent+3];
    unsigned got=0;
    while (got < sizeof wire) {
        ssize_t n=read(0,wire+got,sizeof wire-got);
        if (n < 0) return 3;
        if (!n) break;
        got+=n;
    }
    check(got == extent+2);
    base=wire[0]; capacity=wire[1];
    check(base <= 128 && capacity <= size);
    cells[7]=base;
    memcpy(frame,wire+2,extent);
    check(!memcmp(frame,"RNSB\1\1",6) && (frame[6]==0 || frame[6]==3));
    check(!frame[7] && !frame[10] && !frame[11]);
    length=frame[8]+256u*frame[9];
    check(length <= 8193u+(length && frame[12]>=1 && frame[12]<=3));
    for (unsigned i=12+length;i<extent;i++) check(!frame[i]);
    runelle_start();
}
