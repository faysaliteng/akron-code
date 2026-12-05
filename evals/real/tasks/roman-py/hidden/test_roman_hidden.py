import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from roman import to_roman, from_roman

class T(unittest.TestCase):
    def test_known(self):
        for n, s in [(1, 'I'), (4, 'IV'), (9, 'IX'), (14, 'XIV'), (40, 'XL'), (90, 'XC'), (400, 'CD'), (1994, 'MCMXCIV'), (2026, 'MMXXVI'), (3999, 'MMMCMXCIX')]:
            self.assertEqual(to_roman(n), s)
            self.assertEqual(from_roman(s), n)
    def test_round_trip(self):
        for n in range(1, 4000):
            self.assertEqual(from_roman(to_roman(n)), n)
    def test_range_and_types(self):
        for bad in (0, -1, 4000):
            with self.assertRaises(ValueError): to_roman(bad)
        for bad in (1.0, '5', True, None):
            with self.assertRaises(TypeError): to_roman(bad)
    def test_lower_case(self):
        self.assertEqual(from_roman('mcmxciv'), 1994)
    def test_invalid(self):
        for bad in ('IIII', 'VX', 'IC', 'MMMM', '', 'ABC', 'VV', 'XM', 'IIV'):
            with self.assertRaises(ValueError, msg=bad): from_roman(bad)

if __name__ == '__main__':
    unittest.main()
