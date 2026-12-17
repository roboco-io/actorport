"""Independent RFC 0001 corpus check using the standard JSON decoder hooks."""
import json
from pathlib import Path


class Reject(Exception):
    pass


def integer(token):
    if token == "-0":
        raise Reject("number")
    if len(token) > 17 or abs(int(token)) > 9007199254740991:
        raise Reject("range")
    return int(token)


def fractional(token):
    raise Reject("number")


def invalid(token):
    raise Reject("syntax")


def members(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Reject("duplicate")
        result[key] = value
    return result


def ordered(value, depth=0):
    if not isinstance(value, (list, dict)):
        return value
    if depth >= 64:
        raise Reject("depth")
    if len(value) > 65536:
        raise Reject("collection")
    if isinstance(value, list):
        return [ordered(v, depth + 1) for v in value]
    keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
    return {k: ordered(value[k], depth + 1) for k in keys}


def check(data):
    if len(data) > 16777216:
        return "error", "size"
    try:
        value = json.loads(data.decode("utf-8"), parse_int=integer,
                           parse_float=fractional, parse_constant=invalid,
                           object_pairs_hook=members)
        output = json.dumps(ordered(value), ensure_ascii=False, separators=(",", ":"))
        return "canonical", output.encode("utf-8")
    except Reject as error:
        return "error", str(error)
    except UnicodeDecodeError:
        return "error", "utf8"
    except UnicodeEncodeError:
        return "error", "unicode"
    except json.JSONDecodeError:
        return "error", "syntax"
    except RecursionError:
        return "error", "depth"


def expand(parts):
    return "".join(p if isinstance(p, str) else p[0] * p[1] for p in parts).encode()


if __name__ == "__main__":
    cases = Path(__file__).with_name("integer-1.json")
    for case in json.loads(cases.read_bytes()):
        data = bytes.fromhex(case["hex"]) if "hex" in case else expand(case["raw"])
        expected = (("error", case["error"]) if "error" in case
                    else ("canonical", expand(case["canonical"])))
        if check(data) != expected:
            raise SystemExit(f"Python mismatch in {case['id']}")
