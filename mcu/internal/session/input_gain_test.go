package session

import (
	"math"
	"testing"
)

// TestApplyInputGain checks the per-sample makeup gain scales correctly and
// saturates at the int16 bounds (never wraps).
func TestApplyInputGain(t *testing.T) {
	pcm := []int16{0, 100, -100, 20000, -20000}
	applyInputGain(pcm, 2.0)
	want := []int16{0, 200, -200, 32767, -32768} // last two saturate
	for i := range pcm {
		if pcm[i] != want[i] {
			t.Errorf("applyInputGain[%d] = %d, want %d", i, pcm[i], want[i])
		}
	}
}

// TestApplyInputGainUnityIdentity verifies gain 1.0 leaves samples untouched.
func TestApplyInputGainUnityIdentity(t *testing.T) {
	pcm := []int16{0, 1, -1, 12345, -12345, 32767, -32768}
	orig := append([]int16(nil), pcm...)
	applyInputGain(pcm, 1.0)
	for i := range pcm {
		if pcm[i] != orig[i] {
			t.Errorf("unity gain changed sample %d: %d -> %d", i, orig[i], pcm[i])
		}
	}
}

// TestSetInputGainClamps checks the [0, maxInputGain] clamp and NaN handling.
func TestSetInputGainClamps(t *testing.T) {
	var s Session
	cases := []struct {
		set, want float32
	}{
		{4.0, 4.0},
		{1.0, 1.0},
		{-1.0, 0.0},               // negative clamps to 0
		{1e9, maxInputGain},       // over-large clamps to the cap
		{maxInputGain, maxInputGain},
		{float32(math.NaN()), 0.0}, // NaN clamps to 0
	}
	for _, c := range cases {
		s.SetInputGain(c.set)
		if got := s.inputGain(); got != c.want {
			t.Errorf("SetInputGain(%v) -> inputGain() = %v, want %v", c.set, got, c.want)
		}
	}
}
