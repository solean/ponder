package main

import (
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"github.com/solean/ponder/internal/model"
)

// Zone IDs as Arena numbers them in a two-player game.
const (
	zoneStack        = 27
	zoneBattlefield  = 28
	zoneSelfHand     = 31
	zoneSelfGrave    = 33
	zoneOpponentHand = 35
	zoneOpponentGrav = 37
)

// game plays one game out frame by frame, the way the parser stores it: every
// frame holds the whole visible board.
type game struct {
	s            *seeder
	tx           *sql.Tx
	match        string
	number       int64
	state        int64
	turn         int64
	at           time.Time
	life         [3]int64
	objects      []model.MatchReplayFrameObjectRow
	stage, phase string
}

func (g *game) add(cardID, seat, zone int64, zoneType string) int64 {
	instance := g.s.next()
	c := card{}
	if cardID > 0 {
		c = cardByID(cardID)
	}
	object := model.MatchReplayFrameObjectRow{
		InstanceID: instance, CardID: cardID, OwnerSeatID: ptr(seat), ControllerSeatID: ptr(seat),
		ZoneID: ptr(zone), ZoneType: zoneType, Visibility: "public",
	}
	if zoneType == "hand" {
		object.Visibility = "private"
	}
	if types := cardTypes(c.typ); len(types) > 0 {
		details, err := json.Marshal(map[string]any{"cardTypes": types})
		must(err)
		object.DetailsJSON = string(details)
	}
	if c.tough > 0 {
		object.Power, object.Toughness = ptr(c.power), ptr(c.tough)
	}
	g.objects = append(g.objects, object)
	return instance
}

// cardTypes are a type line's card types under Arena's names. The live mana
// panel needs them to count lands.
func cardTypes(typeLine string) []string {
	var types []string
	for _, word := range strings.Fields(typeLine) {
		switch word {
		case "Land", "Creature", "Artifact", "Instant", "Sorcery":
			types = append(types, "CardType_"+word)
		}
	}
	return types
}

func (g *game) object(instance int64) *model.MatchReplayFrameObjectRow {
	for i := range g.objects {
		if g.objects[i].InstanceID == instance {
			return &g.objects[i]
		}
	}
	panic("unknown instance")
}

func (g *game) move(instance, zone int64, zoneType string) {
	object := g.object(instance)
	object.ZoneID, object.ZoneType, object.Visibility = ptr(zone), zoneType, "public"
}

func (g *game) inHand(cardID int64) int64 {
	for _, object := range g.objects {
		if object.ZoneType == "hand" && object.CardID == cardID && *object.OwnerSeatID == selfSeat {
			return object.InstanceID
		}
	}
	panic("card is not in hand")
}

func (g *game) frame(winner, reason string) {
	g.state++
	g.at = g.at.Add(8 * time.Second)
	life, err := json.Marshal(map[int64]int64{selfSeat: g.life[selfSeat], opponentSeat: g.life[opponentSeat]})
	must(err)
	kind := "Diff"
	if g.state == 1 {
		kind = "Full"
	}
	objects := append([]model.MatchReplayFrameObjectRow(nil), g.objects...)
	_, err = g.s.store.ReplaceMatchReplayFrame(g.s.ctx, g.tx, g.match, g.number, g.state, g.state-1, g.turn,
		kind, g.stage, g.phase, winner, reason, ts(g.at), "e2e", life, nil, nil, objects)
	must(err)
}

func (g *game) open(hands ...[]int64) {
	g.stage = "Start"
	for _, hand := range hands {
		g.objects = nil
		for _, id := range hand {
			g.add(id, selfSeat, zoneSelfHand, "hand")
		}
		for range 7 {
			g.add(0, opponentSeat, zoneOpponentHand, "hand")
		}
		g.frame("", "")
	}
	g.stage = "Play"
}

func (g *game) begin(turn int64) {
	g.turn, g.phase = turn, "Main1"
	g.frame("", "")
}

// cast plays a card from the player's hand; spells pass through the stack.
func (g *game) cast(cardID int64) int64 {
	instance := g.inHand(cardID)
	g.s.play(g.tx, g.match, g.number, instance, cardID, selfSeat, g.turn, g.at)
	return g.resolve(instance, zoneSelfGrave)
}

func (g *game) opponentCast(cardID int64) int64 {
	for i := range g.objects {
		if g.objects[i].ZoneType == "hand" && *g.objects[i].OwnerSeatID == opponentSeat {
			g.objects = append(g.objects[:i], g.objects[i+1:]...)
			break
		}
	}
	instance := g.add(cardID, opponentSeat, zoneStack, "stack")
	g.s.play(g.tx, g.match, g.number, instance, cardID, opponentSeat, g.turn, g.at)
	must(g.s.store.UpsertMatchOpponentCardInstance(g.s.ctx, g.tx, g.match, g.number, instance, cardID, ts(g.at), "e2e"))
	return g.resolve(instance, zoneOpponentGrav)
}

func (g *game) resolve(instance, graveyard int64) int64 {
	c := cardByID(g.object(instance).CardID)
	if c.id > swamp {
		g.move(instance, zoneStack, "stack")
		g.frame("", "")
	}
	if c.id <= swamp || c.tough > 0 {
		g.move(instance, zoneBattlefield, "battlefield")
	} else {
		g.move(instance, graveyard, "graveyard")
	}
	g.frame("", "")
	return instance
}

