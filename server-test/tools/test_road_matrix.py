import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from map_context import reference, connections, backdrop
from route_preview import projection, topology
from store_osm import publish_input
from road_matrix import LocalGraph, build, diagnose, write_json_atomic


class RoutingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.file = self.directory / "result.json"

    def write(self, data):
        self.file.write_text(json.dumps(data), encoding="utf-8")

    def test_preview_keeps_right_side_and_blocks_located_incomplete_turn(self):
        a, b = [0, 0], [0.001, 0]
        self.assertIsNotNone(projection([0.0005, -0.0001], a, b))
        self.assertIsNone(projection([0.0005, -0.0001], b, a))
        items = [{"type": "node", "id": n, "lon": n / 1000, "lat": 0} for n in range(1, 5)]
        items.append({"type": "way", "id": 9, "nodes": [1, 2, 3, 4], "tags": {"highway": "primary"}})
        items.append({"type": "relation", "id": 12, "tags": {"type": "restriction", "restriction": "no_u_turn"},
                      "members": [{"role": "via", "type": "node", "ref": 3}]})
        graph = LocalGraph({"elements": items}, {"speed_kmh": 20})
        self.assertIn(3, graph.closed)
        self.assertEqual(graph.warnings[0]["nodes"], [3])
        stops = [{"kind": "stop", "points": [[0.0015, -0.0001]], "id": "node/55", "name": "Площадь"}]
        table = topology(graph, stops)
        self.assertEqual(table["matches"]["площадь"][0][2], "node/55")
        self.assertEqual(table["edges"][0][2], [])
        second = dict(stops[0], id="node/56", points=[[0.0017, -0.0001]])
        for order in ([second, *stops], [*stops, second]):
            options = topology(graph, order)["matches"]["площадь"]
            self.assertCountEqual([row[2] for row in options], ["node/55", "node/56"])
        self.assertEqual(topology(graph, [])["edges"], [])
        items[-1]["members"] = []
        with self.assertRaisesRegex(ValueError, "Cannot locate"):
            LocalGraph({"elements": items}, {"speed_kmh": 20})

    def test_invalid_places_fail_before_publication(self):
        with self.assertRaisesRegex(ValueError, "node/82"):
            publish_input({"places": [{"kind": "stop", "id": "node/82"}]})
        for bad in [None, [], {}, {"places": None}, {"places": [None]}, {"places": [{}]},
                    {"places": [{"kind": "stop", "id": "node/1"}]}]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                publish_input(bad)

    def test_external_relation_keeps_gaps_and_unambiguous_lookup_ids(self):
        items = [{"type": "node", "id": n, "lon": n / 1000, "lat": 53,
                  "tags": {"name": "Площадь", "highway": "bus_stop"}} for n in range(1, 5)]
        items.extend({"type": "way", "id": i, "nodes": [i, i + 1], "tags": {"highway": "primary"}}
                     for i in (1, 3))
        items.append({"type": "relation", "id": 8, "tags": {"route": "bus", "name": "А — Б", "ref": "1"},
                      "members": [{"type": "way", "ref": i, "role": ""} for i in (1, 3)]})
        data = {"osm3s": {"timestamp_osm_base": "2026-01-01T00:00:00Z"}, "elements": items}
        places, routes = reference(data)
        self.assertEqual(len({p["id"] for p in places}), 4)
        self.assertEqual(routes[0]["gaps"], 1)
        self.assertEqual(len(routes[0]["segments"]), 2)
        self.write(data)
        self.assertEqual(len(backdrop(self.file, [self.file])["roads"]), 2)
        items.pop(0)
        with self.assertRaisesRegex(ValueError, "coordinates"):
            reference(data)

    def test_preview_uses_bus_paths_only_and_keeps_unavailable_direction(self):
        items = [{"type": "node", "id": n, "lon": n / 1000, "lat": 53} for n in (1, 2, 3)]
        items.append({"type": "way", "id": 4, "nodes": [1, 2, 3],
                      "tags": {"oneway": "yes", "highway": "primary"}})
        self.write({"osm3s": {"timestamp_osm_base": "2026-01-01T00:00:00Z"}, "elements": items})
        config = {"manifest": {"kind": "matrix", "routing": {
            "provider": "osm-local", "profile": "bus", "speed_kmh": 20}},
            "pairs": [{"nodes": [1, 3], "id": "private-key"}, {"nodes": [3, 1]}]}
        for purpose in ("transfer", "dispatch", "return"):
            config["pairs"][0]["purpose"] = purpose
            with self.assertRaisesRegex(ValueError, "private-depot"):
                connections(config, self.file, None)
        del config["pairs"][0]["purpose"]
        result = connections(config, self.file, None, private=True)
        direct, reverse = result["links"]
        self.assertNotIn("private-key", json.dumps(result))
        self.assertEqual(len(direct["points"]), 3)
        self.assertGreater(direct["meters"], 0)
        self.assertIn("reason", reverse)
        self.assertNotIn("meters", reverse)
        config["pairs"][0]["to_address"] = {"object": "way/45"}
        with self.assertRaisesRegex(ValueError, "private-depot"):
            connections(config, self.file, None)
        del config["pairs"][0]["to_address"]
        config["pairs"].append({"nodes": [1, 3]})
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            connections(config, self.file, None, private=True)

    def test_wrong_arrival_can_continue_around_loop_but_not_through_gate(self):
        items = [{"type": "node", "id": n, "lon": n / 1000, "lat": 53} for n in range(4)]
        items.append({"type": "way", "id": 9, "nodes": [0, 3, 1, 2, 3],
                      "tags": {"oneway": "yes", "highway": "primary"}})
        pair = {"nodes": [0, 3], "arrive_from": 2}
        self.write({"elements": items})
        self.assertEqual(LocalGraph(self.file, {"speed_kmh": 20}).route(pair)["nodes"], [0, 3, 1, 2, 3])
        items[3]["tags"] = {"barrier": "gate"}
        self.write({"elements": items})
        with self.assertRaises(ValueError):
            LocalGraph(self.file, {"speed_kmh": 20}).route(pair)

    def test_closure_respects_direction_and_required_approach(self):
        items = [{"type": "node", "id": n, "lon": n / 1000, "lat": 53} for n in range(1, 5)]
        for way, nodes in enumerate(([1, 2, 3], [1, 4, 2]), 10):
            items.append({"type": "way", "id": way, "nodes": nodes, "tags": {"highway": "primary"}})
        self.write({"elements": items})
        config = {"manifest": {"kind": "matrix", "routing": {
            "provider": "osm-local", "profile": "bus", "speed_kmh": 20}},
            "pairs": [{"id": "out", "nodes": [1, 3]}, {"id": "back", "nodes": [3, 1]},
                      {"id": "side", "nodes": [1, 2], "arrive_from": 1}]}
        report = diagnose(config, self.file, closed_edge=(1, 2))
        self.assertEqual(report["shared_segments"], [{"edge": [1, 2], "pairs": ["out", "side"]}])
        forward, reverse, side = report["pairs"]
        self.assertEqual(forward["closure"]["status"], "rerouted")
        self.assertGreater(forward["closure"]["delta_m"], 0)
        self.assertNotIn("closure", reverse)
        self.assertEqual(side["closure"]["status"], "no_directed_path")
        with self.assertRaisesRegex(ValueError, "existing directed"):
            diagnose(config, self.file, closed_edge=(3, 4))
        self.assertNotIn("closure", diagnose(config, self.file)["pairs"][0])

    def test_exclusive_publication_survives_write_failure(self):
        def failed(data, file, **options):
            file.write("{")
            raise OSError("no space")
        with patch("road_matrix.json.dump", failed), self.assertRaises(OSError):
            write_json_atomic(self.file, {})
        self.assertEqual(list(self.directory.iterdir()), [])
        write_json_atomic(self.file, {"v": 1})
        with self.assertRaises(FileExistsError):
            write_json_atomic(self.file, {"v": 2})
        self.assertEqual(json.loads(self.file.read_bytes()), {"v": 1})
        self.assertEqual(list(self.directory.iterdir()), [self.file])
        control = self.directory / "control"
        with control.open("x"):
            pass
        self.assertEqual(self.file.stat().st_mode, control.stat().st_mode)

    def test_local_geometry_limit(self):
        nodes = [{"type": "node", "id": n, "lon": n / 100000, "lat": 53} for n in range(2001)]
        nodes.append({"type": "way", "id": 9, "nodes": list(range(2001)),
                      "tags": {"highway": "primary"}})
        self.write({"elements": nodes})
        graph = LocalGraph(self.file, {"speed_kmh": 20})
        self.assertEqual(len(graph.route({"nodes": [0, 1999]})["nodes"]), 2000)
        with self.assertRaisesRegex(ValueError, "2000"):
            graph.route({"nodes": [0, 2000]})

    def test_diagnostics_cannot_substitute_a_relaxed_route(self):
        graph = self.graph({"oneway": "yes"}, node_tags={3: {"barrier": "gate"}})
        self.assertEqual(graph.obstruction({"nodes": [1, 5]}), "barrier_cut")
        self.assertEqual(graph.obstruction({"nodes": [5, 1]}), "directed_cut")
        config = {"manifest": {"kind": "matrix", "routing": {
            "provider": "osm-local", "profile": "bus", "speed_kmh": 20}},
            "pairs": [{"id": "a", "nodes": [1, 5]}, {"id": "b", "nodes": [1, 2]}]}
        result = diagnose(config, self.file)
        self.assertNotIn("features", result)
        self.assertEqual(result["pairs"][0]["survey_barriers"],
                         [{"node": 3, "type": "gate", "wgs84": graph.xy[3]}])
        self.assertNotIn("meters", result["pairs"][0])
        multiple = self.graph(node_tags={2: {"barrier": "gate"}, 4: {"barrier": "block"}})
        details = multiple.diagnosis({"nodes": [1, 5]})
        self.assertEqual(details["minimum_barriers"], 2)
        self.assertEqual([x["node"] for x in details["survey_barriers"]], [2, 4])
        self.assertEqual(multiple.diagnosis({"nodes": [2, 5]})["minimum_barriers"], 1)
        broken = self.graph(relation=self.rule({"restriction": "no_right_turn"}))
        self.assertEqual(broken.incomplete, [{"relation": 77, "missing_roles": ["via"], "missing_ways": []}])
        self.assertEqual(broken.diagnosis({"nodes": [1, 5]})["origin_component"]["boundary_ways"], [1])
        self.graph({"oneway": "yes"}, node_tags={3: {"barrier": "gate"}})
        self.assertEqual([r["status"] for r in result["pairs"]], ["barrier_cut", "found"])
        with self.assertRaisesRegex(ValueError, "No directed path"):
            build(config, self.file)
        self.assertEqual(self.graph({"bus": "no"}).obstruction({"nodes": [1, 5]}), "disconnected_filtered_graph")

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
            with patch.dict(shape, coordinates=[[n / 100000, 53] for n in range(2001)]):
                self.write(response)
                with self.assertRaisesRegex(ValueError, "p: .*2000"):
                    build(config, self.directory)


    def graph(self, tags=None, relation=None, node_tags=None):
        items = [{"type": "node", "id": n, "lon": n * 0.000001, "lat": 53,
                  "tags": (node_tags or {}).get(n, {})} for n in range(1, 6)]
        items.extend({"type": "way", "id": n, "nodes": [n, n+1],
                      "tags": {"highway": "primary", **(tags or {})}} for n in range(1, 5))
        if relation:
            items.append(relation)
        self.write({"elements": items})
        return LocalGraph(self.file, {"speed_kmh": 20, "maxweight": 18, "maxwidth": 2.55,
                                     "maxheight": 3.5, "maxlength": 12, "maxaxleload": 10})

    @staticmethod
    def rule(tags, via=None):
        return {"type": "relation", "id": 77, "tags": {"type": "restriction", **tags},
                "members": [{"role": "from", "type": "way", "ref": 1},
                            {"role": "to", "type": "way", "ref": 4 if via else 2}] +
                           [{"role": "via", "type": "way", "ref": n} for n in via or []]}

    def test_u_turn_on_same_way_allows_continuation_in_both_directions(self):
        self.graph()
        items = json.loads(self.file.read_bytes())["elements"]
        items = [e for e in items if e["type"] == "node"]
        items.append({"type": "way", "id": 1, "nodes": [1, 2, 3], "tags": {"highway": "primary"}})
        rule = self.rule({"restriction": "no_u_turn"})
        rule["members"][1]["ref"] = 1
        rule["members"].append({"role": "via", "type": "node", "ref": 2})
        self.write({"elements": items + [rule]})
        graph = LocalGraph(self.file, {"speed_kmh": 20})
        for a, b in [(1, 3), (3, 1)]:
            self.assertEqual(graph.route({"nodes": [a, b]})["nodes"], [a, 2, b])
        # Arriving from 3 after driving 1-2-3 would require immediate reversal.
        with self.assertRaisesRegex(ValueError, "No directed path"):
            graph.route({"nodes": [1, 2], "arrive_from": 3})
        rule["members"][1]["ref"] = 2
        with self.assertRaisesRegex(ValueError, "No directed path"):
            self.graph(relation=rule).route({"nodes": [1, 3]})
        rule["members"].pop()
        self.assertTrue(self.graph(relation=rule).excluded_ways)

    def test_bus_scope_precedes_quarantine(self):
        for tags in ({"except": "bus", "restriction": "no_left_turn"},
                     {"except": "taxi; psv", "restriction": "only_straight_on"},
                     {"restriction:hgv": "no_u_turn"}, {"restriction:bicycle": "no_left_turn"}):
            graph = self.graph(relation=self.rule(tags))
            self.assertFalse(graph.excluded_ways)
            self.assertEqual(graph.route({"nodes": [1, 3]})["meters"], 1)
        for tag in ("restriction:psv", "restriction:bus", "restriction:motor_vehicle"):
            rule = self.rule({tag: "no_left_turn"})
            self.assertTrue(self.graph(relation=rule).excluded_ways)
            rule["members"].append({"role": "via", "type": "node", "ref": 2})
            graph = self.graph(relation=rule)
            with self.assertRaises(ValueError):
                graph.route({"nodes": [1, 3]})

    def test_via_ways_require_the_actual_sequence(self):
        graph = self.graph(relation=self.rule({"restriction": "no_right_turn"}, [2, 3]))
        with self.assertRaises(ValueError):
            graph.route({"nodes": [1, 5]})
        self.assertEqual(graph.route({"nodes": [2, 5]})["ways"], [2, 3, 4])
        self.assertEqual(graph.route({"nodes": [5, 1]})["ways"], [4, 3, 2, 1])
        for tags in ({"restriction": "only_right_turn"}, {"restriction:conditional": "no_right_turn @ (Mo)"}):
            graph = self.graph(relation=self.rule(tags, [2, 3]))
            self.assertTrue(graph.warnings)
            with self.assertRaises(ValueError):
                graph.route({"nodes": [1, 5]})

    def test_oneway_specificity(self):
        for key in ("oneway:motor_vehicle", "oneway:vehicle"):
            with self.assertRaises(ValueError):
                self.graph({"oneway": "no", key: "yes"}).route({"nodes": [3, 1]})
            self.graph({"oneway": "yes", key: "no"}).route({"nodes": [3, 1]})
            self.graph({key: "yes", "oneway:psv": "no"}).route({"nodes": [3, 1]})
        self.graph({"oneway:vehicle": "yes", "oneway:motor_vehicle": "no"}).route({"nodes": [3, 1]})
        with self.assertRaises(ValueError):
            self.graph({"oneway:bus": "-1", "oneway:psv": "no"}).route({"nodes": [1, 3]})

    def test_size_limits_roundabouts_and_platform_side(self):
        for key in ("maxweight", "maxheight", "maxlength", "maxwidth", "maxaxleload"):
            with self.assertRaises(ValueError):
                self.graph({key: "2"}).route({"nodes": [1, 3]})
        with self.assertRaises(ValueError):
            self.graph({"junction": "roundabout"}).route({"nodes": [3, 1]})
        self.graph({"oneway": "yes", "oneway:psv": "no"}).route({"nodes": [3, 1]})
        with self.assertRaises(ValueError):
            self.graph({"bus:forward": "no"}).route({"nodes": [1, 3]})
        graph = self.graph()
        graph.route({"nodes": [2, 4], "depart_to": 3, "arrive_from": 3})
        for pair in ({"nodes": [2, 4], "depart_to": 1}, {"nodes": [2, 4], "arrive_from": 5},
                     {"nodes": [7, 1]}, {"nodes": [2, 2]}):
            with self.assertRaises(ValueError):
                graph.route(pair)

    def test_address_needs_an_explicit_access_point_and_gate(self):
        graph = self.graph({"oneway": "yes"}, node_tags={1: {"barrier": "gate", "addr:street": "Road",
                            "addr:housenumber": "4"}, 5: {"barrier": "gate"}})
        address = {"street": "Road", "number": "4", "object": "node/1", "road_node": 1, "verification": "survey"}
        pair = {"nodes": [1, 5], "from_address": address}
        with patch("road_matrix.read", side_effect=AssertionError("unexpected address reload")):
            self.assertIn("caution", graph.route(pair))
            self.assertIn("caution", graph.route(pair))
        with self.assertRaises(ValueError):
            graph.route({"nodes": [5, 1]})
        address["number"] = "6"
        with self.assertRaises(ValueError):
            graph.route(pair)
        with self.assertRaises(ValueError):
            self.graph(node_tags={1: {"access": "no"}}).route({"nodes": [1, 5]})
        self.write({"elements": [{"type": "node", "id": 1, "lat": 91}]})
        with self.assertRaises(ValueError):
            LocalGraph(self.file, {"speed_kmh": 20})
