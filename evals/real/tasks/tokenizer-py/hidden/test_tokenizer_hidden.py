import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tokenizer import tokenize, TokenizeError


def rows(text):
    return [(t.kind, t.value, t.line, t.col) for t in tokenize(text)]


class T(unittest.TestCase):
    def test_simple_statement(self):
        self.assertEqual(rows("let x = 42 + y_1;"), [
            ("KEYWORD", "let", 1, 1), ("NAME", "x", 1, 5), ("OP", "=", 1, 7), ("NUMBER", 42, 1, 9),
            ("OP", "+", 1, 12), ("NAME", "y_1", 1, 14), ("OP", ";", 1, 17), ("EOF", None, 1, 18),
        ])

    def test_numbers_int_and_float(self):
        values = [t.value for t in tokenize("7 3.25 007 10.0") if t.kind == "NUMBER"]
        self.assertEqual(values, [7, 3.25, 7, 10.0])
        self.assertEqual([type(v) for v in values], [int, float, int, float])

    def test_two_character_operators_win(self):
        ops = [t.value for t in tokenize("a<=b==c!=d>=e->f&&g||h<i>j!k-l") if t.kind == "OP"]
        self.assertEqual(ops, ["<=", "==", "!=", ">=", "->", "&&", "||", "<", ">", "!", "-"])
        self.assertEqual([t.value for t in tokenize("=== = =")][:4], ["==", "=", "=", "="])
        self.assertEqual([t.value for t in tokenize("(){},%*/")][:-1], ["(", ")", "{", "}", ",", "%", "*", "/"])

    def test_strings_and_escapes(self):
        toks = tokenize('s = "a\\"b\\\\c\\nd\\te" + ""')
        strings = [(t.value, t.col) for t in toks if t.kind == "STRING"]
        self.assertEqual(strings, [('a"b\\c\nd\te', 5), ("", 23)])

    def test_comments_whitespace_and_positions(self):
        text = 'x # comment here\n\tif (y)\r\n  return "s" # done\n'
        self.assertEqual(rows(text), [
            ("NAME", "x", 1, 1), ("KEYWORD", "if", 2, 2), ("OP", "(", 2, 5), ("NAME", "y", 2, 6), ("OP", ")", 2, 7),
            ("KEYWORD", "return", 3, 3), ("STRING", "s", 3, 10), ("EOF", None, 4, 1),
        ])

    def test_keywords_only_as_whole_words(self):
        kinds = [(t.kind, t.value) for t in tokenize("iffy if _else else letter while returned")][:-1]
        self.assertEqual(kinds, [("NAME", "iffy"), ("KEYWORD", "if"), ("NAME", "_else"), ("KEYWORD", "else"),
                                 ("NAME", "letter"), ("KEYWORD", "while"), ("NAME", "returned")])

    def test_errors_carry_line_and_column(self):
        cases = [("a = 1\n  b @ 2", 2, 5), ('"abc', 1, 1), ('x = "ab\ncd"', 1, 5), ('ok\n "bad \\q"', 2, 2), ("3.", 1, 2), ("a $", 1, 3)]
        for text, line, col in cases:
            with self.assertRaises(TokenizeError, msg=repr(text)) as cm:
                tokenize(text)
            self.assertEqual((cm.exception.line, cm.exception.col), (line, col), repr(text))
            self.assertIn(f"line {line}, column {col}", str(cm.exception))
        self.assertTrue(issubclass(TokenizeError, ValueError))

    def test_eof_position(self):
        self.assertEqual(rows(""), [("EOF", None, 1, 1)])
        self.assertEqual(rows("ab")[-1], ("EOF", None, 1, 3))
        self.assertEqual(rows("ab\n")[-1], ("EOF", None, 2, 1))
        self.assertEqual(rows("a\r\nb"), [("NAME", "a", 1, 1), ("NAME", "b", 2, 1), ("EOF", None, 2, 2)])


if __name__ == "__main__":
    unittest.main()
