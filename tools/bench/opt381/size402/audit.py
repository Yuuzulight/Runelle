"""Check direct x64 control transfers and compiler call relocations in trusted .o files."""
import re
import subprocess
import sys
from collections import Counter


def audit(path):
    listing = subprocess.check_output(['objdump', '-dw', path], text=True)
    ins = {}
    for line in listing.splitlines():
        fields = line.split('\t')
        if len(fields) >= 3 and re.fullmatch(r'\s*[\da-f]+:', fields[0]):
            ins[int(fields[0][:-1], 16)] = bytes.fromhex(fields[1]), fields[2]
    assert ins and all('(bad)' not in text for _, text in ins.values())
    counts = Counter()
    for pc, (data, text) in ins.items():
        if data[0] in (0xe8, 0xe9, 0xeb) or 0x70 <= data[0] <= 0x7f or (
                data[0] == 15 and 0x80 <= data[1] <= 0x8f):
            width = 1 if data[0] == 0xeb or 0x70 <= data[0] <= 0x7f else 4
            assert len(data) == width + 1 + (data[0] == 15)
            target = pc + len(data) + int.from_bytes(data[-width:], 'little', signed=True)
            assert target in ins and int(text.split()[1], 16) == target, (pc, text)
            name = 'call' if data[0] == 0xe8 else 'jmp' if data[0] in (0xe9, 0xeb) else 'jcc'
            counts[name + str(width * 8)] += 1
            if data[0] == 0x70:
                assert target < pc and ins[target][0][:2] == b'\x0f\x80'
                counts['paired_jo'] += 1
    relocs = subprocess.check_output(['readelf', '-Wr', path], text=True)
    names = []
    for line in relocs.splitlines():
        if 'R_X86_64_' in line:
            off, _, kind, _, symbol, sign, addend = line.split()
            assert kind == 'R_X86_64_PLT32' and sign + addend == '-4'
            assert ins[int(off, 16) - 1][0][0] == 0xe8
            names.append(symbol)
    assert names
    print(path, dict(counts), 'callsites with external relocations', len(names))
    return names


if __name__ == '__main__':
    before, after = sys.argv[1:]
    original = audit(before)
    current = audit(after)
    assert original == current, 'changed external call order'
