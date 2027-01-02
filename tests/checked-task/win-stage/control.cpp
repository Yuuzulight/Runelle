#include "receipt.hpp"
#include <fstream>
#include <iostream>
#include <iterator>

std::string bytes(const char* p) {
    std::ifstream f(p,std::ios::binary);
    if(!f) throw std::runtime_error("input");
    return std::string(std::istreambuf_iterator<char>(f),std::istreambuf_iterator<char>());
}

int main(int argc,char** argv) {
    if(argc!=3) return 2;
    auto a=bytes(argv[1]), b=bytes(argv[2]);
    std::cout<<stage::receipt(a,b);
    for(int i=0;i<4;i++) {
        auto x=a, y=b;
        if(i==0) x.replace(x.find("msft"),4,"sysv");
        if(i==1) x.push_back(0);
        if(i==2) y.replace(y.find("declaration-only"),16,"checked");
        if(i==3) y.clear();
        try { stage::receipt(x,y); return 1; }
        catch(const std::runtime_error&) {}
    }
    std::cout<<"PASS four receipt denials\n";
}
