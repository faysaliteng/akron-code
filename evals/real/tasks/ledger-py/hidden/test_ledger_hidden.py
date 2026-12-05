import os, sys, unittest
from decimal import Decimal
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ledger import Account, InsufficientFunds


def snapshot(acc):
    return (acc.balance, [(e.kind, e.amount, e.balance, e.memo) for e in acc.history])


class T(unittest.TestCase):
    def test_starts_at_zero_with_two_places(self):
        a = Account("Ann")
        self.assertEqual(a.owner, "Ann")
        self.assertEqual(a.currency, "USD")
        self.assertIsInstance(a.balance, Decimal)
        self.assertEqual(str(a.balance), "0.00")
        self.assertEqual(a.history, [])
        self.assertEqual(Account("Bo", "EUR").currency, "EUR")

    def test_deposits_are_exact_for_every_amount_type(self):
        a = Account("Ann")
        for _ in range(3):
            a.deposit("0.10")
        self.assertEqual(a.balance, Decimal("0.30"))
        self.assertEqual(a.deposit(5), Decimal("5.30"))
        a.deposit(Decimal("1.5"))
        self.assertEqual(str(a.balance), "6.80")
        self.assertEqual(str(a.withdraw("0.80")), "6.00")

    def test_float_bool_and_other_types_raise_type_error(self):
        a = Account("Ann")
        a.deposit("10")
        before = snapshot(a)
        for bad in (0.1, 1.0, True, False, None, [1], b"5"):
            with self.assertRaises(TypeError, msg=repr(bad)):
                a.deposit(bad)
            with self.assertRaises(TypeError, msg=repr(bad)):
                a.withdraw(bad)
        self.assertEqual(snapshot(a), before)

    def test_bad_values_raise_value_error(self):
        a = Account("Ann")
        a.deposit("10")
        before = snapshot(a)
        for bad in ("0", "-5", 0, -3, Decimal("-0.01"), "1.005", Decimal("0.001"), "abc", "", "NaN", "Infinity", Decimal("-Infinity")):
            with self.assertRaises(ValueError, msg=repr(bad)):
                a.deposit(bad)
            with self.assertRaises(ValueError, msg=repr(bad)):
                a.withdraw(bad)
        self.assertEqual(snapshot(a), before)

    def test_overdraft_raises_and_changes_nothing(self):
        a = Account("Ann")
        a.deposit("10.00")
        before = snapshot(a)
        with self.assertRaises(InsufficientFunds):
            a.withdraw("10.01")
        self.assertTrue(issubclass(InsufficientFunds, ValueError))
        self.assertEqual(snapshot(a), before)
        self.assertEqual(str(a.withdraw("10.00")), "0.00")

    def test_history_entries(self):
        a = Account("Ann")
        a.deposit("100", "salary")
        a.withdraw(Decimal("20.5"))
        kinds = [(e.kind, str(e.amount), str(e.balance), e.memo) for e in a.history]
        self.assertEqual(kinds, [("deposit", "100.00", "100.00", "salary"), ("withdrawal", "20.50", "79.50", "")])

    def test_transfer_moves_money_and_records_both_sides(self):
        a, b = Account("Ann"), Account("Bob")
        a.deposit("50")
        a.transfer(b, "12.34", "rent")
        self.assertEqual(str(a.balance), "37.66")
        self.assertEqual(str(b.balance), "12.34")
        self.assertEqual([(e.kind, str(e.amount), str(e.balance), e.memo) for e in a.history][-1], ("transfer_out", "12.34", "37.66", "rent"))
        self.assertEqual([(e.kind, str(e.amount), str(e.balance), e.memo) for e in b.history], [("transfer_in", "12.34", "12.34", "rent")])

    def test_failed_transfers_change_nothing(self):
        a, b, e = Account("Ann"), Account("Bob"), Account("Eve", "EUR")
        a.deposit("5")
        before = (snapshot(a), snapshot(b), snapshot(e))
        with self.assertRaises(ValueError):
            a.transfer(e, "1")
        with self.assertRaises(ValueError):
            a.transfer(a, "1")
        with self.assertRaises(InsufficientFunds):
            a.transfer(b, "5.01")
        with self.assertRaises(TypeError):
            a.transfer(b, 1.5)
        with self.assertRaises(ValueError):
            a.transfer(b, "0")
        self.assertEqual((snapshot(a), snapshot(b), snapshot(e)), before)


if __name__ == "__main__":
    unittest.main()
