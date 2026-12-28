"""Synthetic-only paired design checks. No process execution."""
import math
import random
import statistics as stats
import unittest


def plan(mode, baseline):
    if mode not in ('fresh', 'resident') or baseline not in ('python', 'node'):
        raise ValueError('unmatched mode or baseline')
    return [(mode, baseline, control, block, slot, 'runelle' if control == 'AA' else arm)
            for control in ('AA', 'AB') for block in range(10)
            for slot, arm in enumerate(('runelle', baseline, baseline, 'runelle'))
            ]


def summarize(mode, baseline, rows):
    # AA middle slots are aliases of the same executable as the outer slots.
    expected = plan(mode, baseline)
    if [key for key, _, _ in rows] != expected:
        raise ValueError('incomplete or reordered series')
    if any(not ok or not math.isfinite(value) or value <= 0 for _, value, ok in rows):
        raise ValueError('failed oracle or bad sample')
    rng = random.Random(209)
    result = {}
    for kind in ('AA', 'AB'):
        values = [v for key, v, _ in rows if key[2] == kind]
        ratios = [(a + d) / (b + c) for a, b, c, d in
                  zip(*[iter(values)] * 4, strict=True)]
        boot = sorted(stats.median(rng.choices(ratios, k=10)) for _ in range(2000))
        result[kind] = (stats.median(ratios), boot[49], boot[1949])
    _, low, high = result['AA']
    if not low <= 1 <= high or low < .95 or high > 1.05:
        raise ValueError('inconclusive control')
    return result


class Controls(unittest.TestCase):
    def test_pairs(self):
        for mode in ('fresh', 'resident'):
            for base in ('python', 'node'):
                rows = [(key, 2 if key[2] == 'AB' and key[-1] == 'runelle' else 1, True)
                        for key in plan(mode, base)]
                self.assertEqual(summarize(mode, base, rows)['AB'], (2, 2, 2))
                for bad in [rows[:-1], rows[::-1], [(rows[0][0], 1, False)] + rows[1:],
                            [(key, 3 if key[-2] in (0, 3) else 1, ok)
                             for key, _, ok in rows]]:
                    with self.assertRaises(ValueError):
                        summarize(mode, base, bad)


if __name__ == '__main__':
    unittest.main()
