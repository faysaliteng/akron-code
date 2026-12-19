import copy, os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from flatten import flatten, unflatten


class T(unittest.TestCase):
    def test_calls_do_not_share_state(self):
        self.assertEqual(flatten({"x": {"y": 1}}), {"x.y": 1})
        self.assertEqual(flatten({"z": 2}), {"z": 2})
        first = flatten({"k": 1})
        first["junk"] = True
        self.assertEqual(flatten({"m": 3}), {"m": 3})

    def test_separator_at_every_depth(self):
        self.assertEqual(flatten({"a": {"b": {"c": 1}}, "d": 2}, sep="/"), {"a/b/c": 1, "d": 2})
        self.assertEqual(flatten({"a": [{"b": 1}]}, "__"), {"a__0__b": 1})

    def test_lists_use_indexes(self):
        data = {"a": [10, {"d": 2}, [3, 4]], "b": {"c": [None, True]}}
        self.assertEqual(flatten(data), {"a.0": 10, "a.1.d": 2, "a.2.0": 3, "a.2.1": 4, "b.c.0": None, "b.c.1": True})

    def test_empty_containers_are_kept(self):
        self.assertEqual(flatten({"a": {}, "b": [], "c": {"d": [], "e": {}}, "f": [{}]}), {"a": {}, "b": [], "c.d": [], "c.e": {}, "f.0": {}})
        self.assertEqual(flatten({}), {})

    def test_non_string_keys_and_bad_input(self):
        self.assertEqual(flatten({1: {"x": 2}, None: 3}), {"1.x": 2, "None": 3})
        for bad in ([1, 2], "abc", None, 5):
            with self.assertRaises(TypeError, msg=repr(bad)):
                flatten(bad)

    def test_input_is_not_modified(self):
        data = {"a": {"b": [1, {"c": 2}]}, "d": {}}
        before = copy.deepcopy(data)
        flatten(data)
        unflatten(flatten(data))
        self.assertEqual(data, before)

    def test_unflatten_rebuilds_lists_and_empties(self):
        flat = {"a.0": 10, "a.1.d": 2, "b": {}, "c": [], "e.x": 1, "e.y.0": "z"}
        self.assertEqual(unflatten(flat), {"a": [10, {"d": 2}], "b": {}, "c": [], "e": {"x": 1, "y": ["z"]}})
        self.assertEqual(unflatten({"a/b": 1}, sep="/"), {"a": {"b": 1}})

    def test_round_trip(self):
        doc = {
            "name": "svc", "port": 8080, "tags": ["a", "b"], "empty": {}, "none": [],
            "nested": {"list": [{"k": [1, 2, {"deep": None}]}, [], {}], "flag": False},
            "matrix": [[1, 2], [3, [4, 5]]],
        }
        for sep in (".", "/", "::"):
            self.assertEqual(unflatten(flatten(doc, sep), sep), doc, sep)


if __name__ == "__main__":
    unittest.main()
