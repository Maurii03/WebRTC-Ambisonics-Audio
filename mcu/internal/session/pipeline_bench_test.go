// pipeline_bench_test.go — micro-benchmark for the per-sample input-gain
// application on the decode path.
//
// Run with:
//
//	go test -bench=. -benchmem -count=10 ./mcu/internal/session/ | tee bench-session.txt
package session

import "testing"

// BenchmarkApplyInputGain measures per-sample float32 multiply + int16 saturate.
// gain=1.5 is the realistic use case (lifting a quiet soundfield); gain=1.0 is
// included as an identity baseline but is not a realistic workload — the code
// short-circuits when inputGain() == 1.0 and never calls applyInputGain, so
// the 1.0 path should never be on the hot path in production.
func BenchmarkApplyInputGain(b *testing.B) {
	for _, cfg := range []struct {
		name string
		gain float32
	}{
		{"gain=1.5", 1.5},
		{"gain=1.0", 1.0},
	} {
		b.Run(cfg.name, func(b *testing.B) {
			// Pre-fill with realistic int16 data (a ramp across the full range).
			pcm := make([]int16, 960)
			for s := range pcm {
				pcm[s] = int16(int32(s)*32767/960 - 16384)
			}

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				applyInputGain(pcm, cfg.gain)
			}
		})
	}
}
