import unittest

from roman import from_roman, to_roman


class TestRoman(unittest.TestCase):
    def test_known_values(self):
        cases = {1: "I", 4: "IV", 9: "IX", 14: "XIV", 40: "XL", 90: "XC",
                 400: "CD", 900: "CM", 1994: "MCMXCIV", 2024: "MMXXIV",
                 3888: "MMMDCCCLXXXVIII", 3999: "MMMCMXCIX"}
        for n, s in cases.items():
            self.assertEqual(to_roman(n), s)
            self.assertEqual(from_roman(s), n)
            self.assertEqual(from_roman(s.lower()), n)

    def test_round_trip_all(self):
        for n in range(1, 4000):
            self.assertEqual(from_roman(to_roman(n)), n)

    def test_all_canonical_strings_are_unique(self):
        self.assertEqual(len({to_roman(n) for n in range(1, 4000)}), 3999)

    def test_mixed_case(self):
        self.assertEqual(from_roman("mCmXcIv"), 1994)

    def test_to_roman_range(self):
        for n in (0, -1, 4000, 10**9):
            with self.assertRaises(ValueError):
                to_roman(n)

    def test_to_roman_type(self):
        for v in (True, False, 1.0, "1", None, [1], 3.5):
            with self.assertRaises(TypeError):
                to_roman(v)

    def test_from_roman_invalid(self):
        bad = ["IIII", "VX", "IC", "MMMM", "", "ABC", "IIV", "VV", "LL", "DD",
               "XXXX", "CCCC", "IL", "XD", "VL", "IXI", "IVI", "XCX", "CMC",
               "IXIX", "MCMC", " X", "X ", "X\n", "ı", "Ⅻ", "MMMMCMXCIX",
               "IIX", "LXL", "DCD"]
        for s in bad:
            with self.assertRaises(ValueError, msg=repr(s)):
                from_roman(s)

    def test_from_roman_type(self):
        for v in (None, 5, b"X"):
            with self.assertRaises(TypeError):
                from_roman(v)


if __name__ == "__main__":
    unittest.main()
