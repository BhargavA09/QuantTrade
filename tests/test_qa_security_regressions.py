import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
PYTHON_DIR = os.path.join(ROOT, "python")
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from backend import server as py_server


class TestQASecurityRegressions(unittest.TestCase):
    def test_invalid_ticker_syntax_rejected(self):
        self.assertTrue(py_server._is_valid_ticker_syntax("NVDA"))
        self.assertTrue(py_server._is_valid_ticker_syntax("SHEL.L"))
        self.assertTrue(py_server._is_valid_ticker_syntax("BTC-USD"))
        self.assertTrue(py_server._is_valid_ticker_syntax("^GSPC"))
        self.assertTrue(py_server._is_valid_ticker_syntax("ES=F"))

        self.assertFalse(py_server._is_valid_ticker_syntax(""))
        self.assertFalse(py_server._is_valid_ticker_syntax("<script>alert(1)</script>"))
        self.assertFalse(py_server._is_valid_ticker_syntax("../../etc/passwd"))
        self.assertFalse(py_server._is_valid_ticker_syntax("NVDA;DROP TABLE"))
        self.assertFalse(py_server._is_valid_ticker_syntax("A" * 25))

    def test_no_fuzzy_auto_substitution_for_unknown_ticker(self):
        self.assertEqual(py_server._resolve_company_to_ticker("ZZZZINVALID123"), "")
        self.assertEqual(py_server._resolve_company_to_ticker("INVALID_ZZZ999"), "")
        self.assertEqual(py_server._resolve_company_to_ticker("boing"), "")

    def test_currency_preserves_gbp_pence_for_lse(self):
        self.assertEqual(py_server._currency_for_symbol("SHEL.L", ""), "GBp")
        self.assertEqual(py_server._currency_for_symbol("SHEL.L", "GBp"), "GBp")
        self.assertEqual(py_server._currency_for_symbol("SHEL.L", "GBP"), "GBP")
        self.assertEqual(py_server._currency_for_symbol("SHOP.TO", ""), "CAD")
        self.assertEqual(py_server._currency_for_symbol("NVDA", ""), "USD")

    def test_portfolio_risk_rejects_fabricated_fallback_trades(self):
        res = py_server.compute_portfolio_risk_analytics(capital=100000.0, trades=[])
        self.assertFalse(res["success"])
        self.assertEqual(res["dataMode"], "UNAVAILABLE")
        self.assertTrue(res["insufficientData"])

        res_short = py_server.compute_portfolio_risk_analytics(
            capital=100000.0,
            trades=[{"pnlPct": 1.0}, {"pnlPct": -0.5}],
        )
        self.assertFalse(res_short["success"])
        self.assertEqual(res_short["sampleSize"], 2)

    def test_trusted_origin_validation(self):
        self.assertTrue(py_server._is_trusted_origin_py("http://localhost:3000"))
        self.assertTrue(py_server._is_trusted_origin_py("http://127.0.0.1:3000"))
        self.assertTrue(py_server._is_trusted_origin_py("https://app.run.app"))
        self.assertTrue(py_server._is_trusted_origin_py("https://aistudio.google.com"))

        self.assertFalse(py_server._is_trusted_origin_py(""))
        self.assertFalse(py_server._is_trusted_origin_py("https://evil.example.com"))
        self.assertFalse(py_server._is_trusted_origin_py("http://app.run.app"))
        self.assertFalse(py_server._is_trusted_origin_py("javascript:alert(1)"))

    def test_server_source_has_vault_410_and_no_raw_error_echo(self):
        src_path = os.path.join(ROOT, "backend", "server.py")
        with open(src_path, "r", encoding="utf-8") as fh:
            src = fh.read()
        self.assertIn("status=410", src)
        self.assertIn("status=501", src)
        self.assertNotIn('"securityScore": 99.4', src)
        self.assertNotIn("15000000", src)
        self.assertNotIn('self.send_header("Access-Control-Allow-Origin", "*")', src)


if __name__ == "__main__":
    unittest.main()
