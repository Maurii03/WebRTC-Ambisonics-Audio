// Package loadtest drives synthetic WebRTC clients against an MCU server to
// measure its capacity. The public API is two modes: constant (N clients for
// fixed duration) and stress (incremental ramp until frame deadlines break).
package loadtest

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/Maurii03/ambirtc-mcu/internal/codec"
	"github.com/Maurii03/ambirtc-mcu/internal/proto"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
)

// Config controls a load-test run.
type Config struct {
	// MCUURL is the WebSocket signaling URL (e.g. "ws://localhost:8080/ws").
	MCUURL string
	// Room is the conference all clients join.
	Room string
	// Clients is the number of synthetic clients (constant mode).
	Clients int
	// Duration is how long to stream before disconnecting.
	Duration time.Duration
	// FrameSize is the Opus frame size in samples (must match the server).
	FrameSize int
	// Stagger is the delay between client joins.
	Stagger time.Duration
	// Silent, when true, sends silence instead of a tone (VAD gating tests).
	Silent bool
	// Talkers is the number of clients that send a tone; the rest send silence.
	// -1 means all clients send tone.
	Talkers int
	// MetricsURL is the http://host:port/metrics endpoint to scrape.
	MetricsURL string
	// ScrapeEvery is the /metrics polling interval.
	ScrapeEvery time.Duration
}

// Snapshot is a single /metrics scrape.
type Snapshot struct {
	TS            int64          `json:"tsUnixMs"`
	Goroutines    int            `json:"goroutines"`
	CPUUserSec    float64        `json:"cpuUserSec"`
	CPUSysSec     float64        `json:"cpuSysSec"`
	HeapAllocMB   float64        `json:"heapAllocMB"`
	HeapSysMB     float64        `json:"heapSysMB"`
	RSSMB         float64        `json:"rssMB"`
	TotalPktsSent uint64         `json:"totalPktsSent"`
	Rooms         []RoomSnapshot `json:"rooms"`
}

// RoomSnapshot is one room's telemetry at scrape time.
type RoomSnapshot struct {
	ID              string  `json:"id"`
	Members         int     `json:"members"`
	Active          int     `json:"active"`
	TickJitterMsMax float64 `json:"tickJitterMsMax"`
}

// Result holds the collected metrics across a run.
type Result struct {
	Snapshots []Snapshot
}

// StressConfig adds ramp parameters for incremental stress mode.
type StressConfig struct {
	Config                    // embed shared fields
	RampStep     int           // clients to add each interval
	RampInterval time.Duration // time between ramp steps
	MaxClients   int           // cap on total clients (0 = no cap)
}

// StepResult holds one ramp-step's outcome.
type StepResult struct {
	NClients int      // total clients connected at this step
	Snapshot Snapshot // metrics snapshot taken after step settled
}

// CurvePoint is one (N, metrics) pair in the thesis sweep output.
type CurvePoint struct {
	N              int     `json:"n"`
	Members        int     `json:"members"`
	Active         int     `json:"active"`
	TickJitterMs   float64 `json:"tickJitterMsMax"`
	CPUUserSec     float64 `json:"cpuUserSec"`
	CPUSysSec      float64 `json:"cpuSysSec"`
	HeapAllocMB    float64 `json:"heapAllocMB"`
	HeapSysMB      float64 `json:"heapSysMB"`
	RSSMB          float64 `json:"rssMB"`
	TotalPktsSent  uint64  `json:"totalPktsSent"`
	Goroutines     int     `json:"goroutines"`
}

// Report is the thesis-friendly JSON output shape.
type Report struct {
	Curve    []CurvePoint `json:"curve"`
	BrokeAtN int          `json:"brokeAtN"`
	Summary  ReportSummary `json:"summary"`
}

// ReportSummary holds aggregate stats from the sweep.
type ReportSummary struct {
	MaxClients       int     `json:"maxClients"`
	MaxTickJitterMs  float64 `json:"maxTickJitterMs"`
	FinalCPUUserSec  float64 `json:"finalCPUUserSec"`
	FinalCPUSysSec   float64 `json:"finalCPUSysSec"`
	FinalHeapAllocMB float64 `json:"finalHeapAllocMB"`
	FinalRSSMB       float64 `json:"finalRSSMB"`
}

