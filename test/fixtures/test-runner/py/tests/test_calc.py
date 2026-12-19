import pytest


def sub(a, b):
    return a - b


def test_add():
    assert 1 + 1 == 2


def test_sub_broken():
    assert sub(1, 1) == 1


class TestCalc:
    def test_mul(self):
        assert 2 * 3 == 6

    @pytest.mark.skip(reason="later")
    def test_div(self):
        assert 1 / 1 == 1
