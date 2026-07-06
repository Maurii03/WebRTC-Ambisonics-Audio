// Command loadtest drives synthetic WebRTC clients against a running AmbiRTC
// MCU server to measure its capacity. Two modes:
//
//	Constant:   ./loadtest --clients=5 --duration=30s
//	Stress:     ./loadtest --mode=stress --ramp-step=5 --ramp-interval=10s --max-clients=100 --output=json
//
// The frame size MUST match the server's (-frame-size). Run the server first:
//
//	cd mcu && go run ./cmd/mcu -frame-size 960
//	cd mcu && go run ./cmd/loadtest --clients=3 --duration=20s
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"time"

	"github.com/Maurii03/ambirtc-mcu/internal/loadtest"
	"github.com/Maurii03/ambirtc-mcu/internal/proto"
)

func main() {
	// Mode selector.
	mode := flag.String("mode", "constant", "run mode: constant or stress")

	// Shared flags.
	wsURL := flag.String("url", "ws://localhost:8080/ws", "MCU signaling WebSocket URL")
	room := flag.String("room", "load", "room id all clients join")
	frameSize := flag.Int("frame-size", proto.DefaultFrameSize, "Opus frame size (MUST match the server)")
	duration := flag.Duration("duration", 15*time.Second, "how long to stream (constant mode)")
	stagger := flag.Duration("stagger", 100*time.Millisecond, "delay between client joins")
	silent := flag.Bool("silent", false, "stream silence instead of a tone")
	talkers := flag.Int("talkers", -1, "first N clients send tone, rest silence (-1 = all)")
	metricsURL := flag.String("metrics", "http://localhost:8080/metrics", "MCU /metrics endpoint")
	scrapeInterval := flag.Duration("scrape-interval", 2*time.Second, "how often to scrape /metrics")

	// Constant-mode flags.
	clients := flag.Int("clients", 1, "number of synthetic clients (constant mode)")

	// Stress-mode flags.
	rampStep := flag.Int("ramp-step", 5, "clients to add per interval (stress mode)")
	rampInterval := flag.Duration("ramp-interval", 10*time.Second, "time between ramp steps (stress mode)")
	maxClients := flag.Int("max-clients", 100, "cap on total clients (stress mode)")
	outputFile := flag.String("output", "", "write stress report JSON to file (empty = stdout)")

	flag.Parse()

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()

	shared := loadtest.Config{
		MCUURL:      *wsURL,
		Room:        *room,
		Duration:    *duration,
		FrameSize:   *frameSize,
		Stagger:     *stagger,
		Silent:      *silent,
		Talkers:     *talkers,
		MetricsURL:  *metricsURL,
		ScrapeEvery: *scrapeInterval,
	}

	switch *mode {
	case "constant":
		shared.Clients = *clients
		log.Printf("[loadtest] constant mode: %d clients for %s", *clients, *duration)
		result, err := loadtest.Run(ctx, shared)
		if err != nil {
			log.Fatalf("[loadtest] run: %v", err)
		}
		log.Printf("[loadtest] done  --  %d snapshots collected", len(result.Snapshots))
		if len(result.Snapshots) > 0 {
			last := result.Snapshots[len(result.Snapshots)-1]
			members, active := 0, 0
			for _, rm := range last.Rooms {
				members += rm.Members
				active += rm.Active
			}
			log.Printf("[loadtest] last snapshot: members=%d active=%d goroutines=%d",
				members, active, last.Goroutines)
		}

	case "stress":
		// Duration is ignored in stress mode  --  ramp timing is governed by
		// --ramp-interval alone. Warn if the user set it explicitly.
		if isFlagSet("duration") {
			log.Printf("[loadtest] WARNING: --duration is ignored in stress mode (timing is controlled by --ramp-interval)")
		}
		stressCfg := loadtest.StressConfig{
			Config:       shared,
			RampStep:     *rampStep,
			RampInterval: *rampInterval,
			MaxClients:   *maxClients,
		}
		log.Printf("[loadtest] stress mode: step=%d interval=%s max=%d",
			*rampStep, *rampInterval, *maxClients)
		result, err := loadtest.RunStress(ctx, stressCfg)
		if err != nil {
			log.Fatalf("[loadtest] stress: %v", err)
		}

		report, err := result.MarshalReport()
		if err != nil {
			log.Fatalf("[loadtest] marshal report: %v", err)
		}

		if *outputFile != "" {
			if err := os.WriteFile(*outputFile, report, 0644); err != nil {
				log.Fatalf("[loadtest] write report: %v", err)
			}
			log.Printf("[loadtest] report written to %s (%d steps, brokeAtN=%d)",
				*outputFile, len(result.Steps), result.BrokeAtN)
		} else {
			fmt.Println(string(report))
		}

	default:
		log.Fatalf("[loadtest] unknown mode %q (use constant or stress)", *mode)
	}
}

// isFlagSet reports whether the named flag was explicitly provided on the
// command line (as opposed to using its default value).
func isFlagSet(name string) bool {
	found := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == name {
			found = true
		}
	})
	return found
}
