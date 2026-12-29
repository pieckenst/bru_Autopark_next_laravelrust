import unittest

from check_prose import findings


class ProseTests(unittest.TestCase):
    def test_punctuation_after_url_keeps_original_column(self):
        for mark in ":：;；":
            with self.subTest(mark=mark):
                link = "Адрес https://example.org:8443/a:b"
                line = link + mark + " проверь источник."
                self.assertEqual(list(findings(line)), [(1, len(link) + 1, mark, line)])

    def test_code_and_times(self):
        text = "В 02:40:00 запущен `app:test;`.\n~~~sql\nSELECT 1;\n~~~\nИтог: проверено."
        self.assertEqual(list(findings(text)), [(5, 5, ":", "Итог: проверено.")])


if __name__ == "__main__":
    unittest.main()