// StressResult holds the full stress-sweep outcome.
type StressResult struct {
	Steps    []StepResult
	BrokeAtN int // N where server broke, or 0 if it never broke
}

// HasBroken reports whether any room in the snapshot missed a frame deadline:
// its max tick jitter exceeds the frame period at the given frameSize/sampleRate.
func HasBroken(snap Snapshot, frameSize int) bool {
	periodMs := float64(frameSize) / float64(proto.SampleRate) * 1000.0
	for _, rm := range snap.Rooms {
		if rm.TickJitterMsMax > periodMs {
			return true
		}
	}
	return false
}

// RunStress executes an incremental ramp: start with 0 clients, add RampStep
// every RampInterval, collect one snapshot per step. Stops at MaxClients or
// when ctx is cancelled.
func RunStress(ctx context.Context, cfg StressConfig) (*StressResult, error) {
	var (
		result    StressResult
		total     int
		activeWG  sync.WaitGroup
		globalStop = make(chan struct{})
	)

	defer func() {
		close(globalStop)
		// Wait for clients to drain, but don't hang forever if one is stuck
		// (e.g. a dial blocked on a wedged server).
		done := make(chan struct{})
		go func() { activeWG.Wait(); close(done) }()
		const drainTimeout = 15 * time.Second
		select {
		case <-done:
		case <-time.After(drainTimeout):
			log.Printf("[loadtest] WARNING: clients did not drain within %v", drainTimeout)
		}
	}()

	for total < cfg.MaxClients {
		// Start the next batch.
		batch := cfg.RampStep
		if total+batch > cfg.MaxClients {
			batch = cfg.MaxClients - total
		}
		for i := 0; i < batch; i++ {
			id := total + i
			tone := !cfg.Silent && (cfg.Talkers < 0 || id < cfg.Talkers)
			activeWG.Add(1)
			go func(id int, tone bool) {
				defer activeWG.Done()
				if err := RunClient(id, cfg.Config, tone, globalStop); err != nil {
					log.Printf("[loadtest] stress client %d: %v", id, err)
				}
			}(id, tone)
			select {
			case <-ctx.Done():
				return &result, ctx.Err()
			case <-time.After(cfg.Stagger):
			}
		}
		total += batch

		// Hold for the ramp interval to let the server stabilise, then scrape.
		select {
		case <-ctx.Done():
			return &result, ctx.Err()
		case <-time.After(cfg.RampInterval):
		}

		if cfg.MetricsURL != "" {
			snap, err := getMetrics(cfg.MetricsURL)
			if err != nil {
				log.Printf("[loadtest] stress scrape at N=%d: %v", total, err)
			} else {
				result.Steps = append(result.Steps, StepResult{NClients: total, Snapshot: *snap})
				if HasBroken(*snap, cfg.FrameSize) && result.BrokeAtN == 0 {
					result.BrokeAtN = total
				}
			}
		}

		// Stop early if the server broke.
		if result.BrokeAtN > 0 {
			break
		}
	}

	return &result, nil
}

// MarshalReport serialises a thesis-friendly JSON sweep report.
func (sr *StressResult) MarshalReport() ([]byte, error) {
	report := Report{
		BrokeAtN: sr.BrokeAtN,
		Curve:    make([]CurvePoint, 0, len(sr.Steps)),
	}
	var maxJit float64
	for _, step := range sr.Steps {
		members, active := 0, 0
		var jitMax float64
		for _, rm := range step.Snapshot.Rooms {
			members += rm.Members
			active += rm.Active
			if rm.TickJitterMsMax > jitMax {
				jitMax = rm.TickJitterMsMax
			}
		}
		if jitMax > maxJit {
			maxJit = jitMax
		}
		report.Curve = append(report.Curve, CurvePoint{
			N:             step.NClients,
			Members:       members,
			Active:        active,
			TickJitterMs:  jitMax,
			CPUUserSec:    step.Snapshot.CPUUserSec,
			CPUSysSec:     step.Snapshot.CPUSysSec,
			HeapAllocMB:   step.Snapshot.HeapAllocMB,
			HeapSysMB:     step.Snapshot.HeapSysMB,
			RSSMB:         step.Snapshot.RSSMB,
			TotalPktsSent: step.Snapshot.TotalPktsSent,
			Goroutines:    step.Snapshot.Goroutines,
		})
		report.Summary.FinalCPUUserSec = step.Snapshot.CPUUserSec
		report.Summary.FinalCPUSysSec = step.Snapshot.CPUSysSec
		report.Summary.FinalHeapAllocMB = step.Snapshot.HeapAllocMB
		report.Summary.FinalRSSMB = step.Snapshot.RSSMB
	}
	report.Summary.MaxClients = len(report.Curve)
	report.Summary.MaxTickJitterMs = maxJit
	return json.MarshalIndent(report, "", "  ")
}

