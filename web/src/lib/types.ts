import type { ColorScheme, ThemeMode } from "./theme";

export type LiveDeckCard = DeckCard & {
  remaining?: number;
};

export type LiveMana = {
  landsKnown: boolean;
  lands: number;
  available: number;
  byColor: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>;
  floating: number;
  poolKnown: boolean;
  unresolved: number;
};

export type LiveMatch = {
  mana?: LiveMana;
  match: Match;
  opponentObservedCards: OpponentObservedCard[];
  deck: LiveDeckCard[];
  deckTotal: number;
  libraryCount?: number;
  deckSource: "submitted" | "linked" | "unavailable";
  gameNumber: number;
  turnNumber: number;
};

/** The pack Arena is showing in a draft in progress; pack and pick are 1-based. */
export type LiveDraft = {
  sessionId: number;
  /** Empty until Arena logs which event the draft belongs to. */
  eventName: string;
  packNumber: number;
  pickNumber: number;
  /** The pick is made and the next pack has not arrived; pack is empty. */
  waiting: boolean;
  pack: { cardId: number; cardName?: string }[];
  /** Arena's default rarity/color order; absent if local sort metadata is unavailable. */
  displayPack?: { cardId: number; cardName?: string }[];
  /** How Arena shows the drafted deck, which decides the pack's grid; absent if unknown. */
  deckView?: "column" | "list";
};

export type SetInfo = {
  code: string;
  name: string;
  iconSvgUri?: string;
  releasedAt?: string;
};

/** One card's 17Lands rating; rates are null where 17Lands withholds small samples. */
export type CardStat = {
  arenaId: number;
  seenCount: number;
  alsa: number | null;
  pickCount: number;
  ata: number | null;
  gameCount: number;
  gpWinRate: number | null;
  gihGameCount: number;
  gihWinRate: number | null;
  iwd: number | null;
};

/** 17Lands player group; "" is all players. */
export type SeventeenLandsUserGroup = "" | "top" | "middle" | "bottom";

/** 17Lands draft event type; "" in settings follows each draft's own format. */
export type SeventeenLandsFormat = "" | "PremierDraft" | "TradDraft" | "QuickDraft" | "PickTwoDraft";

export type CardStatsResponse = {
  status: "ok" | "unsupported";
  expansion?: string;
  format?: string;
  userGroup?: SeventeenLandsUserGroup;
  fetchedAt?: string;
  stale?: boolean;
  sourceUrl?: string;
  meanGihWinRate?: number;
  printingAliases?: Record<string, number>;
  cards: CardStat[];
};

export type Match = {
  id: number;
  arenaMatchId: string;
  eventName: string;
  format: string;
  bestOf?: "bo1" | "bo3" | "";
  playDraw?: "play" | "draw" | "";
  opponent: string;
  startedAt: string;
  endedAt: string;
  result: "win" | "loss" | "unknown";
  winReason: string;
  turnCount?: number | null;
  secondsCount?: number | null;
  deckId?: number | null;
  deckName?: string | null;
  deckVersionId?: number | null;
  deckVersionNumber?: number | null;
  deckColors?: string[] | null;
  deckColorsKnown?: boolean;
  opponentDeckColors?: string[] | null;
  opponentDeckColorsKnown?: boolean;
  saved?: boolean;
  tags?: string[] | null;
};

export type MatchTagUsage = {
  tag: string;
  count: number;
};

/** The part of a match that search looks through. */
export type MatchIndexEntry = Pick<Match, "id" | "opponent" | "eventName" | "format" | "startedAt" | "result" | "tags"> & {
  deckName?: string | null;
};

export type MatchList = {
  matches: Match[];
  total: number;
};

export type ActivityDayBoundary = {
  date: string;
  start: string;
  end: string;
};

export type DailyActivityTotals = {
  date: string;
  count: number;
  wins: number;
  losses: number;
  unknown: number;
  trackedSeconds: number;
  timedMatches: number;
  constructed: number;
  limited: number;
};

export type OpponentObservedCard = {
  cardId: number;
  quantity: number;
  cardName?: string;
};

