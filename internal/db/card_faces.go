package db

import "context"

// CardFaces maps the card id of an alternate face (an adventure or omen half,
// one side of a room or split card, the back of a double-faced card) to the id
// of the card as a decklist lists it. Arena gives each face its own id and
// reports whichever one is showing, so counting physical cards has to resolve
// them first.
type CardFaces map[int64]int64

// Front returns the decklist id for cardID, or cardID itself when it has no
// known mapping.
func (f CardFaces) Front(cardID int64) int64 {
	if front, ok := f[cardID]; ok {
		return front
	}
	return cardID
}

// CardFaceSource returns the current face mapping. It is called on every live
// poll, so it must answer from memory.
type CardFaceSource func(ctx context.Context) CardFaces

// SetCardFaceSource installs the mapping used when counting physical cards.
// Without one, every id counts as its own card.
func (s *Store) SetCardFaceSource(source CardFaceSource) {
	s.cardFaceSource.Store(&source)
}

func (s *Store) cardFaces(ctx context.Context) CardFaces {
	source := s.cardFaceSource.Load()
	if source == nil || *source == nil {
		return nil
	}
	return (*source)(ctx)
}
