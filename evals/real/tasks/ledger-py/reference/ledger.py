"""A small bank-account ledger with exact Decimal money."""

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

CENT = Decimal("0.01")


class InsufficientFunds(ValueError):
    """Raised when a withdrawal or transfer is larger than the balance."""


@dataclass(frozen=True)
class Entry:
    kind: str
    amount: Decimal
    balance: Decimal
    memo: str = ""


def to_amount(value):
    """Validate an int, str or Decimal amount and return it with two places."""
    if isinstance(value, bool) or not isinstance(value, (int, str, Decimal)):
        raise TypeError(f"amount must be int, str or Decimal, not {type(value).__name__}")
    try:
        amount = Decimal(value)
    except InvalidOperation:
        raise ValueError(f"not a number: {value!r}") from None
    if not amount.is_finite():
        raise ValueError(f"not a finite amount: {value!r}")
    if amount <= 0:
        raise ValueError(f"amount must be positive: {value!r}")
    if amount != amount.quantize(CENT):
        raise ValueError(f"more than two decimal places: {value!r}")
    return amount.quantize(CENT)


class Account:
    def __init__(self, owner, currency="USD"):
        self.owner = owner
        self.currency = currency
        self._balance = Decimal("0.00")
        self.history = []

    @property
    def balance(self):
        return self._balance

    def _record(self, kind, amount, memo):
        self._balance = (self._balance + (amount if kind in ("deposit", "transfer_in") else -amount)).quantize(CENT)
        self.history.append(Entry(kind, amount, self._balance, memo))

    def deposit(self, amount, memo=""):
        amount = to_amount(amount)
        self._record("deposit", amount, memo)
        return self._balance

    def withdraw(self, amount, memo=""):
        amount = to_amount(amount)
        if amount > self._balance:
            raise InsufficientFunds(f"balance {self._balance} is less than {amount}")
        self._record("withdrawal", amount, memo)
        return self._balance

    def transfer(self, to, amount, memo=""):
        amount = to_amount(amount)
        if to is self:
            raise ValueError("cannot transfer to the same account")
        if not isinstance(to, Account) or to.currency != self.currency:
            raise ValueError("accounts must use the same currency")
        if amount > self._balance:
            raise InsufficientFunds(f"balance {self._balance} is less than {amount}")
        self._record("transfer_out", amount, memo)
        to._record("transfer_in", amount, memo)
        return self._balance
