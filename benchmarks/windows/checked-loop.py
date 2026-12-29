def checked(n: int) -> int:
    if not -(2**31) <= n <= 2**31 - 1:
        raise OverflowError(n)
    return n

x = 7
for i in range(512):
    if i < 256:
        x = checked(x + checked(i * 3))
    else:
        # i is nonnegative; floor division equals truncation toward zero.
        x = checked(x - i // 3)
print(x)
