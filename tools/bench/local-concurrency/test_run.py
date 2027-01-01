import asyncio
import unittest

import run


class Contract(unittest.TestCase):
    def test_normal(self):
        data = f'100 0 {run.checksum(0)} 5 6 7 1 {run.checksum(1)} 1 2 3'
        self.assertEqual(run.validate(data, 2, False), (100, [5,6,7,1,2,3]))
        for bad in [data[:-2], data+' 2', data.replace(' 1 ', ' 0 ', 1),
                    data.replace(' 5 ', ' -5 '), data.replace(' 6 ', ' 200 '),
                    data.replace(str(run.checksum(0)), '0')]:
            with self.assertRaises(ValueError):
                run.validate(bad, 2, False)

    def test_cancelled(self):
        self.assertEqual(run.validate('100 0 -1', 1, True), (100, []))
        for bad in ('100 0 0', '100 1 -1', '100 0 -1 2', '100 0 -1 0 -1'):
            with self.assertRaises(ValueError):
                run.validate(bad, 1, True)

    def test_workload_caps(self):
        for n, delay, cancel in [(0,0,False),(65,0,False),(1,51,False),(2,0,True)]:
            with self.assertRaises(ValueError):
                asyncio.run(run.batch(None, n, delay, cancel))

    def test_nearest_rank(self):
        rows = [dict(peer='sample', clients=1, delay_ms=0, requests=3, batch_ns=300,
                     release_to_send_ns=200, latency_ns=[1000,2000,3000], VmRSS=5, Threads=2)]
        item, = run.summarize(rows)
        self.assertEqual(item['latency_us'], [2,3,3])
        self.assertEqual(item['median_rps'], 10000000)


if __name__ == '__main__':
    unittest.main()