export type MatchCardPlay = {
  isCopy?: boolean;
  castConfirmed?: boolean;
  id: number;
  gameNumber?: number;
  instanceId: number;
  cardId: number;
  cardName?: string;
  ownerSeatId?: number;
  playerSide: "self" | "opponent" | "unknown";
  firstPublicZone: string;
  turnNumber?: number;
  phase?: string;
  playedAt?: string;
};

export type MatchReplayChange = {
  instanceId: number;
  cardId: number;
  cardName?: string;
  ownerSeatId?: number;
  playerSide: "self" | "opponent" | "unknown";
  action: string;
  fromZoneId?: number;
  fromZoneType?: string;
  fromZonePosition?: number;
  toZoneId?: number;
  toZoneType?: string;
  toZonePosition?: number;
  classLevel?: number;
  isToken: boolean;
  isCopy?: boolean;
  castConfirmed?: boolean;
};

export type MatchReplayFrameObject = {
  instanceId: number;
  cardId: number;
  cardName?: string;
  ownerSeatId?: number;
  controllerSeatId?: number;
  playerSide: "self" | "opponent" | "unknown";
  zoneId?: number;
  zoneType: string;
  zonePosition?: number;
  visibility?: string;
  power?: number;
  toughness?: number;
  attackTargetId?: number;
  blockAttackerIdsJson?: string;
  counterSummaryJson?: string;
  detailsJson?: string;
  classLevel?: number;
  attackState?: string;
  blockState?: string;
  isToken: boolean;
  isCopy?: boolean;
  castConfirmed?: boolean;
  isTapped: boolean;
  hasSummoningSickness: boolean;
};

export type MatchReplayStatus = {
  revision: string;
  /** Match completion used for polling; not replay recording completeness. */
  complete: boolean;
};

export type MatchReplayFrame = {
  id: number;
  gameNumber?: number;
  gameStateId?: number;
  prevGameStateId?: number;
  gameStateType?: string;
  gameStage?: string;
  turnNumber?: number;
  phase?: string;
  selfLifeTotal?: number;
  opponentLifeTotal?: number;
  winningPlayerSide?: "self" | "opponent" | "unknown";
  winReason?: string;
  recordedAt?: string;
  annotationsJson?: string;
  objects?: MatchReplayFrameObject[];
  changes?: MatchReplayChange[];
};

export type MatchDetail = {
  match: Match;
  opponentObservedCards: OpponentObservedCard[];
  cardPlays: MatchCardPlay[];
  games: GameAnalytics[];
  coverage: MatchAnalyticsCoverage;
};

export type OpeningHandCard = {
  cardId: number;
  quantity: number;
  cardName?: string;
  kept: boolean;
};

export type OpeningHand = {
  id: number;
  attemptNumber: number;
  decision: "keep" | "mulligan" | "unknown";
  offeredHandSize: number;
  keptHandSize?: number;
  observedAt?: string;
  source: string;
  confidence: "exact" | "derived" | "unknown";
  cards: OpeningHandCard[];
};

export type GameAnalytics = {
  id: number;
  gameNumber: number;
  result: "win" | "loss" | "draw" | "unknown";
  winReason?: string;
  playDraw?: "play" | "draw" | "";
  startedAt?: string;
  endedAt?: string;
  turnCount?: number;
  openingLifeTotal?: number;
  endingLifeTotal?: number;
  mulliganCount?: number;
  keptHandSize?: number;
  minSelfLife?: number;
  minOpponentLife?: number;
  resultSource?: string;
  resultConfidence: "exact" | "derived" | "unknown";
  playDrawSource?: string;
  playDrawConfidence: "exact" | "derived" | "unknown";
  openingHandSource?: string;
  openingHandConfidence: "exact" | "derived" | "unknown";
  openingHands: OpeningHand[];
  /** What was left to draw after the opening hand; absent when not fully known. */
  openingLibrary?: { cards: number; lands: number };
  landAnalytics?: { turns: GameLandTurn[] };
  turnStats: GameTurnStat[];
  flags: GameFlag[];
  sideboardChanges?: GameSideboardChanges;
};

export type SideboardChangeCard = {
  cardId: number;
  quantity: number;
  cardName?: string;
};

