"""A dropped connection is retried with google-genai 2 (httpx) and 3 (httpx2)."""
import sys
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import common  # noqa: E402


def _transport_classes():
    return common.transport_errors()


def test_httpx_transport_error_is_caught():
    import httpx
    assert any(issubclass(httpx.ConnectError, c) for c in _transport_classes())


def test_retry_on_transport_error():
    err = _transport_classes()[-1]("connection reset")
    client = mock.Mock()
    client.models.generate_content.side_effect = [err, "answer"]
    with mock.patch.object(common, "NETWORK_RETRY_DELAYS", [0]), mock.patch("time.sleep"):
        assert common._generate_with_retry(client, "p", None, "gemini-x") == "answer"
    assert client.models.generate_content.call_count == 2
