package db

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/solean/ponder/internal/model"
)

type replayCounterEntry struct {
	Label string `json:"label"`
	Count int64  `json:"count"`
}

// Arena reports counters through annotations, not on the objects themselves. A
// diff only carries a persistent Counter annotation (the new total) when that
// total changes, and removing the last counter leaves just a CounterRemoved
// event. Replay both so every frame shows the counters an object has.
func populateReplayCounters(frames []model.MatchReplayFrameRow) {
	var (
		prevGameNumber int64
		counters       map[int64]map[int64]int64
	)

	for i := range frames {
		gameNumber := int64(1)
		if frames[i].GameNumber != nil && *frames[i].GameNumber > 0 {
			gameNumber = *frames[i].GameNumber
		}
		// Full snapshots repeat every persistent annotation still in effect.
		if counters == nil || gameNumber != prevGameNumber || frames[i].GameStateType == "full" {
			counters = make(map[int64]map[int64]int64)
			prevGameNumber = gameNumber
		}

		applyReplayCounterAnnotations(counters, frames[i].AnnotationsJSON)

		for j := range frames[i].Objects {
			obj := &frames[i].Objects[j]
			if replayNormalizedZoneType(obj.ZoneType) == "limbo" {
				// Limbo holds the stale copy of an object that has moved on.
				delete(counters, obj.InstanceID)
				continue
			}
			if byType, tracked := counters[obj.InstanceID]; tracked {
				obj.CounterSummaryJSON = encodeReplayCounters(byType)
			}
		}
	}
}

