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
	CardID   int64   `json:"cardId"`
	CardName string  `json:"cardName"`
	CardIDs  []int64 `json:"cardIds"`
	// DeckCardIDs are the printings the player's decks have actually run.
	DeckCardIDs []int64         `json:"deckCardIds"`
	Decks       []CardDeckUsage `json:"decks"`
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

// CardPrintings is every printing of a card, newest first, from Scryfall.
type CardPrintings struct {
	CardName string `json:"cardName"`
	// TotalPrintings is Scryfall's count; Printings holds at most the first
	// few pages of it, and Truncated says when some were left out.
	TotalPrintings int            `json:"totalPrintings"`
	Truncated      bool           `json:"truncated"`
	FetchedAt      string         `json:"fetchedAt"`
	Printings      []CardPrinting `json:"printings"`
}

// CardPrinting is one printing. Prices are Scryfall's strings, in dollars,
// euros or MTGO tickets; empty when Scryfall has no price.
type CardPrinting struct {
	ScryfallID      string     `json:"scryfallId"`
	Name            string     `json:"name"`
	SetCode         string     `json:"setCode"`
	SetName         string     `json:"setName"`
	CollectorNumber string     `json:"collectorNumber"`
	ReleasedAt      string     `json:"releasedAt"`
	Rarity          string     `json:"rarity"`
	Lang            string     `json:"lang"`
	Games           []string   `json:"games"`
	Finishes        []string   `json:"finishes"`
	Promo           bool       `json:"promo"`
	FullArt         bool       `json:"fullArt"`
	BorderColor     string     `json:"borderColor"`
	FrameEffects    []string   `json:"frameEffects"`
	ArenaID         int64      `json:"arenaId,omitempty"`
	ImageURL        string     `json:"imageUrl"`
	ScryfallURL     string     `json:"scryfallUrl"`
	PurchaseURL     string     `json:"purchaseUrl,omitempty"`
	Prices          CardPrices `json:"prices"`
}

type CardPrices struct {
	USD       string `json:"usd,omitempty"`
	USDFoil   string `json:"usdFoil,omitempty"`
	USDEtched string `json:"usdEtched,omitempty"`
	EUR       string `json:"eur,omitempty"`
	EURFoil   string `json:"eurFoil,omitempty"`
	Tix       string `json:"tix,omitempty"`
}

// FaceDownCardID is the card id Arena reports for a face-down card you can't
// look at, such as your own card exiled face down by the opponent. Its object
// also has isFacedown set. It is not a card in Arena's database.
const FaceDownCardID int64 = 3
