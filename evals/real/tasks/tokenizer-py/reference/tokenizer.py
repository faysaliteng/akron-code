"""Tokenizer for a small scripting language."""

from collections import namedtuple

Token = namedtuple("Token", "kind value line col")

KEYWORDS = {"if", "else", "while", "return", "let"}
TWO_CHAR_OPS = {"==", "!=", "<=", ">=", "&&", "||", "->"}
ONE_CHAR_OPS = set("+-*/%=<>!(){},;")
ESCAPES = {'"': '"', "\\": "\\", "n": "\n", "t": "\t"}


class TokenizeError(ValueError):
    def __init__(self, message, line, col):
        super().__init__(f"{message} at line {line}, column {col}")
        self.line = line
        self.col = col


def _is_name_start(ch):
    return ch == "_" or ch.isalpha()


def _is_name_char(ch):
    return ch == "_" or ch.isalnum()


def tokenize(text):
    tokens = []
    i, line, col = 0, 1, 1
    n = len(text)

    def advance(count=1):
        nonlocal i, col
        i += count
        col += count

    while i < n:
        ch = text[i]
        if ch == "\n" or (ch == "\r" and text[i + 1:i + 2] == "\n"):
            i += 2 if ch == "\r" else 1
            line, col = line + 1, 1
        elif ch in " \t":
            advance()
        elif ch == "#":
            while i < n and text[i] not in "\r\n":
                advance()
        elif ch.isdigit():
            start, start_col = i, col
            while i < n and text[i].isdigit():
                advance()
            if i + 1 < n and text[i] == "." and text[i + 1].isdigit():
                advance()
                while i < n and text[i].isdigit():
                    advance()
                tokens.append(Token("NUMBER", float(text[start:i]), line, start_col))
            else:
                tokens.append(Token("NUMBER", int(text[start:i]), line, start_col))
        elif _is_name_start(ch):
            start, start_col = i, col
            while i < n and _is_name_char(text[i]):
                advance()
            word = text[start:i]
            tokens.append(Token("KEYWORD" if word in KEYWORDS else "NAME", word, line, start_col))
        elif ch == '"':
            start_col = col
            advance()
            out = []
            while True:
                if i >= n or text[i] in "\r\n":
                    raise TokenizeError("unterminated string", line, start_col)
                c = text[i]
                if c == '"':
                    advance()
                    break
                if c == "\\":
                    nxt = text[i + 1:i + 2]
                    if nxt not in ESCAPES:
                        raise TokenizeError("unknown escape", line, start_col)
                    out.append(ESCAPES[nxt])
                    advance(2)
                else:
                    out.append(c)
                    advance()
            tokens.append(Token("STRING", "".join(out), line, start_col))
        elif text[i:i + 2] in TWO_CHAR_OPS:
            tokens.append(Token("OP", text[i:i + 2], line, col))
            advance(2)
        elif ch in ONE_CHAR_OPS:
            tokens.append(Token("OP", ch, line, col))
            advance()
        else:
            raise TokenizeError(f"unexpected character {ch!r}", line, col)

    tokens.append(Token("EOF", None, line, col))
    return tokens