func applyReplayCounterAnnotations(counters map[int64]map[int64]int64, raw string) {
	if !strings.Contains(raw, "AnnotationType_Counter") {
		return
	}

	var payload struct {
		Annotations           []replayClassLevelAnnotation `json:"annotations"`
		PersistentAnnotations []replayClassLevelAnnotation `json:"persistentAnnotations"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return
	}

	apply := func(annotation replayClassLevelAnnotation, amountKey string, update func(current, amount int64) int64) {
		counterType, hasType := replayAnnotationInt(annotation, "counter_type")
		amount, hasAmount := replayAnnotationInt(annotation, amountKey)
		if !hasType || !hasAmount {
			return
		}
		for _, instanceID := range annotation.AffectedIDs {
			if counters[instanceID] == nil {
				counters[instanceID] = make(map[int64]int64)
			}
			counters[instanceID][counterType] = max(0, update(counters[instanceID][counterType], amount))
		}
	}

	for _, annotation := range payload.Annotations {
		switch {
		case replayAnnotationHasType(annotation, "AnnotationType_CounterAdded"):
			apply(annotation, "transaction_amount", func(current, amount int64) int64 { return current + amount })
		case replayAnnotationHasType(annotation, "AnnotationType_CounterRemoved"):
			apply(annotation, "transaction_amount", func(current, amount int64) int64 { return current - amount })
		}
	}
	// Totals win over the events above, which can be missing after a reconnect.
	for _, annotation := range payload.PersistentAnnotations {
		if replayAnnotationHasType(annotation, "AnnotationType_Counter") {
			apply(annotation, "count", func(_, amount int64) int64 { return amount })
		}
	}
}

func replayAnnotationHasType(annotation replayClassLevelAnnotation, want string) bool {
	for _, annotationType := range annotation.Type {
		if strings.EqualFold(strings.TrimSpace(annotationType), want) {
			return true
		}
	}
	return false
}

func replayAnnotationInt(annotation replayClassLevelAnnotation, key string) (int64, bool) {
	for _, detail := range annotation.Details {
		if strings.EqualFold(strings.TrimSpace(detail.Key), key) && len(detail.ValueInt32) > 0 {
			return detail.ValueInt32[0], true
		}
	}
	return 0, false
}

func encodeReplayCounters(byType map[int64]int64) string {
	types := make([]int64, 0, len(byType))
	for counterType, count := range byType {
		if count > 0 {
			types = append(types, counterType)
		}
	}
	if len(types) == 0 {
		return ""
	}
	sort.Slice(types, func(i, j int) bool { return types[i] < types[j] })

	entries := make([]replayCounterEntry, 0, len(types))
	for _, counterType := range types {
		label, known := replayCounterLabels[counterType]
		if !known {
			label = fmt.Sprintf("Counter #%d", counterType)
		}
		entries = append(entries, replayCounterEntry{Label: label, Count: byType[counterType]})
	}
	encoded, err := json.Marshal(entries)
	if err != nil {
		return ""
	}
	return string(encoded)
}

// replayCounterLabels mirrors the CounterType enum in Arena's card database
// (Raw_CardDatabase: Enums joined to Localizations_enUS).
var replayCounterLabels = map[int64]string{
	1:   "+1/+1",
	2:   "-1/-1",
	3:   "Poison",
	4:   "Wind",
	5:   "Time",
	6:   "Fade",
	7:   "Loyalty",
	8:   "Wish",
	9:   "Age",
	10:  "Aim",
	11:  "Arrow",
	12:  "Arrowhead",
	13:  "Awakening",
	14:  "Blaze",
	15:  "Blood",
	16:  "Bounty",
	17:  "Bribery",
	18:  "Carrion",
	19:  "Charge",
	20:  "Control",
	21:  "Corpse",
	22:  "Credit",
	23:  "Cube",
	24:  "Currency",
	25:  "Death",
	26:  "Delay",
	27:  "Depletion",
	28:  "Despair",
	29:  "Devotion",
	30:  "Divinity",
	31:  "Doom",
	32:  "Dream",
	33:  "Echo",
	34:  "Elixir",
	35:  "Energy",
	36:  "Eon",
	37:  "Eyeball",
	38:  "Fate",
	39:  "Feather",
	40:  "Filibuster",
	41:  "Flame",
	42:  "Flood",
	43:  "Fungus",
	44:  "Fuse",
	45:  "Glyph",
	46:  "Gold",
	47:  "Growth",
	48:  "Hatchling",
	49:  "Healing",
	50:  "Hoofprint",
	51:  "Hourglass",
	52:  "Hunger",
	53:  "Ice",
	54:  "Infection",
	55:  "Intervention",
	56:  "Javelin",
	57:  "Ki",
	58:  "Level",
	59:  "Luck",
	60:  "Magnet",
	61:  "Mannequin",
	62:  "Matrix",
	63:  "May",
	64:  "Mine",
	65:  "Mining",
	66:  "Mire",
	67:  "Muster",
	68:  "Net",
	69:  "Omen",
	70:  "Ore",
	71:  "Page",
	72:  "Pain",
	73:  "Paralyzation",
	74:  "Petal",
	75:  "Petrification",
	76:  "Phylactery",
	77:  "Pin",
	78:  "Plague",
	79:  "Polyp",
	80:  "Pressure",
	81:  "Pupa",
	82:  "Quest",
	83:  "Scream",
	84:  "Scroll",
	85:  "Shell",
	86:  "Shield",
	87:  "Shred",
	88:  "Sleep",
	89:  "Sleight",
	90:  "Slime",
	91:  "Soot",
	92:  "Spell",
	93:  "Spore",
	94:  "Storage",
	95:  "Strife",
	96:  "Study",
	97:  "Theft",
	98:  "Tide",
	100: "Tower",
	101: "Training",
	102: "Trap",
	103: "Treasure",
	104: "Verse",
	105: "Vitality",
	106: "Wage",
	107: "Winch",
	108: "Lore",
	109: "+1/+2",
	110: "+0/+1",
	111: "+0/+2",
	112: "+1/+0",
	113: "+2/+2",
	114: "-0/-1",
	115: "-0/-2",
	116: "-1/-0",
	117: "-2/-1",
	118: "-2/-2",
	119: "Manifestation",
	120: "Gem",
	121: "Crystal",
	122: "Isolation",
	123: "Hour",
	124: "Unity",
	125: "Velocity",
	126: "Brick",
	127: "Landmark",
	128: "Prey",
	129: "Silver",
	130: "Egg",
	131: "Hit",
	132: "Knowledge",
	133: "Task",
	134: "Coin",
	135: "Deathtouch",
	136: "First strike",
	137: "Flying",
	138: "Hexproof",
	139: "Lifelink",
	140: "Menace",
	141: "Reach",
	142: "Trample",
	143: "Vigilance",
	144: "Foreshadow",
	145: "Incarnation",
	146: "Soul",
	147: "Voyage",
	148: "Ghostform",
	149: "Night",
	150: "Indestructible",
	151: "Hone",
	152: "Book",
	153: "Point",
	154: "Enlightened",
	155: "Harmony",
	156: "Void",
	157: "Ember",
	158: "Ritual",
	159: "Valor",
	160: "Judgment",
	161: "Invitation",
	162: "Croak",
	163: "Bloodline",
	164: "Suspect",
	165: "Acorn",
	166: "Hatching",
	167: "Stash",
	168: "Collection",
	169: "Rope",
	170: "Ingenuity",
	171: "Phyresis",
	172: "Stun",
	173: "Oil",
	174: "Defense",
	175: "Experience",
	176: "Slumber",
	177: "Rejection",
	178: "Burden",
	179: "Hope",
	180: "Influence",
	181: "Skewer",
	182: "Bore",
	183: "Chorus",
	184: "Dread",
	185: "Finality",
	186: "Bloodstain",
	187: "Impostor",
	188: "Unlock",
	189: "Fetch",
	190: "Loot",
	191: "Exalted",
	192: "Story",
	193: "Everything",
	194: "Blight",
	195: "Supply",
	196: "Feeding",
	197: "Nest",
	198: "Possession",
	199: "Rev",
	200: "Incubation",
	201: "Revival",
	202: "Fellowship",
	203: "Bait",
	204: "Wreck",
	205: "Decayed",
	206: "Conqueror",
	207: "Fire",
	208: "Film",
	209: "Double strike",
	210: "Invasion",
	211: "Plan",
	212: "Saurian",
	213: "Peace",
	214: "Promotion",
	215: "Haste",
	216: "Shadow",
	217: "Refine",
}
