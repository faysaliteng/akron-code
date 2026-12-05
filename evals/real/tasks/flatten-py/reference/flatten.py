"""Flatten nested JSON-like data into one level of dotted keys, and back.

    flatten({"a": {"b": 1, "c": [10, {"d": 2}]}})
    -> {"a.b": 1, "a.c.0": 10, "a.c.1.d": 2}
"""


def flatten(data, sep="."):
    if not isinstance(data, dict):
        raise TypeError(f"flatten expects a dict, got {type(data).__name__}")
    out = {}

    def walk(value, prefix):
        if isinstance(value, dict):
            items = [(str(k), v) for k, v in value.items()]
        elif isinstance(value, list):
            items = [(str(i), v) for i, v in enumerate(value)]
        else:
            out[prefix] = value
            return
        if not items and prefix:
            out[prefix] = {} if isinstance(value, dict) else []
            return
        for key, child in items:
            walk(child, f"{prefix}{sep}{key}" if prefix else key)

    walk(data, "")
    return out


def _listify(node):
    """Turn dicts whose keys are exactly "0".."n-1" back into lists, bottom up."""
    if not isinstance(node, dict):
        return node
    fixed = {k: _listify(v) for k, v in node.items()}
    if fixed and sorted(fixed) == sorted(str(i) for i in range(len(fixed))):
        return [fixed[str(i)] for i in range(len(fixed))]
    return fixed


def unflatten(flat, sep="."):
    result = {}
    for key, value in flat.items():
        parts = key.split(sep)
        node = result
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    return {k: _listify(v) for k, v in result.items()}
