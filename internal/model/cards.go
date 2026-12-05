package model

// CardIndexEntry is one card name that appears in any of the player's decks,
// across every saved version and the current list. Printings that share a
// name are one entry.
type CardIndexEntry struct {
	// CardID is the printing used in the most decks; it names the card page.
	CardID   int64   `json:"cardId"`
	CardName string  `json:"cardName"`
	CardIDs  []int64 `json:"cardIds"`
	// ConstructedDecks and DraftDecks count decks that ran the card in the
	// mainboard of any version; SideboardDecks counts decks of either kind
	// that only ever had it in the sideboard (for drafts, the unplayed pool).
	ConstructedDecks int64 `json:"constructedDecks"`
	DraftDecks       int64 `json:"draftDecks"`
	SideboardDecks   int64 `json:"sideboardDecks"`
}

// CardDetail lists every deck that has run a card, by name.
type CardDetail struct {
	CardID   int64           `json:"cardId"`
	CardName string          `json:"cardName"`
	CardIDs  []int64         `json:"cardIds"`
	Decks    []CardDeckUsage `json:"decks"`
}

// CardDeckUsage is one deck's history with a card.
type CardDeckUsage struct {
	DeckID        int64    `json:"deckId"`
	DeckName      string   `json:"deckName"`
	Format        string   `json:"format"`
	EventName     string   `json:"eventName"`
	LastUpdatedAt string   `json:"lastUpdatedAt,omitempty"`
	IsDraft       bool     `json:"isDraft"`
	Colors        []string `json:"colors"`
	ColorsKnown   bool     `json:"colorsKnown"`
	// MainQuantity and SideboardQuantity are copies in the current list; both
	// are zero once the card has been cut.
	MainQuantity      int64 `json:"mainQuantity"`
	SideboardQuantity int64 `json:"sideboardQuantity"`
	// PeakMainQuantity is the most mainboard copies any version ran.
	PeakMainQuantity int64 `json:"peakMainQuantity"`
	// InMainboard is true when any version, or the current list, ran the card
	// in the mainboard.
	InMainboard      bool  `json:"inMainboard"`
	VersionsWithCard int64 `json:"versionsWithCard"`
	VersionCount     int64 `json:"versionCount"`
	// Matches, Wins and Losses count matches played on a version that
	// included the card; DeckMatches counts every match with the deck.
	Matches      int64  `json:"matches"`
	Wins         int64  `json:"wins"`
	Losses       int64  `json:"losses"`
	DeckMatches  int64  `json:"deckMatches"`
	LastPlayedAt string `json:"lastPlayedAt,omitempty"`
}
