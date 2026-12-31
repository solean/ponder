package model

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// Every pointer field must be compared by value. This fails when a new one is
// added to the row without adding it to replayObjectKey.
func TestCompactReplaySharesEqualObjectsBehindDifferentPointers(t *testing.T) {
	build := func(frameID int64) MatchReplayFrameObjectRow {
		object := MatchReplayFrameObjectRow{ID: frameID * 10, FrameID: frameID, InstanceID: 7, CardID: 9, ZoneType: "hand"}
		value := reflect.ValueOf(&object).Elem()
		for i := range value.NumField() {
			if field := value.Field(i); field.Kind() == reflect.Pointer {
				field.Set(reflect.New(field.Type().Elem()))
			}
		}
		return object
	}
	replay := NewCompactReplay([]MatchReplayFrameRow{
		{ID: 1, Objects: []MatchReplayFrameObjectRow{build(1)}},
		{ID: 2, Objects: []MatchReplayFrameObjectRow{build(2)}},
	})
	if len(replay.Objects) != 1 {
		t.Fatalf("got %d objects, want 1 shared object", len(replay.Objects))
	}
}

func TestCompactReplayKeepsEveryDifferenceAndOrder(t *testing.T) {
	zero, one := int64(0), int64(1)
	states := []MatchReplayFrameObjectRow{
		{InstanceID: 1},
		{InstanceID: 1, Power: &zero}, // zero is not the same as missing
		{InstanceID: 1, Power: &one},
		{InstanceID: 1, Toughness: &one},
		{InstanceID: 1, IsTapped: true},
		{InstanceID: 1, DetailsJSON: `{"a":1}`},
		{InstanceID: 2},
	}
	reversed := make([]MatchReplayFrameObjectRow, 0, len(states))
	for i := len(states) - 1; i >= 0; i-- {
		reversed = append(reversed, states[i])
	}
	frames := []MatchReplayFrameRow{{ID: 1, Objects: states}, {ID: 2}, {ID: 3, Objects: reversed}}

	replay := NewCompactReplay(frames)
	if len(replay.Objects) != len(states) {
		t.Fatalf("got %d objects, want %d", len(replay.Objects), len(states))
	}
	for i, frame := range replay.Frames {
		var expanded []MatchReplayFrameObjectRow
		for _, ref := range frame.ObjectRefs {
			expanded = append(expanded, replay.Objects[ref])
		}
		if !reflect.DeepEqual(expanded, frames[i].Objects) {
			t.Fatalf("frame %d expanded to %+v, want %+v", i, expanded, frames[i].Objects)
		}
	}
	if len(frames[0].Objects) != len(states) {
		t.Fatal("compacting changed the source frames")
	}
}

func TestCompactReplayJSON(t *testing.T) {
	encode := func(frames []MatchReplayFrameRow) string {
		raw, err := json.Marshal(NewCompactReplay(frames))
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	if got := encode(nil); got != `{"objects":[],"frames":[]}` {
		t.Fatalf("empty replay = %s", got)
	}
	got := encode([]MatchReplayFrameRow{{
		ID: 5, ActionsJSON: `[{"secret":1}]`, AnnotationsJSON: `{}`,
		Objects: []MatchReplayFrameObjectRow{{ID: 50, FrameID: 5, InstanceID: 7}},
	}})
	if !strings.Contains(got, `"id":5,"annotationsJson":"{}","objects":[0]`) {
		t.Fatalf("frame does not refer to its object: %s", got)
	}
	for _, unwanted := range []string{"actionsJson", "frameId", `"id":50`} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("payload contains %s: %s", unwanted, got)
		}
	}
}
