import unittest
from decimal import Decimal

from ledger import Account, InsufficientFunds


class TestLedger(unittest.TestCase):
    def test_deposit_and_withdraw(self):
        a = Account("Ann")
        a.deposit("0.10")
        a.deposit("0.20")
        self.assertEqual(a.balance, Decimal("0.30"))
        self.assertEqual(str(a.withdraw(Decimal("0.05"))), "0.25")

    def test_bad_amounts(self):
        a = Account("Ann")
        with self.assertRaises(TypeError):
            a.deposit(0.1)
        with self.assertRaises(ValueError):
            a.deposit("1.005")
        with self.assertRaises(InsufficientFunds):
            a.withdraw("1")
        self.assertEqual(a.history, [])

    def test_transfer(self):
        a, b = Account("Ann"), Account("Bob")
        a.deposit(10)
        a.transfer(b, "2.50")
        self.assertEqual((str(a.balance), str(b.balance)), ("7.50", "2.50"))
        self.assertEqual(b.history[0].kind, "transfer_in")
        with self.assertRaises(ValueError):
            a.transfer(Account("Eve", "EUR"), 1)


if __name__ == "__main__":
    unittest.main()
