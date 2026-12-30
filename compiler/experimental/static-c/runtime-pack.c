// Appended only to the reviewed pair.c translation unit for wasm32.
// Keep the aggregate private to C. The sole scalar export has no pointers.
uint64_t parts_word(int32_t x, int32_t y) {
    if (y < INT16_MIN || y > INT16_MAX) __builtin_trap();
    struct DivParts p = runelle_demo_parts(x, (int16_t)y);
    return (uint32_t)p.quotient | ((uint64_t)(uint16_t)p.remainder << 32)
        | ((uint64_t)p.status << 48);
}
