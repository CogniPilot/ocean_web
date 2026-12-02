"""Issue bounded, time-limited coturn credentials without a room database."""
import hmac
import os
import re
import threading
import time
from http.server import ThreadingHTTPServer

from fleet_lobby import Handler as JsonHandler, ice_servers


class CredentialsServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, secret, urls, invite, origins):
        super().__init__(address, Handler)
        self.secret, self.urls, self.invite, self.origins = secret, urls, invite, origins
        self.workers = threading.BoundedSemaphore(16)
        self.rate_lock = threading.Lock()
        self.allowance, self.last = 60.0, time.monotonic()

    def process_request(self, request, address):
        if not self.workers.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            request.settimeout(5)
            super().process_request(request, address)
        except BaseException:
            self.workers.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.workers.release()

    def allow_request(self):
        with self.rate_lock:
            now = time.monotonic()
            self.allowance = min(60.0, self.allowance + (now - self.last))
            self.last = now
            if self.allowance < 1:
                return False
            self.allowance -= 1
            return True


class Handler(JsonHandler):
    def log_message(self, *_):
        # The URL path carries the operator's invite.
        pass

    def do_POST(self):
        self.reply(405, {})

    def do_OPTIONS(self):
        self.reply(405, {})

    def do_GET(self):
        if not self.server.allow_request():
            return self.reply(429, {})
        if not hmac.compare_digest(self.path.encode(), self.server.invite):
            return self.reply(404, {})
        if self.server.origins and self.headers.get("Origin") not in self.server.origins:
            return self.reply(403, {})
        # One username per half-hour keeps coturn's per-user allocation quota
        # meaningful even if a client requests credentials repeatedly.
        now = int(time.time()) // 1800 * 1800
        self.reply(200, {"iceServers": ice_servers(self.server.secret, self.server.urls, "ocean-web", now)})


def main():
    secret = os.environ.get("OCEAN_TURN_SECRET", "")
    invite = os.environ.get("OCEAN_TURN_INVITE", "")
    urls = os.environ.get("OCEAN_TURN_URLS", "").split(",")
    origins = os.environ.get("OCEAN_ORIGINS", "").split(",")
    if len(secret) < 24 or not re.fullmatch(r"[A-Za-z0-9_-]{24,128}", invite):
        raise SystemExit("Set separate high-entropy OCEAN_TURN_SECRET and OCEAN_TURN_INVITE values.")
    if len(urls) > 8 or any(not re.fullmatch(r"turns?:[^\s,]+", url) for url in urls):
        raise SystemExit("Set OCEAN_TURN_URLS to the comma-separated public TURN addresses.")
    if not all(origins) or any(not re.fullmatch(r"https?://[^/\s]+", origin) for origin in origins):
        raise SystemExit("Set OCEAN_ORIGINS to the comma-separated game origins.")
    if hmac.compare_digest(secret.encode(), invite.encode()):
        raise SystemExit("Use different values for OCEAN_TURN_SECRET and OCEAN_TURN_INVITE.")
    port = int(os.environ.get("OCEAN_TURN_PORT", "8788"))
    invite_path = ("/ice/" + invite).encode()
    with CredentialsServer(("127.0.0.1", port), secret, urls, invite_path, origins) as server:
        print(f"Ocean Web credential endpoint listening on 127.0.0.1:{port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
