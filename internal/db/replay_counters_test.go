package db

import (
	"fmt"
	"testing"

	"github.com/solean/ponder/internal/model"
)

func counterTestAnnotation(annotationType string, counterType int64, amountKey string, amount int64) string {
	return fmt.Sprintf(`{"affectedIds":[329],"type":["AnnotationType_%s"],"details":[{"key":"%s","valueInt32":[%d]},{"key":"counter_type","valueInt32":[%d]}]}`,
		annotationType, amountKey, amount, counterType)
}

func TestPopulateReplayCounters(t *testing.T) {
	total := func(counterType, count int64) string {
		return `{"persistentAnnotations":[` + counterTestAnnotation("Counter", counterType, "count", count) + `]}`
	}
	removed := `{"annotations":[` + counterTestAnnotation("CounterRemoved", 6, "transaction_amount", 1) + `]}`
	game1, game2 := int64(1), int64(2)

	steps := []struct {
		game        *int64
		stateType   string
		annotations string
		zone        string
		want        string
		wantChange  bool
	}{
		{&game1, "diff", "", "stack", "", false},
		// Entering with counters is part of the move, not a separate change.
		{&game1, "diff", total(6, 2), "battlefield", `[{"label":"Fade","count":2}]`, false},
		{&game1, "diff", "", "battlefield", `[{"label":"Fade","count":2}]`, false},
		// The total wins over an event in the same frame.
		{&game1, "diff", `{"annotations":[` + counterTestAnnotation("CounterRemoved", 6, "transaction_amount", 1) + `],"persistentAnnotations":[` + counterTestAnnotation("Counter", 6, "count", 1) + `]}`,
			"battlefield", `[{"label":"Fade","count":1}]`, true},
		// The last counter leaves no total behind.
		{&game1, "diff", removed, "battlefield", "", true},
		{&game1, "diff", removed, "battlefield", "", false},
		{&game1, "diff", total(9999, 3), "battlefield", `[{"label":"Counter #9999","count":3}]`, true},
		{&game1, "full", total(1, 4), "battlefield", `[{"label":"+1/+1","count":4}]`, true},
		{&game1, "diff", "", "limbo", "", false},
		{&game1, "diff", total(1, 4), "battlefield", `[{"label":"+1/+1","count":4}]`, false},
		{&game2, "diff", "", "battlefield", "", false},
	}

	frames := make([]model.MatchReplayFrameRow, len(steps))
	for i, step := range steps {
		frames[i] = model.MatchReplayFrameRow{
			GameNumber:      step.game,
			GameStateType:   step.stateType,
			AnnotationsJSON: step.annotations,
			Objects:         []model.MatchReplayFrameObjectRow{replayChangeTestObject(329, 13747, 1, "self", step.zone, "public")},
		}
	}
	populateReplayCounters(frames)
	populateReplayFrameChanges(frames)

	for i, step := range steps {
		if got := frames[i].Objects[0].CounterSummaryJSON; got != step.want {
			t.Errorf("frame %d counters = %q, want %q", i, got, step.want)
		}
		changed := false
		for _, change := range frames[i].Changes {
			changed = changed || change.Action == "counters_change"
		}
		if changed != step.wantChange {
			t.Errorf("frame %d counters_change = %v, want %v", i, changed, step.wantChange)
		}
	}
}
