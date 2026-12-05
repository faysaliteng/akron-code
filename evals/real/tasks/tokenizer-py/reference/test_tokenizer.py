import unittest

from tokenizer import TokenizeError, tokenize


class TestTokenizer(unittest.TestCase):
    def test_kinds(self):
        toks = tokenize('if x >= 1.5 { return "ok\\n" } # done')
        self.assertEqual([t.kind for t in toks], ["KEYWORD", "NAME", "OP", "NUMBER", "OP", "KEYWORD", "STRING", "OP", "EOF"])
        self.assertEqual(toks[3].value, 1.5)
        self.assertEqual(toks[6].value, "ok\n")

    def test_positions(self):
        toks = tokenize("a\n  b")
        self.assertEqual([(t.line, t.col) for t in toks], [(1, 1), (2, 3), (2, 4)])

    def test_errors(self):
        with self.assertRaises(TokenizeError) as cm:
            tokenize("x = @")
        self.assertEqual((cm.exception.line, cm.exception.col), (1, 5))
        with self.assertRaises(TokenizeError):
            tokenize('"open')


if __name__ == "__main__":
    unittest.main()