// Present with empty card lists means Arena captured the submission and the
// player made no changes. An absent value means the deck snapshot was not
// available, which is intentionally distinct from "no changes."
export type GameSideboardChanges = {
  cardsIn: SideboardChangeCard[];
  cardsOut: SideboardChangeCard[];
  observedAt?: string;
  source?: string;
};

export type GameLandTurn = {
  turnNumber: number;
  isPlayerTurn?: boolean;
  landsDrawn: number;
  spellsDrawn: number;
  unknownDrawn: number;
  landsPlayed: number;
  landDropStatus: "no_land_available" | "land_played" | "land_available" | "incomplete" | "unobserved" | "opponent_turn";
};

// One turn's derived game shape. Life, hand size, and land-in-hand come from
// the last replay frame of the turn; nulls mean unobserved, never zero.
export type GameTurnStat = {
  turnNumber: number;
  isPlayerTurn?: boolean;
  selfLife?: number;
  opponentLife?: number;
  selfHandSize?: number;
  landsPlayed: number;
  spellsCast: number;
  landInHand?: boolean;
};

// A descriptive decision-review flag; always a heuristic prompt for replay
// review, never a judgment of the play.
export type GameFlag = {
  flag: string;
  turnNumber?: number;
  detail?: string;
  confidence: string;
};

export type MatchAnalyticsCoverage = {
  replayAvailable: boolean;
  replayFrameCount: number;
  gameCount: number;
  gamesWithResult: number;
  gamesWithOpeningHand: number;
  gamesWithPlayDraw: number;
  gamesWithTurnStats: number;
  deckSnapshotAvailable: boolean;
  deckVersionAvailable: boolean;
  overallConfidence: "complete" | "partial" | "unknown";
  derivedAt?: string;
};

export type ArenaAccount = {
  personaId: string;
  playerName?: string;
  matchCount: number;
  lastPlayedAt?: string;
};

export type ArenaAccounts = {
  accounts: ArenaAccount[];
  /** The saved setting: "" (automatic), "all", or a persona ID. */
  selection: string;
  /** The account lists and stats show now; absent means every account. */
  activeAccount?: string;
  /** The account in the log live tracking reads. */
  liveAccount?: string;
  canSelect: boolean;
};

export type Overview = {
  playerName?: string;
  totalMatches: number;
  wins: number;
  losses: number;
  winRate: number;
  recent: Match[];
};

export type WildcardBalance = {
  common: number;
  uncommon: number;
  rare: number;
  mythic: number;
};

export type EconomyBoosterCount = {
  setCode: string;
  count: number;
};

export type EconomySnapshot = {
  id: number;
  observedAt: string;
  sequenceId: number;
  gold: number;
  gems: number;
  vaultProgress: number;
  wildcardTrackPosition: number;
  wildcards: WildcardBalance;
  customTokens: Record<string, number>;
  boosters: EconomyBoosterCount[];
  vouchers: Record<string, number>;
  changeSources: string[];
};

export type EconomyTransaction = {
  id: number;
  observedAt: string;
  source: string;
  eventName: string;
  eventLink: "source_id" | "event_name" | "proximity" | "";
  goldDelta: number;
  gemsDelta: number;
  wildcardDeltas: WildcardBalance;
  cardsGranted: number;
  vaultProgressDelta: number;
  boosters: EconomyBoosterCount[];
  customTokens: Record<string, number>;
  vouchers: Record<string, number>;
  inferred: boolean;
};

export type EventRunEconomy = {
  id: number;
  eventName: string;
  eventType: string;
  setCode: string;
  status: string;
  startedAt: string;
  endedAt: string;
  wins: number;
  losses: number;
  entryCurrencyType: string;
  entryCurrencyPaid: number | null;
  entryGold: number;
  entryGems: number;
  rewardGold: number;
  rewardGems: number;
  rewardBoosters: EconomyBoosterCount[];
  rewardCards: number;
  rewardVaultProgress: number;
  netGold: number;
  netGems: number;
  linkConfidence: "exact" | "inferred" | "none";
};

export type EconomyHistory = {
  latest: EconomySnapshot | null;
  history: EconomySnapshot[];
  transactions: EconomyTransaction[];
  eventRuns: EventRunEconomy[];
};

