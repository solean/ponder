package model

// CompactReplay is the replay as the API sends it. Consecutive frames repeat
// nearly every object, so each distinct object state is listed once and frames
// refer to it by position. The web app expands it in lib/replay/compact.ts.
type CompactReplay struct {
	Objects []MatchReplayFrameObjectRow `json:"objects"`
	Frames  []CompactReplayFrame        `json:"frames"`
}

// CompactReplayFrame replaces a frame's objects with indexes into
// CompactReplay.Objects, in the same order.
type CompactReplayFrame struct {
	MatchReplayFrameRow
	ObjectRefs []int `json:"objects,omitempty"`
}

type optionalInt64 struct {
	value int64
	valid bool
}

// replayObjectKey is an object's comparable state. The row's pointer fields
// are cleared and compared by value instead. A pointer field missing here
// would compare by address, which costs duplicates but never merges objects
// that differ.
type replayObjectKey struct {
	row MatchReplayFrameObjectRow

	ownerSeatID, controllerSeatID, zoneID, zonePosition optionalInt64
	power, toughness, attackTargetID, classLevel        optionalInt64
}

func newReplayObjectKey(object MatchReplayFrameObjectRow) replayObjectKey {
	take := func(field **int64) optionalInt64 {
		if *field == nil {
			return optionalInt64{}
		}
		value := **field
		*field = nil
		return optionalInt64{value: value, valid: true}
	}

	// Row identity differs in every frame and is not part of the API payload.
	object.ID, object.FrameID = 0, 0
	key := replayObjectKey{
		ownerSeatID:      take(&object.OwnerSeatID),
		controllerSeatID: take(&object.ControllerSeatID),
		zoneID:           take(&object.ZoneID),
		zonePosition:     take(&object.ZonePosition),
		power:            take(&object.Power),
		toughness:        take(&object.Toughness),
		attackTargetID:   take(&object.AttackTargetID),
		classLevel:       take(&object.ClassLevel),
	}
	key.row = object
	return key
}

// NewCompactReplay shares repeated object states between frames. Call it after
// every step that fills in object fields, such as card names.
func NewCompactReplay(frames []MatchReplayFrameRow) CompactReplay {
	out := CompactReplay{
		Objects: []MatchReplayFrameObjectRow{},
		Frames:  make([]CompactReplayFrame, 0, len(frames)),
	}
	indexByKey := make(map[replayObjectKey]int)
	for _, frame := range frames {
		compact := CompactReplayFrame{MatchReplayFrameRow: frame}
		compact.Objects = nil
		if len(frame.Objects) > 0 {
			compact.ObjectRefs = make([]int, 0, len(frame.Objects))
		}
		for _, object := range frame.Objects {
			key := newReplayObjectKey(object)
			index, seen := indexByKey[key]
			if !seen {
				index = len(out.Objects)
				indexByKey[key] = index
				out.Objects = append(out.Objects, object)
			}
			compact.ObjectRefs = append(compact.ObjectRefs, index)
		}
		out.Frames = append(out.Frames, compact)
	}
	return out
}
