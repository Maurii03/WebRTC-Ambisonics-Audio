// proto_bench_test.go — micro-benchmarks for the wire-format marshal and parse
// hot paths (legacy 9-byte header and bundled v2).
//
// Run with:
//
//	go test -bench=. -benchmem -count=10 ./mcu/internal/proto/ | tee bench-proto.txt
package proto_test

import (
	"testing"

	"github.com/Maurii03/ambirtc-mcu/internal/proto"
)

// ── Legacy parse (9-byte header) ─────────────────────────────────────────────

func BenchmarkParse(b *testing.B) {
	for _, pl := range []int{20, 200, 1500} {
		b.Run(payloadName(pl), func(b *testing.B) {
			pkt, err := buildTestPacket(pl)
			if err != nil {
				b.Fatal(err)
			}
			buf, err := pkt.MarshalBinary()
			if err != nil {
				b.Fatal(err)
			}

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				_, _ = proto.Parse(buf)
			}
		})
	}
}

// ── Legacy marshal (AppendTo with reused buffer) ─────────────────────────────

func BenchmarkAppendTo(b *testing.B) {
	for _, pl := range []int{20, 200, 1500} {
		b.Run(payloadName(pl), func(b *testing.B) {
			pkt, err := buildTestPacket(pl)
			if err != nil {
				b.Fatal(err)
			}
			// Pre-allocate dst with enough capacity for the largest payload.
			dst := make([]byte, 0, proto.HeaderSize+pl)

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				dst = dst[:0] // reset length, keep capacity
				dst, _ = pkt.AppendTo(dst)
			}
		})
	}
}

// ── Bundled marshal ──────────────────────────────────────────────────────────

func BenchmarkMarshalBundle(b *testing.B) {
	for _, cfg := range bundleConfigs() {
		b.Run(cfg.name, func(b *testing.B) {
			chans := makeBundlePayloads(cfg.n, 200) // 200-byte payload per channel
			var frameTs uint32 = 12345

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				_, _ = proto.MarshalBundle(frameTs, chans, false)
			}
		})
	}
}

// ── Bundled parse ────────────────────────────────────────────────────────────

func BenchmarkParseBundle(b *testing.B) {
	for _, cfg := range bundleConfigs() {
		b.Run(cfg.name, func(b *testing.B) {
			chans := makeBundlePayloads(cfg.n, 200)
			buf, err := proto.MarshalBundle(12345, chans, false)
			if err != nil {
				b.Fatal(err)
			}

			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				_, _, _, _ = proto.ParseBundle(buf)
			}
		})
	}
}

// ── helpers ──────────────────────────────────────────────────────────────────

func buildTestPacket(payloadLen int) (proto.Packet, error) {
	payload := make([]byte, payloadLen)
	for i := range payload {
		payload[i] = byte(i % 256)
	}
	return proto.Packet{
		ChIdx:   0,
		SeqNum:  42,
		FrameTs: 1000,
		Payload: payload,
	}, nil
}

type bundleCfg struct {
	name string
	n    int
}

func bundleConfigs() []bundleCfg {
	return []bundleCfg{
		{"4ch", 4},
		{"8ch", 8},
		{"16ch", 16},
	}
}

func makeBundlePayloads(n, payloadLen int) []proto.ChannelPayload {
	out := make([]proto.ChannelPayload, n)
	for i := range out {
		p := make([]byte, payloadLen)
		for j := range p {
			p[j] = byte((i*payloadLen + j) % 256)
		}
		out[i] = proto.ChannelPayload{ChIdx: uint8(i), Payload: p}
	}
	return out
}

func payloadName(pl int) string {
	switch pl {
	case 20:
		return "20B"
	case 200:
		return "200B"
	case 1500:
		return "1500B"
	default:
		return "?"
	}
}
