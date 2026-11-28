package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"strings"
	"sync"
	"testing"
	"time"
)

const benchImageSize = 64 * 1024

// benchImage returns a deterministic, incompressible screenshot stand-in.
func benchImage(chapter, step, version int) []byte {
	seed := sha256.Sum256([]byte(fmt.Sprintf("%d/%d/%d", chapter, step, version)))
	r := rand.New(rand.NewChaCha8(seed))
	image := make([]byte, benchImageSize)
	for i := 0; i < len(image); i += 8 {
		binary.LittleEndian.PutUint64(image[i:], r.Uint64())
	}
	return image
}

// benchRecord writes a run record; version(c, s) selects each screenshot's variant.
func benchRecord(b *testing.B, path string, tests, steps int, version func(c, s int) int) [][]string {
	b.Helper()
	chapters := make([]chapter, tests)
	names := make([][]string, tests)
	for c := range chapters {
		chapters[c] = chapter{Title: fmt.Sprintf("Test %03d", c), Start: int64(c), Steps: make([]step, steps)}
		names[c] = make([]string, steps)
		for s := range chapters[c].Steps {
			image := benchImage(c, s, version(c, s))
			chapters[c].Steps[s] = step{Title: fmt.Sprintf("Step %03d", s), Image: image}
			names[c][s] = fmt.Sprintf("%x.png", sha256.Sum256(image))
		}
	}
	data, err := json.Marshal(chapters)
	if err != nil {
		b.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		b.Fatal(err)
	}
	return names
}

// peakHeap samples live Go heap bytes until stop is called and returns the maximum seen.
func peakHeap() (stop func() uint64) {
	sample := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	read := func() uint64 { metrics.Read(sample); return sample[0].Value.Uint64() }
	var peak uint64
	var mu sync.Mutex
	done := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		for {
			v := read()
			mu.Lock()
			peak = max(peak, v)
			mu.Unlock()
			select {
			case <-done:
				return
			case <-ticker.C:
			}
		}
	}()
	return func() uint64 {
		close(done)
		<-finished
		mu.Lock()
		defer mu.Unlock()
		return max(peak, read())
	}
}

// BenchmarkGenerateUpdate measures one generate call on an edited manual, from
// reading the run record to writing manual.md and .boom-base.md. Playwright is
// not included. The note in the middle of the manual makes every update go
// through git merge-file, as in a manual a person has edited.
func BenchmarkGenerateUpdate(b *testing.B) {
	sizes := []struct{ tests, steps int }{{2, 5}, {20, 10}, {50, 20}}
	scenarios := []struct {
		name    string
		changed func(c, s int) bool
	}{
		{"unchanged", func(c, s int) bool { return false }},
		{"one-image", func(c, s int) bool { return c == 0 && s == 0 }},
		{"all-images", func(c, s int) bool { return true }},
	}
	for _, size := range sizes {
		for _, scenario := range scenarios {
			images := size.tests * size.steps
			b.Run(fmt.Sprintf("images=%d/%s", images, scenario.name), func(b *testing.B) {
				dir := b.TempDir()
				out := filepath.Join(dir, "manual")
				records := [2]string{filepath.Join(dir, "run-0.json"), filepath.Join(dir, "run-1.json")}
				var names [2][][]string
				for v, record := range records {
					names[v] = benchRecord(b, record, size.tests, size.steps, func(c, s int) int {
						if scenario.changed(c, s) {
							return v
						}
						return 0
					})
				}
				if err := generate(records[0], out, nil); err != nil {
					b.Fatal(err)
				}
				manual := filepath.Join(out, "manual.md")
				text, err := os.ReadFile(manual)
				if err != nil {
					b.Fatal(err)
				}
				edited := strings.Replace(string(text), "\n## Test 000\n", "\n## Test 000\n\nReviewer note\n", 1)
				if err := os.WriteFile(manual, []byte(edited), 0600); err != nil {
					b.Fatal(err)
				}
				var peak uint64
				b.SetBytes(int64(images * benchImageSize))
				b.ReportAllocs()
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					// Alternate between two records so that each changed run writes new
					// screenshots; remove them first so every run pays for the write.
					next := (i + 1) % 2
					b.StopTimer()
					for c := range names[next] {
						for s, name := range names[next][c] {
							if scenario.changed(c, s) {
								os.Remove(filepath.Join(out, "assets", name))
							}
						}
					}
					runtime.GC() // start each run from live data only, so the peak belongs to this run
					b.StartTimer()
					stop := peakHeap()
					if err := generate(records[next], out, nil); err != nil {
						b.Fatal(err)
					}
					peak = max(peak, stop())
				}
				b.StopTimer()
				b.ReportMetric(float64(peak)/(1<<20), "peak-heap-MiB")
				final, err := os.ReadFile(manual)
				if err != nil || !strings.Contains(string(final), "Reviewer note") {
					b.Fatal("the reviewer note must survive every update", err)
				}
			})
		}
	}
}
