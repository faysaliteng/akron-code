"""Convert between integers and canonical Roman numerals (1..3999)."""

_PAIRS = (
    (1000, "M"), (900, "CM"), (500, "D"), (400, "CD"),
    (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
    (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"),
)
_VALUES = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}


def to_roman(n):
    """Return the canonical Roman numeral for an int n in 1..3999."""
    if not isinstance(n, int) or isinstance(n, bool):
        raise TypeError(f"expected int, got {type(n).__name__}")
    if not 1 <= n <= 3999:
        raise ValueError(f"{n} is out of range (must be 1..3999)")
    parts = []
    for value, symbol in _PAIRS:
        count, n = divmod(n, value)
        parts.append(symbol * count)
    return "".join(parts)


def from_roman(s):
    """Parse a canonical Roman numeral (any case) and return its int value."""
    if not isinstance(s, str):
        raise TypeError(f"expected str, got {type(s).__name__}")
    # Check characters before upper-casing: some non-ASCII letters (e.g. the
    # dotless 'ı') upper-case to ASCII Roman letters.
    if not s or any(ch not in "IVXLCDMivxlcdm" for ch in s):
        raise ValueError(f"invalid Roman numeral: {s!r}")
    upper = s.upper()
    total = 0
    for i, ch in enumerate(upper):
        value = _VALUES[ch]
        if i + 1 < len(upper) and _VALUES[upper[i + 1]] > value:
            total -= value
        else:
            total += value
    # Only accept the canonical spelling: rejects IIII, VX, IC, MMMM, etc.
    if not 1 <= total <= 3999 or to_roman(total) != upper:
        raise ValueError(f"invalid Roman numeral: {s!r}")
    return total
