package main

import "github.com/solean/ponder/internal/db"

// Every card is invented and sits in an Arena ID range the game has never
// used, so nothing here can resolve against a real card database.
type card struct {
	id     int64
	name   string
	cost   string
	mv     float64
	typ    string
	rarity string
	colors string
	power  int64
	tough  int64
}

const (
	mountain      = 990001
	forest        = 990002
	island        = 990003
	swamp         = 990004
	cinderHound   = 990011
	sparkVolley   = 990012
	emberDuelist  = 990013
	furnaceAdept  = 990014
	skyfireDragon = 990015
	ashCourier    = 990016
	magmaRite     = 990017
	pyreTitan     = 990018
	rubbleGolem   = 990019
	flameScholar  = 990020
	smashRubble   = 990021
	thornbackBear = 990031
	groveCaller   = 990032
	wildrootSurge = 990033
	elderMoss     = 990034
	tideScholar   = 990041
	quietRefusal  = 990042
	deepArchivist = 990043
	graveWhisper  = 990051
	nightCourier  = 990052
	hollowKing    = 990053
)

var cards = []card{
	{mountain, "Mountain", "", 0, "Basic Land — Mountain", "common", "", 0, 0},
	{forest, "Forest", "", 0, "Basic Land — Forest", "common", "", 0, 0},
	{island, "Island", "", 0, "Basic Land — Island", "common", "", 0, 0},
	{swamp, "Swamp", "", 0, "Basic Land — Swamp", "common", "", 0, 0},
	{cinderHound, "Cinder Hound", "{R}", 1, "Creature — Dog", "common", "R", 2, 1},
	{sparkVolley, "Spark Volley", "{R}", 1, "Instant", "common", "R", 0, 0},
	{emberDuelist, "Ember Duelist", "{1}{R}", 2, "Creature — Human Warrior", "uncommon", "R", 2, 2},
	{furnaceAdept, "Furnace Adept", "{2}{R}", 3, "Creature — Goblin Shaman", "uncommon", "R", 3, 2},
	{skyfireDragon, "Skyfire Dragon", "{4}{R}{R}", 6, "Creature — Dragon", "mythic", "R", 6, 5},
	{ashCourier, "Ash Courier", "{1}{R}", 2, "Creature — Bird", "common", "R", 1, 2},
	{magmaRite, "Magma Rite", "{2}{R}", 3, "Sorcery", "rare", "R", 0, 0},
	{pyreTitan, "Pyre Titan", "{3}{R}{R}", 5, "Creature — Giant", "rare", "R", 5, 5},
	{rubbleGolem, "Rubble Golem", "{4}", 4, "Artifact Creature — Golem", "common", "", 4, 4},
	{flameScholar, "Flame Scholar", "{R}", 1, "Creature — Human Wizard", "rare", "R", 1, 1},
	{smashRubble, "Smash to Rubble", "{1}{R}", 2, "Instant", "common", "R", 0, 0},
	{thornbackBear, "Thornback Bear", "{1}{G}", 2, "Creature — Bear", "common", "G", 2, 2},
	{groveCaller, "Grove Caller", "{2}{G}", 3, "Creature — Elf Druid", "uncommon", "G", 2, 3},
	{wildrootSurge, "Wildroot Surge", "{1}{G}", 2, "Sorcery", "common", "G", 0, 0},
	{elderMoss, "Elder Mossbeast", "{4}{G}{G}", 6, "Creature — Beast", "rare", "G", 7, 7},
	{tideScholar, "Tide Scholar", "{1}{U}", 2, "Creature — Merfolk Wizard", "common", "U", 1, 3},
	{quietRefusal, "Quiet Refusal", "{U}{U}", 2, "Instant", "uncommon", "U", 0, 0},
	{deepArchivist, "Deep Archivist", "{3}{U}", 4, "Creature — Sphinx", "rare", "U", 3, 4},
	{graveWhisper, "Grave Whisper", "{B}", 1, "Sorcery", "common", "B", 0, 0},
	{nightCourier, "Night Courier", "{1}{B}", 2, "Creature — Bat", "common", "B", 2, 1},
	{hollowKing, "The Hollow King", "{3}{B}{B}", 5, "Legendary Creature — Skeleton", "mythic", "B", 5, 4},
}

func cardByID(id int64) card {
	for _, c := range cards {
		if c.id == id {
			return c
		}
	}
	panic("unknown fixture card")
}

func list(section string, pairs ...int64) []db.DeckCard {
	var out []db.DeckCard
	for i := 0; i < len(pairs); i += 2 {
		out = append(out, db.DeckCard{Section: section, CardID: pairs[i], Quantity: pairs[i+1]})
	}
	return out
}

// Version 1 runs Rubble Golem; version 2 swaps it for Flame Scholar.
var cinderAggroV1 = append(list("main",
	mountain, 24, cinderHound, 4, sparkVolley, 4, emberDuelist, 4, furnaceAdept, 4, ashCourier, 4,
	magmaRite, 4, pyreTitan, 4, skyfireDragon, 4, rubbleGolem, 4),
	list("sideboard", smashRubble, 3)...)

var cinderAggroV2 = append(list("main",
	mountain, 24, cinderHound, 4, sparkVolley, 4, emberDuelist, 4, furnaceAdept, 4, ashCourier, 4,
	magmaRite, 4, pyreTitan, 4, skyfireDragon, 4, flameScholar, 4),
	list("sideboard", smashRubble, 3)...)

var tidalControl = list("main",
	island, 14, swamp, 12, tideScholar, 8, quietRefusal, 8, deepArchivist, 4, graveWhisper, 4,
	nightCourier, 6, hollowKing, 4)

var unplayedBrew = list("main",
	forest, 24, thornbackBear, 12, groveCaller, 10, wildrootSurge, 8, elderMoss, 6)

var draftDeck = append(list("main",
	mountain, 9, forest, 8, cinderHound, 3, sparkVolley, 2, emberDuelist, 3, furnaceAdept, 2,
	skyfireDragon, 1, thornbackBear, 4, groveCaller, 3, wildrootSurge, 3, elderMoss, 2),
	list("sideboard", graveWhisper, 2)...)

var quickDraftDeck = list("main",
	island, 8, swamp, 9, tideScholar, 5, quietRefusal, 3, deepArchivist, 3, graveWhisper, 4,
	nightCourier, 6, hollowKing, 2)
