// codec_bench_test.go — micro-benchmarks for the Opus codec and PCM conversion
// hot paths. Run with:
//
//	go test -bench=. -benchmem -count=10 ./mcu/internal/codec/ | tee bench-codec.txt
package codec

import (
	"math"
	"testing"

	"github.com/Maurii03/ambirtc-mcu/internal/proto"
)

// sink prevents the compiler from eliminating benchmark results.
var sinkInt int
var sinkErr error

// ── Encode ───────────────────────────────────────────────────────────────────

func BenchmarkEncode(b *testing.B) {
	for _, fs := range proto.ValidFrameSizes {
		b.Run(frameSizeName(fs), func(b *testing.B) {
			enc, err := NewEncoder(AppRestrictedLowdelay, proto.BitRate)
			if err != nil {
				b.Fatal(err)
			}
			pcm := make([]int16, fs)
			// Fill with a low-level tone so the encoder has non-silent input
			// (silence compresses trivially and skews real-world results).
			freq := 440.0
			for s := range pcm {
				pcm[s] = int16(0.3 * 32767 * toneSample(freq, s))
			}
			out := make([]byte, MaxPacketBytes)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				sinkInt, sinkErr = enc.Encode(pcm, out)
			}
		})
	}
}

// ── Decode ───────────────────────────────────────────────────────────────────

func BenchmarkDecode(b *testing.B) {
	for _, fs := range proto.ValidFrameSizes {
		b.Run(frameSizeName(fs), func(b *testing.B) {
			// Encode a few warm-up frames (Opus CELT state), then use the last
			// one as the stable decode payload.
			enc, err := NewEncoder(AppRestrictedLowdelay, proto.BitRate)
			if err != nil {
				b.Fatal(err)
			}
			pcmIn := make([]int16, fs)
			freq := 440.0
			for s := range pcmIn {
				pcmIn[s] = int16(0.3 * 32767 * toneSample(freq, s))
			}
			out := make([]byte, MaxPacketBytes)
			var payload []byte
			for range 5 {
				n, err := enc.Encode(pcmIn, out)
				if err != nil {
					b.Fatal(err)
				}
				payload = make([]byte, n)
				copy(payload, out[:n])
			}
			if len(payload) == 0 {
				b.Skip("encode produced empty payload — cannot benchmark decode")
			}

			dec, err := NewDecoder()
			if err != nil {
				b.Fatal(err)
			}
			pcmOut := make([]int16, MaxFrameSamples)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				sinkInt, sinkErr = dec.Decode(payload, pcmOut)
			}
		})
	}
}

// ── PCM conversion ───────────────────────────────────────────────────────────

func BenchmarkFloat32ToInt16(b *testing.B) {
	for _, fs := range []int{120, 960, 2880} {
		b.Run(frameSizeName(fs), func(b *testing.B) {
			src := make([]float32, fs)
			for s := range src {
				src[s] = float32(s)/float32(fs)*2 - 1 // ramp -1..+1
			}
			dst := make([]int16, fs)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				Float32ToInt16(dst, src)
			}
		})
	}
}

func BenchmarkInt16ToFloat32(b *testing.B) {
	for _, fs := range []int{120, 960, 2880} {
		b.Run(frameSizeName(fs), func(b *testing.B) {
			src := make([]int16, fs)
			for s := range src {
				src[s] = int16(int32(s%65535) - 32768) // full int16 range
			}
			dst := make([]float32, fs)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				Int16ToFloat32(dst, src)
			}
		})
	}
}

// ── helpers ──────────────────────────────────────────────────────────────────

func frameSizeName(fs int) string {
	switch fs {
	case 120:
		return "120-2.5ms"
	case 240:
		return "240-5ms"
	case 480:
		return "480-10ms"
	case 960:
		return "960-20ms"
	case 1920:
		return "1920-40ms"
	case 2880:
		return "2880-60ms"
	default:
		return "unknown"
	}
}

// toneSample returns sin(2π·freq·idx/SampleRate) for tone generation.
func toneSample(freq float64, idx int) float64 {
	return math.Sin(2 * math.Pi * freq * float64(idx) / float64(proto.SampleRate))
}
