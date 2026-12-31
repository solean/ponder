//go:build !production

package main

import (
	"bytes"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

// syncWriter reports each message, since net/http logs from its own goroutine.
type syncWriter chan string

func (w syncWriter) Write(p []byte) (int, error) {
	w <- string(p)
	return len(p), nil
}

// The filter matches net/http's own wording, so provoke the real message: a
// server that sends a 400 on a connection sitting idle in the client's pool.
func TestViteIdleMessageMatchesNetHTTP(t *testing.T) {
	logged := make(syncWriter, 1)
	previous := log.Writer()
	log.SetOutput(logged)
	defer log.SetOutput(previous)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	idle := make(chan struct{})
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = conn.Read(make([]byte, 4096))
		_, _ = io.WriteString(conn, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
		<-idle
		_, _ = io.WriteString(conn, "HTTP/1.1 400 Bad Request\r\n\r\n")
	}()

	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	res, err := (&http.Client{Transport: transport}).Get("http://" + listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	time.Sleep(50 * time.Millisecond) // Let the connection return to the pool.
	close(idle)

	select {
	case message := <-logged:
		var out bytes.Buffer
		if _, err := (viteIdleFilter{&out}).Write([]byte(message)); err != nil {
			t.Fatal(err)
		}
		if out.Len() != 0 {
			t.Fatalf("filter let through %q", out.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("net/http logged nothing")
	}
}

func TestViteIdleFilterKeepsOtherMessages(t *testing.T) {
	var out bytes.Buffer
	logger := log.New(viteIdleFilter{&out}, "", 0)
	logger.Print("overlay window detached")
	logger.Print(`Unsolicited response received on idle HTTP channel starting with "HTTP/1.1 500 Oops\r\n\r\n"; err=<nil>`)
	if got := out.String(); !strings.Contains(got, "overlay window detached\n") || !strings.Contains(got, "500 Oops") {
		t.Fatalf("log = %q", got)
	}
}