export type RankState = {
  seasonOrdinal?: number | null;
  rankClass: string;
  level?: number | null;
  step?: number | null;
  percentile?: number | null;
  leaderboardPlace?: number | null;
  matchesWon?: number | null;
  matchesLost?: number | null;
};

export type RankHistoryPoint = {
  matchId: number;
  arenaMatchId: string;
  eventName: string;
  opponent: string;
  result: "win" | "loss" | "unknown";
  observedAt: string;
  endedAt: string;
  format: string;
  secondsCount: number | null;
  deckId: number | null;
  deckName: string;
  constructed: RankState;
  limited: RankState;
};

/** One card name in the player's decks; printings that share a name are one entry. */
export type CardIndexEntry = {
  /** The most-used printing; it names the card page. */
  cardId: number;
  cardName: string;
  cardIds: number[];
  /** Decks that ran it in the mainboard of any version. */
  constructedDecks: number;
  draftDecks: number;
  /** Decks that only ever had it in the sideboard (for drafts, the pool). */
  sideboardDecks: number;
};

export type CardDeckUsage = {
  deckId: number;
  deckName: string;
  format: string;
  eventName: string;
  lastUpdatedAt?: string;
  isDraft: boolean;
  colors: string[];
  colorsKnown: boolean;
  /** Copies in the current list; both zero once the card is cut. */
  mainQuantity: number;
  sideboardQuantity: number;
  /** The most mainboard copies any version ran. */
  peakMainQuantity: number;
  inMainboard: boolean;
  versionsWithCard: number;
  versionCount: number;
  /** Matches played on a version that included the card. */
  matches: number;
  wins: number;
  losses: number;
  /** Every match with the deck. */
  deckMatches: number;
  lastPlayedAt?: string;
};

export type CardDetail = {
  cardId: number;
  cardName: string;
  cardIds: number[];
  /** The printings your decks have actually run. */
  deckCardIds: number[];
  decks: CardDeckUsage[];
};

/** Prices as Scryfall reports them, in dollars, euros or MTGO tickets. */
export type CardPrices = {
  usd?: string;
  usdFoil?: string;
  usdEtched?: string;
  eur?: string;
  eurFoil?: string;
  tix?: string;
};

export type CardPrinting = {
  scryfallId: string;
  name: string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  releasedAt: string;
  rarity: string;
  lang: string;
  /** Where it exists: "paper", "arena", "mtgo". */
  games: string[];
  finishes: string[];
  promo: boolean;
  fullArt: boolean;
  borderColor: string;
  frameEffects: string[];
  arenaId?: number;
  imageUrl: string;
  scryfallUrl: string;
  purchaseUrl?: string;
  prices: CardPrices;
};

export type CardPrintings = {
  cardName: string;
  totalPrintings: number;
  /** True when only the newest printings were fetched. */
  truncated: boolean;
  fetchedAt: string;
  printings: CardPrinting[];
};

export type DeckSummary = {
  deckId: number;
  deckName: string;
  format: string;
  eventName: string;
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  firstPlayedAt?: string;
  lastPlayedAt?: string;
  lastUpdatedAt?: string;
  colors?: string[] | null;
  colorsKnown?: boolean;
  /** Every linked match, newest first. */
  results?: DeckMatchResult[];
  versionCount?: number;
  latestVersion?: DeckVersionBrief | null;
};

export type DeckVersionBrief = {
  id: number;
  versionNumber: number;
  effectiveAt: string;
};

/** Game counts include only games with a known result (and play/draw for the split). */
export type DeckMatchResult = {
  eventName: string;
  playedAt: string;
  result: string;
  deckVersionId?: number;
  gameWins?: number;
  gameLosses?: number;
  playWins?: number;
  playLosses?: number;
  drawWins?: number;
  drawLosses?: number;
};

export type DeckCard = {
  section: string;
  cardId: number;
  quantity: number;
  cardName?: string;
};

export type DeckDetail = {
  deckId: number;
  arenaDeckId: string;
  name: string;
  format: string;
  eventName: string;
  cards: DeckCard[];
  matches: Match[] | null;
  versions: DeckVersion[];
};

