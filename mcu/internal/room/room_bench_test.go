// room_bench_test.go — micro-benchmarks for the room mix accumulator and
// mix-minus subtractor. These measure accumulate + subtractAndSaturate in
// isolation (no jitter buffer read, VAD gate, or pipeline overhead — use
// the loadtest package's RunStress for end-to-end capacity measurement).
//
// Run with:
//
//	go test -bench=. -benchmem -count=10 ./mcu/internal/room/ | tee bench-room.txt
package room

import "testing"

// stubParticipant implements Participant with a pre-filled fixed buffer.
// Only ReadInputFrame matters for the benchmark; the other methods are stubs.
type stubParticipant struct {
	id   string
	buf  [][]int16 // pre-filled frame (channels × frameSize)
	rec  bool
}

func (s *stubParticipant) ID() string                        { return s.id }
func (s *stubParticipant) IsRecording() bool                 { return s.rec }
func (s *stubParticipant) SubmitMix([][]int16, uint32, bool) {}
func (s *stubParticipant) Metrics() ParticipantMetrics {
	return ParticipantMetrics{ID: s.id}
}
func (s *stubParticipant) ReadInputFrame(out [][]int16) bool {
	for c := range s.buf {
		copy(out[c], s.buf[c])
	}
	return true
}

// makeStubParticipants returns N pre-filled participants at the given dimensions.
func makeStubParticipants(n, channels, frameSize int) []Participant {
	out := make([]Participant, n)
	for i := range out {
		p := &stubParticipant{id: "bench"}
		p.buf = makeI16(channels, frameSize)
		// Fill with a simple ramp so the accumulator sees non-zero data.
		for c := range p.buf {
			for s := range p.buf[c] {
				p.buf[c][s] = int16((int32(c)*100 + int32(s)) % 1000)
			}
		}
		out[i] = p
	}
	return out
}

// ── Accumulate ───────────────────────────────────────────────────────────────

func BenchmarkAccumulate(b *testing.B) {
	const (
		channels  = 16
		frameSize = 960
	)
	for _, n := range []int{1, 4, 16, 64} {
		b.Run(memberName(n), func(b *testing.B) {
			members := makeStubParticipants(n, channels, frameSize)
			inbufs := make([][][]int16, n)
			for i := range inbufs {
				inbufs[i] = makeI16(channels, frameSize)
			}
			acc := makeI32(channels, frameSize)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				accumulate(members, channels, frameSize, inbufs, acc)
			}
		})
	}
}

// ── Subtract-and-saturate ────────────────────────────────────────────────────

func BenchmarkSubtractAndSaturate(b *testing.B) {
	const (
		channels  = 16
		frameSize = 960
	)
	// Build an accumulator with a realistic non-trivial sum and a participant
	// contribution to subtract.
	acc := makeI32(channels, frameSize)
	own := makeI16(channels, frameSize)
	out := makeI16(channels, frameSize)
	for c := 0; c < channels; c++ {
		for s := 0; s < frameSize; s++ {
			acc[c][s] = int32(c*1000 + s)
			own[c][s] = int16(s % 500)
		}
	}

	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		subtractAndSaturate(acc, own, out, channels, frameSize)
	}
}

// ── helpers ──────────────────────────────────────────────────────────────────

func memberName(n int) string {
	switch n {
	case 1:
		return "N=1"
	case 4:
		return "N=4"
	case 16:
		return "N=16"
	case 64:
		return "N=64"
	default:
		return "N=?"
	}
}