// Run executes a constant-mode load test: it connects Clients synthetic clients,
// streams audio for Duration, scrapes /metrics periodically, and returns the
// collected snapshots.
func Run(ctx context.Context, cfg Config) (*Result, error) {
	var (
		wg   sync.WaitGroup
		stop = make(chan struct{})
	)

	// Start synthetic clients.
	for i := 0; i < cfg.Clients; i++ {
		tone := !cfg.Silent && (cfg.Talkers < 0 || i < cfg.Talkers)
		wg.Add(1)
		go func(id int, tone bool) {
			defer wg.Done()
			if err := RunClient(id, cfg, tone, stop); err != nil {
				log.Printf("[loadtest] client %d: %v", id, err)
			}
		}(i, tone)
		select {
		case <-ctx.Done():
			close(stop)
			wg.Wait()
			return nil, ctx.Err()
		case <-time.After(cfg.Stagger):
		}
	}

	// Scrape /metrics while clients stream.
	var (
		mu        sync.Mutex
		snapshots []Snapshot
	)
	scrapeDone := make(chan struct{})
	scrapeErr := make(chan error, 1)
	if cfg.MetricsURL != "" {
		go func() {
			defer close(scrapeDone)
			t := time.NewTicker(cfg.ScrapeEvery)
			defer t.Stop()
			for {
				select {
				case <-stop:
					return
				case <-ctx.Done():
					return
				case <-t.C:
				}
				snap, err := getMetrics(cfg.MetricsURL)
				if err != nil {
					scrapeErr <- err
					return
				}
				mu.Lock()
				snapshots = append(snapshots, *snap)
				mu.Unlock()
			}
		}()
	}

	// Wait for the run duration, then tear down.
	select {
	case <-ctx.Done():
		// context cancelled
	case err := <-scrapeErr:
		log.Printf("[loadtest] metrics scrape error: %v", err)
	case <-time.After(cfg.Duration):
	}

	close(stop)
	wg.Wait()

	// Drain the scraper.
	if cfg.MetricsURL != "" {
		select {
		case <-scrapeDone:
		case <-time.After(2 * time.Second):
		}
	}

	mu.Lock()
	defer mu.Unlock()
	return &Result{Snapshots: snapshots}, nil
}

