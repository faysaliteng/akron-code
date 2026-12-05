import unittest

from flatten import flatten, unflatten


class TestFlatten(unittest.TestCase):
    def test_nested_dicts(self):
        self.assertEqual(flatten({"a": {"b": 1, "c": {"d": 2}}, "e": 3}), {"a.b": 1, "a.c.d": 2, "e": 3})

    def test_each_call_starts_fresh(self):
        flatten({"x": 1})
        self.assertEqual(flatten({"y": 2}), {"y": 2})

    def test_unflatten(self):
        self.assertEqual(unflatten({"a.b": 1, "e": 3}), {"a": {"b": 1}, "e": 3})

    def test_separator_lists_and_empties(self):
        self.assertEqual(flatten({"a": {"b": [1, {}]}, "c": []}, sep="/"), {"a/b/0": 1, "a/b/1": {}, "c": []})

    def test_round_trip(self):
        doc = {"a": [1, {"b": []}], "c": {}}
        self.assertEqual(unflatten(flatten(doc)), doc)

    def test_not_a_dict(self):
        with self.assertRaises(TypeError):
            flatten([1])


if __name__ == "__main__":
    unittest.main()
