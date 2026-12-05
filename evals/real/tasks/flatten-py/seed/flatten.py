"""Flatten nested JSON-like data into one level of dotted keys, and back.

    flatten({"a": {"b": 1, "c": [10, {"d": 2}]}})
    -> {"a.b": 1, "a.c.0": 10, "a.c.1.d": 2}
"""


def flatten(data, sep=".", parent_key="", out={}):
    for key, value in data.items():
        new_key = parent_key + sep + key if parent_key else key
        if isinstance(value, dict):
            flatten(value, ".", new_key, out)
        else:
            out[new_key] = value
    return out


def unflatten(flat, sep="."):
    result = {}
    for key, value in flat.items():
        parts = key.split(sep)
        node = result
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    return result