export type DeckVersion = {
  id: number;
  versionNumber: number;
  cardsHash: string;
  source?: string;
  effectiveAt?: string;
  cards: DeckCard[];
};

// Win/loss/draw tally over games with a known result; unknown results are
// excluded and reported separately beside every RecordAgg.
export type RecordAgg = {
  games: number;
  wins: number;
  losses: number;
  draws: number;
};

export type AnalyticsBucket = {
  key: number;
  record: RecordAgg;
  unknownResults: number;
};

export type DeckCardPerformance = {
  cardId: number;
  cardName?: string;
  gamesSeen: number;
  unknownResultGames: number;
  openingHand: RecordAgg;
  drawn: RecordAgg;
  inHand: RecordAgg;
  played: RecordAgg;
  notPlayed: RecordAgg;
  gameOne: RecordAgg;
  postBoard: RecordAgg;
  onPlay: RecordAgg;
  onDraw: RecordAgg;
  endedInHandGames: number;
  mulliganGames: number;
  mulliganCopies: number;
  avgFirstSeenTurn?: number;
  avgFirstPlayedTurn?: number;
  avgCopiesSeen?: number;
  avgCopiesPlayed?: number;
};

export type DeckAnalyticsCoverage = {
  matches: number;
  matchesWithVersion: number;
  gameCount: number;
  gamesWithResult: number;
  gamesWithOpeningHand: number;
  gamesWithPlayDraw: number;
  gamesWithCardStats: number;
  gamesWithTurnStats: number;
};

// Per-turn shape aggregated across a deck's games with a known result. Lands
// are cumulative drops through the turn; spells are casts on that turn. A game
// only counts at turns it actually reached.
export type DeckTurnCurvePoint = {
  turn: number;
  winGames: number;
  lossGames: number;
  avgLandsWins?: number;
  avgLandsLosses?: number;
  avgSpellsWins?: number;
  avgSpellsLosses?: number;
};

export type DeckGameShape = {
  gameLengths: AnalyticsBucket[];
  avgWinningTurn?: number;
  avgLosingTurn?: number;
  turnCurve: DeckTurnCurvePoint[];
};

export type DeckAnalytics = {
  deckId: number;
  deckVersionId?: number;
  coverage: DeckAnalyticsCoverage;
  matchRecord: RecordAgg;
  gameRecord: RecordAgg;
  unknownResultGames: number;
  gameOne: RecordAgg;
  postBoard: RecordAgg;
  onPlay: RecordAgg;
  onDraw: RecordAgg;
  /** Share (0–1) of games with a captured mulligan count where the player mulliganed at least once. */
  mulliganRate?: number;
  handSizes: AnalyticsBucket[];
  mulliganCounts: AnalyticsBucket[];
  landCounts: AnalyticsBucket[];
  landCountUnknownHands: number;
  cards: DeckCardPerformance[];
  shape: DeckGameShape;
};

export type DeckAnalyticsGameRef = {
  matchId: number;
  gameNumber: number;
  result: "win" | "loss" | "draw" | "unknown";
  playDraw?: "play" | "draw" | "";
  startedAt?: string;
  opponent?: string;
  eventName?: string;
  keptHandSize?: number;
  mulliganCount?: number;
  openingKeptCopies?: number;
  drawnCopies?: number;
  playedCopies?: number;
  endInHandCopies?: number;
  firstPlayedTurn?: number;
};

export type DeckAnalyticsCardFacet =
  | "any"
  | "opening"
  | "drawn"
  | "played"
  | "notplayed"
  | "stranded"
  | "mulled";

export type DeckAnalyticsGamesParams = {
  version?: number;
  card?: number;
  facet?: DeckAnalyticsCardFacet;
  keptSize?: number;
  mulligans?: number;
  turns?: number;
  minTurns?: number;
  game?: "one" | "post";
  playDraw?: "play" | "draw";
};

export type DraftAnalyticsResponse = {
  analytics: DeckAnalytics;
  sets: string[];
};

export type DraftAnalyticsGamesParams = Omit<DeckAnalyticsGamesParams, "version">;