// RunClient connects one Pion answerer to the MCU, negotiates, and streams audio
// until stop is closed. The dial is cancelled when stop closes so shutdown does
// not leak a goroutine stuck in a connect attempt.
func RunClient(id int, cfg Config, tone bool, stop <-chan struct{}) error {
	dialURL := cfg.MCUURL + "?room=" + url.QueryEscape(cfg.Room)
	dialCtx, dialCancel := context.WithCancel(context.Background())
	defer dialCancel()

	// If stop is already closed, cancel the dial immediately and return.
	// Otherwise launch a goroutine that cancels the dial when stop closes,
	// so shutdown does not leak goroutines stuck in a connect attempt.
	select {
	case <-stop:
		dialCancel()
		return nil
	default:
	}
	go func() {
		select {
		case <-stop:
			dialCancel()
		case <-dialCtx.Done():
		}
	}()

	conn, _, err := websocket.DefaultDialer.DialContext(dialCtx, dialURL, nil)
	if err != nil {
		return fmt.Errorf("dial: %w", err)
	}
	defer conn.Close()

	pc, err := webrtc.NewAPI().NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return fmt.Errorf("peer connection: %w", err)
	}
	defer pc.Close()

	var writeMu sync.Mutex
	send := func(v any) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		return conn.WriteJSON(v)
	}

	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		_ = send(map[string]any{"type": "ice", "candidate": c.ToJSON()})
	})

	dcOpen := make(chan *webrtc.DataChannel, 1)
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		dc.OnOpen(func() { dcOpen <- dc })
	})

	var mu sync.Mutex
	remoteSet := false
	var pending []webrtc.ICECandidateInit
	readErr := make(chan error, 1)

	go func() {
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				readErr <- err
				return
			}
			var msg struct {
				Type      string                     `json:"type"`
				SDP       *webrtc.SessionDescription `json:"sdp"`
				Candidate *webrtc.ICECandidateInit   `json:"candidate"`
			}
			if json.Unmarshal(data, &msg) != nil {
				continue
			}
			switch msg.Type {
			case "offer":
				if msg.SDP == nil {
					continue
				}
				if err := pc.SetRemoteDescription(*msg.SDP); err != nil {
					readErr <- fmt.Errorf("set remote: %w", err)
					return
				}
				mu.Lock()
				remoteSet = true
				drain := pending
				pending = nil
				mu.Unlock()
				for _, c := range drain {
					_ = pc.AddICECandidate(c)
				}
				answer, err := pc.CreateAnswer(nil)
				if err != nil {
					readErr <- fmt.Errorf("create answer: %w", err)
					return
				}
				if err := pc.SetLocalDescription(answer); err != nil {
					readErr <- fmt.Errorf("set local: %w", err)
					return
				}
				_ = send(map[string]any{"type": "answer", "sdp": pc.LocalDescription()})
			case "ice":
				if msg.Candidate == nil {
					continue
				}
				mu.Lock()
				if !remoteSet {
					pending = append(pending, *msg.Candidate)
					mu.Unlock()
					continue
				}
				mu.Unlock()
				_ = pc.AddICECandidate(*msg.Candidate)
			}
		}
	}()

	var dc *webrtc.DataChannel
	select {
	case dc = <-dcOpen:
	case err := <-readErr:
		return fmt.Errorf("signaling: %w", err)
	case <-stop:
		return nil
	case <-time.After(20 * time.Second):
		return fmt.Errorf("timeout waiting for DataChannel open")
	}
	dc.OnMessage(func(webrtc.DataChannelMessage) {}) // discard the returned mix

	return streamLoad(dc, cfg.FrameSize, tone, stop)
}

// streamLoad encodes 16 channels (a per-channel tone, or silence) and sends
// 9-byte wire packets at the frame cadence until stop is closed.
func streamLoad(dc *webrtc.DataChannel, frameSize int, tone bool, stop <-chan struct{}) error {
	encs, err := codec.NewEncoders(proto.Channels, codec.AppRestrictedLowdelay, proto.BitRate)
	if err != nil {
		return fmt.Errorf("encoders: %w", err)
	}
	in := make([][]int16, proto.Channels)
	for c := range in {
		in[c] = make([]int16, frameSize)
		if tone {
			freq := 220.0 + 30.0*float64(c)
			for s := range in[c] {
				in[c][s] = int16(0.3 * 32767 * math.Sin(2*math.Pi*freq*float64(s)/proto.SampleRate))
			}
		}
	}

	out := make([]byte, codec.MaxPacketBytes)
	seq := make([]uint32, proto.Channels)
	period := time.Duration(frameSize) * time.Second / time.Duration(proto.SampleRate)
	tick := time.NewTicker(period)
	defer tick.Stop()
	var frameTs uint32
	for {
		select {
		case <-stop:
			return nil
		case <-tick.C:
		}
		for c := 0; c < proto.Channels; c++ {
			n, err := encs[c].Encode(in[c], out)
			if err != nil {
				return fmt.Errorf("encode ch %d: %w", c, err)
			}
			buf, err := (proto.Packet{ChIdx: uint8(c), SeqNum: seq[c], FrameTs: frameTs, Payload: out[:n]}).MarshalBinary()
			if err != nil {
				return fmt.Errorf("marshal ch %d: %w", c, err)
			}
			seq[c]++
			if err := dc.Send(buf); err != nil {
				// If stop is closed this is clean teardown; otherwise it's a
				// real transport failure (ICE disconnect, network loss, etc.).
				select {
				case <-stop:
					return nil
				default:
					return fmt.Errorf("dc send ch %d: %w", c, err)
				}
			}
		}
		frameTs += uint32(frameSize)
	}
}

// getMetrics fetches and parses the MCU /metrics endpoint.
func getMetrics(metricsURL string) (*Snapshot, error) {
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(metricsURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	var snap Snapshot
	if err := json.Unmarshal(body, &snap); err != nil {
		return nil, err
	}
	return &snap, nil
}
