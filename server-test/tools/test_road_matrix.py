import json
import tempfile
import unittest
from pathlib import Path

from road_matrix import LocalGraph, build


class RoutingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.file = self.directory / "result.json"

    def write(self, data):
        self.file.write_text(json.dumps(data), encoding="utf-8")

    def test_graph_uses_road_shape_and_rejects_forbidden_turns(self):
        nodes = [{"type": "node", "id": i, "lon": x, "lat": y}
                 for i, x, y in [(1, 0, 0), (2, 0.001, 0), (3, 0.001, 0.001)]]
        ways = [{"type": "way", "id": i, "nodes": [i, i+1],
                 "tags": {"oneway": "yes", "highway": "primary"}} for i in [1, 2]]
        params = {"speed_kmh": 20, "maxweight": 18}
        self.write({"elements": nodes + ways})
        graph = LocalGraph(self.file, params)
        path = graph.route({"nodes": [1, 3]})
        self.assertEqual((path["meters"], path["seconds"]), (222, 41))
        self.assertEqual(path["ways"], [1, 2])
        with self.assertRaises(ValueError):
            graph.route({"nodes": [3, 1]})
        turn = {"type": "relation", "tags": {"type": "restriction", "restriction": "no_left_turn"},
                "members": [{"role": "from", "type": "way", "ref": 1},
                            {"role": "to", "type": "way", "ref": 2},
                            {"role": "via", "type": "node", "ref": 2}]}
        self.write({"elements": nodes + ways + [turn]})
        with self.assertRaises(ValueError):
            LocalGraph(self.file, params).route({"nodes": [1, 3]})
        turn["members"].pop()
        self.write({"elements": nodes + ways + [turn]})
        with self.assertRaises(ValueError):
            LocalGraph(self.file, params).route({"nodes": [1, 3]})
        for limit in [{"bus": "no"}, {"maxweight": "8"}, {"access": "private"}]:
            ways[0]["tags"] = {"highway": "primary", **limit}
            self.write({"elements": nodes + ways})
            with self.assertRaises(ValueError):
                LocalGraph(self.file, params).route({"nodes": [1, 3]})

    def test_provider_units_and_quality(self):
        shape = {"type": "LineString", "coordinates": [[10, 20], [11, 20]]}
        for provider, response in [
            ("osrm", {"code": "Ok", "routes": [{"geometry": shape, "distance": 1720, "duration": 234.5}]}),
            ("valhalla", {"trip": {"status": 0, "units": "kilometers", "legs": [{"shape": shape}],
                                  "summary": {"length": 1.72, "time": 234.5}}}),
        ]:
            self.write(response)
            config = {"manifest": {"quality": "verified", "kind": "matrix",
                                   "routing": {"provider": provider, "profile": "bus"}},
                      "pairs": [{"id": "p", "from": "a", "to": "b", "response": "result.json"}]}
            result = build(config, self.directory)
            row = result["features"][0]
            self.assertEqual(result["manifest"]["quality"], "estimate")
            self.assertEqual((row["meters"], row["seconds"], row["time_basis"]), (1720, 235, "model"))
            self.assertEqual(row["geometry"], shape)