func (g *game) draw(cardID int64) {
	g.add(cardID, selfSeat, zoneSelfHand, "hand")
	g.frame("", "")
}

func (g *game) attack(instance, damage, defender int64) {
	g.phase = "Combat"
	attacker := g.object(instance)
	attacker.AttackState, attacker.IsTapped = "attacking", true
	g.frame("", "")
	g.life[defender] -= damage
	g.frame("", "")
	attacker = g.object(instance)
	attacker.AttackState, attacker.IsTapped = "", false
}

func (g *game) end(winner, reason string) {
	g.stage = "GameOver"
	g.frame(winner, reason)
}

var openingHand = []int64{mountain, mountain, mountain, cinderHound, sparkVolley, emberDuelist, furnaceAdept}

func (s *seeder) newGame(tx *sql.Tx, matchID string, number int64, at time.Time) *game {
	return &game{s: s, tx: tx, match: matchID, number: number, at: at, life: [3]int64{0, 20, 20}}
}

func expand(section string) []int64 {
	var out []int64
	for _, c := range cinderAggroV2 {
		if c.Section != section {
			continue
		}
		for range c.Quantity {
			out = append(out, c.CardID)
		}
	}
	return out
}

func (s *seeder) submitDeck(tx *sql.Tx, matchID string, number int64, at time.Time) {
	must(s.store.ReplaceMatchGameDeckSnapshot(s.ctx, tx, matchID, number, ts(at), "e2e", expand("main"), expand("sideboard")))
}

// curve plays the first turns every fixture game shares.
func (g *game) curve() {
	g.begin(1)
	g.cast(mountain)
	hound := g.cast(cinderHound)
	g.begin(2)
	g.opponentCast(island)
	g.begin(3)
	g.draw(magmaRite)
	g.cast(mountain)
	g.cast(emberDuelist)
	g.attack(hound, 2, opponentSeat)
	g.begin(4)
	g.opponentCast(swamp)
	g.opponentCast(nightCourier)
	g.begin(5)
	g.draw(skyfireDragon)
	g.cast(sparkVolley)
}

// replayMatch is a best-of-three with a full replay: a win, a loss after a
// mulligan, then a win.
func (s *seeder) replayMatch() {
	m := match{id: "m-07", event: "Traditional_Ladder", deck: "deck-cinder", opponent: "Moonbright", at: s.day(2), won: true, reason: "Concede", rank: rank("Platinum", 4, 2, 91)}
	s.tx(mainAccount, func(tx *sql.Tx) {
		s.start(tx, m)

		at := m.at
		s.submitDeck(tx, m.id, 1, at)
		g := s.newGame(tx, m.id, 1, at)
		g.open(openingHand)
		g.curve()
		g.life[opponentSeat] = 0
		g.end("self", "Damage")

		at = m.at.Add(10 * time.Minute)
		s.submitDeck(tx, m.id, 2, at)
		g = s.newGame(tx, m.id, 2, at)
		g.open([]int64{pyreTitan, pyreTitan, skyfireDragon, skyfireDragon, magmaRite, mountain, furnaceAdept}, openingHand)
		g.curve()
		g.begin(6)
		g.opponentCast(island)
		king := g.opponentCast(hollowKing)
		g.attack(king, 20, selfSeat)
		g.end("opponent", "Damage")

		at = m.at.Add(20 * time.Minute)
		s.submitDeck(tx, m.id, 3, at)
		g = s.newGame(tx, m.id, 3, at)
		g.open(openingHand)
		g.curve()
		g.end("self", "Concede")

		s.finish(tx, m, 16, 30*time.Minute)
	})
}

// liveMatch is a match still being played: turns taken, no result.
func (s *seeder) liveMatch() {
	m := match{id: "m-live", event: "Ladder", deck: "deck-cinder", opponent: "Wintergreen", at: s.now.Add(-4 * time.Minute)}
	s.tx(mainAccount, func(tx *sql.Tx) {
		s.start(tx, m)
		s.submitDeck(tx, m.id, 1, m.at)
		g := s.newGame(tx, m.id, 1, m.at)
		g.open(openingHand)
		g.curve()
	})
}

// liveDraft leaves pack 1, pick 2 of a new draft waiting for an answer.
func (s *seeder) liveDraft() {
	id := "draft-live"
	event := "PremierDraft_TST_20261201"
	at := s.now.Add(-time.Minute)
	s.tx(mainAccount, func(tx *sql.Tx) {
		must(s.store.UpsertEventRunJoin(s.ctx, tx, event, "Gem", 1500, ts(at)))
		session, err := s.store.EnsureDraftSession(s.ctx, tx, event, &id, false, ts(at))
		must(err)
		must(s.store.InsertDraftPick(s.ctx, tx, session, 1, 1, []int64{skyfireDragon}, []int64{skyfireDragon, cinderHound, tideScholar}, ts(at)))
		must(s.store.InsertDraftPick(s.ctx, tx, session, 1, 2, nil, []int64{emberDuelist, groveCaller, hollowKing, wildrootSurge}, ts(at)))
	})
}
