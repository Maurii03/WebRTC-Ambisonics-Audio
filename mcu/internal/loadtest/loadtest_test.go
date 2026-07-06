// Package loadtest_test exercises the LoadTester against an in-process MCU,
// verifying end-to-end behavior through the public API only.
package loadtest_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/Maurii03/ambirtc-mcu/internal/loadtest"
	"github.com/Maurii03/ambirtc-mcu/internal/proto"
	"github.com/Maurii03/ambirtc-mcu/internal/session"
	"github.com/Maurii03/ambirtc-mcu/internal/signaling"
)

// TestRunConstantOneClient is the tracer bullet: a LoadTester can connect one
// synthetic client to an in-process MCU, stream audio, and retrieve at least one
// /metrics snapshot that reports the connected client.
func TestRunConstantOneClient(t *testing.T) {
	opts := session.Options{
		FrameSize:     proto.DefaultFrameSize,
		EncodeWorkers: 2,
	}
	wsURL, metricsURL, teardown := startTestMCU(t, opts)
	defer teardown()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	cfg := loadtest.Config{
		MCUURL:      wsURL,
		Room:        "test",
		Clients:     1,
		Duration:    3 * time.Second,
		FrameSize:   proto.DefaultFrameSize,
		Stagger:     50 * time.Millisecond,
		MetricsURL:  metricsURL,
		ScrapeEvery: time.Second,
	}

	result, err := loadtest.Run(ctx, cfg)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if len(result.Snapshots) == 0 {
		t.Fatal("expected at least one metrics snapshot, got none")
	}

	// The last snapshot should show at least one member in the room.
	last := result.Snapshots[len(result.Snapshots)-1]
	found := false
	for _, rm := range last.Rooms {
		if rm.Members > 0 {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected at least one room with members>0 in last snapshot; got %+v", last.Rooms)
	}
	t.Logf("got %d snapshots, last: goroutines=%d rooms=%d",
		len(result.Snapshots), last.Goroutines, len(last.Rooms))
}

// TestRunConstantThreeClients verifies constant mode with multiple clients.
func TestRunConstantThreeClients(t *testing.T) {
	opts := session.Options{
		FrameSize:     proto.DefaultFrameSize,
		EncodeWorkers: 2,
	}
	wsURL, metricsURL, teardown := startTestMCU(t, opts)
	defer teardown()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	cfg := loadtest.Config{
		MCUURL:      wsURL,
		Room:        "multi",
		Clients:     3,
		Duration:    3 * time.Second,
		FrameSize:   proto.DefaultFrameSize,
		Stagger:     100 * time.Millisecond,
		MetricsURL:  metricsURL,
		ScrapeEvery: 500 * time.Millisecond,
	}

	result, err := loadtest.Run(ctx, cfg)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}

	// The last snapshot should show at least 3 members in the room.
	last := result.Snapshots[len(result.Snapshots)-1]
	found := 0
	for _, rm := range last.Rooms {
		found += rm.Members
	}
	if found < 3 {
		t.Fatalf("expected >=3 members across rooms in last snapshot; got %d", found)
	}
	t.Logf("constant mode: %d clients, %d snapshots, last members=%d",
		cfg.Clients, len(result.Snapshots), found)
}

