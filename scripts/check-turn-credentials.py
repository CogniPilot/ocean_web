"""Exercise the home relay HTTP interface with a local listener."""
import base64
import hashlib
import hmac
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
from turn_credentials import CredentialsServer

SECRET = "test-turn-secret-long-enough-for-tests"
PATH = b"/ice/test-invitation-long-enough-to-use"
ORIGIN = "https://independent-game.example"
URLS = ["turns:relay.example:443?transport=tcp"]

with CredentialsServer(("127.0.0.1", 0), SECRET, URLS, PATH, [ORIGIN]) as server:
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    address = f"http://127.0.0.1:{server.server_port}"

    def get(path, origin=ORIGIN):
        request = urllib.request.Request(address + path.decode(), headers={"Origin": origin})
        try:
            return urllib.request.urlopen(request, timeout=2)
        except urllib.error.HTTPError as error:
            return error

    with get(PATH) as response:
        assert response.status == 200
        assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
        assert response.headers["Cache-Control"] == "no-store"
        relay, = json.load(response)["iceServers"]
    assert relay["urls"] == URLS
    assert 1700 <= int(relay["username"].split(":")[0]) - time.time() <= 3600
    password = base64.b64encode(hmac.digest(SECRET.encode(), relay["username"].encode(), hashlib.sha1)).decode()
    assert hmac.compare_digest(password, relay["credential"])
    with get(PATH, "https://different.example") as response:
        assert response.status == 403
    with get(b"/ice/incorrect") as response:
        assert response.status == 404
    with server.rate_lock:
        server.allowance = 0
        server.last = time.monotonic()
    with get(PATH) as response:
        assert response.status == 429
    server.shutdown()
    thread.join()

print("Home TURN invite, CORS, credential HMAC, expiry, and rate limit passed.")
