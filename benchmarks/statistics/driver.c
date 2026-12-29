#include "abi.h"
#include "cases.h"
#include <stdio.h>
#include <stdlib.h>
#ifdef _WIN32
#include <windows.h>
static U now(void){ LARGE_INTEGER x; QueryPerformanceCounter(&x); return (U)x.QuadPart; }
static U freq(void){ LARGE_INTEGER x; QueryPerformanceFrequency(&x); return (U)x.QuadPart; }
#else
#include <time.h>
static U now(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000000000ull+t.tv_nsec; }
static U freq(void){ return 1000000000ull; }
#endif
SCAN(fuseleaf);SCAN(formleaf);SCAN(cscan);SCAN(rscan);SCAN(cword);SCAN(rword);
FORMAT(formfold);FORMAT(cformat);FORMAT(rformat);
typedef U (ABI *Scan)(U,const Frame*,U*);
typedef U (ABI *Format)(U,const Args*,Text*,const B*);
typedef struct { U status,history[17]; Args args; Text text; } Record;
typedef struct { U fuel; Frame frame; Record want; } Case;
typedef struct { U left; Record rec; U right,echo; } Slot;
enum { COUNT=6, BATCH=2048, WAVES=64 };
static Case rows[ROWS],backup[ROWS];
static Slot outputs[BATCH];
static const Scan scans[]={fuseleaf,formleaf,cscan,rscan,cword,rword};
static const Format formats[]={formfold,formfold,cformat,rformat,cformat,rformat};
static const char *names[]={"#210","#209","C","Rust","C-word","Rust-word"};
static const char *modes[]={"full","scan","format"};

static void reject(int id,int phase,int i){
    fprintf(stderr,"Mismatch %s %s row %d\n",names[id],modes[phase],i);
    exit(2);
}

// Common call boundary. Never use a partial pair after Limit or bad input.
static U execute(Scan scan,Format format,const Case *c,Record *r,int phase){
    if(phase!=2){
        r->status=scan(c->fuel,&c->frame,r->history);
        W status=(W)(r->status>>32);
        if(phase==1 || !status) return UINT64_MAX;
        W n=c->frame.n;
        if(n>256) exit(3);
        U pair=status>65535?0:r->history[n/16];
        r->args.n=n;
        r->args.count=(W)pair;
        r->args.sum=(W)(pair>>32);
        r->args.status=status;
    }
    return format(c->fuel,phase==2?&c->want.args:&r->args,&r->text,pattern);
}

static void verify(const Case *c,const Slot *s,int id,int phase,int i){
    Record want=c->want;
    if(phase==1) memset((B *)&want+144,255,96);
    if(phase==2) memset(&want,255,160);
    if(s->left!=UINT64_MAX || s->right!=UINT64_MAX || s->echo!=want.text.word ||
       memcmp(&s->rec,&want,sizeof want)) reject(id,phase,i);
}

static double measure(int id,int phase,int waves,int fixed){
    Scan scan=scans[id]; Format format=formats[id];
    U elapsed=0;
    for(int w=0;w<waves;w++){
        const Case *batch[BATCH];
        for(int i=0;i<BATCH;i++) batch[i]=&rows[fixed<0?(i+7*w)%HOT:fixed];
        memset(outputs,255,sizeof outputs);
        U start=now();
        for(int i=0;i<BATCH;i++){
            Slot *o=&outputs[i];
            o->echo=execute(scan,format,batch[i],&o->rec,phase);
        }
        elapsed+=now()-start;
        for(int i=0;i<BATCH;i++) verify(batch[i],&outputs[i],id,phase,i);
        if(memcmp(rows,backup,sizeof rows)) exit(4);
    }
    return (double)elapsed*1e9/((double)freq()*waves*BATCH);
}

// Every single-bit padding error must take precedence over fuel
// and leave the entire snapshot array untouched.
static void check_padding(void){
    U empty[17],history[17];
    memset(empty,255,sizeof empty);
    unsigned checks=0;
    for(W n=0;n<256;n++){
        Frame frame={1,0,{0}};
        frame.n=n;
        memset(frame.data,255,n);
        for(W j=n;j<256;j++) for(W bit=0;bit<8;bit++){
            frame.data[j]=(B)(1u<<bit);
            Frame copy=frame;
            for(int id=0;id<COUNT;id++) for(int mode=0;mode<2;mode++){
                memcpy(history,empty,sizeof history);
                if(scans[id](mode?10000:0,&frame,history)!=UINT32_MAX ||
                   memcmp(&frame,&copy,sizeof frame) || memcmp(history,empty,sizeof history)) reject(id,1,j);
                checks++;
            }
            frame.data[j]=0;
        }
    }
    printf("padding checks %u\n",checks);
}

#include "guarded.h"

int main(int argc,char **argv){
    if(sizeof(Case)!=512 || sizeof(Record)!=240 || sizeof(Text)!=80) return 5;
    if(argc==2 && !strcmp(argv[1],"startup")) return 0;
    check_padding();
    FILE *fp=fopen("cases.bin","rb");
    if(!fp || fread(rows,sizeof rows,1,fp)!=1 || fgetc(fp)!=EOF) return 6;
    fclose(fp); memcpy(backup,rows,sizeof rows);
    guard_frames();
    for(int id=0;id<COUNT;id++){
        for(int i=0;i<ROWS;i++){
            Slot o; memset(&o,255,sizeof o);
            int phase=i>=DIRECT?2:0;
            o.echo=execute(scans[id],formats[id],&rows[i],&o.rec,phase);
            verify(&backup[i],&o,id,phase,i);
            if(memcmp(&rows[i],&backup[i],sizeof(Case))) reject(id,phase,i);
        }
        for(int p=0;p<3;p++) measure(id,p,4,-1);
    }
    printf("preflight %d per implementation, %d full inputs, QPC %llu\n",ROWS,HOT,(unsigned long long)freq());
    // Williams design. Every implementation occupies each position once,
    // follows each other implementation once, and reverses on paired rows.
    const int first[]={0,1,5,2,4,3},shift[]={0,3,1,4,2,5};
    const int confirm=argc==2 && !strcmp(argv[1],"confirm");
    const int trials=confirm?12:6;
    const int indices[]={-1,-1,-1,0,13,12,10,1,2,3,11,0,11,10,12};
    const char *labels[]={"full","scan","format","empty","zeros256","nines256","mixed256","one","fifteen","sixteen","thirtyfive",
                          "fullEmpty","full35","fullMixed256","fullNines256"};
    double times[12][15][COUNT];
    for(int t=0;t<trials;t++) for(int j=0;j<15;j++){
        int row=(t+j)%15;
        for(int k=0;k<COUNT;k++){
            int id=(first[k]+shift[t%6])%COUNT;
            if(t>=6) id=COUNT-1-id;
            times[t][row][id]=measure(id,row<3?row:row<11?1:0,row<3?WAVES:WAVES/4,indices[row]);
        }
    }
    for(int t=0;t<trials;t++) for(int j=0;j<15;j++){
        printf("ns %d %s",t,labels[j]);
        for(int k=0;k<COUNT;k++) printf(" %.4f",times[t][j][k]);
        putchar('\n');
    }
    printf("checked %d timed records\n",trials*COUNT*6*BATCH*WAVES);
    return 0;
}