// TestRunStressRamp verifies the incremental ramp mode: start with 0 clients,
// add step clients each interval, collect a snapshot per step, and assert
// the member count grows monotonically.
func TestRunStressRamp(t *testing.T) {
	opts := session.Options{
		FrameSize:     proto.DefaultFrameSize,
		EncodeWorkers: 2,
	}
	wsURL, metricsURL, teardown := startTestMCU(t, opts)
	defer teardown()

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	cfg := loadtest.StressConfig{
		Config: loadtest.Config{
			MCUURL:      wsURL,
			Room:        "stress-test",
			Duration:    2 * time.Second, // per-step hold time
			FrameSize:   proto.DefaultFrameSize,
			Stagger:     50 * time.Millisecond,
			MetricsURL:  metricsURL,
			ScrapeEvery: 500 * time.Millisecond,
		},
		RampStep:     1,
		RampInterval: 2 * time.Second,
		MaxClients:   2,
	}

	result, err := loadtest.RunStress(ctx, cfg)
	if err != nil {
		t.Fatalf("RunStress: %v", err)
	}
	if len(result.Steps) < 2 {
		t.Fatalf("expected at least 2 steps (ramp 0→1→2), got %d", len(result.Steps))
	}

	// Members should increase with each step.
	prevMembers := -1
	for i, step := range result.Steps {
		maxMembers := 0
		for _, rm := range step.Snapshot.Rooms {
			if rm.Members > maxMembers {
				maxMembers = rm.Members
			}
		}
		t.Logf("step %d: nClients=%d members=%d", i, step.NClients, maxMembers)
		if maxMembers <= prevMembers && prevMembers >= 0 {
			t.Errorf("step %d: members=%d not > prev=%d", i, maxMembers, prevMembers)
		}
		prevMembers = maxMembers
	}

	// With only 2 clients the MCU should NOT break.
	if result.BrokeAtN > 0 {
		t.Errorf("unexpected break at N=%d with only 2 clients", result.BrokeAtN)
	}
}

// TestHasBroken verifies the frame-deadline-miss detector.
func TestHasBroken(t *testing.T) {
	// frame period for 960 samples @ 48 kHz = 20 ms.
	const frameSize = 960
	periodMs := float64(frameSize) / float64(proto.SampleRate) * 1000.0 // 20.0 ms

	tests := []struct {
		label string
		jitMs float64
		want  bool
	}{
		{"well within deadline", periodMs * 0.5, false},
		{"at exactly deadline", periodMs, false}, // > not >=
		{"past deadline", periodMs + 0.001, true},
		{"way past deadline", periodMs * 5, true},
		{"no rooms", 0, false},
	}

	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			snap := loadtest.Snapshot{}
			if tt.jitMs > 0 {
				snap.Rooms = []loadtest.RoomSnapshot{
					{ID: "test", TickJitterMsMax: tt.jitMs},
				}
			}
			got := loadtest.HasBroken(snap, frameSize)
			if got != tt.want {
				t.Errorf("HasBroken(jitMs=%.3f) = %v, want %v", tt.jitMs, got, tt.want)
			}
		})
	}
}

// TestStressResultJSON verifies the thesis-friendly JSON output is valid and
// contains the expected top-level keys.
func TestStressResultJSON(t *testing.T) {
	sr := loadtest.StressResult{
		Steps: []loadtest.StepResult{
			{NClients: 1, Snapshot: loadtest.Snapshot{
				TS: 1000, Goroutines: 42,
				Rooms: []loadtest.RoomSnapshot{
					{ID: "main", Members: 1, Active: 1, TickJitterMsMax: 1.2},
				},
			}},
			{NClients: 2, Snapshot: loadtest.Snapshot{
				TS: 2000, Goroutines: 56,
				Rooms: []loadtest.RoomSnapshot{
					{ID: "main", Members: 2, Active: 2, TickJitterMsMax: 2.8},
				},
			}},
		},
		BrokeAtN: 0,
	}

	jsonBytes, err := sr.MarshalReport()
	if err != nil {
		t.Fatalf("MarshalReport: %v", err)
	}

	// It must be valid JSON.
	var out map[string]interface{}
	if err := json.Unmarshal(jsonBytes, &out); err != nil {
		t.Fatalf("output is not valid JSON: %v", err)
	}

	// Required top-level keys.
	for _, key := range []string{"curve", "brokeAtN", "summary"} {
		if _, ok := out[key]; !ok {
			t.Errorf("missing key %q in output", key)
		}
	}

	// The curve should have two entries.
	curve, ok := out["curve"].([]interface{})
	if !ok || len(curve) != 2 {
		t.Fatalf("expected curve length 2, got %v", out["curve"])
	}

	t.Logf("JSON: %s", string(jsonBytes))
}