export type MatchupObservedCard = {
  cardId: number;
  cardName?: string;
  matches: number;
  copies: number;
  winMatches: number;
  lossMatches: number;
};

export type MatchupMatchRef = {
  matchId: number;
  opponent?: string;
  eventName?: string;
  result: "win" | "loss" | "draw" | "unknown";
  startedAt?: string;
  colors: string[];
  archetype: string;
  archetypeSource: "derived" | "manual";
  confidence: "high" | "medium" | "low";
  pctObserved: number;
};

export type MatchupRow = {
  colorsKey: string;
  colors: string[];
  archetype: string;
  matches: RecordAgg;
  games: RecordAgg;
  unknownResultGames: number;
  gameOne: RecordAgg;
  postBoard: RecordAgg;
  onPlay: RecordAgg;
  onDraw: RecordAgg;
  avgPctObserved: number;
  confidence: "high" | "medium" | "low";
  topObservedCards: MatchupObservedCard[];
  lossSkewedCards: MatchupObservedCard[];
  matchCount: number;
};

export type MatchupDeck = {
  deckId: number;
  deckName: string;
  format: string;
  matches: RecordAgg;
  rows: MatchupRow[];
};

export type DeckMatchupsResponse = {
  deck: MatchupDeck | null;
  archetypes: string[];
};

export type LimitedMatchupColorGroup = {
  colorsKey: string;
  colors: string[];
  colorsKnown: boolean;
  matches: RecordAgg;
  deckCount: number;
  rows: MatchupRow[];
};

export type LimitedMatchupSet = {
  poolKey: string;
  setCode: string;
  matches: RecordAgg;
  deckCount: number;
  rows: MatchupRow[];
  colorGroups: LimitedMatchupColorGroup[];
};

export type LimitedMatchupsResponse = {
  sets: LimitedMatchupSet[];
};

export type AiProvider = "claude" | "openai";

export type AiModelOption = {
  id: string;
  name: string;
  description?: string;
};

export type AiProviderStatus = {
  id: AiProvider;
  name: string;
  installed: boolean;
  authenticated: boolean;
  available: boolean;
  cliPath?: string;
  version?: string;
  authMethod?: string;
  detail?: string;
  models: AiModelOption[];
};

export type AiTokenUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};

export type AiUsageTotals = AiTokenUsage & {
  runs: number;
  successfulRuns: number;
};

export type AiProviderUsage = AiUsageTotals & {
  provider: AiProvider;
};

export type AiUsageEvent = AiTokenUsage & {
  deckId: number;
  provider: AiProvider;
  model: string;
  succeeded: boolean;
  createdAt: string;
};

export type AiUsageSummary = AiUsageTotals & {
  providers: AiProviderUsage[];
  lastRun?: AiUsageEvent;
};

/** Build-time features of the running app; see internal/features. */
export type Features = {
  ai: boolean;
};

export type AiStatus = {
  available: boolean;
  provider: AiProvider;
  providerName: string;
  model: string;
  installed: boolean;
  authenticated: boolean;
  cliPath?: string;
  version?: string;
  authMethod?: string;
  detail?: string;
  providers: AiProviderStatus[];
  /** Left out when the usage summary failed; usageError then says so. */
  usage?: AiUsageSummary;
  usageError?: string;
};

export type DeckPrimer = {
  deckId: number;
  cardsHash: string;
  model: string;
  content: string;
  createdAt: string;
  stale: boolean;
};
export type DeckNoteKind = "primer" | "sideboard" | "general";
export type DeckNote = {
  id: number;
  deckId: number;
  kind: DeckNoteKind;
  title: string;
  content: string;
  /** The deck's newest version number when the note was last edited; 0 when unknown. */
  deckVersion: number;
  createdAt: string;
  updatedAt: string;
};
export type DeckNoteInput = Pick<DeckNote, "kind" | "title" | "content">;
export type GameReview = {
  matchId: number;
  gameNumber: number;
  sourceHash: string;
  model: string;
  content: string;
  createdAt: string;
  stale: boolean;
};


