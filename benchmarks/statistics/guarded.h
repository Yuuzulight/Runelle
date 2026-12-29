// Place each exact preflight frame against both boundaries, read only.
// Only the middle page is accessible. No executable pages are allocated.
#ifndef _WIN32
#include <sys/mman.h>
#include <unistd.h>
#endif
static void guard_frames(void){
#ifdef _WIN32
    SYSTEM_INFO info; GetSystemInfo(&info);
    size_t page=info.dwPageSize;
    B *base=VirtualAlloc(NULL,3*page,MEM_RESERVE|MEM_COMMIT,PAGE_NOACCESS);
    if(!base) exit(7);
    DWORD old;
#else
    size_t page=(size_t)sysconf(_SC_PAGESIZE);
    B *base=mmap(NULL,3*page,PROT_NONE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
    if(base==MAP_FAILED) exit(7);
#endif
    if(page<sizeof(Frame)) exit(7);
    unsigned checks=0;
    for(int side=0;side<2;side++) for(int i=0;i<DIRECT;i++){
        const Case *c=&rows[i];
        Frame *frame=(Frame*)(base+page+(side?page-sizeof(Frame):0));
#ifdef _WIN32
        if(!VirtualProtect(base+page,page,PAGE_READWRITE,&old)) exit(7);
#else
        if(mprotect(base+page,page,PROT_READ|PROT_WRITE)) exit(7);
#endif
        memcpy(frame,&c->frame,sizeof(Frame));
#ifdef _WIN32
        if(!VirtualProtect(base+page,page,PAGE_READONLY,&old)) exit(7);
#else
        if(mprotect(base+page,page,PROT_READ)) exit(7);
#endif
        for(int id=0;id<COUNT;id++){
            U history[17];memset(history,255,sizeof history);
            if(scans[id](c->fuel,frame,history)!=c->want.status ||
               memcmp(history,c->want.history,sizeof history)) reject(id,1,i);
            checks++;
        }
    }
#ifdef _WIN32
    if(!VirtualFree(base,0,MEM_RELEASE)) exit(7);
#else
    if(munmap(base,3*page)) exit(7);
#endif
    printf("guarded checks %u\n",checks);
}
