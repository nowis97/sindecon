import tempfile
import unittest
from pathlib import Path
from export_clinical_ner_onnx import (
    compute_entity_parity,
    normalize_entities,
    resolve_quantized_onnx,
)


class TestExportParity(unittest.TestCase):
    def test_normalize_entities_filters_low_score_and_strips_whitespace(self) -> None:
        raw = [
            {"word": " haloperidol ", "entity_group": "CHEM", "score": 0.98},
            {"word": "ruido", "entity_group": "DISO", "score": 0.40},
        ]
        self.assertEqual(normalize_entities(raw, min_score=0.65), {("CHEM", "haloperidol")})

    def test_compute_entity_parity_passes_when_overlap_is_high(self) -> None:
        pt = [
            [{"word": "haloperidol", "entity_group": "CHEM", "score": 0.99}],
            [{"word": "encefalopatía hepática", "entity_group": "DISO", "score": 0.96}],
        ]
        ox = [
            [{"word": "haloperidol", "entity_group": "CHEM", "score": 0.97}],
            [{"word": "encefalopatía hepática", "entity_group": "DISO", "score": 0.94}],
        ]
        self.assertGreaterEqual(compute_entity_parity(pt, ox), 0.95)

    def test_compute_entity_parity_detects_degradation(self) -> None:
        pt = [[{"word": "haloperidol", "entity_group": "CHEM", "score": 0.99}]]
        ox = [[{"word": "otro", "entity_group": "DISO", "score": 0.80}]]
        self.assertLess(compute_entity_parity(pt, ox), 0.5)

    def test_compute_entity_parity_raises_on_length_mismatch(self) -> None:
        with self.assertRaises(ValueError):
            compute_entity_parity([[]], [[], []])

    def test_resolve_quantized_onnx_raises_when_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):
                resolve_quantized_onnx(Path(tmp))

    def test_resolve_quantized_onnx_renames_quantized_candidate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            onnx_dir = Path(tmp)
            candidate = onnx_dir / "model_quantized.onnx"
            candidate.write_bytes(b"dummy-int8")
            result = resolve_quantized_onnx(onnx_dir)
            self.assertEqual(result, onnx_dir / "model_int8.onnx")
            self.assertTrue(result.exists())
            self.assertFalse(candidate.exists())


if __name__ == "__main__":
    unittest.main()