export type DraftSession = {
  id: number;
  eventName: string;
  draftId?: string | null;
  isBotDraft: boolean;
  startedAt: string;
  completedAt: string;
  picks: number;
  wins?: number | null;
  losses?: number | null;
  /** The draft deck built from this session, when it could be matched. */
  deckId?: number | null;
  economy: EventRunEconomy | null;
};

export type DraftPick = {
  id: number;
  packNumber: number;
  pickNumber: number;
  pickedCardIds: string;
  packCardIds: string;
  pickTs: string;
  pickedCards?: DraftPickCard[];
  packCards?: DraftPickCard[];
};

export type DraftPickCard = {
  cardId: number;
  cardName?: string;
};

export type AppIconAppearance = "white" | "blue" | "charcoal" | `${ColorScheme}-${ThemeMode}`;

export type RuntimeConfig = {
  appIcon: AppIconAppearance;
  logPath: string;
  pollIntervalSeconds: number;
  includePrev: boolean;
  autoStartLive: boolean;
  autoCheckUpdates: boolean;
  startHiddenAtLogin: boolean;
  aiProvider: AiProvider;
  aiModel: string;
  seventeenLandsUserGroup: SeventeenLandsUserGroup;
  seventeenLandsFormat: SeventeenLandsFormat;
  /** "" follows the live log's account while Arena runs, "all", or a persona ID. */
  arenaAccount: string;
};

export type RuntimeOperation = {
  kind: "import" | "live";
  files: string[];
  linesRead: number;
  bytesRead: number;
  rawEventsStored: number;
  matchesUpserted: number;
  rankSnapshots: number;
  economySnapshots: number;
  decksUpserted: number;
  draftPicksAdded: number;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  hasActivity: boolean;
};

export type RuntimeStatus = {
  version: string;
  /** E.g. "macOS 15.6.1"; absent from older backends. */
  osVersion?: string;
  dbPath: string;
  dbSizeBytes: number;
  supportDir: string;
  configPath: string;
  defaultLogPath: string;
  defaultPrevLogPath: string;
  config: RuntimeConfig;
  activeLogPath: string;
  previousLogPath?: string;
  activeLogPathExists: boolean;
  previousLogPathExists: boolean;
  /** From the active log's header; absent until Arena has written it. */
  detailedLogs?: "enabled" | "disabled";
  /** The app's own log folder and active file; absent when the build logs only to the terminal. */
  appLogDir?: string;
  appLogPath?: string;
  appLogPathExists?: boolean;
  liveRunning: boolean;
  liveStartedAt?: string;
  liveLastTickAt?: string;
  lastImport?: RuntimeOperation;
  lastLiveActivity?: RuntimeOperation;
  lastError?: string;
  capabilities?: RuntimeCapabilities;
  updateCheck?: UpdateCheck;
  /** Set when config.json couldn't be read at startup and settings fell back to defaults. */
  configReset?: ConfigReset;
  /** The last backup or export saved, or backup restored from, this session. */
  lastDataFile?: string;
  /** The copy of the data that the last restore or delete replaced. */
  safetyBackupPath?: string;
};

export type DataExportDataset = "matches" | "drafts" | "economy";
export type DataExportFormat = "csv" | "json";

/** Outcome of a backup, restore, export, or delete. An empty path means the file dialog was cancelled. */
export type DataFileResult = {
  path?: string;
  rows?: number;
  safetyBackupPath?: string;
  status: RuntimeStatus;
};

export type ConfigReset = {
  /** Where the unreadable file was moved; absent only if the backup itself failed. */
  backupPath?: string;
  reason: string;
  at: string;
};

export type RuntimeCapabilities = {
  pickFile: boolean;
  reveal: boolean;
  appIcon?: boolean;
};

export type ArenaStatus = {
  installed: boolean;
  appPath?: string;
  /** Absent when this build can't tell, as in headless serve mode. */
  running?: boolean;
  canLaunch: boolean;
};

export type AutostartStatus = {
  supported: boolean;
  enabled: boolean;
  /** The user switched the login item off in System Settings. */
  requiresApproval?: boolean;
  note?: string;
};

export type UpdateCheck = {
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  releaseUrl?: string;
  note?: string;
  checkedAt?: string;
};