// TestRunClientDialCancelled verifies that a stuck dial is cancelled when the
// stop channel closes — preventing goroutine leaks on shutdown (regression for
// the fix that replaced Dial with DialContext).
func TestRunClientDialCancelled(t *testing.T) {
	cfg := loadtest.Config{
		MCUURL:    "ws://127.0.0.1:1", // nothing listening on this port
		Room:      "nobody",
		FrameSize: proto.DefaultFrameSize,
	}

	stop := make(chan struct{})
	errc := make(chan error, 1)
	go func() {
		errc <- loadtest.RunClient(0, cfg, false, stop)
	}()

	close(stop)

	select {
	case err := <-errc:
		t.Logf("dial returned promptly: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("RunClient did not return within 3s after stop was closed (goroutine leak)")
	}
}

// TestRunClientDialCancelledByStop is the TOCTOU race test: stop is closed
// WHILE the dial is in-flight (TCP connection accepted but WebSocket upgrade
// never sent). Verifies the dial-cancel goroutine wakes up and cancels the
// context, so RunClient returns promptly instead of hanging on DialContext.
func TestRunClientDialCancelledByStop(t *testing.T) {
	// TCP listener that accepts connections but never sends data — simulates a
	// server that is slow / wedged during the WebSocket handshake.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	// Accept in a background goroutine and hold connections open.
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			// Hold the connection open — never send the WebSocket upgrade.
			// The client's DialContext will block until cancelled.
			time.Sleep(30 * time.Second)
			conn.Close()
		}
	}()

	cfg := loadtest.Config{
		MCUURL:    "ws://" + ln.Addr().String() + "/ws",
		Room:      "stall",
		FrameSize: proto.DefaultFrameSize,
	}

	stop := make(chan struct{})
	errc := make(chan error, 1)
	go func() {
		errc <- loadtest.RunClient(0, cfg, false, stop)
	}()

	// Let the dial start and block inside the stalling listener.
	time.Sleep(300 * time.Millisecond)
	close(stop)

	select {
	case err := <-errc:
		t.Logf("RunClient returned after stop closed: %v", err)
	case <-time.After(4 * time.Second):
		t.Fatal("RunClient did not return within 4s after stop was closed (dial-cancel race)")
	}
}

// startTestMCU creates an in-process MCU signaling server + /metrics handler on
// a random localhost port, with loopback ICE enabled so the test works without
// STUN/TURN. It returns the ws:// and http://metrics URLs.
func startTestMCU(t *testing.T, opts session.Options) (wsURL, metricsURL string, teardown func()) {
	t.Helper()

	iceCfg := signaling.ICEConfig{} // loopback-only; no STUN
	sig := signaling.New(opts, iceCfg)

	mux := http.NewServeMux()
	mux.Handle("/ws", sig)

	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		snap := struct {
			TS            int64       `json:"tsUnixMs"`
			FrameSize     int         `json:"frameSize"`
			EncodeWorkers int         `json:"encodeWorkers"`
			Goroutines    int         `json:"goroutines"`
			CPUUserSec    float64     `json:"cpuUserSec"`
			CPUSysSec     float64     `json:"cpuSysSec"`
			Rooms         interface{} `json:"rooms"`
		}{
			TS:            time.Now().UnixMilli(),
			FrameSize:     opts.FrameSize,
			EncodeWorkers: opts.EncodeWorkers,
			Rooms:         sig.Snapshot(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		json.NewEncoder(w).Encode(snap)
	})

	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().String()
	wsURL = "ws://" + addr + "/ws"
	metricsURL = "http://" + addr + "/metrics"

	go http.Serve(ln, mux)

	teardown = func() {
		ln.Close()
	}
	return wsURL, metricsURL, teardown
}
