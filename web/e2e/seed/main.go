// Command seed writes the fixture databases the browser tests run against.
//
// It goes through the same store functions the log parser uses, so the
// fixtures follow the schema through migrations instead of hard-coding it.
//
//	go run ./web/e2e/seed -out <dir>
//
// writes one database per scenario: empty.db, base.db, live-match.db and
// live-draft.db. Dates are relative to now, so rolling ranges such as "last 30
// days" always hold the same matches.
package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"path/filepath"
	"time"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func main() {
	log.SetFlags(0)
	out := flag.String("out", "", "directory to write the databases to")
	flag.Parse()
	if *out == "" {
		log.Fatal("seed: -out is required")
	}
	scenarios := []struct {
		name  string
		build func(*seeder)
	}{
		{"empty", func(*seeder) {}},
		{"base", (*seeder).base},
		{"live-match", func(s *seeder) { s.base(); s.liveMatch() }},
		{"live-draft", func(s *seeder) { s.base(); s.liveDraft() }},
	}
	for _, scenario := range scenarios {
		if err := write(filepath.Join(*out, scenario.name+".db"), scenario.build); err != nil {
			log.Fatalf("seed %s: %v", scenario.name, err)
		}
	}
}

func write(path string, build func(*seeder)) error {
	ctx := context.Background()
	database, err := db.Open(path)
	if err != nil {
		return err
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		return err
	}
	s := &seeder{ctx: ctx, store: db.NewStore(database), now: time.Now(), instance: 100}
	build(s)
	if _, err := s.store.RunMaintenance(ctx); err != nil {
		return err
	}
	// The tests copy only the .db file, so nothing may be left in the WAL.
	_, err = database.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`)
	return err
}

type seeder struct {
	ctx      context.Context
	store    *db.Store
	now      time.Time
	instance int64
	line     int64
}

func must(err error) {
	if err != nil {
		log.Panic(err)
	}
}

func ptr[T any](v T) *T { return &v }

// tx runs one write batch and tags everything it created with an account, as
// the parser does.
func (s *seeder) tx(persona string, fn func(tx *sql.Tx)) {
	tx, err := s.store.BeginTx(s.ctx)
	must(err)
	defer tx.Rollback()
	marks, err := s.store.PersonaWatermarks(s.ctx, tx)
	must(err)
	fn(tx)
	must(s.store.ClaimPersonaRows(s.ctx, tx, persona, marks))
	must(tx.Commit())
}

// day is 18:00 local time that many days ago: far from midnight, so a match
// never slides onto a neighbouring calendar day.
func (s *seeder) day(ago int) time.Time {
	d := s.now.AddDate(0, 0, -ago)
	return time.Date(d.Year(), d.Month(), d.Day(), 18, 0, 0, 0, d.Location())
}

func ts(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (s *seeder) next() int64 { s.instance++; return s.instance }

const (
	mainAccount = "E2EMAINACCOUNT"
	altAccount  = "E2EALTACCOUNT"

	premierDraft = "PremierDraft_TST_20261103"
	quickDraft   = "QuickDraft_TST_20261110"

	selfSeat     = 1
	opponentSeat = 2
)

func (s *seeder) base() {
	s.catalog()

	// The last name saved is the one the Overview greets.
	s.tx(altAccount, func(tx *sql.Tx) {
		must(s.store.SavePlayerName(s.ctx, tx, altAccount, "Altmage#67890"))
	})
	s.tx(mainAccount, func(tx *sql.Tx) {
		must(s.store.SavePlayerName(s.ctx, tx, mainAccount, "Testmage#12345"))
		s.deck(tx, "deck-cinder", "Ladder", "Cinder Aggro", "Standard", s.day(60), cinderAggroV1)
		s.deck(tx, "deck-tidal", "Ladder", "Tidal Control", "Standard", s.day(50), tidalControl)
		s.deck(tx, "deck-brew", "", "Unplayed Brew", "Standard", s.day(40), unplayedBrew)
	})

	blue := []int64{island, tideScholar, quietRefusal, deepArchivist}
	black := []int64{swamp, graveWhisper, nightCourier, hollowKing}
	green := []int64{forest, thornbackBear, groveCaller, elderMoss}

	// Last season, on version 1 of the deck.
	s.match(match{id: "m-01", event: "Ladder", deck: "deck-cinder", opponent: "Riverstone", at: s.day(45), won: false, reason: "Game", cards: green, rank: rank("Gold", 2, 1, 90)})
	s.match(match{id: "m-02", event: "Ladder", deck: "deck-cinder", opponent: "Quillfeather", at: s.day(44), won: true, reason: "Concede", cards: blue, rank: rank("Gold", 2, 2, 90)})

	s.tx(mainAccount, func(tx *sql.Tx) {
		s.deck(tx, "deck-cinder", "Ladder", "Cinder Aggro", "Standard", s.day(20), cinderAggroV2)
	})
	s.match(match{id: "m-03", event: "Ladder", deck: "deck-cinder", opponent: "Bramblewick", at: s.day(12), won: true, reason: "Game", cards: green, rank: rank("Gold", 1, 0, 91)})
	s.match(match{id: "m-04", event: "Ladder", deck: "deck-tidal", opponent: "Riverstone", at: s.day(11), won: false, reason: "Concede", cards: green, onDraw: true, rank: rank("Gold", 2, 5, 91)})
	s.match(match{id: "m-05", event: "Ladder", deck: "deck-tidal", opponent: "Saltmarsh", at: s.day(10), won: true, reason: "Game", cards: black, rank: rank("Gold", 1, 1, 91)})

	s.drafts()

	s.match(match{id: "m-06", event: "Ladder", deck: "deck-cinder", opponent: "Copperfield", at: s.day(3), won: true, reason: "Game", cards: black, rank: rank("Platinum", 4, 0, 91)})
	s.replayMatch()
	s.match(match{id: "m-08", event: "Ladder", deck: "deck-cinder", opponent: "Larkspur", at: s.day(1), won: false, reason: "Timeout", cards: blue, onDraw: true, rank: rank("Platinum", 4, 1, 91)})

	s.economy()

	s.tx(altAccount, func(tx *sql.Tx) {
		s.deck(tx, "deck-alt", "Play", "Alt Account Deck", "Standard", s.day(9), tidalControl)
	})
	s.match(match{id: "m-alt", persona: altAccount, event: "Play", deck: "deck-alt", opponent: "Foxglove", at: s.day(8), won: true, reason: "Game", cards: green})
}

// catalog fills every cache the server would otherwise fill from Scryfall,
// 17Lands or Arena's own card database.
func (s *seeder) catalog() {
	names, types := map[int64]string{}, map[int64]string{}
	metadata := map[int64]db.CardMetadata{}
	var previews []db.CardPreview
	for _, c := range cards {
		identity := c.colors
		switch c.id {
		case mountain:
			identity = "R"
		case forest:
			identity = "G"
		case island:
			identity = "U"
		case swamp:
			identity = "B"
		}
		names[c.id], types[c.id] = c.name, c.typ
		metadata[c.id] = db.CardMetadata{ColorIdentity: identity, ManaValue: ptr(c.mv)}
		previews = append(previews, db.CardPreview{
			ArenaID: c.id, Name: c.name, ManaCost: c.cost, ManaValue: ptr(c.mv), TypeLine: c.typ,
			Rarity: c.rarity, Colors: c.colors, ColorIdentity: &identity,
			ImageURL:    fmt.Sprintf("https://cards.scryfall.io/normal/e2e/%d.jpg", c.id),
			ArtCropURL:  fmt.Sprintf("https://cards.scryfall.io/art_crop/e2e/%d.jpg", c.id),
			ScryfallURL: fmt.Sprintf("https://scryfall.com/card/tst/%d", c.id-990000),
		})
	}
	must(s.store.UpsertCardNames(s.ctx, names))
	must(s.store.UpsertCardTypeLines(s.ctx, types))
	must(s.store.UpsertCardMetadata(s.ctx, metadata))
	must(s.store.UpsertCardPreviews(s.ctx, previews))
	must(s.store.SetCardPreviewsSyncedAt(s.ctx, s.now))
	must(s.store.UpsertSets(s.ctx, map[string]model.SetInfo{
		"tst": {Code: "tst", Name: "Testlands Reborn", ReleasedAt: "2026-10-30"},
	}))

	var stats []model.CardStat
	for i, c := range cards[4:] {
		stats = append(stats, model.CardStat{
			ArenaID: c.id, SeenCount: 9000, ALSA: ptr(2.5 + float64(i)*0.3), PickCount: 4000,
			ATA: ptr(2 + float64(i)*0.4), GameCount: 20000, GPWinRate: ptr(0.55),
			GIHGameCount: 9000, GIHWinRate: ptr(0.64 - float64(i)*0.008), IWD: ptr(0.03),
		})
	}
	for _, format := range []string{"PremierDraft", "QuickDraft"} {
		must(s.store.UpsertCardStatSnapshot(s.ctx, "TST", format, "", stats, s.now))
	}
}

func (s *seeder) deck(tx *sql.Tx, id, event, name, format string, at time.Time, cards []db.DeckCard) {
	_, err := s.store.UpsertDeck(s.ctx, tx, id, event, name, format, "e2e", ts(at), cards)
	must(err)
}

type match struct {
	id, persona, event, deck, opponent, reason string
	at                                         time.Time
	won, onDraw                                bool
	cards                                      []int64 // The opponent's revealed cards.
	rank                                       *db.MatchRankSnapshot
}

func rank(class string, level, step, season int64) *db.MatchRankSnapshot {
	return &db.MatchRankSnapshot{
		PayloadJSON: "{}", ConstructedSeasonOrdinal: &season, ConstructedRankClass: class,
		ConstructedLevel: &level, ConstructedStep: &step, ConstructedMatchesWon: ptr(int64(12)), ConstructedMatchesLost: ptr(int64(9)),
		LimitedSeasonOrdinal: &season, LimitedRankClass: "Silver", LimitedLevel: ptr(int64(3)), LimitedStep: ptr(int64(2)),
	}
}

func limitedRank(class string, level, step int64) *db.MatchRankSnapshot {
	snapshot := rank("Gold", 1, 1, 91)
	snapshot.LimitedRankClass, snapshot.LimitedLevel, snapshot.LimitedStep = class, &level, &step
	return snapshot
}

func (m match) account() string {
	if m.persona == "" {
		return mainAccount
	}
	return m.persona
}

func (s *seeder) start(tx *sql.Tx, m match) {
	_, err := s.store.UpsertMatchStart(s.ctx, tx, m.id, m.event, selfSeat, ts(m.at))
	must(err)
	must(s.store.UpdateMatchOpponent(s.ctx, tx, m.id, m.opponent, "user-"+m.opponent))
	_, err = s.store.LinkMatchToDeckByArenaDeckID(s.ctx, tx, m.id, m.deck, "event_deck")
	must(err)
}

func (s *seeder) finish(tx *sql.Tx, m match, turns int64, length time.Duration) {
	winner := int64(selfSeat)
	if !m.won {
		winner = opponentSeat
	}
	end := m.at.Add(length)
	_, _, _, err := s.store.UpdateMatchEnd(s.ctx, tx, m.id, selfSeat, winner, turns, int64(length.Seconds()), m.reason, ts(end))
	must(err)
	if m.rank != nil {
		m.rank.ObservedAt = ts(end)
		must(s.store.UpsertMatchRankSnapshot(s.ctx, tx, m.id, m.account(), *m.rank))
	}
}

// match records a finished match without replay frames: just who played what.
func (s *seeder) match(m match) {
	s.tx(m.account(), func(tx *sql.Tx) {
		s.start(tx, m)
		firstSelf, firstOpponent := int64(1), int64(2)
		if m.onDraw {
			firstSelf, firstOpponent = 2, 1
		}
		for i, id := range []int64{mountain, cinderHound, emberDuelist} {
			s.play(tx, m.id, 1, s.next(), id, selfSeat, firstSelf+int64(i)*2, m.at.Add(time.Duration(i+1)*time.Minute))
		}
		for i, id := range m.cards {
			at := m.at.Add(time.Duration(i+1)*time.Minute + 30*time.Second)
			instance := s.next()
			s.play(tx, m.id, 1, instance, id, opponentSeat, firstOpponent+int64(i)*2, at)
			must(s.store.UpsertMatchOpponentCardInstance(s.ctx, tx, m.id, 1, instance, id, ts(at), "e2e"))
		}
		s.finish(tx, m, 8, 9*time.Minute)
	})
}

func (s *seeder) play(tx *sql.Tx, matchID string, game, instance, cardID, seat, turn int64, at time.Time) {
	zone := "stack"
	if cardID <= swamp {
		zone = "battlefield"
	}
	must(s.store.UpsertMatchCardPlay(s.ctx, tx, matchID, game, instance, cardID, seat, turn, "Phase_Main1", zone, ts(at), "e2e"))
}

func (s *seeder) drafts() {
	fixer := []int64{
		skyfireDragon, cinderHound, thornbackBear, sparkVolley, groveCaller, emberDuelist, wildrootSurge,
		furnaceAdept, thornbackBear, cinderHound, elderMoss, groveCaller, wildrootSurge, thornbackBear,
	}
	others := []int64{tideScholar, graveWhisper, nightCourier, quietRefusal, ashCourier, rubbleGolem, magmaRite, deepArchivist, hollowKing, pyreTitan, smashRubble, flameScholar, tideScholar}

	id := "draft-premier"
	start := s.day(7)
	s.tx(mainAccount, func(tx *sql.Tx) {
		must(s.store.UpsertEventRunJoin(s.ctx, tx, premierDraft, "Gem", 1500, ts(start)))
		session, err := s.store.EnsureDraftSession(s.ctx, tx, premierDraft, &id, false, ts(start))
		must(err)
		at := start
		// Arena numbers packs and picks from one in player drafts, but from
		// zero in Quick Draft.
		for pack := int64(1); pack <= 3; pack++ {
			for i, taken := range fixer {
				at = at.Add(20 * time.Second)
				contents := append([]int64{taken}, others[:len(fixer)-1-i]...)
				must(s.store.InsertDraftPick(s.ctx, tx, session, pack, int64(i+1), []int64{taken}, contents, ts(at)))
			}
		}
		must(s.store.CompleteDraftSession(s.ctx, tx, premierDraft, &id, false, ts(at)))
		s.deck(tx, "deck-premier", premierDraft, "Testlands Draft Deck", "Draft", start.Add(20*time.Minute), draftDeck)
	})
	blue := []int64{island, tideScholar, quietRefusal, deepArchivist}
	black := []int64{swamp, graveWhisper, nightCourier, hollowKing}
	for i, m := range []match{
		{opponent: "Hollyhock", won: true, cards: blue, rank: limitedRank("Silver", 3, 3)},
		{opponent: "Juniper", won: true, cards: black, rank: limitedRank("Silver", 2, 0)},
		{opponent: "Marigold", won: false, cards: blue, onDraw: true, rank: limitedRank("Silver", 3, 3)},
		{opponent: "Nettlebed", won: true, cards: black, rank: limitedRank("Silver", 2, 1)},
	} {
		m.id, m.event, m.deck, m.reason = fmt.Sprintf("m-premier-%d", i+1), premierDraft, "deck-premier", "Game"
		m.at = start.Add(time.Duration(30+i*15) * time.Minute)
		s.match(m)
	}

	// Quick Draft reports no draft ID.
	start = s.day(5)
	s.tx(mainAccount, func(tx *sql.Tx) {
		must(s.store.UpsertEventRunJoin(s.ctx, tx, quickDraft, "Gold", 5000, ts(start)))
		session, err := s.store.EnsureDraftSession(s.ctx, tx, quickDraft, nil, true, ts(start))
		must(err)
		at := start
		// All three packs: a draft that stops partway looks like one still
		// being played.
		for pack := int64(0); pack < 3; pack++ {
			for i, taken := range others {
				at = at.Add(20 * time.Second)
				contents := append([]int64{taken}, fixer[:len(others)-1-i]...)
				must(s.store.InsertDraftPick(s.ctx, tx, session, pack, int64(i), []int64{taken}, contents, ts(at)))
			}
		}
		must(s.store.CompleteDraftSession(s.ctx, tx, quickDraft, nil, true, ts(at)))
		s.deck(tx, "deck-quick", quickDraft, "Quick Draft Deck", "Draft", start.Add(20*time.Minute), quickDraftDeck)
	})
	green := []int64{forest, thornbackBear, groveCaller, elderMoss}
	s.match(match{id: "m-quick-1", event: quickDraft, deck: "deck-quick", opponent: "Oleander", at: start.Add(30 * time.Minute), won: false, reason: "Game", cards: green, rank: limitedRank("Silver", 3, 3)})
}

func (s *seeder) economy() {
	type change map[string]any
	snapshots := []struct {
		at                    time.Time
		gold, gems, rares     int64
		changes               []change
		commons, uncommons, m int64
	}{
		{s.day(30), 10000, 3000, 4, nil, 20, 12, 1},
		{s.day(7).Add(time.Minute), 10000, 1500, 4, []change{{"Source": "EventPayEntry", "SourceId": "pay-premier", "InventoryGems": -1500}}, 20, 12, 1},
		{s.day(7).Add(2 * time.Hour), 10000, 2500, 5, []change{{"Source": "EventReward", "SourceId": "pay-premier", "InventoryGems": 1000, "InventoryWildCardRares": 1}}, 20, 12, 1},
		{s.day(5).Add(time.Minute), 5000, 2500, 5, []change{{"Source": "EventPayEntry", "SourceId": "pay-quick", "InventoryGold": -5000}}, 20, 12, 1},
		{s.day(5).Add(2 * time.Hour), 5000, 2550, 5, []change{{"Source": "EventReward", "SourceId": "pay-quick", "InventoryGems": 50}}, 20, 12, 1},
		{s.day(2), 5750, 2550, 5, []change{{"Source": "QuestReward", "InventoryGold": 750}}, 20, 12, 1},
	}
	s.tx(mainAccount, func(tx *sql.Tx) {
		for i, snapshot := range snapshots {
			changes, err := json.Marshal(snapshot.changes)
			must(err)
			s.line++
			id, _, err := s.store.InsertEconomySnapshot(s.ctx, tx, "e2e.log", s.line, db.EconomySnapshotRecord{
				ObservedAt: ts(snapshot.at), SequenceID: int64(i + 1), Gold: snapshot.gold, Gems: snapshot.gems,
				VaultProgress: 425, WildcardCommons: snapshot.commons, WildcardUncommons: snapshot.uncommons,
				WildcardRares: snapshot.rares, WildcardMythics: snapshot.m, ChangesJSON: string(changes),
			})
			must(err)
			_, err = s.store.DeriveEconomyTransactions(s.ctx, tx, id, ts(snapshot.at), string(changes))
			must(err)
		}
	})
}
