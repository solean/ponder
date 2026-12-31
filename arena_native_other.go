//go:build !darwin || !cgo

package main

import "github.com/solean/ponder/internal/appstate"

func locateArena() appstate.ArenaStatus { return appstate.LocateArena() }

func arenaDeckView(string) appstate.ArenaDeckView { return "" }
