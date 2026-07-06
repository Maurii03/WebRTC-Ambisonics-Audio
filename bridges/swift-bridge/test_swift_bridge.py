#!/usr/bin/env python3
"""
test_swift_bridge.py — Integration tests for the Swift MetaWear bridge.

Tests the WebSocket protocol, JSON message format, and compatibility with
the frontend (client/app-mcu.js / client/index.html). Runs as a TDD RED→GREEN cycle.

Usage:
    python3 test_swift_bridge.py          # build + test
    python3 test_swift_bridge.py --no-build  # skip build step
    python3 test_swift_bridge.py -v          # verbose
"""

import argparse
import base64
import hashlib
import json
import math
import os
import platform
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent
BINARY_PATH = PROJECT_DIR / ".build" / "debug" / "swift-bridge"


# ═══════════════════════════════════════════════════════════════════════════════
# WebSocket helper — minimal RFC 6455 client using stdlib only
# ═══════════════════════════════════════════════════════════════════════════════

class WSTestClient:
    """Minimal WebSocket client for testing server frames (unmasked only)."""

    def __init__(self, host="127.0.0.1", port=9091):
        self.host = host
        self.port = port
        self.sock = None

    def connect(self, timeout=5.0):
        """Perform RFC 6455 WebSocket handshake with retry."""
        deadline = time.time() + timeout
        last_error = None
        while time.time() < deadline:
            try:
                sock = socket.create_connection((self.host, self.port), timeout=min(2.0, deadline - time.time()))
                self.sock = sock
                break
            except (ConnectionRefusedError, OSError, socket.timeout) as e:
                last_error = e
                time.sleep(0.2)
        else:
            raise ConnectionError(f"Could not connect after {timeout}s: {last_error}")

        # Generate random key
        rand_bytes = os.urandom(16)
        key = base64.b64encode(rand_bytes).decode()

        # Send HTTP upgrade request
        request = (
            f"GET / HTTP/1.1\r\n"
            f"Host: {self.host}:{self.port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n"
            f"\r\n"
        )
        self.sock.sendall(request.encode())

        # Read response
        response = b""
        while b"\r\n\r\n" not in response:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("Connection closed during handshake")
            response += chunk

        # Verify status line
        header_text = response.decode("utf-8", errors="replace")
        lines = header_text.split("\r\n")
        if not lines[0].startswith("HTTP/1.1 101"):
            raise AssertionError(f"Expected 101, got: {lines[0]}")

        # Verify accept key
        expected_accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode()
        for line in lines[1:]:
            if line.lower().startswith("sec-websocket-accept:"):
                accept_val = line.split(":", 1)[1].strip()
                assert accept_val == expected_accept, (
                    f"Accept key mismatch: got {accept_val}, expected {expected_accept}"
                )
                break
        else:
            raise AssertionError("No Sec-WebSocket-Accept header in response")

        return True

    def recv_frame(self, timeout=5.0):
        """Read one WebSocket frame (text frames only, unmasked)."""
        self.sock.settimeout(timeout)
        # Read frame header
        b1 = self._read(1)[0]
        fin = bool(b1 & 0x80)
        opcode = b1 & 0x0F

        b2 = self._read(1)[0]
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F

        if length == 126:
            length = struct.unpack("!H", self._read(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self._read(8))[0]

        # Server frames must NOT be masked
        assert not masked, "Server frames should not be masked"

        payload = self._read(length)
        return fin, opcode, payload

    def recv_text(self, timeout=5.0):
        """Read one text frame and return the decoded string."""
        fin, opcode, payload = self.recv_frame(timeout)
        if opcode == 0x8:  # Close frame
            return None  # Connection closed
        assert opcode == 0x1, f"Expected text frame (0x1), got 0x{opcode:02x}"
        return payload.decode("utf-8")

    def _read(self, n):
        data = b""
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise ConnectionError(f"Connection closed: read {len(data)} of {n} bytes")
            data += chunk
        return data

    def close(self):
        if self.sock:
            try:
                # Send close frame
                self.sock.sendall(b"\x88\x00")
            except OSError:
                pass
            try:
                self.sock.close()
            except OSError:
                pass


# ═══════════════════════════════════════════════════════════════════════════════
# Test runner
# ═══════════════════════════════════════════════════════════════════════════════

class SwiftBridgeTester:
    """Integration test suite for swift-bridge."""

    def __init__(self, verbose=False, skip_build=False):
        self.verbose = verbose
        self.skip_build = skip_build
        self.failures = 0
        self.tests_run = 0

        if not skip_build:
            self._build()

    def _build(self):
        """Build the Swift project."""
        print(f"[test] Building swift-bridge...")
        result = subprocess.run(
            ["swift", "build", "--disable-sandbox"],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
        )
        if result.returncode != 0:
            print(f"[test] Build failed:\n{result.stderr}")
            sys.exit(1)
        if self.verbose:
            for line in result.stderr.split("\n"):
                if line.strip():
                    print(f"  {line}")
        print("[test] Build succeeded")

    def _find_free_port(self):
        """Find an available TCP port."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def _start_bridge(self, port):
        """Start the swift-bridge process with --simulate."""
        proc = subprocess.Popen(
            [str(BINARY_PATH), "--simulate", "--port", str(port)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return proc

    def run(self):
        """Run all test methods."""
        print(f"\n{'='*60}")
        print(f"  Swift Bridge Integration Tests")
        print(f"  Platform: {platform.platform()}")
        print(f"{'='*60}\n")

        # Collect test methods
        test_methods = [
            m for m in dir(self)
            if m.startswith("test_") and callable(getattr(self, m))
        ]
        test_methods.sort()

        for method_name in test_methods:
            method = getattr(self, method_name)
            self.tests_run += 1
            try:
                method()
                print(f"  ✓ {method_name}")
            except AssertionError as e:
                self.failures += 1
                print(f"  ✗ {method_name}")
                print(f"    {e}")
            except Exception as e:
                self.failures += 1
                print(f"  ✗ {method_name} (ERROR)")
                print(f"    {type(e).__name__}: {e}")

        # Summary
        print(f"\n{'='*60}")
        print(f"  {self.tests_run} tests, {self.failures} failures")
        print(f"{'='*60}\n")
        return self.failures == 0

    # ── TDD Cycle 1: WebSocket Handshake ──────────────────────────────────

    def test_handshake_succeeds(self):
        """Verify RFC 6455 WebSocket handshake completes successfully."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    def test_handshake_accept_key(self):
        """Verify Sec-WebSocket-Accept matches RFC 6455 computation."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()  # This asserts accept key correctness
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    # ── TDD Cycle 2: Status Message ───────────────────────────────────────

    def test_status_connected_message(self):
        """Verify a connected status message is sent with correct fields."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            # Read frames until we get a status message
            status_msg = None
            deadline = time.time() + 10.0
            while time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") == "status":
                    status_msg = msg
                    break

            assert status_msg is not None, "No status message received within timeout"
            assert status_msg["type"] == "status"
            assert status_msg["state"] == "connected"
            assert "name" in status_msg
            assert isinstance(status_msg["name"], str)
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    def test_status_has_battery(self):
        """Verify the simulator status includes battery field."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            status_msg = None
            deadline = time.time() + 10.0
            while time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") == "status" and msg.get("state") == "connected":
                    status_msg = msg
                    break

            assert status_msg is not None, "No status message received"
            assert "battery" in status_msg, "Status should include battery field"
            assert isinstance(status_msg["battery"], int)
            assert status_msg["battery"] >= 0
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    # ── TDD Cycle 3: Quaternion Messages ──────────────────────────────────

    def test_quat_message_format(self):
        """Verify quaternion messages have the correct JSON structure."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            # Wait for quat messages (skip status)
            quats_found = 0
            deadline = time.time() + 10.0
            while quats_found < 2 and time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") != "quat":
                    continue
                quats_found += 1
                assert "t" in msg, "Quat message should have timestamp 't'"
                assert isinstance(msg["t"], int), "Timestamp should be integer (ms)"
                assert "q" in msg, "Quat message should have quaternion 'q'"
                q = msg["q"]
                for key in ("w", "x", "y", "z"):
                    assert key in q, f"Quaternion missing '{key}'"
                    assert isinstance(q[key], (int, float)), f"Quat {key} should be numeric"
                # Verify normalization (within tolerance)
                w, x, y, z = q["w"], q["x"], q["y"], q["z"]
                norm = math.sqrt(w*w + x*x + y*y + z*z)
                assert abs(norm - 1.0) < 1e-4, \
                    f"Quaternion not unit-length: norm={norm:.6f} (w={w}, x={x}, y={y}, z={z})"
            assert quats_found >= 2, f"Only received {quats_found} quat messages"
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    def test_quat_timestamp_increasing(self):
        """Verify quat timestamps are monotonically increasing."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            timestamps = []
            deadline = time.time() + 8.0
            while len(timestamps) < 5 and time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") == "quat":
                    timestamps.append(msg["t"])
            assert len(timestamps) >= 2, "Not enough quat messages"
            for i in range(1, len(timestamps)):
                assert timestamps[i] >= timestamps[i-1], \
                    f"Timestamp decreased: {timestamps[i-1]} -> {timestamps[i]}"
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    # ── TDD Cycle 4: WebSocket Frame Integrity ────────────────────────────

    def test_frame_opcode_text(self):
        """Verify all frames use text opcode (0x1)."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            frames_read = 0
            deadline = time.time() + 5.0
            while frames_read < 3 and time.time() < deadline:
                fin, opcode, payload = client.recv_frame(timeout=2.0)
                if opcode == 0x8:  # Close
                    break
                assert opcode == 0x1, f"Frame {frames_read}: expected text (0x1), got 0x{opcode:02x}"
                assert fin, f"Frame {frames_read}: expected FIN bit set"
                frames_read += 1
            assert frames_read >= 1, "No text frames received"
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    def test_frame_not_masked(self):
        """Verify server frames are NOT masked (per RFC 6455)."""
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            deadline = time.time() + 5.0
            frames_ok = 0
            while frames_ok < 2 and time.time() < deadline:
                fin, opcode, payload = client.recv_frame(timeout=2.0)
                if opcode == 0x8:
                    break
                if opcode == 0x1:
                    frames_ok += 1
            assert frames_ok >= 1, "No unmasked text frames received"
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    # ── TDD Cycle 5: Frontend Compatibility ───────────────────────────────

    def test_frontend_compatibility_status(self):
        """Verify status message structure matches the bridge protocol contract.

        The bridge sends {"type":"status","state":"connected","name":"...","battery":N}
        on connection. The test validates this schema independently of any frontend.
        """
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            status_msg = None
            deadline = time.time() + 10.0
            while time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") == "status":
                    status_msg = msg
                    break

            assert status_msg is not None, "No status message"
            # Bridge protocol: {"type":"status","state":"connected","name":...,"battery":?}
            assert status_msg.get("type") == "status"
            assert status_msg.get("state") == "connected"
            name = status_msg.get("name", "sensor")
            assert isinstance(name, str) and len(name) > 0
            # Battery is optional but must be int if present
            if "battery" in status_msg:
                assert isinstance(status_msg["battery"], int)
            client.close()
        finally:
            proc.terminate()
            proc.wait()

    def test_frontend_compatibility_quat(self):
        """Verify quat message structure matches the bridge protocol contract.

        The bridge sends {"type":"quat","t":<ms>,"q":{"w":...,"x":...,"y":...,"z":...}}
        for each head-sensor frame. Quaternions should be unit-length.
        """
        port = self._find_free_port()
        proc = self._start_bridge(port)
        try:
            client = WSTestClient(port=port)
            client.connect()

            quat_msg = None
            deadline = time.time() + 10.0
            while time.time() < deadline:
                text = client.recv_text(timeout=2.0)
                if text is None:
                    break
                msg = json.loads(text)
                if msg.get("type") == "quat":
                    quat_msg = msg
                    break

            assert quat_msg is not None, "No quat message"
            # Bridge protocol: {"type":"quat","t":<ms>,"q":{"w":x,"x":...,"y":...,"z":...}}
            assert quat_msg.get("type") == "quat"
            assert "q" in quat_msg
            q = quat_msg["q"]
            for key in ("w", "x", "y", "z"):
                assert key in q, f"msg.q missing {key}"
            # Pre-normalized for accuracy (frontend normalizes again defensively)
            w, x, y, z = q["w"], q["x"], q["y"], q["z"]
            norm = math.sqrt(w*w + x*x + y*y + z*z)
            assert abs(norm - 1.0) < 1e-4, \
                f"Quat not unit-length (norm={norm}) — frontend normalizes but pre-normalization is safer"
            # Timestamp ("t") is included for diagnostics
            client.close()
        finally:
            proc.terminate()
            proc.wait()


# ═══════════════════════════════════════════════════════════════════════════════
# CLI
# ═══════════════════════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description="Integration tests for swift-bridge"
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="Verbose output")
    parser.add_argument("--no-build", action="store_true", help="Skip Swift build step")
    args = parser.parse_args()

    tester = SwiftBridgeTester(verbose=args.verbose, skip_build=args.no_build)
    success = tester.run()
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
